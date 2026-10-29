/**
 * Belege gehen schon beim Bestaetigen im Hintergrund zum Server, waehrend der naechste Zettel hingelegt
 * wird - beim Senden bleibt dann kaum noch etwas uebrig. Der Server speichert einen Beleg je Pruefsumme
 * nur einmal; was im Hintergrund nicht klappte, laedt `sicherstellen` beim Senden nach.
 */
export const createVorabUpload = ({ put, hash }) => {
  const laufend = new Map();
  /** Startet den Upload und kehrt sofort zurueck; Fehler fallen erst beim Senden ins Gewicht. */
  const vorab = bild => {
    hash(bild).then(key => {
      if (!laufend.has(key)) laufend.set(key, put(key, bild).then(() => true, () => false));
    }).catch(() => {});
  };
  /** Wartet auf einen laufenden Upload und laedt nach, wenn er fehlte oder scheiterte. */
  const sicherstellen = async (key, bild) => {
    if (await laufend.get(key)) return;
    laufend.delete(key);
    await put(key, bild);
    laufend.set(key, Promise.resolve(true));
  };
  return { vorab, sicherstellen };
};
