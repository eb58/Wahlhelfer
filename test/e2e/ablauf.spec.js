/**
 * Der ganze Weg einmal durch, mit der eingestellten BVV-Wahl: Admin legt auf der leeren Datenbank sein Konto und das
 * Wahllokal an und schickt dem Wahlvorsteher seinen Link. Der Wahlvorstand oeffnet ihn am Smartphone (ohne Anmeldung),
 * erfasst einen Stapel aus zwei eindeutigen Fotos, verwirft dabei ein quer gespeichertes und eines mit zwei Kreuzen und
 * sendet den Stapel; das ControlCenter zeigt ihn in allen Ansichten. Zum Schluss beendet der Wahlvorstand die
 * Auszaehlung, danach gilt der Link nicht mehr.
 * Keine Seite darf dabei Fehler in die Konsole schreiben.
 */
import { test, expect, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { KONTEN, PASSWORT, WAHLLOKAL, readMails } from './stack.js';

// Die synthetischen Fotos der BVV-Wahl (scripts/erzeugeSynthetischeFotos.js).
const foto = datei => fileURLToPath(new URL(`../../Wahlen/bvv-reinickendorf-2026/testdaten/synthetisch/${datei}`, import.meta.url));
const SPD = foto('gerade.jpg'); // L2
const GRUENE = foto('schraeg.jpg'); // L3
const MEHRFACH = foto('mehrfach.jpg'); // L1 + L3
const QUER = foto('quer.jpg'); // L5, quer gespeichert

const sammleKonsolenfehler = page => {
  const fehler = [];
  page.on('console', message => { if (message.type() === 'error') fehler.push(message.text()); });
  page.on('pageerror', error => fehler.push(error.message));
  // Die Konsole nennt bei Ladefehlern keine Adresse - die Antwort schon.
  page.on('response', response => { if (response.status() >= 400) fehler.push(`${response.status()} ${response.url()}`); });
  return fehler;
};

const zeilen = page => page.locator('.ag-center-cols-container .ag-row');

/** Wie ein Mensch erst aufnehmen, wenn der Knopf frei ist - solange der Stapel gespeichert wird, ist er gesperrt. */
const aufnehmen = async (page, datei) => {
  await expect(page.locator('#dateiKnopf')).toBeEnabled();
  await page.locator('#dateiEingabe').setInputFiles(datei);
};

test('Wahllokal anlegen, Stapel erfassen und im ControlCenter nachvollziehen', async ({ browser }) => {
  const admin = await (await browser.newContext()).newPage();
  const adminFehler = sammleKonsolenfehler(admin);
  const vorstand = await (await browser.newContext({ ...devices['Pixel 7'] })).newPage();
  const vorstandFehler = sammleKonsolenfehler(vorstand);

  await test.step('Admin legt das erste Konto an und registriert das Wahllokal', async () => {
    await admin.goto('controlcenter/');
    await admin.locator('#einrichtenForm [name=username]').fill(KONTEN.admin);
    await admin.locator('#einrichtenForm [name=password]').fill(PASSWORT);
    await admin.locator('#einrichtenForm [name=passwordWiederholung]').fill(PASSWORT);
    await admin.locator('#einrichtenForm button').click();
    await expect(admin.locator('body[data-angemeldet]')).toBeAttached();
    await admin.goto('controlcenter/#verwaltung');
    await admin.locator('form.formular [name=nummer]').fill(WAHLLOKAL);
    await admin.locator('form.formular [name=name]').fill('E2E-Wahllokal');
    await admin.locator('form.formular [name=vorsteher]').fill('Erika Muster');
    await admin.locator('form.formular [name=email]').fill('erika@example.com');
    await admin.getByRole('button', { name: 'Wahllokal registrieren' }).click();
    await expect(admin.getByText(`Wahllokal ${WAHLLOKAL} registriert.`)).toBeVisible();
    // Ein zweites in einem anderen Wahlkreis (Reinickendorf 6), damit das Dashboard ein Gesamt hat.
    await admin.locator('form.formular [name=nummer]').fill('12601');
    await admin.locator('form.formular [name=name]').fill('E2E-Zweitlokal');
    await admin.getByRole('button', { name: 'Wahllokal registrieren' }).click();
    await expect(admin.getByText('Wahllokal 12601 registriert.')).toBeVisible();
  });

  let link;
  await test.step('Admin schickt dem Wahlvorsteher seinen Link', async () => {
    const panel = admin.locator('.wahlvorsteher');
    await expect(panel.locator('.ag-row').filter({ hasText: 'E2E-Wahllokal' })).toContainText('Link noch nicht gesendet');
    admin.once('dialog', dialog => dialog.accept());
    await panel.getByRole('button', { name: 'Links an alle senden (1 offen)' }).click();
    await expect(panel).toContainText('1 Links gesendet.');
    await expect(panel.locator('.ag-row').filter({ hasText: 'E2E-Wahllokal' })).toContainText('Link gesendet');
    const mail = readMails();
    expect(mail).toContain('To: erika@example.com');
    link = mail.match(/http\S+#zugang=[a-f0-9]{64}/)[0];
  });

  await test.step('Wahlvorstand erfasst und sendet einen Stapel', async () => {
    // Der Link ist der Zugang: keine Anmeldung, das Wahllokal gehoert zur Kennung.
    await vorstand.goto(link);
    await expect(vorstand.locator('body[data-angemeldet]')).toBeAttached();
    await expect(vorstand.locator('#kopfTitel')).toHaveText(`Wahllokal ${WAHLLOKAL}`);
    await expect(vorstand.locator('#stapelStart')).toBeDisabled();
    await vorstand.locator('#stimmzettelzahl').fill('2');
    await vorstand.locator('#meldungSenden').click();
    await expect(vorstand.locator('#meldungBereich')).toBeHidden();
    await expect(vorstand.locator('#stapelStart')).toBeEnabled();
    await vorstand.locator('#stapelSoll').fill('2');
    await vorstand.locator('#stapelStart').click();

    // Quer gespeichert: der Erfassungsplatz richtet den Beleg auf; danach verworfen, der Stapel bleibt bei zwei.
    await aufnehmen(vorstand, QUER);
    await expect(vorstand.locator('#wertung')).toHaveAttribute('data-eindeutig', 'true');
    await expect(vorstand.locator('#wertung')).toContainText('AfD');
    await vorstand.locator('#zettelVerwerfen').click();
    await expect(vorstand.locator('#stapelFortschritt')).toHaveText('0 / 2');

    await aufnehmen(vorstand, SPD);
    await expect(vorstand.locator('#wertung')).toHaveAttribute('data-eindeutig', 'true');
    await expect(vorstand.locator('#wertung')).toContainText('SPD');
    await vorstand.locator('#zettelBestaetigen').click();
    await expect(vorstand.locator('#stapelFortschritt')).toHaveText('1 / 2');

    // Nicht eindeutig: kommt nicht auf den Stapel, der Zettel wird beiseitegelegt.
    await aufnehmen(vorstand, MEHRFACH);
    await expect(vorstand.locator('#wertung')).toHaveAttribute('data-eindeutig', 'false');
    await expect(vorstand.locator('#zettelBestaetigen')).toBeHidden();
    await vorstand.locator('#zettelVerwerfen').click();
    await expect(vorstand.locator('#stapelFortschritt')).toHaveText('1 / 2');

    await aufnehmen(vorstand, GRUENE);
    await expect(vorstand.locator('#wertung')).toHaveAttribute('data-eindeutig', 'true');
    await expect(vorstand.locator('#wertung')).toContainText('GRÜNE');
    await vorstand.locator('#zettelBestaetigen').click();
    await expect(vorstand.locator('#stapelFortschritt')).toHaveText('2 / 2');

    await vorstand.locator('#eingangLeer').check();
    await vorstand.locator('#stapelSenden').click();
    await expect(vorstand.locator('#stapelStatus')).toContainText('vom Server gespeichert');
    await expect(vorstand.locator('#monitor')).toContainText('2 von 2 Stimmzetteln');

    // Die gemeldete Zahl laesst sich auch nach Beginn korrigieren.
    await vorstand.locator('#korrekturKnopf').click();
    await vorstand.locator('#stimmzettelzahl').fill('3');
    await vorstand.locator('#meldungSenden').click();
    await expect(vorstand.locator('#monitor')).toContainText('2 von 3 Stimmzetteln');
    await vorstand.locator('#korrekturKnopf').click();
    await expect(vorstand.locator('#stimmzettelzahl')).toHaveValue('3');
    await vorstand.locator('#stimmzettelzahl').fill('2');
    await vorstand.locator('#meldungSenden').click();
    await expect(vorstand.locator('#monitor')).toContainText('2 von 2 Stimmzetteln');
    await expect(vorstand.locator('#stapelStart')).toBeEnabled();
  });

  await test.step('Dashboard zeigt den Eingang', async () => {
    await admin.goto('controlcenter/#dashboard');
    await admin.reload();
    // Ohne Auswahl zeigt es alle Wahlkreise zusammen, links die Liste der Wahlkreise.
    await expect(admin.getByRole('radio', { name: 'Gesamt' })).toBeChecked();
    await expect(admin.locator('.metriken')).toContainText('1 / 2');
    await expect(admin.locator('.wahlkreis-liste li')).toHaveCount(2);
    await expect(admin.locator('#wahl')).not.toContainText('Wahlkreis');
    // Das Gebiet ordnet 12518 dem Wahlkreis Reinickendorf 5 zu.
    await admin.locator('.wahlkreis-liste').getByRole('button', { name: /Reinickendorf 5/ }).click();
    await expect(admin.getByRole('radio', { name: 'Reinickendorf 5' })).toBeChecked();
    await expect(admin.locator('.metriken')).toContainText('2 gemeldet');
    await expect(admin.locator('.metriken')).toContainText('1 / 1');
    await expect(admin.locator('#wahl')).toContainText('1205 – Reinickendorf 5');
    await expect(admin.locator('.wahlkreis h3')).toContainText('Reinickendorf 5');
  });

  await test.step('Wahllokale und Detail mit Stapel und Beleg', async () => {
    await admin.goto('controlcenter/#wahllokale');
    const zeile = zeilen(admin).filter({ hasText: 'E2E-Wahllokal' });
    // Auf den Stapel kommen nur eindeutige Zettel; bei nur einer Stimme gibt es damit keinen Prueffall.
    await expect(zeile).toContainText('Erfasst');
    await expect(zeile).not.toContainText('Prüffälle offen');
    await zeile.click();
    // Das Wahllokal kommt im Dashboard unter den Ueberblick des Wahlkreises; die Kachel bleibt markiert.
    await expect(admin).toHaveURL(new RegExp(`#dashboard/${WAHLLOKAL}$`));
    await expect(admin.locator('.kachel[aria-current="true"]')).toHaveAttribute('href', `#dashboard/${WAHLLOKAL}`);
    await expect(admin.locator('.dashboard__inhalt > div:first-child .metriken')).toContainText('2 gemeldet');
    await expect(admin.locator('.wahllokal-detail .detail-zahlen')).toContainText('2 / 2');
    await zeilen(admin).first().click();
    const kacheln = admin.locator('.beleg-matrix .beleg-kachel');
    await expect(kacheln).toHaveCount(2); // die zwei Belege des Stapels als Bildermatrix
    await expect.poll(() => kacheln.first().locator('img').evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
    await kacheln.first().click();
    const beleg = admin.locator('dialog.beleg-dialog img').first();
    await expect(beleg).toBeVisible();
    await expect.poll(() => beleg.evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
    await admin.locator('dialog.beleg-dialog').first().getByRole('button', { name: 'Beleg schließen' }).click();
    await admin.keyboard.press('Escape');
    await expect(admin).toHaveURL(/#dashboard$/);
    await expect(admin.locator('.wahllokal-detail')).toBeEmpty();
    await expect(admin.locator('.metriken')).toContainText('2 gemeldet');
  });

  await test.step('Ergebnisse, Prüffälle und Eingänge', async () => {
    await admin.goto('controlcenter/#ergebnisse');
    const stimmen = admin.locator('.ergebnis-stimmen > .panel');
    await expect(stimmen).toHaveCount(1);
    await expect(stimmen.first()).toContainText('Stimme');
    // Bei nur einer Stimme gibt es nichts umzuschalten.
    await expect(admin.locator('.segmente')).toBeHidden();
    // Nummer und Name sind links angeheftet, AG Grid rendert sie in einem eigenen Container.
    await expect(admin.getByRole('row', { name: `${WAHLLOKAL} E2E-Wahllokal` })).toBeVisible();
    const zahlen = zeilen(admin).first().getByRole('gridcell');
    await expect(zahlen.nth(0)).toHaveText('2'); // erfasst
    await expect(zahlen.nth(1)).toHaveText('0'); // CDU
    await expect(zahlen.nth(2)).toHaveText('1'); // SPD
    await expect(zahlen.nth(3)).toHaveText('1'); // GRÜNE
    await admin.goto('controlcenter/#prueffaelle');
    await expect(admin.getByText('0 Prüffälle in 0 Wahllokalen')).toBeVisible();
    await admin.goto('controlcenter/#eingaenge');
    await expect(zeilen(admin)).toHaveCount(1);
  });

  await test.step('Wahlvorstand beendet die Auszählung, danach gilt der Link nicht mehr', async () => {
    vorstand.once('dialog', dialog => dialog.accept());
    await vorstand.locator('#beendenKnopf').click();
    await expect(vorstand.locator('#abschlussStatus')).toContainText(`Die Auszählung von Wahllokal ${WAHLLOKAL} ist beendet.`);
    await expect(vorstand.locator('#stapelBereich')).toBeHidden();
    await admin.goto('controlcenter/#verwaltung');
    await expect(admin.locator('.wahlvorsteher .ag-row').filter({ hasText: 'E2E-Wahllokal' })).toContainText('Auszählung beendet');
    // Eigener Kontext: die Abweisung (401) gehoert hier dazu und soll nicht als Konsolenfehler zaehlen.
    const spaeter = await (await browser.newContext({ ...devices['Pixel 7'] })).newPage();
    await spaeter.goto(link);
    await expect(spaeter.locator('#anmeldeStatus')).toContainText('Dieser Link gilt nicht mehr');
  });

  expect(adminFehler, 'Konsolenfehler im ControlCenter').toEqual([]);
  expect(vorstandFehler, 'Konsolenfehler am Erfassungsplatz').toEqual([]);
});
