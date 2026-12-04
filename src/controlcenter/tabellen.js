/** AG Grid fuer das ControlCenter: Module, Farben wie controlcenter.css und deutsche Texte (wie Mitgliederverwaltung). */
import { AllCommunityModule, ModuleRegistry, createGrid, themeQuartz } from 'ag-grid-community';
import { loadReihenfolge, orderSpalten, storeReihenfolge } from './spaltenReihenfolge.js';

ModuleRegistry.registerModules([AllCommunityModule]);

const theme = themeQuartz.withParams({
  accentColor: '#2f7a52',
  borderColor: '#dde5df',
  browserColorScheme: 'light',
  fontFamily: 'Inter, ui-sans-serif, system-ui, "Segoe UI", sans-serif',
  headerBackgroundColor: '#eef4ef',
  headerTextColor: '#1f4d35',
  oddRowBackgroundColor: '#f8faf8',
  rowHoverColor: '#eaf3ec',
  selectedRowBackgroundColor: '#dcebdf',
  wrapperBorderRadius: 14,
});

const localeText = {
  page: 'Seite', pageSizeSelectorLabel: 'Seitengröße:', ariaPageSizeSelectorLabel: 'Seitengröße', more: 'mehr',
  to: 'bis', of: 'von', firstPage: 'Erste Seite', previousPage: 'Vorherige Seite', nextPage: 'Nächste Seite',
  lastPage: 'Letzte Seite', pageLastRowUnknown: '?', next: 'Weiter', last: 'Letzte', first: 'Erste', previous: 'Zurück',
  loadingOoo: 'Lade …', noRowsToShow: 'Keine Einträge', selectAll: 'Alle auswählen', searchOoo: 'Suchen …',
  blanks: 'Leer', notBlank: 'Nicht leer', filterOoo: 'Filtern …', equals: 'Gleich', notEqual: 'Ungleich',
  contains: 'Enthält', notContains: 'Enthält nicht', startsWith: 'Beginnt mit', endsWith: 'Endet mit',
  lessThan: 'Kleiner als', lessThanOrEqual: 'Kleiner oder gleich', greaterThan: 'Größer als',
  greaterThanOrEqual: 'Größer oder gleich', inRange: 'Im Bereich', andCondition: 'UND', orCondition: 'ODER',
  applyFilter: 'Anwenden', resetFilter: 'Zurücksetzen', clearFilter: 'Leeren', cancelFilter: 'Abbrechen',
  ariaFilterInput: 'Filtereingabe', ariaFilterMenuOpen: 'Filtermenü öffnen', blank: 'Leer', notBlank: 'Nicht leer',
};

/**
 * Wie in Mitgliederverwaltung und Gratulationsdienst: hat eine Spalte einen Filter, steht in ihrer
 * Filterzeile ein ×, das genau diesen Filter loescht; "Zuruecksetzen" im Filtermenue schliesst es gleich.
 */
const wireFilterControls = (element, api) => {
  const syncClearButtons = () => {
    const filterModel = api.getFilterModel() ?? {};
    element.querySelectorAll('.ag-floating-filter[col-id]').forEach(floatingFilter => {
      const button = floatingFilter.querySelector(':scope > .ag-floating-filter-clear-button');
      if (!Object.hasOwn(filterModel, floatingFilter.getAttribute('col-id'))) return button?.remove();
      if (button) return;
      const clear = Object.assign(document.createElement('button'), { type: 'button', className: 'ag-floating-filter-clear-button', title: 'Filter löschen', textContent: '×' });
      clear.setAttribute('aria-label', 'Filter löschen');
      floatingFilter.insertBefore(clear, floatingFilter.querySelector(':scope > .ag-floating-filter-button'));
    });
  };
  element.addEventListener('click', async event => {
    const target = event.target instanceof Element ? event.target : null;
    const columnId = target?.closest('.ag-floating-filter-clear-button')?.closest('.ag-floating-filter')?.getAttribute('col-id');
    if (columnId) {
      await api.setColumnFilterModel(columnId, null);
      api.onFilterChanged();
    } else if (target?.closest('.ag-filter-apply-panel-button')?.textContent.trim() === localeText.resetFilter) {
      setTimeout(() => api.hidePopupMenu(), 0);
    }
  });
  api.addEventListener('filterChanged', syncClearButtons);
  api.addEventListener('virtualColumnsChanged', syncClearButtons);
  syncClearButtons();
};

/** Ist irgendein Filter aktiv - Suchfeld oder Spaltenfilter? */
export const isGefiltert = api => !!api.getGridOption('quickFilterText') || Object.keys(api.getFilterModel() ?? {}).length > 0;

/** Verschobene Spalten merken und - auch wenn die Spalten spaeter neu gesetzt werden - wieder so anordnen. */
const merkeReihenfolge = (api, name) => {
  const ids = () => api.getAllGridColumns().map(spalte => spalte.getColId());
  const anordnen = () => {
    const ziel = orderSpalten(ids(), loadReihenfolge(name));
    if (ziel.join() !== ids().join()) api.applyColumnState({ state: ziel.map(colId => ({ colId })), applyOrder: true });
  };
  api.addEventListener('gridColumnsChanged', anordnen);
  api.addEventListener('columnMoved', event => { if (event.finished && event.source !== 'api') storeReihenfolge(name, ids()); });
  anordnen();
};

/**
 * Gemeinsame Vorgaben; `getRowId` haelt Sortierung, Filter und Scrollstand bei jeder Aktualisierung.
 * Jede Spalte mit Filter hat eine Filterzeile unter dem Kopf; kleine Tabellen schalten sie mit
 * `defaultColDef: { floatingFilter: false }` ab. Mit `name` merkt sich die Tabelle die Spaltenreihenfolge.
 */
export const createTabelle = (element, { name, defaultColDef, ...options }) => {
  const api = createGrid(element, {
    theme, localeText,
    defaultColDef: { sortable: true, resizable: true, filter: true, floatingFilter: true, filterParams: { buttons: ['reset'] }, minWidth: 90, ...defaultColDef },
    animateRows: false,
    // Spalten lassen sich verschieben, aber nicht durch Herausziehen aus der Tabelle ausblenden.
    suppressDragLeaveHidesColumns: true,
    ...options,
  });
  wireFilterControls(element, api);
  if (name) merkeReihenfolge(api, name);
  return api;
};
