/**
 * Die Ansichten des ControlCenters. Jede wird beim Aufruf einmal aufgebaut (Werkzeuge, Tabellen)
 * und bekommt mit update(data) jede neue Antwort von GET /api/ergebnisse; destroy() raeumt auf.
 */
import { api, loadBild } from '../api/serverApi.js';
import { getWahllokalStatus } from '../api/wahllokalAnzeige.js';
import {
  STATUS, filterWahlkreis, formatProzent, formatSeit, formatZahl, formatZeitpunkt, getEingaenge, getHandlungsbedarf, getKennzahlen,
  getLetzterEingang, getStatusArt, getWahlkreise, getWahlName, getWahlTitel, getWertungText, getZugangText, parseWahllokalCsv,
  toErgebnisCsv,
} from './auswertung.js';
import { anteilListe, download, fortschritt, h, metrik, panel, statusBadge, stimmZaehler, zellenKnopf } from './bausteine.js';
import { createTabelle, isGefiltert } from './tabellen.js';

const wahllokalHref = nummer => `#dashboard/${encodeURIComponent(nummer)}`;
const zuWahllokal = nummer => { globalThis.location.hash = wahllokalHref(nummer); };
const wahllokalLink = lokal => h('a', { href: wahllokalHref(lokal.nummer), title: `${lokal.nummer} · ${lokal.name}` }, `${lokal.nummer} · ${lokal.name}`);
const nummerVergleich = (a, b) => String(a).localeCompare(String(b), 'de-DE', { numeric: true });
const nummerSpalte = { field: 'nummer', headerName: 'Nr.', width: 100, comparator: nummerVergleich, pinned: 'left' };
const zahlSpalte = (field, headerName) => ({ field, headerName, filter: 'agNumberColumnFilter', width: 120, valueFormatter: ({ value }) => formatZahl(value ?? 0) });
const kurzeKennung = ({ value }) => value.slice(0, 8);
/**
 * Suchfeld ueber alle Spalten und "Filter löschen" fuer Suche und alle Spaltenfilter (wie in der
 * Mitgliederverwaltung); der Knopf erscheint nur, wenn etwas gefiltert ist. `istAktiv`/`zuruecksetzen`
 * nehmen eigene Filter der Ansicht dazu (Status-Chips).
 */
const suchfeld = (tabelle, text, { istAktiv = () => false, zuruecksetzen = () => {} } = {}) => {
  const sync = () => { loeschen.hidden = !isGefiltert(tabelle) && !istAktiv(); };
  const eingabe = h('input', {
    class: 'suche', type: 'search', placeholder: text, 'aria-label': text,
    oninput: () => { tabelle.setGridOption('quickFilterText', eingabe.value); sync(); },
  });
  const loeschen = h('button', {
    class: 'knopf knopf--klein knopf--filter', type: 'button', hidden: true, title: 'Suche und alle Filter löschen',
    onclick: () => {
      eingabe.value = '';
      zuruecksetzen();
      tabelle.updateGridOptions({ quickFilterText: '' });
      tabelle.setFilterModel(null);
      tabelle.onFilterChanged();
    },
  }, '× Filter löschen');
  tabelle.addEventListener('filterChanged', sync);
  return [eingabe, loeschen];
};

/** Je Stimme eine Spalte mit der lesbaren Wertung; Prueffaelle farbig hervorgehoben. */
const wertungSpalten = stimmen => stimmen.map(definition => {
  const stimme = data => data.stimmen.find(row => row.id === definition.id);
  return {
    colId: definition.id, headerName: definition.name, minWidth: 200, flex: 1,
    valueGetter: ({ data }) => (stimme(data) ? getWertungText(stimme(data), definition) : '–'),
    cellClass: ({ data }) => (data && stimme(data)?.status !== 'gueltig' ? 'zelle--pruefen' : ''),
  };
});

/* --- Dashboard ---------------------------------------------------------- */

const statusVerteilung = (kennzahlen, state) => h('div', { class: 'verteilung' },
  h('h3', {}, `${formatZahl(kennzahlen.wahllokale)} Wahllokale nach Status`),
  h('div',{ class: 'verteilung__balken', role: 'img', 'aria-label': 'Wahllokale nach Status' },
    STATUS.map(({ art, text }) => kennzahlen.proStatus[art] > 0 && h('span', {
      class: `verteilung__teil status--${art}`, title: `${text}: ${kennzahlen.proStatus[art]}`,
      style: `flex-grow: ${kennzahlen.proStatus[art]}`,
    }))),
  h('ul', { class: 'legende' }, STATUS.map(({ art, text }) => h('li', {},
    h('a', { href: '#wahllokale', onclick: () => { state.statusFilter = art; } },
      h('span', { class: `punkt status--${art}` }), text, h('strong', {}, kennzahlen.proStatus[art]))))));

const kachel = gewaehlt => ({ lokal, bezirk }) => h('a', {
  class: `kachel status--${getStatusArt(lokal)}`, href: wahllokalHref(lokal.nummer),
  'aria-current': lokal.nummer === gewaehlt ? 'true' : undefined,
  title: `${lokal.nummer} · ${lokal.name}\n${getWahllokalStatus(lokal)} · ${lokal.zettel} / ${lokal.erwartet ?? 'noch nicht gemeldet'}`,
}, h('span', { class: 'kachel__fuellung', style: `height: ${Math.min(1, lokal.erwartet ? lokal.zettel / lokal.erwartet : 0) * 100}%` }),
h('span', { class: 'kachel__nummer' }, bezirk));

const wahlkreisName = ({ wahlkreis }) => wahlkreis?.name ?? 'Sonstige';
const wahlkreisTitel = ({ wahlkreis }) => wahlkreis && `${wahlkreis.nummer} – ${wahlkreis.name}`;

/**
 * Jedes Wahllokal des Wahlkreises als Kachel, gefuellt nach Fortschritt, geteilt in Urnen- und Briefwahlbezirke.
 * Den Stand nur mit `mitStand` (Gesamt) - im Wahlkreis steht er schon in den Kennzahlen daneben.
 */
const kachelKarte = (gruppe, gewaehlt, mitStand = false) => h('section', { class: 'wahlkreis' },
  gruppe.wahlkreis && h('h3', {}, wahlkreisName(gruppe),
    h('small', { title: gruppe.wahlkreis.beschreibung }, gruppe.wahlkreis.beschreibung),
    mitStand && h('span', {}, gruppeStand(gruppe))),
  [['Urne', gruppe.urne], ['Brief', gruppe.brief]].map(([art, lokale]) => lokale.length > 0 && h('div', { class: 'wahlkreis__zeile' },
    gruppe.wahlkreis && h('span', { class: 'wahlkreis__art' }, art),
    h('div', { class: 'kacheln' }, lokale.map(kachel(gewaehlt))))));
const enthaelt = (gruppe, nummer) => [...gruppe.urne, ...gruppe.brief].some(row => row.lokal.nummer === nummer);

/**
 * Stand eines Wahlkreises: solange Meldungen fehlen, wie viele Wahllokale gemeldet haben - "140 / 898 Zettel"
 * waere dann kein Fortschritt, weil die erwartete Summe noch nicht feststeht.
 */
const gruppeStand = gruppe => (gruppe.ungemeldet
  ? `${gruppe.wahllokale - gruppe.ungemeldet} / ${gruppe.wahllokale} gemeldet · ${formatZahl(gruppe.zettel)} Zettel`
  : `${formatZahl(gruppe.zettel)} / ${formatZahl(gruppe.erwartet)} Zettel`);

/** Links im Gesamt-Dashboard: je Wahlkreis eine Zeile, den Fortschritt erst mit allen Meldungen; ein Klick oeffnet ihn. */
const wahlkreisListe = (gruppen, select) => h('ul', { class: 'liste wahlkreis-liste' }, gruppen.map(gruppe => h('li', {},
  h('button', { type: 'button', onclick: () => select(gruppe.id) },
    h('span', { class: 'wahlkreis-liste__kopf' }, h('strong', {}, wahlkreisName(gruppe)), h('span', {}, gruppeStand(gruppe))),
    !gruppe.ungemeldet && fortschritt(gruppe.zettel, gruppe.erwartet)))));

const GESAMT = 'gesamt';

const WAHLKREIS_KEY = 'wahlassistent-controlcenter-wahlkreis';
const loadWahlkreis = () => {
  try { return globalThis.localStorage.getItem(WAHLKREIS_KEY) ?? undefined; } catch { return undefined; }
};

/** Rechts im Dashboard ohne gewaehltes Wahllokal: der Wahlkreis bzw. alle Wahlkreise im Ueberblick. */
const wahlkreisUebersicht = (data, state, titel) => {
  const kennzahlen = getKennzahlen(data);
  const bedarf = getHandlungsbedarf(data.wahllokale);
  const eingaenge = getEingaenge(data.wahllokale, 6);
  return [
    h('div', { class: 'metriken' },
      metrik('Wahllokale mit Eingang', `${kennzahlen.mitEingang} / ${kennzahlen.wahllokale}`,
        `${kennzahlen.proStatus.fertig + kennzahlen.proStatus.pruefen} vollständig erfasst`),
      metrik('Stimmzettel erfasst', formatZahl(kennzahlen.zettel),
        `${formatZahl(kennzahlen.erwartet)} gemeldet · ${kennzahlen.ungemeldet} Wahllokale ohne Meldung`),
      metrik('Prüffälle', formatZahl(kennzahlen.prueffaelle),
        kennzahlen.zettel ? `${formatProzent(kennzahlen.prueffaelle / kennzahlen.zettel)} der Zettel` : 'noch keine Zettel', kennzahlen.prueffaelle ? 'pruefen' : ''),
      metrik('Stapel', formatZahl(kennzahlen.stapel), `letzter ${formatSeit(kennzahlen.letzterEingang)}`),
      metrik('Handlungsbedarf', bedarf.length, bedarf.length ? 'Wahllokale prüfen' : 'keine Auffälligkeiten', bedarf.length ? 'fehler' : 'fertig')),
    h('div', { class: 'raster' },
      panel(titel,
        h('div', { class: 'gross-fortschritt' }, fortschritt(kennzahlen.zettel, kennzahlen.erwartet),
          h('span', {}, kennzahlen.erwartet
            ? `${formatZahl(kennzahlen.zettel)} von ${formatZahl(kennzahlen.erwartet)} gemeldeten Stimmzetteln erfasst (${formatProzent(kennzahlen.anteil)})`
            : 'Noch keine Stimmzettelzahl gemeldet')),
        statusVerteilung(kennzahlen, state)),
      panel('Handlungsbedarf', bedarf.length
        ? h('ul', { class: 'liste liste--scroll' }, bedarf.map(({ lokal, art, grund }) => h('li', {}, h('span', { class: `punkt status--${art}` }), wahllokalLink(lokal), h('span', { class: 'liste__rechts' }, grund))))
        : h('p', { class: 'leer' }, 'Keine Wahllokale über Soll, keine stockende Erfassung.')),
      ...data.gesamt.stimmen.map(stimme => panel(`${stimme.name} – vorläufig`, stimmZaehler(stimme), anteilListe(stimme, 'scroll'))),
      panel('Letzte Eingänge', eingaenge.length
        ? h('ul', { class: 'liste' }, eingaenge.map(stapel => h('li', {},
          wahllokalLink({ nummer: stapel.wahllokal, name: stapel.wahllokalName }),
          h('span', { class: 'liste__rechts' }, `${stapel.zettel} Zettel · ${formatSeit(stapel.eingang)}`))))
        : h('p', { class: 'leer' }, 'Noch keine Stapel eingegangen.'))),
  ];
};

/**
 * Das Dashboard zeigt alle Wahlkreise zusammen (Gesamt, links die Liste der Wahlkreise) oder genau einen;
 * umgeschaltet wird ueber Badges oben in den Werkzeugen. Beim Wahlkreis steht links die Kachelkarte, rechts
 * der Wahlkreis im Ueberblick; nach Klick auf eine Kachel (#dashboard/12519) kommt das Wahllokal im Detail
 * darunter dazu. Esc schliesst es wieder.
 */
const dashboard = (kontext, route) => {
  const { inhalt, werkzeuge, state, setWahl, setTitel } = kontext;
  const auswahl = h('div', { class: 'chips wahlkreis-auswahl', role: 'radiogroup', 'aria-labelledby': 'wahlkreiseTitel' });
  const auswahlBlock = h('div', {}, h('span', { class: 'werkzeuge__titel', id: 'wahlkreiseTitel' }, 'Wahlkreise'), auswahl);
  const karte = h('div', { class: 'dashboard__karte' });
  const uebersicht = h('div');
  const detailBereich = h('div', { class: 'wahllokal-detail' });
  const rechts = h('div', { class: 'dashboard__inhalt' }, uebersicht, detailBereich);
  // Nur in Gesamt: die Kachelkarten aller Wahlkreise nebeneinander ueber die volle Breite - die Lagekarte
  // fuer grosse Bildschirme. Ein Klick auf eine Kachel oeffnet deren Wahlkreis mit dem Wahllokal.
  const alleKarten = h('div', { class: 'dashboard__alle-karten' });
  werkzeuge.append(auswahlBlock);
  inhalt.append(h('div', { class: 'dashboard' }, karte, rechts, alleKarten));
  state.wahlkreis ??= loadWahlkreis();
  let { nummer } = route;
  let detail;
  let letzte;
  const select = wahlkreis => {
    state.wahlkreis = wahlkreis;
    try { globalThis.localStorage.setItem(WAHLKREIS_KEY, wahlkreis); } catch { /* nur Komfort */ }
    if (nummer) globalThis.location.hash = '#dashboard';
    else update(letzte);
  };
  const onKeydown = event => {
    if (event.key === 'Escape' && nummer && !document.querySelector('dialog[open]')) globalThis.location.hash = '#dashboard';
  };
  globalThis.addEventListener('keydown', onKeydown);
  const update = alle => {
    letzte = alle;
    const gruppen = getWahlkreise(alle.wahllokale, state.gebiet);
    const lokal = nummer && alle.wahllokale.find(row => row.nummer === nummer);
    // Ohne gewaehlten Wahlkreis (oder Gesamt) gilt Gesamt; bei nur einem Wahlkreis gibt es kein Gesamt.
    const gruppe = (lokal && gruppen.find(row => enthaelt(row, nummer))) ?? gruppen.find(row => row.id === state.wahlkreis)
      ?? (gruppen.length > 1 ? undefined : gruppen[0]);
    state.wahlkreis = gruppe?.id ?? GESAMT;
    auswahlBlock.hidden = gruppen.length < 2;
    const chip = (text, id, aktiv) => h('button', { class: 'chip', type: 'button', role: 'radio', 'aria-checked': String(aktiv), onclick: () => select(id) }, text);
    auswahl.replaceChildren(chip('Gesamt', GESAMT, !gruppe), ...gruppen.map(row => chip(wahlkreisName(row), row.id, row === gruppe)));
    setWahl(getWahlTitel(alle.wahl, gruppe && wahlkreisTitel(gruppe)));
    const data = gruppe ? filterWahlkreis(alle, gruppe) : alle;
    karte.replaceChildren(!data.wahllokale.length
      ? panel('Wahllokale', h('p', { class: 'leer' }, 'Noch keine Wahllokale registriert – unter Verwaltung anlegen oder importieren.'))
      : gruppe ? panel(`Wahllokale auf einen Blick (${data.wahllokale.length})`, kachelKarte(gruppe, nummer))
        : panel(`${gruppen.length} Wahlkreise`, wahlkreisListe(gruppen, select)));
    uebersicht.replaceChildren(...wahlkreisUebersicht(data, state, gruppe ? 'Erfassung im Wahlkreis' : 'Erfassung gesamt'));
    alleKarten.replaceChildren(...(gruppe ? [] : gruppen.map(row => panel(null, kachelKarte(row, undefined, true)))));
    if (!nummer) return;
    const neu = !detail;
    detail ??= wahllokalDetail(kontext, nummer);
    detail.update(lokal);
    if (neu) {
      detailBereich.replaceChildren(detail.element);
      detailBereich.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };
  return {
    titel: 'Dashboard',
    update,
    /** Andere Kachel oder zurueck zum Wahlkreis: ohne Neuaufbau der Seite, Kachelkarte und Ueberblick bleiben stehen. */
    show: next => {
      if (next.nummer === nummer) return;
      detail?.destroy();
      detail = undefined;
      detailBereich.replaceChildren();
      nummer = next.nummer;
      setTitel('Dashboard');
      if (letzte) update(letzte);
    },
    destroy: () => {
      detail?.destroy();
      globalThis.removeEventListener('keydown', onKeydown);
      setWahl(getWahlName(state.data?.wahl ?? ''));
    },
  };
};

/* --- Wahllokale --------------------------------------------------------- */

const wahllokale = ({ inhalt, werkzeuge, state }) => {
  const element = h('div', { class: 'tabelle' });
  const tabelle = createTabelle(element, {
    name: 'wahllokale',
    getRowId: ({ data }) => data.nummer,
    rowClass: 'klickbar',
    onRowClicked: ({ data }) => zuWahllokal(data.nummer),
    isExternalFilterPresent: () => !!state.statusFilter,
    doesExternalFilterPass: node => getStatusArt(node.data) === state.statusFilter,
    columnDefs: [
      nummerSpalte,
      { field: 'name', headerName: 'Wahllokal', flex: 2, minWidth: 200, tooltipField: 'name' },
      { colId: 'status', headerName: 'Status', minWidth: 290, valueGetter: ({ data }) => getWahllokalStatus(data), cellRenderer: ({ data }) => statusBadge(data) },
      {
        colId: 'fortschritt', headerName: 'Fortschritt', flex: 1, minWidth: 220, filter: false,
        valueGetter: ({ data }) => data.erwartet ? data.zettel / data.erwartet : 0,
        // Ohne Meldung '–': dass sie fehlt, sagt schon der Status.
        cellRenderer: ({ data }) => h('span', { class: 'zelle-fortschritt' }, fortschritt(data.zettel, data.erwartet), `${formatZahl(data.zettel)} / ${data.erwartet === null ? '–' : formatZahl(data.erwartet)}`),
      },
      { ...zahlSpalte('stapel', 'Stapel'), field: undefined, colId: 'stapel', valueGetter: ({ data }) => data.stapel.length },
      zahlSpalte('prueffaelle', 'Prüffälle'),
      { colId: 'eingang', headerName: 'Letzter Stapel', minWidth: 160, filter: false, valueGetter: ({ data }) => getLetzterEingang(data) ?? '', valueFormatter: ({ value }) => formatSeit(value || undefined) },
    ],
  });
  const chips = [{ art: '', text: 'Alle' }, ...STATUS].map(({ art, text }) => h('button', {
    class: `chip${art ? ` status--${art}` : ''}`, type: 'button', 'data-art': art,
    onclick: () => { state.statusFilter = art; markChips(); tabelle.onFilterChanged(); },
  }, h('span', { class: 'punkt' }), text, h('span', { class: 'chip__zahl' })));
  const markChips = () => chips.forEach(chip => chip.setAttribute('aria-pressed', String(chip.dataset.art === state.statusFilter)));
  markChips();
  werkzeuge.append(...suchfeld(tabelle, 'Nummer oder Name suchen', { istAktiv: () => !!state.statusFilter, zuruecksetzen: () => { state.statusFilter = ''; markChips(); } }),
    h('div', { class: 'chips' }, chips));
  inhalt.append(element);
  return {
    titel: 'Wahllokale',
    update: data => {
      const { proStatus, wahllokale: anzahl } = getKennzahlen(data);
      chips.forEach(chip => { chip.lastChild.textContent = chip.dataset.art ? proStatus[chip.dataset.art] : anzahl; });
      tabelle.setGridOption('rowData', data.wahllokale);
      tabelle.refreshCells({ columns: ['eingang'], force: true });
    },
    destroy: () => tabelle.destroy(),
  };
};

/* --- Wahllokal-Detail (rechts im Dashboard) ----------------------------- */

const wahllokalDetail = ({ state, showFehler, setTitel, zeigeBeleg }, nummer) => {
  const kopf = h('div');
  const ergebnis = h('div', { class: 'raster' });
  // Feste Hoehe (styles.css), viele Stapel scrollen - so bleibt das Wahllokal auf einem Bildschirm.
  const stapelElement = h('div', { class: 'stapel-tabelle' });
  const stapelDetail = h('div');
  let gewaehlt;
  let bildUrls = [];
  const freeBilder = () => { bildUrls.forEach(url => URL.revokeObjectURL(url)); bildUrls = []; };
  /** Ein Vorschaubild je Beleg mit Nr. und Wertung; Klick oeffnet den Beleg gross. */
  const belegKachel = (beleg, nr, stimmen) => {
    const bild = h('img', { alt: `Beleg ${nr}`, loading: 'lazy' });
    loadBild(beleg.id).then(blob => {
      if (!stapelDetail.contains(bild)) return; // inzwischen ein anderer Stapel gewaehlt
      const url = URL.createObjectURL(blob);
      bildUrls.push(url);
      bild.src = url;
    }).catch(() => bild.replaceWith(h('span', { class: 'beleg-kachel__fehlt' }, 'Bild fehlt')));
    const pruefen = beleg.stimmen.some(stimme => stimme.status !== 'gueltig');
    return h('button', { class: `beleg-kachel${pruefen ? ' beleg-kachel--pruefen' : ''}`, type: 'button', onclick: () => zeigeBeleg(beleg) },
      bild,
      h('span', { class: 'beleg-kachel__text' }, h('strong', {}, `${nr}`), ' ',
        stimmen.map(definition => {
          const stimme = beleg.stimmen.find(row => row.id === definition.id);
          return stimme ? getWertungText(stimme, definition) : '–';
        }).join(' · ')));
  };
  const zeigeStapel = async id => {
    gewaehlt = id;
    try {
      if (!state.stapelCache.has(id)) state.stapelCache.set(id, await api(`stapel/${encodeURIComponent(id)}`));
    } catch (error) { return showFehler(error); }
    // Stapel aendern sich nach dem Eingang nicht mehr: einmal geladen, bleibt der Cache gueltig.
    if (gewaehlt !== id) return;
    const stapel = state.stapelCache.get(id);
    freeBilder();
    stapelDetail.replaceChildren(panel(`Stapel ${id.slice(0, 8)} · ${formatZeitpunkt(stapel.eingang)}`,
      h('p', { class: 'zaehler' }, `${stapel.zettel} von ${stapel.soll} Zetteln · ${stapel.prueffaelle} Prüffälle · Konto ${stapel.erfasstVon ?? '–'}`),
      h('div', { class: 'beleg-matrix' }, stapel.belege.map((beleg, index) => belegKachel(beleg, index + 1, state.data.gesamt.stimmen)))));
    stapelDetail.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const stapelTabelle = createTabelle(stapelElement, {
    name: 'stapel',
    rowClass: 'klickbar', getRowId: ({ data }) => data.id, defaultColDef: { floatingFilter: false },
    onRowClicked: ({ data }) => zeigeStapel(data.id),
    columnDefs: [
      // Schmal genug fuer die halbe Breite neben den Stimmen.
      { field: 'eingang', headerName: 'Eingang', width: 155, sort: 'desc', valueFormatter: ({ value }) => formatZeitpunkt(value) },
      { field: 'id', headerName: 'Stapel', width: 110, valueFormatter: kurzeKennung },
      { field: 'zettel', headerName: 'Zettel / Soll', width: 135, valueFormatter: ({ data }) => `${data.zettel} / ${data.soll}` },
      { ...zahlSpalte('prueffaelle', 'Prüffälle'), width: 105 },
      { field: 'erfasstVon', headerName: 'Konto', flex: 1, minWidth: 100, valueFormatter: ({ value }) => value ?? '–' },
    ],
  });
  const stapelPanel = panel('Eingegangene Stapel', h('p', { class: 'hinweis' }, 'Stapel anklicken, um seine Belege zu sehen.'), stapelElement);
  return {
    // Stimmen und Stapel nebeneinander (raster), darunter der gewaehlte Stapel.
    element: h('div', {}, kopf, ergebnis, stapelDetail),
    update: lokal => {
      stapelPanel.hidden = !lokal;
      if (!lokal) return kopf.replaceChildren(panel(null, h('p', {}, `Wahllokal ${nummer} ist nicht registriert.`), h('a', { href: '#dashboard' }, 'Zum Wahlkreis')));
      setTitel(`Wahllokal ${lokal.nummer}`);
      // Kennzahlen in einer Zeile statt Kacheln: Wahlkreis und Wahllokal sollen auf einen Bildschirm passen.
      const ueber = lokal.erwartet !== null && lokal.zettel > lokal.erwartet;
      const zahl = (label, wert, unter, art) => h('span', { class: `detail-zahl${art ? ` detail-zahl--${art}` : ''}` }, `${label} `, h('strong', {}, wert), unter && ` ${unter}`);
      kopf.replaceChildren(
        h('div', { class: 'detail-kopf' }, h('h2', {}, `${lokal.nummer} · ${lokal.name}`), statusBadge(lokal),
          h('p', { class: 'detail-zahlen' },
            zahl('Erfasst', `${formatZahl(lokal.zettel)} / ${lokal.erwartet === null ? 'nicht gemeldet' : formatZahl(lokal.erwartet)}`, lokal.erwartet === null ? undefined : `(${formatProzent(lokal.zettel / lokal.erwartet)})`),
            zahl('Stapel', lokal.stapel.length, `· letzter ${formatSeit(getLetzterEingang(lokal))}`),
            zahl('Prüffälle', formatZahl(lokal.prueffaelle), undefined, lokal.prueffaelle ? 'pruefen' : ''),
            ueber ? zahl('Über Soll', formatZahl(lokal.zettel - lokal.erwartet), undefined, 'fehler')
              : zahl('Fehlend', lokal.erwartet === null ? '–' : formatZahl(lokal.erwartet - lokal.zettel))),
          h('a', { class: 'schliessen', href: '#dashboard', title: 'Zurück zum Wahlkreis (Esc)', 'aria-label': 'Zurück zum Wahlkreis' }, '×')),
        h('div', { class: 'detail-fortschritt' }, fortschritt(lokal.zettel, lokal.erwartet)));
      ergebnis.replaceChildren(...lokal.stimmen.map(stimme => panel(`${stimme.name} – vorläufig`, stimmZaehler(stimme), anteilListe(stimme))), stapelPanel);
      stapelTabelle.setGridOption('rowData', lokal.stapel);
    },
    destroy: () => { stapelTabelle.destroy(); freeBilder(); },
  };
};

/* --- Ergebnisse --------------------------------------------------------- */

const ergebnisse = ({ inhalt, werkzeuge, state }) => {
  const balken = h('div', { class: 'raster ergebnis-stimmen' });
  const auswahl = h('div', { class: 'segmente', role: 'group', 'aria-label': 'Stimme' });
  const element = h('div', { class: 'tabelle' });
  let spaltenFuer;
  const tabelle = createTabelle(element, {
    name: 'ergebnisse',
    getRowId: ({ data }) => (data.gesamtZeile ? '__gesamt' : data.nummer),
    rowClass: 'klickbar',
    getRowClass: ({ data }) => (data?.gesamtZeile ? 'zeile--gesamt' : ''),
    onRowClicked: ({ data }) => { if (!data.gesamtZeile) zuWahllokal(data.nummer); },
  });
  const spalten = definition => {
    const stimme = data => data.stimmen.find(row => row.id === definition.id);
    const zaehler = (colId, headerName, get) => ({ ...zahlSpalte(undefined, headerName), colId, valueGetter: ({ data }) => get(stimme(data)) });
    return [
      nummerSpalte,
      { field: 'name', headerName: 'Wahllokal', width: 300, pinned: 'left', tooltipField: 'name' },
      zahlSpalte('zettel', 'Erfasst'),
      ...definition.wahlvorschlaege.map((vorschlag, index) => ({
        ...zaehler(vorschlag.id, vorschlag.beschriftung, row => row.wahlvorschlaege[index].anzahl),
        headerTooltip: vorschlag.beschriftung, wrapHeaderText: true, autoHeaderHeight: true, width: 130,
      })),
      zaehler('leer', 'Leer', row => row.leer),
      zaehler('mehrfach', 'Mehrfach', row => row.mehrfach),
      zaehler('unklar', 'Unklar', row => row.zweifelsfall),
    ];
  };
  const exportCsv = () => download(`ergebnisse-${new Date().toISOString().slice(0, 10)}.csv`, `﻿${toErgebnisCsv(state.data)}`, 'text/csv;charset=utf-8');
  werkzeuge.append(auswahl, ...suchfeld(tabelle, 'Wahllokal suchen'), h('button', { class: 'knopf knopf--klein', type: 'button', onclick: exportCsv }, 'CSV-Export'));
  // Auf breiten Bildschirmen nebeneinander (styles.css): die Seite scrollt nicht, nur die Tabelle.
  inhalt.append(h('div', { class: 'ergebnisse' }, balken,
    panel('Ergebnis je Wahllokal', h('p', { class: 'hinweis' }, 'Zeile anklicken für das Wahllokal; die letzte Zeile ist die Summe aller Wahllokale.'), element)));
  const view = {
    titel: 'Ergebnisse',
    update: data => {
      const definition = data.gesamt.stimmen.find(stimme => stimme.id === state.stimmeId) ?? data.gesamt.stimmen[0];
      if (!definition) return;
      state.stimmeId = definition.id;
      auswahl.replaceChildren(...data.gesamt.stimmen.map(stimme => h('button', {
        class: 'segment', type: 'button', 'aria-pressed': String(stimme.id === definition.id),
        onclick: () => { state.stimmeId = stimme.id; view.update(state.data); },
      }, stimme.name)));
      auswahl.hidden = data.gesamt.stimmen.length < 2;
      balken.replaceChildren(...data.gesamt.stimmen.map(stimme =>
        panel(`${stimme.name} – vorläufiges Ergebnis aller Wahllokale`, stimmZaehler(stimme), anteilListe(stimme))));
      if (spaltenFuer !== definition.id) {
        tabelle.setGridOption('columnDefs', spalten(definition));
        spaltenFuer = definition.id;
      }
      tabelle.setGridOption('rowData', data.wahllokale);
      tabelle.setGridOption('pinnedBottomRowData', [{ gesamtZeile: true, nummer: 'Σ', name: 'Alle Wahllokale', zettel: data.gesamt.zettel, stimmen: data.gesamt.stimmen }]);
    },
    destroy: () => tabelle.destroy(),
  };
  return view;
};

/* --- Prueffaelle -------------------------------------------------------- */

const prueffaelle = ({ inhalt, werkzeuge, showFehler, zeigeBeleg }) => {
  const element = h('div', { class: 'tabelle' });
  const info = h('p', { class: 'zaehler' }, 'Prüffälle werden geladen …');
  let aktiv = true;
  let namen = new Map();
  const tabelle = createTabelle(element, { name: 'prueffaelle', getRowId: ({ data }) => data.id, rowClass: 'klickbar', onRowClicked: ({ data }) => zeigeBeleg(data), loading: true });
  werkzeuge.append(...suchfeld(tabelle, 'Wahllokal, Wertung … suchen'));
  inhalt.append(panel(null,
    h('p', { class: 'hinweis' }, 'Zettel mit leerer, mehrfacher oder unklarer Stimme. Darüber entscheidet der Wahlvorstand am Papierzettel; eine Entscheidung lässt sich hier noch nicht erfassen.'),
    info, element));
  return {
    titel: 'Prüffälle',
    update: async data => {
      namen = new Map(data.wahllokale.map(lokal => [lokal.nummer, lokal.name]));
      if (!tabelle.getColumnDefs()?.length) tabelle.setGridOption('columnDefs', [
        { field: 'eingang', headerName: 'Eingang', minWidth: 170, sort: 'desc', valueFormatter: ({ value }) => formatZeitpunkt(value) },
        { field: 'wahllokal', headerName: 'Nr.', width: 100, comparator: nummerVergleich },
        { colId: 'name', headerName: 'Wahllokal', minWidth: 180, valueGetter: ({ data }) => namen.get(data.wahllokal) ?? '' },
        { field: 'stapel', headerName: 'Stapel', width: 120, valueFormatter: kurzeKennung },
        ...wertungSpalten(data.gesamt.stimmen),
        { colId: 'beleg', headerName: '', width: 110, sortable: false, filter: false, cellRenderer: zellenKnopf('Beleg', zeigeBeleg) },
      ]);
      try {
        const { prueffaelle: rows } = await api('prueffaelle');
        if (!aktiv) return;
        tabelle.setGridOption('rowData', rows);
        tabelle.setGridOption('loading', false);
        info.textContent = `${formatZahl(rows.length)} Prüffälle in ${new Set(rows.map(row => row.wahllokal)).size} Wahllokalen`;
      } catch (error) { showFehler(error); }
    },
    destroy: () => { aktiv = false; tabelle.destroy(); },
  };
};

/* --- Eingaenge ---------------------------------------------------------- */

const eingaenge = ({ inhalt, werkzeuge }) => {
  const element = h('div', { class: 'tabelle' });
  const info = h('p', { class: 'zaehler' });
  const tabelle = createTabelle(element, {
    name: 'eingaenge',
    getRowId: ({ data }) => data.id, rowClass: 'klickbar', onRowClicked: ({ data }) => zuWahllokal(data.wahllokal),
    columnDefs: [
      { field: 'eingang', headerName: 'Eingang', minWidth: 180, sort: 'desc', valueFormatter: ({ value }) => formatZeitpunkt(value) },
      { colId: 'seit', headerName: 'Alter', minWidth: 140, filter: false, valueGetter: ({ data }) => data.eingang, valueFormatter: ({ value }) => formatSeit(value) },
      { field: 'wahllokal', headerName: 'Nr.', width: 100, comparator: nummerVergleich },
      { field: 'wahllokalName', headerName: 'Wahllokal', flex: 1, minWidth: 180 },
      { field: 'id', headerName: 'Stapel', width: 120, valueFormatter: kurzeKennung },
      { field: 'zettel', headerName: 'Zettel / Soll', width: 130, valueFormatter: ({ data }) => `${data.zettel} / ${data.soll}` },
      zahlSpalte('prueffaelle', 'Prüffälle'),
      { field: 'erfasstVon', headerName: 'Konto', minWidth: 140, valueFormatter: ({ value }) => value ?? '–' },
    ],
  });
  werkzeuge.append(...suchfeld(tabelle, 'Wahllokal, Konto … suchen'));
  inhalt.append(panel(null, info, element));
  return {
    titel: 'Eingänge',
    update: data => {
      const rows = getEingaenge(data.wahllokale);
      info.textContent = `${formatZahl(rows.length)} Stapel aus ${new Set(rows.map(row => row.wahllokal)).size} Wahllokalen, neueste zuerst.`;
      tabelle.setGridOption('rowData', rows);
      tabelle.refreshCells({ columns: ['seit'], force: true });
    },
    destroy: () => tabelle.destroy(),
  };
};

/* --- Verwaltung --------------------------------------------------------- */

const meldung = () => h('p', { class: 'status', role: 'status', hidden: true });
const zeige = (element, text, fehler = false) => {
  element.textContent = text;
  element.classList.toggle('fehler', fehler);
  element.hidden = false;
};

/**
 * Wahlvorsteher und ihre Links: die geheime Kennung im Link ist der Zugang zum Erfassungsplatz. Am Wahlabend
 * schickt "Links an alle senden" jedem Wahllokal mit E-Mail, das noch keinen Link hat, seinen Link.
 */
/** Editierbare Spalte, die wie ein Eingabefeld aussieht; leer steht dort, was einzutragen ist. */
const eingabeSpalte = (field, headerName, platzhalter) => ({
  field, headerName, flex: 1, minWidth: 180, editable: true, cellClass: 'zelle--eingabe',
  valueFormatter: ({ value }) => value || platzhalter,
  cellClassRules: { 'zelle--leer': ({ value }) => !value },
});

const wahlvorsteherPanel = (showFehler, waehle) => {
  const element = h('div', { class: 'zugang-tabelle' });
  const sendeMeldung = meldung();
  const alleKnopf = h('button', { class: 'knopf', type: 'button', disabled: true, onclick: () => senden({ alle: true }) }, 'Links an alle senden');
  let offen = [];
  let alle = [];
  const anzeigen = zugaenge => {
    alle = zugaenge;
    tabelle.updateGridOptions({ rowData: zugaenge, loading: false });
    offen = zugaenge.filter(zugang => zugang.email && !zugang.aktiv && !zugang.gesendet && !zugang.beendet);
    alleKnopf.textContent = `Links an alle senden (${offen.length} offen)`;
    alleKnopf.disabled = !offen.length;
  };
  const laden = () => api('zugaenge').then(({ zugaenge }) => anzeigen(zugaenge)).catch(showFehler);
  const senden = async auftrag => {
    const frage = auftrag.alle ? `${offen.length} Wahlvorstehern jetzt ihren Link senden? Ab dann können sie erfassen.`
      : `Wahllokal ${auftrag.nummern[0]} einen neuen Link senden? Ein bisheriger Link gilt dann nicht mehr, ein beendetes Wahllokal ist wieder offen.`;
    if (!globalThis.confirm(frage)) return;
    alleKnopf.disabled = true;
    zeige(sendeMeldung, 'Sende …');
    try {
      const { gesendet, fehler, zugaenge } = await api('zugaenge', auftrag);
      anzeigen(zugaenge);
      zeige(sendeMeldung, `${gesendet.length} Links gesendet.${fehler.length ? ` Fehler: ${fehler.map(row => `${row.nummer}: ${row.fehler}`).join(' · ')}` : ''}`, fehler.length > 0);
    } catch (error) {
      zeige(sendeMeldung, error.message, true);
      laden();
    }
  };
  const sperren = async ({ nummer }) => {
    if (!globalThis.confirm(`Link von Wahllokal ${nummer} sperren? Wer ihn geöffnet hat, kann nicht mehr erfassen.`)) return;
    try { anzeigen((await api(`zugaenge/${encodeURIComponent(nummer)}`, {}, 'DELETE')).zugaenge); } catch (error) { showFehler(error); }
  };
  const tabelle = createTabelle(element, {
    name: 'zugaenge',
    getRowId: ({ data }) => data.nummer, loading: true, rowClass: 'klickbar',
    // Klick auf Nummer, Name oder Link uebernimmt das Wahllokal ins Formular "bearbeiten".
    onCellClicked: ({ colDef, data }) => { if (!colDef.editable && !colDef.cellRenderer) waehle(data); },
    // Wahlvorsteher und E-Mail direkt in der Tabelle aendern (ein Klick); gespeichert wird jede Aenderung sofort.
    singleClickEdit: true, stopEditingWhenCellsLoseFocus: true,
    onCellValueChanged: async ({ data }) => {
      try { anzeigen((await api('zugaenge', { wahlvorsteher: [{ nummer: data.nummer, vorsteher: data.vorsteher ?? '', email: data.email ?? '' }] }, 'PUT')).zugaenge); }
      catch (error) { showFehler(error); laden(); }
    },
    columnDefs: [
      { ...nummerSpalte, pinned: undefined },
      { field: 'name', headerName: 'Wahllokal', flex: 1, minWidth: 180 },
      eingabeSpalte('vorsteher', 'Wahlvorsteher', 'Name eintragen …'),
      eingabeSpalte('email', 'E-Mail', 'E-Mail eintragen …'),
      { colId: 'link', headerName: 'Link', minWidth: 250, valueGetter: ({ data }) => getZugangText(data) },
      { colId: 'senden', headerName: '', width: 150, sortable: false, filter: false,
        cellRenderer: params => (params.data?.email ? zellenKnopf(params.data.gesendet ? 'Neu senden' : 'Senden', data => senden({ nummern: [data.nummer] }))(params) : null) },
      { colId: 'sperren', headerName: '', width: 120, sortable: false, filter: false,
        cellRenderer: params => (params.data?.aktiv ? zellenKnopf('Sperren', sperren)(params) : null) },
    ],
  });
  laden();

  return {
    element: h('section', { class: 'panel wahlvorsteher' },
      h('div', { class: 'panel__kopf' }, h('h2', {}, 'Wahlvorsteher und Links'), alleKnopf),
      h('p', { class: 'hinweis' }, 'Jedes Wahllokal bekommt per E-Mail einen eigenen Link; die geheime Kennung darin ist der Zugang zum Erfassungsplatz, eine Anmeldung entfällt. Ein Link gilt ab dem Versand, bis er gesperrt, neu gesendet oder die Auszählung beendet wird. Wahlvorsteher und E-Mail: in das Feld klicken, eintragen, Enter.'),
      sendeMeldung, element),
    get: nummer => alle.find(zugang => zugang.nummer === nummer),
    laden, anzeigen,
    destroy: () => tabelle.destroy(),
  };
};

const verwaltung = ({ inhalt, state, refresh, showFehler }) => {
  const vorsteher = wahlvorsteherPanel(showFehler, lokal => {
    feld('nummer').value = lokal.nummer;
    pruefeNummer();
    registrierMeldung.hidden = true;
    form.scrollIntoView({ behavior: 'smooth', block: 'center' });
    feld('name').focus({ preventScroll: true });
  });
  // Registrieren oder bearbeiten: bei einer bekannten Nummer zeigt das Formular das Wahllokal und speichert Aenderungen.
  const registrierMeldung = meldung();
  const knopf = h('button', { class: 'knopf', type: 'submit' }, 'Wahllokal registrieren');
  const feld = name => form.elements.namedItem(name);
  const pruefeNummer = () => {
    const lokal = vorsteher.get(feld('nummer').value.trim());
    if (lokal) ['name', 'vorsteher', 'email'].forEach(name => { feld(name).value = lokal[name] ?? ''; });
    knopf.textContent = lokal ? 'Änderungen speichern' : 'Wahllokal registrieren';
  };
  const form = h('form', {
    class: 'formular',
    onsubmit: async event => {
      event.preventDefault();
      const [nummer, name, vorsteherName, email] = ['nummer', 'name', 'vorsteher', 'email'].map(key => feld(key).value.trim());
      const bekannt = vorsteher.get(nummer);
      knopf.disabled = true;
      try {
        if (!bekannt) await api('wahllokale', { nummer, name });
        else if (bekannt.name !== name) await api(`wahllokale/${encodeURIComponent(nummer)}`, { name }, 'PUT');
        vorsteher.anzeigen((await api('zugaenge', { wahlvorsteher: [{ nummer, vorsteher: vorsteherName, email }] }, 'PUT')).zugaenge);
        zeige(registrierMeldung, `Wahllokal ${nummer} ${bekannt ? 'gespeichert' : 'registriert'}.`);
        form.reset();
        pruefeNummer();
        await refresh();
      } catch (error) { zeige(registrierMeldung, error.message, true); }
      finally { knopf.disabled = false; }
    },
  },
  h('label', {}, 'Wahllokalnummer', h('input', { name: 'nummer', maxLength: 160, required: true, oninput: () => pruefeNummer() })),
  h('label', {}, 'Name', h('input', { name: 'name', maxLength: 160, required: true })),
  h('label', {}, 'Wahlvorsteher', h('input', { name: 'vorsteher', maxLength: 160 })),
  h('label', {}, 'E-Mail', h('input', { name: 'email', type: 'email', maxLength: 254 })),
  knopf);

  // Import: erst pruefen und zeigen, was neu ist, dann einzeln registrieren; Wahlvorsteher und E-Mail
  // werden danach fuer alle Zeilen uebernommen, die sie nennen - auch fuer schon registrierte Wahllokale.
  let neu = [];
  let mitKontakt = [];
  const vorschau = h('div', { class: 'vorschau' });
  const importMeldung = meldung();
  const textfeld = h('textarea', { rows: 8, spellcheck: false, placeholder: 'Nummer;Name;Wahlvorsteher;E-Mail\n001;Rathaus;Erika Muster;erika@example.com\n002;Grundschule am Park', oninput: () => pruefen() });
  const datei = h('input', { type: 'file', accept: '.csv,.txt,text/csv', onchange: async () => { textfeld.value = (await datei.files[0]?.text()) ?? ''; pruefen(); } });
  const importKnopf = h('button', { class: 'knopf', type: 'button', disabled: true, onclick: () => importieren() }, 'Importieren');
  const pruefen = () => {
    const { wahllokale: gelesen, fehler } = parseWahllokalCsv(textfeld.value);
    const vorhanden = new Set(state.data?.wahllokale.map(lokal => lokal.nummer));
    neu = gelesen.filter(lokal => !vorhanden.has(lokal.nummer));
    mitKontakt = gelesen.filter(lokal => lokal.vorsteher || lokal.email);
    vorschau.replaceChildren(h('div', {},
      textfeld.value.trim() && h('p', {}, `${neu.length} neue Wahllokale, ${gelesen.length - neu.length} bereits registriert, ${mitKontakt.length} mit Wahlvorsteher oder E-Mail, ${fehler.length} fehlerhafte Zeilen.`),
      fehler.length > 0 && h('ul', { class: 'fehlerliste' }, fehler.map(text => h('li', {}, text)))));
    importKnopf.disabled = !neu.length && !mitKontakt.length;
  };
  const importieren = async () => {
    importKnopf.disabled = true;
    const probleme = [];
    for (const [index, lokal] of neu.entries()) {
      zeige(importMeldung, `Registriere ${index + 1} von ${neu.length} …`);
      try { await api('wahllokale', { nummer: lokal.nummer, name: lokal.name }); }
      catch (error) { probleme.push(`${lokal.nummer}: ${error.message}`); }
    }
    const kontakte = mitKontakt.map(({ nummer, vorsteher: name, email }) => ({ nummer, vorsteher: name, email }));
    if (kontakte.length) {
      try { vorsteher.anzeigen((await api('zugaenge', { wahlvorsteher: kontakte }, 'PUT')).zugaenge); }
      catch (error) { probleme.push(`Wahlvorsteher: ${error.message}`); }
    }
    zeige(importMeldung, `${neu.length} Wahllokale registriert, ${kontakte.length} Wahlvorsteher übernommen.${probleme.length ? ` Fehler: ${probleme.join(' · ')}` : ''}`, probleme.length > 0);
    await refresh();
    pruefen();
  };

  inhalt.append(vorsteher.element, h('div', { class: 'raster' },
    panel('Wahllokal registrieren oder bearbeiten',
      h('p', { class: 'hinweis' }, 'Wahllokal oben in der Liste anklicken oder seine Nummer eingeben, um Name, Wahlvorsteher und E-Mail zu ändern.'), form, registrierMeldung),
    panel('Wahllokale importieren',
      h('p', { class: 'hinweis' }, 'CSV mit den Spalten Nummer, Name, Wahlvorsteher und E-Mail (die letzten beiden freiwillig) – getrennt durch Semikolon, Komma oder Tab. Eine Kopfzeile wird erkannt. Bereits registrierte Wahllokale werden nicht neu angelegt, Wahlvorsteher und E-Mail aber übernommen.'),
      h('label', {}, 'Datei', datei), h('label', {}, 'oder Inhalt einfügen', textfeld), vorschau, importKnopf, importMeldung),
    panel('Konten',
      h('p', {}, 'Admin-Konten legt vorerst das Skript server/create-user.php an. Wahlvorstände brauchen kein Konto: sie erfassen mit dem Link ihres Wahllokals.'))));
  return { titel: 'Verwaltung', update: () => pruefen(), destroy: () => vorsteher.destroy() };
};

export const ansichten = { dashboard, wahllokale, ergebnisse, prueffaelle, eingaenge, verwaltung };
