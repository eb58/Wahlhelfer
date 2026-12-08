/**
 * Erfassungsplatz: Stimmzettel stapelweise aufnehmen, Wertung anzeigen, Fortschritt des Wahllokals.
 * Die Zettelart steht in `configuration.js` fest; die Auswertung selbst steckt in erkennung/.
 */
import { loadKalibrierung } from './erkennung/kalibrierung.js';
import { toBeleg, toImageData } from './browserImage.js';
import { stimmRows, isUnambiguous, COLORS, drawFelder } from './wertungAnzeige.js';
import { KALIBRIERUNG } from '../../configuration.js';
import { api, describeUser, forgetZugang, putBild, setupAnmeldung, sha256 } from '../api/serverApi.js';
import { appUrl } from '../api/appUrl.js';
import { createStapel, addZettel, getStapelKonflikt, isStapelIntakt } from './stapel.js';
import { loadStapel, saveStapel, toUpload } from './stapelStorage.js';
import { getWahlDefinition } from './wahl.js';
import { getWahllokalStatus } from '../api/wahllokalAnzeige.js';
import { findWahllokal, getBeendenFrage, getFortschritt } from './wahllokal.js';
import { MIN_KURZE_KANTE, createLiveKamera, isLiveKameraMoeglich } from './liveKamera.js';
import { createVorabUpload } from './vorabUpload.js';

const $ = id => document.querySelector(`#${id}`);
// Jedes Wahllokal bekommt seinen eigenen Link (#zugang=...); das Wahllokal gehoert dann zur Kennung.
// Admins geben es im Link an (?wahllokal=12518).
const linkNummer = new URL(globalThis.location.href).searchParams.get('wahllokal');
// Mit &diagnose im Link steht nach jeder Aufnahme, wie lange ihre Schritte dauerten - zum Messen auf dem Geraet.
const diagnose = new URL(globalThis.location.href).searchParams.has('diagnose');
// fremderStapel: gespeicherter Stapel, der nicht zu Wahl oder Wahllokal passt - er laesst sich nur verwerfen.
// korrektur: die gemeldete Stimmzettelzahl wird gerade korrigiert; beendet: die Auszaehlung ist beendet.
const state = { typ: undefined, stapel: undefined, fremderStapel: undefined, pending: undefined, busy: false, wahlHash: undefined, lokal: undefined,
  nummer: linkNummer, korrektur: false, beendet: false };

/** Je Phase nur das Noetige: vor dem Stapel das Formular, waehrend des Stapels Fortschritt und Aufnahme. */
const renderStapel = () => {
  const stapel = state.stapel;
  const complete = stapel && stapel.zettel.length === stapel.soll;
  const offen = state.lokal && !state.beendet;
  $('stapelBereich').hidden = !!state.beendet;
  $('stapelForm').hidden = !!stapel || !offen || state.lokal.erwartet === null || state.korrektur;
  $('meldungBereich').hidden = !offen || (state.lokal.erwartet !== null && !state.korrektur);
  $('meldungHinweis').textContent = state.korrektur ? 'Die neu gezählte Anzahl an das Wahlamt melden.' : 'Vor Beginn der Auszählung die gezählte Anzahl an das Wahlamt melden.';
  $('meldungSenden').textContent = state.korrektur ? 'Stimmzettelzahl korrigieren' : 'Stimmzettelzahl melden';
  // Korrigieren und Beenden nur zwischen den Stapeln, nicht waehrend einer Aufnahme.
  $('abschlussBereich').hidden = !state.lokal || (!state.beendet && (state.lokal.erwartet === null || !!stapel || !!state.fremderStapel));
  $('korrekturKnopf').hidden = state.beendet || state.korrektur;
  $('beendenKnopf').hidden = state.beendet;
  $('beendenKnopf').disabled = state.busy || !state.wahlHash;
  $('stapelLeiste').hidden = !stapel && !state.fremderStapel;
  $('ansichtErfassen').hidden = !stapel || (complete && !state.pending);
  if (stapel) {
    $('stapelFortschritt').textContent = `${stapel.zettel.length} / ${stapel.soll}`;
    Object.assign($('stapelBalken'), { max: stapel.soll, value: stapel.zettel.length });
  }
  $('stapelSoll').disabled = !!stapel || state.busy;
  $('stapelStart').disabled = !!stapel || !state.wahlHash || state.busy || state.lokal?.erwartet == null;
  $('erfassenKnopf').disabled = !stapel || complete || state.busy || !!state.pending || !state.typ;
  $('dateiKnopf').disabled = $('erfassenKnopf').disabled;
  // Wartet eine Wertung auf Bestaetigung, steht sie direkt unter dem Fortschritt.
  $('aufnahmeAktionen').hidden = !!state.pending;
  $('stapelKontrolle').hidden = !complete;
  $('stapelSenden').hidden = !complete;
  $('stapelSenden').disabled = state.busy || !$('eingangLeer').checked;
  $('zettelAussondern').hidden = !state.pending || isUnambiguous(state.pending.result);
  $('zettelAussondern').disabled = state.busy;
  $('zettelBestaetigen').hidden = !state.pending || !isUnambiguous(state.pending.result);
  $('zettelVerwerfen').hidden = !state.pending;
  $('zettelBestaetigen').disabled = state.busy;
  $('zettelVerwerfen').disabled = state.busy;
  $('stapelVerwerfen').hidden = !(state.fremderStapel || stapel?.zettel.length === 0) || state.busy || !!state.pending;
  $('stapelVerwerfen').textContent = state.fremderStapel ? 'Nicht passenden Stapel verwerfen' : 'abbrechen';
  syncKamera();
};

const node = (tag, content) => Object.assign(document.createElement(tag), { textContent: content });

/** Monitor: Fortschritt des Wahllokals, wie ihn der Server ueber alle Stapel und Erfassungsplaetze kennt. */
const renderMonitor = () => {
  const lokal = state.lokal;
  $('monitor').hidden = !lokal;
  if (!lokal) return;
  const progress = Object.assign(node('progress'), { max: lokal.erwartet, value: Math.min(lokal.zettel, lokal.erwartet) });
  progress.setAttribute('aria-label', `${lokal.zettel} von ${lokal.erwartet} Stimmzetteln erfasst`);
  const kopf = node('p');
  kopf.className = 'monitor__kopf';
  kopf.append(node('strong', 'Wahllokal gesamt'), node('span', getWahllokalStatus(lokal)));
  $('monitor').replaceChildren(kopf, progress, node('p', getFortschritt(lokal)));
  progress.hidden = lokal.erwartet === null;
};

const loadWahllokale = async () => {
  const data = await api('wahllokale');
  state.lokal = findWahllokal(data.wahllokale, state.nummer);
  if (state.lokal.beendet) zeigeBeendet();
  $('wahl').textContent = [state.lokal.name, state.typ?.name].filter(Boolean).join(' · ');
  renderMonitor();
  renderStapel();
  return data;
};

/** Nach dem Ende der Auszaehlung bleibt nur der Hinweis; die Kennung im Link gilt nicht mehr. */
const zeigeBeendet = () => {
  state.beendet = true;
  const field = $('abschlussStatus');
  field.textContent = `Die Auszählung von Wahllokal ${state.lokal.nummer} ist beendet. Vielen Dank! Der Link gilt nicht mehr.`;
  field.dataset.art = 'erfolg';
  field.hidden = false;
};

const storeStapel = async stapel => {
  // Erst dauerhaft schreiben: ein Speicherfehler darf den Fortschritt nicht erhoehen.
  await saveStapel(stapel, state.stapel);
  state.stapel = stapel;
};

const showError = (field, error) => {
  field.textContent = error.message;
  field.dataset.art = 'fehler';
  field.hidden = false;
};

const FARBE = { gueltig: COLORS.angekreuzt, leer: COLORS.leer };

const showWertung = result => {
  $('wertungBereich').hidden = false;
  const field = $('wertung');
  const eindeutig = isUnambiguous(result);
  field.dataset.eindeutig = String(eindeutig);
  field.innerHTML = stimmRows(result).map(row => `
    <span class="wertung-zeile" style="--farbe: ${FARBE[row.status] ?? COLORS.unklar}">
      <strong>${row.title}</strong>
      <span>${row.treffer.length ? row.treffer.join(', ') : row.text}</span>
      ${row.treffer.length && row.status !== 'gueltig' ? `<em>${row.text}</em>` : ''}
    </span>`).join('')
    + (eindeutig ? '' : '<span class="wertung-hinweis">Nicht eindeutig – Zettel beiseitelegen, der Wahlvorstand entscheidet.</span>');
  field.hidden = false;
};

/**
 * Zeigt die Aufnahme; nach erfolgreicher Erkennung mit den Ankreuzfeldern als farbigen Ringen.
 * Nur am PC - auf dem Smartphone liegt der Zettel ohnehin vor einem.
 */
const mitVorschau = !globalThis.matchMedia?.('(pointer: coarse)').matches;
const showAufnahme = (imageData, result) => {
  if (!mitVorschau) return;
  const canvas = $('aufnahme');
  canvas.width = imageData.width;
  canvas.height = imageData.height;
  const context = canvas.getContext('2d');
  context.putImageData(imageData, 0, 0);
  if (result) drawFelder(context, result, { lineWidth: Math.max(2, Math.round(imageData.width / 400)) });
  $('aufnahmeBereich').hidden = false;
};

/*
 * Am Smartphone laeuft die Kamera im Hintergrund, solange ein Stapel aufgenommen wird (liveKamera.js);
 * ein Tipp nimmt dann sofort auf. Ohne Live-Kamera oder auf Wunsch geht es ueber die Kamera-App.
 */
const kamera = !mitVorschau && isLiveKameraMoeglich() ? createLiveKamera({ video: $('liveVideo') }) : undefined;
let kameraAus = false;
const syncKamera = () => {
  if (!kamera) return;
  const laufen = !kameraAus && !!state.stapel && !$('ansichtErfassen').hidden && !globalThis.document.hidden;
  if (laufen && !kamera.aktiv) kamera.start().then(() => {
    const { videoWidth, videoHeight } = $('liveVideo');
    $('liveAufloesung').textContent = `${videoWidth}×${videoHeight}`;
    if (Math.min(videoWidth, videoHeight) < MIN_KURZE_KANTE)
      throw new Error(`nur ${videoWidth}×${videoHeight} Pixel`);
    renderStapel();
  }).catch(error => {
    kamera.stop();
    kameraAus = true;
    showError($('erfassenStatus'), new Error(`Live-Kamera nicht verfügbar (${error.message}) – es wird die Kamera-App verwendet.`));
    renderStapel();
  });
  if (!laufen && kamera.aktiv) kamera.stop();
  $('liveKamera').hidden = !kamera.aktiv;
  $('kameraAppKnopf').hidden = !kamera.aktiv || !!state.pending;
  $('liveKameraKnopf').hidden = !kameraAus || !state.stapel || !!state.pending;
};

/** Loescht die vorherige Wertung, sobald eine neue Aufnahme angestossen wird - sonst
 *  bliebe bei einem abgebrochenen Kamerabild das alte Ergebnis fehlerhaft stehen. */
const clearWertung = () => {
  state.pending = undefined;
  $('zettelBestaetigen').hidden = true;
  $('zettelVerwerfen').hidden = true;
  $('wertungBereich').hidden = true;
  const field = $('wertung');
  field.hidden = true;
  field.innerHTML = '';
  delete field.dataset.eindeutig;
  $('aufnahmeBereich').hidden = true;
};

/**
 * Arbeitsanzeige im Aufnahmeknopf: Text und Laufband, solange aufgenommen und erkannt wird. Erst nach
 * zwei Bildwechseln geht es weiter - sonst blockierte die Erkennung die Seite, bevor die Anzeige steht.
 */
const zeigeArbeit = async an => {
  const knopf = $('erfassenKnopf');
  knopf.toggleAttribute('data-arbeitet', an);
  knopf.setAttribute('aria-busy', String(an));
  if (an) {
    knopf.dataset.text ??= $('erfassenKnopfText').textContent;
    $('erfassenKnopfText').textContent = 'Stimmzettel wird erkannt …';
    await new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve)));
  } else if (knopf.dataset.text) {
    $('erfassenKnopfText').textContent = knopf.dataset.text;
    delete knopf.dataset.text;
  }
};

/** Schritte der letzten Aufnahme mit Dauer, fuer `&diagnose`. */
const zeigeMessung = schritte => {
  if (!diagnose) return;
  $('messung').textContent = schritte.map(([name, wert]) => `${name} ${wert}`).join(' · ');
  $('messung').hidden = false;
};
const ms = start => `${Math.round(globalThis.performance.now() - start)} ms`;

/**
 * `beleg`: die Aufnahme ist schon der Beleg (Live-Kamera) und wird nicht noch einmal verkleinert.
 * `schritte`: was davor schon gemessen wurde (die Aufnahme selbst), fuer `&diagnose`.
 */
const capture = async (file, { beleg = false, schritte = [] } = {}) => {
  if (!state.stapel || state.busy || state.pending || state.stapel.zettel.length >= state.stapel.soll) return;
  state.busy = true;
  renderStapel();
  const status = $('erfassenStatus');
  $('erfassenKnopf').disabled = true;
  status.hidden = true;
  delete status.dataset.art;
  let imageData;
  try {
    await zeigeArbeit(true);
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type))
      throw new Error('Aufnahme muss ein PNG-, JPEG-, WebP- oder GIF-Bild sein.');
    // Erkannt wird der Beleg, nicht die Kameraaufnahme: so reproduziert der gespeicherte Beleg die Wertung.
    let start = globalThis.performance.now();
    let bild = beleg ? file : await toBeleg(file);
    if (!beleg) schritte.push(['Beleg', ms(start)]);
    start = globalThis.performance.now();
    imageData = await toImageData(bild);
    schritte.push(['Bild lesen', ms(start)], ['Größe', `${imageData.width}×${imageData.height}`]);
    start = globalThis.performance.now();
    let result = await state.typ.recognize(imageData);
    schritte.push(['Erkennung', ms(start)]);
    // Quer gespeichert: den Beleg aus der Aufnahme aufrecht neu erzeugen und genau ihn erneut erkennen.
    if (result.rotation) {
      start = globalThis.performance.now();
      bild = await toBeleg(file, result.rotation);
      imageData = await toImageData(bild);
      result = await state.typ.recognize(imageData);
      schritte.push(['aufgerichtet erneut', ms(start)]);
    }
    state.pending = { result, bild };
    showWertung(result);
    showAufnahme(imageData, result);
    $('erfassenKnopf').dataset.text = 'Nächsten Stimmzettel aufnehmen';
  } catch (error) {
    // Auch ohne Wertung hilft das Bild zu sehen, was an der Aufnahme nicht stimmt.
    if (imageData) showAufnahme(imageData);
    showError(status, error);
  } finally {
    const speicher = globalThis.performance.memory?.usedJSHeapSize;
    zeigeMessung(speicher ? [...schritte, ['Speicher', `${Math.round(speicher / 1e6)} MB`]] : schritte);
    state.busy = false;
    zeigeArbeit(false);
    renderStapel();
  }
};

const openInput = input => {
  input.value = '';
  input.click();
};

const handleFileSelection = event => {
  const [file] = event.target.files;
  if (file) capture(file);
};

// Mit Live-Kamera nimmt der Knopf das naechste Videobild auf; sonst uebergibt `capture="environment"`
// die Bedienung an die rueckseitige Kamera der Kamera-App.
$('erfassenKnopf').addEventListener('click', async () => {
  clearWertung();
  if (!kamera?.aktiv) return openInput($('erfassenEingabe'));
  $('erfassenKnopf').disabled = true;
  await zeigeArbeit(true);
  const start = globalThis.performance.now();
  try {
    const file = await kamera.capture();
    const { videoWidth, videoHeight } = $('liveVideo');
    await capture(file, { beleg: true, schritte: [['Kamera', `${videoWidth}×${videoHeight}`], ['Aufnahme', ms(start)]] });
  } catch (error) { showError($('erfassenStatus'), error); }
  finally { zeigeArbeit(false); renderStapel(); }
});
// Die Kamera-App bekommt die Kamera nur, wenn die Seite sie freigibt.
$('kameraAppKnopf').addEventListener('click', () => {
  kameraAus = true;
  clearWertung();
  renderStapel();
  openInput($('erfassenEingabe'));
});
// Zurueck: auch nach einem Fehlstart der Live-Kamera einen neuen Versuch erlauben.
$('liveKameraKnopf').addEventListener('click', () => {
  kameraAus = false;
  $('erfassenStatus').hidden = true;
  renderStapel();
});
globalThis.document.addEventListener('visibilitychange', () => renderStapel());
$('dateiKnopf').addEventListener('click', () => { clearWertung(); openInput($('dateiEingabe')); });
$('erfassenEingabe').addEventListener('change', handleFileSelection);
$('dateiEingabe').addEventListener('change', handleFileSelection);

$('meldungForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (!state.lokal || state.busy) return;
  $('meldungSenden').disabled = true;
  try {
    await api(`wahllokale/${encodeURIComponent(state.lokal.nummer)}/stimmzettelzahl`, {
      erwartet: Number($('stimmzettelzahl').value),
    }, 'PUT');
    state.korrektur = false;
    $('meldungStatus').hidden = true;
    await loadWahllokale();
  } catch (error) { showError($('meldungStatus'), error); }
  finally { $('meldungSenden').disabled = false; }
});

$('korrekturKnopf').addEventListener('click', () => {
  state.korrektur = true;
  $('stimmzettelzahl').value = state.lokal?.erwartet ?? '';
  renderStapel();
  $('stimmzettelzahl').focus();
});

$('beendenKnopf').addEventListener('click', async () => {
  if (!state.lokal || state.busy || !globalThis.confirm(getBeendenFrage(state.lokal))) return;
  state.busy = true;
  renderStapel();
  try {
    await api(`wahllokale/${encodeURIComponent(state.lokal.nummer)}/beenden`, {});
    globalThis.clearInterval(state.monitorTimer);
    forgetZugang();
    zeigeBeendet();
  } catch (error) { showError($('abschlussStatus'), error); }
  finally {
    state.busy = false;
    renderStapel();
  }
});

$('stapelVerwerfen').addEventListener('click', async () => {
  const fremd = state.fremderStapel;
  if (state.busy || state.pending || !(fremd || state.stapel?.zettel.length === 0)) return;
  const anzahl = Array.isArray(fremd?.zettel) ? fremd.zettel.length : 0;
  if (fremd && !globalThis.confirm(`Stapel mit ${anzahl} erfassten Zetteln endgültig verwerfen? Sie sind nicht beim Server und müssen neu erfasst werden.`)) return;
  try {
    await saveStapel(undefined, fremd ?? state.stapel);
    // Danach wie frisch geladen: Wahl und Wahllokal werden erneut geprueft.
    if (fremd) return globalThis.location.reload();
    state.stapel = undefined;
    renderStapel();
  } catch (error) { showError($('stapelStatus'), error); }
});
$('stapelForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (state.stapel || state.busy || state.lokal?.erwartet == null) return;
  state.busy = true;
  renderStapel();
  try {
    await storeStapel(createStapel(state.lokal.nummer, Number($('stapelSoll').value), state.wahlHash));
    $('eingangLeer').checked = false;
    $('stapelStatus').hidden = true;
    renderStapel();
  } catch (error) { showError($('stapelStatus'), error); }
  finally { state.busy = false; renderStapel(); }
});
// Belege gehen schon nach dem Bestaetigen zum Server; beim Senden bleibt dann kaum etwas uebrig.
const upload = createVorabUpload({ put: putBild, hash: async bild => sha256(await bild.arrayBuffer()) });
const storeAufnahme = async aussondern => {
  if (!state.pending || state.busy) return;
  state.busy = true;
  renderStapel();
  try {
    const { bild } = state.pending;
    await storeStapel(addZettel(state.stapel, state.pending.result, bild, { aussondern }));
    upload.vorab(bild);
    clearWertung();
    renderStapel();
  } catch (error) { showError($('stapelStatus'), error); }
  finally { state.busy = false; renderStapel(); }
};
$('zettelBestaetigen').addEventListener('click', () => storeAufnahme(false));
$('zettelAussondern').addEventListener('click', () => storeAufnahme(true));
$('zettelVerwerfen').addEventListener('click', () => { clearWertung(); renderStapel(); });
$('eingangLeer').addEventListener('change', renderStapel);
$('stapelSenden').addEventListener('click', async () => {
  if (state.busy || !state.stapel || state.stapel.zettel.length !== state.stapel.soll || !$('eingangLeer').checked) return;
  state.busy = true;
  renderStapel();
  try {
    const { stapel, bilder } = await toUpload(state.stapel);
    for (const [hash, bild] of bilder) await upload.sicherstellen(hash, bild);
    const response = await api('stapel', stapel);
    await storeStapel(undefined);
    $('stapelStatus').textContent = `Stapel ${response.id.slice(0, 8)} vom Server gespeichert. Noch keine endgültige Zählfreigabe.`;
    delete $('stapelStatus').dataset.art;
    $('stapelStatus').hidden = false;
    $('eingangLeer').checked = false;
    clearWertung();
    await loadWahllokale().catch(() => {});
  } catch (error) { showError($('stapelStatus'), error); }
  finally { state.busy = false; renderStapel(); }
});

/* --- Start -------------------------------------------------------------- */

// Ohne brauchbare Kalibrierung gibt es nichts zu erkennen; der Fehler erscheint nach der Anmeldung.
let kalibrierungsFehler;
try {
  const kalibrierung = await (await fetch(appUrl(KALIBRIERUNG))).json();
  state.typ = loadKalibrierung(kalibrierung);
  const wahl = $('wahl');
  wahl.textContent = state.typ.name;
  wahl.hidden = false;
} catch (error) {
  kalibrierungsFehler = error;
}

// Ohne Anmeldung zeigt die Seite nur das Anmeldeformular und fragt den Server nichts.
const user = await setupAnmeldung();
// Die Kopfzeile zeigt nur den Abmelde-Knopf; wer angemeldet ist, steht in dessen Tooltip.
if (user) $('abmelden').title = `Abmelden (${describeUser(user)})`;
state.nummer ??= user?.wahllokal;
if (state.nummer) $('kopfTitel').textContent = `Wahllokal ${state.nummer}`;
try {
  if (!user) throw new Error('Bitte anmelden.');
  if (kalibrierungsFehler) throw kalibrierungsFehler;
  const stored = await loadStapel();
  const data = await loadWahllokale();
  const definition = getWahlDefinition(JSON.parse(state.typ.toJson()));
  const localHash = await sha256(new TextEncoder().encode(JSON.stringify(definition)));
  if (localHash !== data.wahlHash) throw new Error('Wahlvorschläge im Browser und auf dem Server stimmen nicht überein.');
  // Ein laufender Stapel gehoert zu genau einer Wahl und einem Wahllokal; passt er nicht, bleibt nur Verwerfen.
  const konflikt = stored && getStapelKonflikt(stored, state.nummer, localHash);
  if (isStapelIntakt(stored)) {
    state.stapel = stored;
    $('stapelSoll').value = stored.soll;
  }
  if (konflikt) {
    state.fremderStapel = stored;
    throw new Error(konflikt);
  }
  state.wahlHash = localHash;
  renderMonitor();
  state.monitorTimer = globalThis.setInterval(() => loadWahllokale().catch(() => {}), 15000);
} catch (error) {
  state.typ = undefined;
  state.wahlHash = undefined;
  showError($('stapelStatus'), error);
}
renderStapel();
