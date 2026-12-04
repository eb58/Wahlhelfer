<?php
declare(strict_types=1);

/** Nur per SSH aufrufen; liegt ausserhalb des Webroots, nicht im API-Paket. */
function deployWrite(string $path, string $value): void
{
    $temp = $path . '.tmp-' . bin2hex(random_bytes(6));
    if (file_put_contents($temp, $value) === false || !rename($temp, $path)) throw new RuntimeException('Datei konnte nicht geschrieben werden.');
}

function deployLink(string $target, string $path): void
{
    $temp = $path . '.tmp-' . bin2hex(random_bytes(6));
    if (!symlink($target, $temp)) throw new RuntimeException('Der Hoster muss symbolische Links erlauben.');
    if (!rename($temp, $path)) {
        unlink($temp);
        throw new RuntimeException('Version konnte nicht umgeschaltet werden.');
    }
    clearstatcache(true);
}

function deployFiles(string $root): array
{
    $files = [];
    $tree = new RecursiveCallbackFilterIterator(new RecursiveDirectoryIterator($root, FilesystemIterator::SKIP_DOTS),
        static fn(SplFileInfo $file): bool => $file->getPathname() !== "$root/php-api/bilder");
    foreach (new RecursiveIteratorIterator($tree) as $file) {
        $relative = substr($file->getPathname(), strlen($root) + 1);
        if ($file->isLink() || !$file->isFile()) throw new RuntimeException('Unerwarteter Dateityp im Paket.');
        $files[$relative] = hash_file('sha256', $file->getPathname());
    }
    ksort($files);
    return $files;
}

function deployVerify(string $root, array $expected): void
{
    ksort($expected);
    if (!$expected || deployFiles($root) !== $expected) throw new RuntimeException('Paket unvollstaendig oder Pruefsummen stimmen nicht.');
    foreach (['erfassungsplatz/index.html', 'controlcenter/index.html', 'configuration.js', 'php-api/index.php', 'php-api/lib.php', 'php-api/.htaccess'] as $file) {
        if (!isset($expected[$file])) throw new RuntimeException("Pflichtdatei fehlt: $file");
    }
    foreach (array_keys($expected) as $file) {
        if (!str_ends_with($file, '.php')) continue;
        // -q auch fuer die CGI-Version von PHP beim Hoster. Keine Ausgabe: sie koennte Konfiguration enthalten.
        exec(escapeshellarg(PHP_BINARY) . ' -q -l ' . escapeshellarg("$root/$file") . ' 2>&1', $output, $status);
        if ($status !== 0) throw new RuntimeException("PHP-Syntax ungueltig: $file");
        $output = [];
    }
    if (!preg_match("/WAHL\\s*=\\s*'([^']+)'/", file_get_contents("$root/configuration.js"), $match)) throw new RuntimeException('Wahlpfad fehlt.');
    $wahl = preg_replace('#^\\./#', '', $match[1]);
    if (!preg_match('#^Wahlen/[a-zA-Z0-9_-]+/?$#', $wahl)) throw new RuntimeException('Wahlpfad ungueltig.');
    foreach (['kalibrierung.json', 'gebiet.json'] as $name) {
        $file = rtrim($wahl, '/') . '/' . $name;
        if (!isset($expected[$file])) throw new RuntimeException("Wahldatei fehlt: $file");
        json_decode(file_get_contents("$root/$file"), true, 512, JSON_THROW_ON_ERROR);
    }
}

/** App und Ablage sind immer unter dem SSH-Home; keine freien Shell-Pfade. */
function deployPaths(string $home, string $webroot, string $app): array
{
    foreach ([$webroot, $app] as $path) {
        if (!preg_match('#^[a-zA-Z0-9_-]+(?:/[a-zA-Z0-9_-]+)*$#', $path)) throw new RuntimeException('Webroot/AppPath ungueltig.');
    }
    $home = realpath($home);
    if ($home === false) throw new RuntimeException('SSH-Home fehlt.');
    $live = "$home/$webroot/$app";
    $parent = realpath(dirname($live));
    if ($parent === false || !str_starts_with($parent . '/', "$home/")) throw new RuntimeException('Zielordner fehlt oder liegt ausserhalb des SSH-Home.');
    $state = "$home/.wahlassistent-deploy/" . hash('sha256', "$webroot/$app");
    if (!is_dir("$state/releases") && !mkdir("$state/releases", 0755, true)) throw new RuntimeException('Versionsablage fehlt.');
    return [$live, $state];
}

function deployCurrent(string $live, string $state): ?string
{
    if (!is_link($live)) return null;
    $target = readlink($live);
    if (!str_starts_with($target, "$state/releases/") || dirname($target) !== "$state/releases" || !is_dir($target))
        throw new RuntimeException('Der bestehende Link gehoert nicht zu dieser Versionsablage.');
    return $target;
}

/** Uploads sind getrennt; nur die kurze Aktivierung bzw. Rueckkehr wird gesperrt. */
function deployRelease(string $home, string $webroot, string $app, string $action, string $id): void
{
    if (!preg_match('/^[a-zA-Z0-9_-]+$/', $id)) throw new RuntimeException('Versionskennung ungueltig.');
    if (!in_array($action, ['activate', 'rollback', 'restore'], true)) throw new RuntimeException('Unbekannte Aktion.');
    [$live, $state] = deployPaths($home, $webroot, $app);
    $lock = fopen("$state/lock", 'c');
    if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) throw new RuntimeException('Ein anderes Deployment laeuft bereits.');
    try {
        // Unterbrechung genau zwischen dem Verschieben der Altinstallation und dem ersten Link reparieren.
        $journal = "$state/migration.json";
        if (is_file($journal)) {
            $legacy = json_decode(file_get_contents($journal), true, 512, JSON_THROW_ON_ERROR);
            if (dirname($legacy) !== "$state/releases") throw new RuntimeException('Ungueltiges Migrationsprotokoll.');
            if (!file_exists($live) && !is_link($live) && is_dir($legacy)) {
                if (!rename($legacy, $live)) throw new RuntimeException('Altinstallation konnte nicht wiederhergestellt werden.');
            }
            if (is_link($live) && readlink($live) === $legacy && !file_exists("$state/bilder")) deployLink("$legacy/php-api/bilder", "$state/bilder");
            if (is_dir($live) && !is_link($live) && is_link("$state/bilder")) deployLink("$live/php-api/bilder", "$state/bilder");
            unlink($journal);
        }
        $current = deployCurrent($live, $state);
        if ($action !== 'activate') {
            if (!$current) throw new RuntimeException('Keine verwaltete Version aktiv.');
            // Ein verspaeteter fehlgeschlagener HTTP-Test darf kein neueres Deployment zuruecknehmen.
            if ($action === 'restore' && basename($current) !== $id) throw new RuntimeException('Aktive Version wurde inzwischen geaendert.');
            $meta = json_decode(file_get_contents("$state/" . basename($current) . '.json'), true, 512, JSON_THROW_ON_ERROR);
            $previous = $meta['previous'];
            if ($previous === null) {
                if ($action !== 'restore') throw new RuntimeException('Es gibt keine vorherige Version.');
                if (!unlink($live)) throw new RuntimeException('Fehlgeschlagene Erstinstallation konnte nicht deaktiviert werden.');
                return;
            }
            if (dirname($previous) !== "$state/releases" || !is_dir($previous)) throw new RuntimeException('Vorherige Version fehlt.');
            $snapshot = json_decode(file_get_contents("$state/" . basename($previous) . '.json'), true, 512, JSON_THROW_ON_ERROR);
            deployVerify($previous, $snapshot['files']);
            if (str_ends_with($previous, '-legacy')) {
                // Falls Apache Links nicht ausliefert, muss auch die urspruengliche Verzeichnisform zurueck.
                deployWrite($journal, json_encode($previous, JSON_THROW_ON_ERROR));
                if (!unlink($live)) throw new RuntimeException('Aktiver Versionslink konnte nicht entfernt werden.');
                if (!rename($previous, $live)) {
                    deployLink($current, $live);
                    unlink($journal);
                    throw new RuntimeException('Altinstallation konnte nicht wiederhergestellt werden.');
                }
                deployLink("$live/php-api/bilder", "$state/bilder");
                unlink($journal);
            } else deployLink($previous, $live);
            echo 'Vorherige Version wieder aktiv: ' . basename($previous) . "\n";
            return;
        }

        $release = "$state/releases/$id";
        if (file_exists("$state/$id.json")) throw new RuntimeException('Versionskennung wurde bereits verwendet.');
        $manifest = json_decode(file_get_contents("$state/$id-upload.json"), true, 512, JSON_THROW_ON_ERROR);
        deployVerify($release, $manifest);
        if (!is_file("$release/php-api/config.local.php")) {
            if (!is_file("$live/php-api/config.local.php") || !copy("$live/php-api/config.local.php", "$release/php-api/config.local.php"))
                throw new RuntimeException('config.local.php fehlt; STRATO_DB_* in .env setzen.');
        }
        // Syntax auch fuer die uebernommene Konfiguration pruefen, bevor die laufende App beruehrt wird.
        deployVerify($release, deployFiles($release));

        if (!$current && file_exists($live)) {
            if (!is_dir($live)) throw new RuntimeException('App-Ziel ist kein Verzeichnis.');
            $legacy = "$state/releases/$id-legacy";
            if (file_exists($legacy)) throw new RuntimeException('Altversionsverzeichnis existiert bereits.');
            // Bilder bleiben in der erhaltenen Altinstallation. Kein Kopieren waehrend laufender Uploads.
            // Alle neuen Versionen nutzen dieselbe Ablage, auch nach einem Rollback.
            if (!is_dir("$live/php-api/bilder") && !mkdir("$live/php-api/bilder", 0755, true)) throw new RuntimeException('Belegablage fehlt.');
            $files = deployFiles($live);
            deployWrite("$state/$id-legacy.json", json_encode(['previous' => null, 'files' => $files], JSON_THROW_ON_ERROR));
            deployWrite($journal, json_encode($legacy, JSON_THROW_ON_ERROR));
            if (!rename($live, $legacy)) throw new RuntimeException('Altinstallation konnte nicht gesichert werden.');
            try { deployLink($legacy, $live); }
            catch (Throwable $error) { rename($legacy, $live); throw $error; }
            $current = $legacy;
            deployLink("$legacy/php-api/bilder", "$state/bilder");
            unlink($journal);
        }
        if (!file_exists("$state/bilder") && !is_link("$state/bilder") && !mkdir("$state/bilder", 0755)) throw new RuntimeException('Belegablage fehlt.');
        deployLink("$state/bilder", "$release/php-api/bilder");
        deployWrite("$state/$id.json", json_encode(['previous' => $current, 'files' => deployFiles($release)], JSON_THROW_ON_ERROR));
        deployLink($release, $live);
        echo "Version aktiv: $id\n";
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

// PHP-CGI setzt SCRIPT_FILENAME nicht und wechselt ins Skriptverzeichnis; argv[0]
// bleibt relativ zum SSH-Startordner. Die zuerst geladene Datei ist dagegen eindeutig.
if ((get_included_files()[0] ?? null) === __FILE__) {
    if (PHP_SAPI !== 'cli' && isset($_SERVER['REQUEST_METHOD'])) exit(1);
    try {
        $args = $_SERVER['argv'] ?? [];
        if (count($args) !== 5) throw new RuntimeException('Aufruf: deploy-release.php Webroot AppPath activate|rollback|restore Kennung');
        // Der Helfer liegt immer unter <SSH-Home>/.wahlassistent-deploy/.
        deployRelease(dirname(__DIR__), $args[1], $args[2], $args[3], $args[4]);
        echo "WAHLASSISTENT_DEPLOY_OK:{$args[3]}:{$args[4]}\n";
    } catch (Throwable $error) {
        file_put_contents('php://stderr', $error->getMessage() . "\n");
        exit(1);
    }
}
