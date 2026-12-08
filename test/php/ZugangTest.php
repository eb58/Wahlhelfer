<?php
declare(strict_types=1);

/** Wahlvorsteher, Versand der Links und Zugang per Link statt Anmeldung. */
final class ZugangTest extends DatabaseTestCase
{
    private array $mails = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->mails = [];
        mailer(function (string $to, string $subject, string $body): void {
            if ($to === 'kaputt@example.com') throw new ApiError('E-Mail konnte nicht versendet werden.', 502);
            $this->mails[] = compact('to', 'subject', 'body');
        });
        config(['bilder_path' => $this->bilderPath, 'app_url' => 'https://wahl.example/app']);
    }

    private function vorsteher(array ...$rows): ApiResponse
    {
        return $this->request('PUT', '/api/zugaenge', ['wahlvorsteher' => $rows]);
    }

    private function kennung(int $index = 0): string
    {
        preg_match('/#zugang=([a-f0-9]{64})/', $this->mails[$index]['body'], $match);
        return $match[1];
    }

    public function testMigrationErgaenztBestehendeTabelle(): void
    {
        $this->wahllokal('518');
        execute('ALTER TABLE wahllokal DROP COLUMN vorsteher, DROP COLUMN email, DROP COLUMN zugang_hash, DROP COLUMN zugang_gesendet, DROP COLUMN beendet');
        $sql = (string) file_get_contents(__DIR__ . '/../../server/migration-zugang.sql');
        db()->exec($sql);
        db()->exec($sql);
        $this->assertSame([['nummer' => '518', 'email' => null, 'beendet' => null]], $this->sql('SELECT nummer, email, beendet FROM wahllokal'));
    }

    public function testWahlvorsteherPflegen(): void
    {
        $this->wahllokal('518', 'Grundschule');
        $this->wahllokal('519');
        $response = $this->vorsteher(['nummer' => '518', 'vorsteher' => ' Erika Muster ', 'email' => 'erika@example.com']);
        $this->assertSame(200, $response->statusCode);
        $this->assertSame(['nummer' => '518', 'name' => 'Grundschule', 'vorsteher' => 'Erika Muster', 'email' => 'erika@example.com', 'aktiv' => false, 'gesendet' => null, 'beendet' => null],
            $response->payload['zugaenge'][0]);
        $this->assertSame(400, $this->vorsteher(['nummer' => '519', 'email' => 'keine-adresse'])->statusCode);
        $this->assertSame(404, $this->vorsteher(['nummer' => '999', 'email' => 'x@example.com'])->statusCode);
        $this->assertNull($this->vorsteher(['nummer' => '518', 'vorsteher' => '', 'email' => ''])->payload['zugaenge'][0]['email'], 'leer entfernt');
    }

    public function testLinkIstDerZugangFuerGenauDiesesWahllokal(): void
    {
        $this->wahllokal('518', 'Grundschule');
        $this->wahllokal('519');
        $this->vorsteher(['nummer' => '518', 'vorsteher' => 'Erika Muster', 'email' => 'erika@example.com']);
        $response = $this->request('POST', '/api/zugaenge', ['alle' => true]);
        $this->assertSame(['518'], $response->payload['gesendet'], 'nur Wahllokale mit E-Mail');
        $this->assertCount(1, $this->mails);
        $this->assertSame('erika@example.com', $this->mails[0]['to']);
        $this->assertStringContainsString('Guten Tag Erika Muster', $this->mails[0]['body']);
        $this->assertStringContainsString('https://wahl.example/app/erfassungsplatz/#zugang=', $this->mails[0]['body']);
        $kennung = $this->kennung();
        $this->assertSame([], $this->sql('SELECT nummer FROM wahllokal WHERE zugang_hash = ?', [$kennung]), 'nur als Hash gespeichert');

        $this->anmelden($kennung);
        $this->assertSame(['username' => 'Wahllokal 518', 'role' => 'wahlvorstand', 'wahllokal' => '518', 'passwordChangeRequired' => false],
            $this->request('GET', '/api/session')->payload);
        $this->assertSame(['518'], array_column($this->request('GET', '/api/wahllokale')->payload['wahllokale'], 'nummer'));
        $this->assertSame(403, $this->request('PUT', '/api/wahllokale/519/stimmzettelzahl', ['erwartet' => 5])->statusCode);
        $this->assertSame(403, $this->request('GET', '/api/ergebnisse')->statusCode);
        $this->assertSame(403, $this->request('GET', '/api/zugaenge')->statusCode);
        $this->anmelden(str_repeat('0', 64));
        $this->assertSame(401, $this->request('GET', '/api/session')->statusCode, 'geratene Kennung');
    }

    public function testAlleSendetNurNochOffeneUndNeuerLinkErsetztDenAlten(): void
    {
        $this->wahllokal('518');
        $this->vorsteher(['nummer' => '518', 'email' => 'erika@example.com']);
        $this->request('POST', '/api/zugaenge', ['alle' => true]);
        $this->assertSame([], $this->request('POST', '/api/zugaenge', ['alle' => true])->payload['gesendet'], 'kein zweiter Link beim erneuten Knopfdruck');
        $alt = $this->kennung();
        $this->assertSame(['518'], $this->request('POST', '/api/zugaenge', ['nummern' => ['518']])->payload['gesendet']);
        $this->assertStringContainsString('Guten Tag,', $this->mails[1]['body']);
        $this->anmelden($alt);
        $this->assertSame(401, $this->request('GET', '/api/session')->statusCode, 'der alte Link gilt nicht mehr');
        $this->anmelden($this->kennung(1));
        $this->assertSame(200, $this->request('GET', '/api/session')->statusCode);

        $this->anmelden($this->adminToken);
        $this->assertFalse($this->request('DELETE', '/api/zugaenge/518')->payload['zugaenge'][0]['aktiv']);
        $this->wahllokal('519');
        $this->vorsteher(['nummer' => '519', 'email' => 'neu@example.com']);
        $versand = $this->request('POST', '/api/zugaenge', ['alle' => true])->payload;
        $this->assertSame(['519'], $versand['gesendet']);
        $this->assertFalse($versand['zugaenge'][0]['aktiv']);
        $this->assertCount(3, $this->mails);
        $this->anmelden($this->kennung(1));
        $this->assertSame(401, $this->request('GET', '/api/session')->statusCode, 'gesperrt');
    }

    public function testScheiternderVersandLaesstDenAltenStand(): void
    {
        $this->wahllokal('518');
        $this->wahllokal('519');
        $this->vorsteher(['nummer' => '518', 'email' => 'kaputt@example.com'], ['nummer' => '519', 'email' => 'ok@example.com']);
        $response = $this->request('POST', '/api/zugaenge', ['nummern' => ['518', '519', '999']]);
        $this->assertSame(['519'], $response->payload['gesendet']);
        $this->assertSame([['nummer' => '518', 'fehler' => 'E-Mail konnte nicht versendet werden.'], ['nummer' => '999', 'fehler' => 'Nicht registriert.']], $response->payload['fehler']);
        $this->assertSame([false, true], array_column($response->payload['zugaenge'], 'aktiv'));
    }

    public function testBeendenMachtDenLinkUngueltigUndNimmtNichtsMehrAn(): void
    {
        $lokal = $this->wahllokal('518');
        $this->vorsteher(['nummer' => '518', 'email' => 'erika@example.com']);
        $this->request('POST', '/api/zugaenge', ['alle' => true]);
        $this->anmelden($this->kennung());
        $stapel = $this->stapel($lokal, [$this->zettel()]);
        $this->assertSame(200, $this->request('POST', '/api/stapel', $stapel)->statusCode);
        $this->assertSame(200, $this->request('PUT', '/api/wahllokale/518/stimmzettelzahl', ['erwartet' => 25])->statusCode, 'Korrektur am Erfassungsplatz');
        $this->assertSame(403, $this->request('POST', '/api/wahllokale/519/beenden')->statusCode);
        $response = $this->request('POST', '/api/wahllokale/518/beenden');
        $this->assertSame(200, $response->statusCode);
        $this->assertNotNull($response->payload['beendet']);
        $this->assertSame(401, $this->request('GET', '/api/session')->statusCode, 'der Link gilt nicht mehr');

        $this->anmelden($this->adminToken);
        $this->assertNotNull(uebersicht($this->admin)['wahllokale'][0]['beendet']);
        $this->assertSame(200, $this->request('POST', '/api/stapel', $stapel)->statusCode, 'erneutes Senden desselben Stapels bleibt harmlos');
        $this->assertApiError(409, '/beendet/', fn() => receiveStapel($this->admin, $this->stapel($lokal, [$this->zettel()])));
        $this->assertSame([], $this->request('POST', '/api/zugaenge', ['alle' => true])->payload['gesendet'], 'beendete bekommen keinen neuen Link');
        $this->request('POST', '/api/zugaenge', ['nummern' => ['518']]);
        $this->assertNull(uebersicht($this->admin)['wahllokale'][0]['beendet'], 'ein neuer Link oeffnet das Wahllokal wieder');
    }

    public function testAdminBenenntWahllokalUm(): void
    {
        $this->wahllokal('518', 'Alt');
        $response = $this->request('PUT', '/api/wahllokale/518', ['name' => ' Neue Schule ']);
        $this->assertSame(['nummer' => '518', 'name' => 'Neue Schule'], $response->payload);
        $this->assertSame(404, $this->request('PUT', '/api/wahllokale/999', ['name' => 'X'])->statusCode);
        $this->assertSame(400, $this->request('PUT', '/api/wahllokale/518', ['name' => ''])->statusCode);
        [, $token] = $this->konto('wahlvorstand', '518');
        $this->anmelden($token);
        $this->assertSame(403, $this->request('PUT', '/api/wahllokale/518', ['name' => 'Y'])->statusCode);
    }
}
