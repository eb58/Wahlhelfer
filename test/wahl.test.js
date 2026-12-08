import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createStapel, addZettel, getStapelKonflikt, isStapelIntakt, saveStapel } from '../src/erfassungsplatz/stapel.js';
import { getWahlDefinition } from '../src/erfassungsplatz/wahl.js';
import { sha256 } from '../src/api/serverApi.js';

const kalibrierung = name => JSON.parse(readFileSync(new URL(`../Wahlen/${name}/kalibrierung.json`, import.meta.url), 'utf8'));
const wahlHash = name => sha256(new TextEncoder().encode(JSON.stringify(getWahlDefinition(kalibrierung(name)))));

test('Der Wahl-Hash des Browsers entspricht dem der PHP-API', async () => {
  // Dieselben Werte prueft test/php/WahlTest.php fuer getWahlDefinition() aus server/lib.php.
  assert.equal(await wahlHash('bundestagswahl-2017'), 'ec7521371a58afa0d5c2224474793391bec2643aea9ecbe3f350a93bbc57e4c5');
  assert.equal(await wahlHash('bvv-reinickendorf-2026'), '65a8bbe9ccaba8b762becae456cb76d6638047032b4d245a314ac7baaf6af9d5');
});

test('Die Wahl-Definition enthält nur Namen, Auswahlzahlen und Wahlvorschläge', () => {
  const definition = getWahlDefinition(kalibrierung('bundestagswahl-2017'));
  assert.deepEqual(Object.keys(definition), ['name', 'stimmen']);
  assert.deepEqual(Object.keys(definition.stimmen[0]), ['id', 'name', 'auswahl', 'wahlvorschlaege']);
  assert.deepEqual(Object.keys(definition.stimmen[0].wahlvorschlaege[0]), ['id', 'nummer', 'beschriftung']);
});

test('Stapelmodell begrenzt Sollzahl und gibt Speicherfehler weiter', () => {
  assert.throws(() => createStapel('lokal', 0, 'hash', 'typ'), /Stapelgröße/);
  const stapel = createStapel('lokal', 1, 'hash', 'typ');
  const filled = addZettel(stapel, { stimmen: [{ id: 'stimme', status: 'gueltig', treffer: ['A'] }] });
  assert.equal(stapel.zettel.length, 0);
  assert.equal(filled.zettel.length, 1);
  assert.throws(() => addZettel(filled, { stimmen: [] }), /vollständig/);
  assert.throws(() => addZettel(stapel, { stimmen: [{ id: 'stimme', status: 'leer', treffer: [] }] }), /eindeutig/);
  assert.throws(() => addZettel(stapel, { stimmen: [{ id: 'stimme', status: 'zweifelsfall', treffer: [] }] }), /eindeutig/);
  assert.throws(() => addZettel(stapel, { stimmen: [{ id: 'stimme', status: 'mehrfach', treffer: ['A', 'B'] }] }), /eindeutig/);
  const values = new Map();
  const storage = { setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  saveStapel(storage, filled);
  assert.equal(JSON.parse(values.get('wahlassistent-stapel')).id, filled.id);
  saveStapel(storage, undefined);
  assert.equal(values.size, 0);
  assert.throws(() => saveStapel({ setItem: () => { throw new Error('voll'); } }, filled), /voll/);
  const measured = addZettel(stapel, { stimmen: [{ id: 'stimme', status: 'gueltig', treffer: ['A'] }], felder: [{ id: 'E1', stimme: 'erststimme', fuellgrad: 0.3, status: 'angekreuzt', x: 15 }] });
  assert.equal('felder' in measured.zettel[0], false);
  assert.equal('kalibrierung' in measured, false);
});

test('Ein gespeicherter Stapel passt nur zu seiner Wahl und seinem Wahllokal', () => {
  const stapel = addZettel(createStapel('12518', 20, 'bvv'), { stimmen: [{ id: 'stimme', status: 'gueltig', treffer: ['L1'] }] });
  assert.equal(getStapelKonflikt(stapel, '12518', 'bvv'), undefined);
  assert.match(getStapelKonflikt(stapel, '12518', 'btw'), /\(1 Zettel\) gehört zu einer anderen Wahl/);
  assert.match(getStapelKonflikt(stapel, '12519', 'bvv'), /gehört zu Wahllokal 12518/);
  assert.equal(isStapelIntakt(stapel), true);
  for (const kaputt of [undefined, { ...stapel, wahlHash: undefined }, { ...stapel, zettel: 'x' }, { ...stapel, soll: 0 }]) {
    assert.equal(isStapelIntakt(kaputt), false);
    assert.match(getStapelKonflikt(kaputt, '12518', 'bvv'), /beschädigt/);
  }
});
test('Aussondern zählt den ganzen Zettel mit Beleg und hält alle Stimmen offen', () => {
  const stapel = createStapel('518', 1, 'wahl');
  const bild = new Blob(['Beleg']);
  const result = { stimmen: [
    { id: 'erststimme', status: 'gueltig', treffer: ['E1'] },
    { id: 'zweitstimme', status: 'mehrfach', treffer: ['Z1', 'Z2'] },
  ] };
  const { zettel } = addZettel(stapel, result, bild, { aussondern: true });
  assert.equal(zettel.length, stapel.soll);
  assert.equal(zettel[0].bild, bild);
  assert.deepEqual(zettel[0].stimmen, result.stimmen.map(({ id }) => ({ id, status: 'zweifelsfall', wahlvorschlaege: [] })));
});
