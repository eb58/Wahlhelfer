import test from 'node:test';
import assert from 'node:assert/strict';
import { loadReihenfolge, orderSpalten, storeReihenfolge } from '../src/controlcenter/spaltenReihenfolge.js';

const speicher = () => {
  const daten = new Map();
  return { getItem: key => daten.get(key) ?? null, setItem: (key, value) => daten.set(key, value), daten };
};

test('gemerkte Reihenfolge gilt, neue Spalten kommen dahinter, entfallene fallen weg', () => {
  assert.deepEqual(orderSpalten(['a', 'b', 'c'], ['c', 'a']), ['c', 'a', 'b']);
  assert.deepEqual(orderSpalten(['a', 'b'], ['x', 'b']), ['b', 'a']);
  assert.deepEqual(orderSpalten(['a', 'b'], []), ['a', 'b']);
});

test('Reihenfolge je Tabelle merken und laden', () => {
  const storage = speicher();
  assert.deepEqual(loadReihenfolge('wahllokale', storage), []);
  storeReihenfolge('wahllokale', ['status', 'nummer'], storage);
  assert.deepEqual(loadReihenfolge('wahllokale', storage), ['status', 'nummer']);
  assert.deepEqual(loadReihenfolge('eingaenge', storage), [], 'jede Tabelle fuer sich');
});

test('kaputter oder fehlender Speicher stoert nicht', () => {
  const storage = speicher();
  storage.setItem('wahlassistent-spalten-x', '{kaputt');
  assert.deepEqual(loadReihenfolge('x', storage), []);
  storage.setItem('wahlassistent-spalten-x', '[1,"a"]');
  assert.deepEqual(loadReihenfolge('x', storage), ['a']);
  assert.deepEqual(loadReihenfolge('x', undefined), []);
  assert.doesNotThrow(() => storeReihenfolge('x', ['a'], { setItem: () => { throw new Error('voll'); } }));
});
