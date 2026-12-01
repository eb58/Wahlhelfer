/**
 * Status eines Wahllokals - auf Erfassungsplatz und ControlCenter gleich benannt. Mit der gemeldeten
 * Stimmzettelzahl beginnt die Erfassung; wie weit sie ist, zeigen die Zaehler, nicht der Status.
 */
export const getWahllokalStatus = ({ zettel, erwartet, prueffaelle }) => {
  if (erwartet === null) return 'Stimmzettelzahl noch nicht gemeldet';
  if (zettel > erwartet) return 'Über Soll – prüfen';
  if (zettel < erwartet) return 'Erfassung läuft';
  return prueffaelle ? 'Erfasst – Prüffälle offen' : 'Erfasst';
};
