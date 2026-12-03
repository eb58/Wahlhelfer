/**
 * Live-Kamera am Smartphone: die rueckseitige Kamera laeuft im Hintergrund, ein Tipp nimmt das naechste
 * Videobild auf - ohne Wechsel in die Kamera-App. Geliefert wird gleich der Beleg (`toBeleg`).
 *
 * Bewusst kein ImageCapture.takePhoto(): das hing am 15.10. auf dem Handy nach 4-5 Aufnahmen. Genommen
 * wird nur ein Videobild, das nach dem Tipp entstanden ist. Kommt keins (eingefrorener Strom), gibt es
 * einen Fehler und einen Neustart der Kamera - nie das vorige Bild, sonst zaehlte ein Zettel doppelt.
 */
import { MAX_WIDTH, toBeleg } from './browserImage.js';

const FRIST_MS = 3000;

export const isLiveKameraMoeglich = () => !!globalThis.navigator?.mediaDevices?.getUserMedia
  && 'requestVideoFrameCallback' in (globalThis.HTMLVideoElement?.prototype ?? {});

/**
 * Das aktuelle Videobild gleich als Beleg (verkleinert, JPEG). Das Videobild hat am Pixel 8 Pro rund
 * 12 Megapixel - es erst so gross zu speichern und dann wieder zu verkleinern kostete nur Zeit.
 */
const grabFrame = async video => new File([await toBeleg(video)], 'kamera.jpg', { type: 'image/jpeg' });

/**
 * Kuerzeste Kante, ab der das Videobild fuer die Erkennung taugt - so breit sind die synthetischen
 * Testfotos, die noch sicher erkannt werden. Darunter nimmt der Erfassungsplatz die Kamera-App.
 */
export const MIN_KURZE_KANTE = 1200;

/**
 * Das ganze Kamerabild im 4:3-Format, gleich beim Oeffnen: `resizeMode: 'none'` verbietet dem Browser
 * zuzuschneiden oder zu skalieren - er muss einen echten Kameramodus nehmen. Ohne das lieferte das
 * Pixel 8 Pro fuer die Wunschgroesse 2560x2560 ein Quadrat, in das der lange Zettel nur aus groesserem
 * Abstand passte; ein nachtraegliches applyConstraints liess es bei 640x480.
 *
 * Zuerst sparsam: mit 12 Megapixeln (4080x3072) wurde das Pixel 8 Pro nach einigen Stapeln warm und alles
 * langsamer, der Beleg braucht an der kurzen Kante nur MAX_WIDTH. Welche Modi ein Handy hat, ist aber
 * offen - reicht der gewaehlte nicht fuer den Beleg, wird die Kamera mit hoechster Aufloesung neu geoeffnet.
 */
const kameraWunsch = (width, height) => ({
  facingMode: { ideal: 'environment' }, width: { ideal: width }, height: { ideal: height }, resizeMode: { ideal: 'none' },
});
export const KAMERA_WUENSCHE = [kameraWunsch(2560, 1920), kameraWunsch(4096, 3072)];

/** Kurze Kante des geoeffneten Kamerabilds; ohne Angabe des Browsers gilt es als ausreichend. */
const reichtFuerBeleg = track => {
  const { width, height } = track.getSettings?.() ?? {};
  return !(Math.min(width, height) < MAX_WIDTH);
};

/** Dauer-Autofokus, wenn die Kamera ihn anbietet - der Zettel liegt still, die Hand nicht. */
export const getFokusEinstellung = track =>
  (track?.getCapabilities?.().focusMode?.includes('continuous') ? { advanced: [{ focusMode: 'continuous' }] } : undefined);

export const createLiveKamera = ({ video, mediaDevices = globalThis.navigator?.mediaDevices, grab = grabFrame, frist = FRIST_MS }) => {
  let stream, starting;
  const stop = () => {
    stream?.getTracks().forEach(track => track.stop());
    stream = undefined;
    video.srcObject = null;
  };
  // Ein laufender Start wird geteilt - sonst oeffneten schnelle Folgeaufrufe die Kamera mehrfach.
  const start = () => starting ??= (async () => {
    if (stream) return;
    let opened;
    for (const wunsch of KAMERA_WUENSCHE) {
      opened = await mediaDevices.getUserMedia({ audio: false, video: wunsch });
      if (wunsch === KAMERA_WUENSCHE.at(-1) || reichtFuerBeleg(opened.getVideoTracks()[0])) break;
      opened.getTracks().forEach(track => track.stop());
    }
    const [track] = opened.getVideoTracks();
    const fokus = getFokusEinstellung(track);
    if (fokus) await track.applyConstraints(fokus).catch(() => { /* dann ohne Dauer-Autofokus */ });
    stream = opened;
    video.srcObject = stream;
    await video.play();
  })().finally(() => { starting = undefined; });
  /** Wartet auf ein Videobild, das erst nach dem Aufruf gezeigt wird. */
  const nextFrame = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Die Kamera liefert kein neues Bild und wird neu gestartet. Bitte erneut aufnehmen.')), frist);
    video.requestVideoFrameCallback(() => {
      clearTimeout(timer);
      resolve();
    });
  });
  const capture = async () => {
    if (!stream) throw new Error('Die Kamera läuft nicht.');
    try {
      await nextFrame();
    } catch (error) {
      stop();
      await start().catch(() => {});
      throw error;
    }
    return grab(video);
  };
  return { start, stop, capture, get aktiv() { return !!stream; } };
};
