import test from 'node:test';
import assert from 'node:assert/strict';
import { KAMERA_WUENSCHE, createLiveKamera, getFokusEinstellung } from '../src/erfassungsplatz/liveKamera.js';
import { MAX_WIDTH } from '../src/erfassungsplatz/browserImage.js';

/** Video und Kamera zum Nachspielen: `bild()` zeigt ein neues Videobild, sonst steht der Strom. */
const werkstatt = ({ modus = wunsch => wunsch } = {}) => {
  const warten = [];
  const starts = [];
  const video = {
    srcObject: null,
    play: async () => {},
    requestVideoFrameCallback: callback => warten.push(callback),
  };
  const mediaDevices = {
    getUserMedia: async constraints => {
      const { width, height } = modus({ width: constraints.video.width.ideal, height: constraints.video.height.ideal });
      const track = { stopped: false, stop() { this.stopped = true; }, applyConstraints: async value => { track.angewandt = value; },
        getSettings: () => ({ width, height }),
        getCapabilities: () => ({ width: { max: 4032 }, height: { max: 3024 }, focusMode: ['manual', 'continuous'] }) };
      starts.push({ constraints, track });
      return { getTracks: () => [track], getVideoTracks: () => [track] };
    },
  };
  let nummer = 0;
  const kamera = createLiveKamera({ video, mediaDevices, frist: 30, grab: async () => `bild-${++nummer}` });
  return { kamera, video, starts, bild: () => warten.splice(0).forEach(callback => callback()) };
};

test('Live-Kamera nimmt erst das naechste Videobild nach dem Tipp auf', async () => {
  const { kamera, video, starts, bild } = werkstatt();
  await assert.rejects(kamera.capture(), /läuft nicht/);
  await kamera.start();
  await kamera.start();
  assert.equal(starts.length, 1, 'ein zweiter Start oeffnet die Kamera nicht erneut');
  assert.equal(starts[0].constraints.video, KAMERA_WUENSCHE[0], 'die Aufloesung schon beim Oeffnen, nicht nachtraeglich');
  assert.ok(KAMERA_WUENSCHE.every(wunsch => wunsch.resizeMode.ideal === 'none'), 'echter Kameramodus statt Ausschnitt');
  assert.ok(KAMERA_WUENSCHE[0].height.ideal >= MAX_WIDTH && KAMERA_WUENSCHE[0].width.ideal * KAMERA_WUENSCHE[0].height.ideal < 6e6,
    'zuerst sparsam: kurze Kante reicht fuer den Beleg, aber keine 12 Megapixel');
  assert.deepEqual(starts[0].track.angewandt, { advanced: [{ focusMode: 'continuous' }] });
  assert.ok(video.srcObject);
  const aufnahme = kamera.capture();
  bild();
  assert.equal(await aufnahme, 'bild-1');
});

test('steht der Videostrom, gibt es einen Fehler und einen Neustart statt des vorigen Bildes', async () => {
  const { kamera, starts, bild } = werkstatt();
  await kamera.start();
  await assert.rejects(kamera.capture(), /kein neues Bild/);
  assert.equal(starts.length, 2);
  assert.ok(starts[0].track.stopped, 'die alte Kamera wurde beendet');
  assert.ok(kamera.aktiv);
  const aufnahme = kamera.capture();
  bild();
  assert.equal(await aufnahme, 'bild-1', 'das haengende Bild wurde nie geliefert');
  kamera.stop();
  assert.equal(kamera.aktiv, false);
  assert.ok(starts[1].track.stopped);
});

test('reicht der sparsame Kameramodus nicht fuer den Beleg, wird mit hoechster Aufloesung neu geoeffnet', async () => {
  // Ein Handy ohne passenden Modus nimmt fuer 2560x1920 den naechstkleineren, 1920x1440.
  const { kamera, starts } = werkstatt({ modus: ({ width, height }) => width < 4000 ? { width: 1920, height: 1440 } : { width, height } });
  await kamera.start();
  assert.equal(starts.length, 2);
  assert.ok(starts[0].track.stopped, 'der zu kleine Modus wurde beendet');
  assert.equal(starts[1].constraints.video, KAMERA_WUENSCHE[1]);
  assert.equal(starts[1].track.stopped, false);
});

test('Dauer-Autofokus nur, wenn die Kamera ihn anbietet', () => {
  const track = capabilities => ({ getCapabilities: () => capabilities });
  assert.deepEqual(getFokusEinstellung(track({ focusMode: ['manual', 'continuous'] })), { advanced: [{ focusMode: 'continuous' }] });
  assert.equal(getFokusEinstellung(track({ focusMode: ['manual'] })), undefined);
  assert.equal(getFokusEinstellung({}), undefined, 'ohne getCapabilities (Firefox)');
});
