/**
 * Wahllokal am Erfassungsplatz: gehoert zur geheimen Kennung im Link (#zugang=...) bzw. steht fuer
 * Admins im Link (?wahllokal=12518); ausgewaehlt wird nichts.
 */
export const getFortschritt = ({ zettel, erwartet, stapel, prueffaelle }) =>
  `${zettel}${erwartet === null ? ' Stimmzettel' : ` von ${erwartet} Stimmzetteln`} · ${stapel} Stapel · ${prueffaelle} Zettel mit Prüfbedarf`;

export const findWahllokal = (wahllokale, nummer) => {
  if (!nummer) throw new Error('Im Link fehlt das Wahllokal. Bitte den Link aus der E-Mail des Wahlamts öffnen.');
  const lokal = wahllokale.find(row => row.nummer === nummer);
  if (!lokal) throw new Error(`Wahllokal ${nummer} ist nicht registriert oder für dieses Konto nicht freigegeben.`);
  return lokal;
};

/** Rueckfrage vor dem Ende der Auszaehlung: nennt, ob die gemeldete Zahl erreicht ist. */
export const getBeendenFrage = ({ zettel, erwartet, prueffaelle }) => [
  zettel === erwartet ? `Alle ${erwartet} Stimmzettel sind erfasst.`
    : zettel < erwartet ? `Erst ${zettel} von ${erwartet} Stimmzetteln sind erfasst.`
      : `${zettel} Stimmzettel erfasst, gemeldet waren nur ${erwartet}.`,
  prueffaelle ? `${prueffaelle} Zettel mit Prüfbedarf.` : '',
  'Auszählung jetzt beenden? Danach gilt der Link nicht mehr, Änderungen gehen nur noch über das Wahlamt.',
].filter(Boolean).join(' ');
