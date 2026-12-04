/** Reihenfolge der Tabellenspalten je Tabelle im Browser merken (localStorage), unabhaengig von AG Grid. */
const PREFIX = 'wahlassistent-spalten-';

/** Gemerkte Spalten zuerst in gemerkter Reihenfolge, neue Spalten dahinter wie bisher; entfallene fallen weg. */
export const orderSpalten = (aktuell, gemerkt) => {
  const vorhanden = new Set(aktuell);
  const vorne = gemerkt.filter(id => vorhanden.has(id));
  const gesetzt = new Set(vorne);
  return [...vorne, ...aktuell.filter(id => !gesetzt.has(id))];
};

export const loadReihenfolge = (name, storage = globalThis.localStorage) => {
  try {
    const wert = JSON.parse(storage?.getItem(PREFIX + name) ?? '[]');
    return Array.isArray(wert) ? wert.filter(id => typeof id === 'string') : [];
  } catch { return []; }
};

export const storeReihenfolge = (name, ids, storage = globalThis.localStorage) => {
  try { storage?.setItem(PREFIX + name, JSON.stringify(ids)); } catch { /* voller oder gesperrter Speicher: dann eben nicht merken */ }
};
