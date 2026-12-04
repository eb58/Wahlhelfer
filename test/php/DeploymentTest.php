<?php
declare(strict_types=1);

use PHPUnit\Framework\TestCase;

require_once __DIR__ . '/../../server/deploy-release.php';

final class DeploymentTest extends TestCase
{
    private string $home;
    private string $live;
    private string $state;

    protected function setUp(): void
    {
        if (PHP_OS_FAMILY === 'Windows') $this->markTestSkipped('Versionswechsel mit Linux-Dateisystem testen: npm run test:deploy.');
        $this->home = sys_get_temp_dir() . '/wahlassistent-deploy-' . bin2hex(random_bytes(6));
        mkdir($this->home . '/web', 0755, true);
        [$this->live, $this->state] = deployPaths($this->home, 'web', 'app');
    }

    protected function tearDown(): void
    {
        if (!isset($this->home)) return;
        $remove = static function (string $path) use (&$remove): void {
            if (is_link($path) || !is_dir($path)) { unlink($path); return; }
            foreach (new FilesystemIterator($path) as $entry) $remove($entry->getPathname());
            rmdir($path);
        };
        $remove($this->home);
    }

    private function package(string $root, string $version, bool $config = true): void
    {
        $files = [
            'erfassungsplatz/index.html' => "<html>$version</html>",
            'controlcenter/index.html' => "<html>$version</html>",
            'configuration.js' => "export const WAHL = './Wahlen/test/';",
            'Wahlen/test/kalibrierung.json' => '{}', 'Wahlen/test/gebiet.json' => '{}',
            'php-api/index.php' => '<?php echo "ok";', 'php-api/lib.php' => '<?php // test',
            'php-api/.htaccess' => file_get_contents(__DIR__ . '/../../server/.htaccess'),
            'version.txt' => $version,
        ];
        if ($config) $files['php-api/config.local.php'] = "<?php return ['mail_from' => 'alt@example.com'];";
        foreach ($files as $path => $content) {
            if (!is_dir(dirname("$root/$path"))) mkdir(dirname("$root/$path"), 0755, true);
            file_put_contents("$root/$path", $content);
        }
    }

    private function stage(string $id, bool $config = true): string
    {
        $root = "$this->state/releases/$id";
        $this->package($root, $id, $config);
        $this->manifest($id);
        return $root;
    }

    private function manifest(string $id): void
    {
        file_put_contents("$this->state/$id-upload.json", json_encode(deployFiles("$this->state/releases/$id"), JSON_THROW_ON_ERROR));
    }

    private function runRelease(string $id, string $action = 'activate'): void
    {
        ob_start();
        try { deployRelease($this->home, 'web', 'app', $action, $id); }
        finally { ob_end_clean(); }
    }

    private function fails(callable $action, string $message): void
    {
        try { $action(); $this->fail('Aktion muss scheitern.'); }
        catch (RuntimeException $error) { $this->assertStringContainsString($message, $error->getMessage()); }
    }

    public function testIncompleteUploadLeavesLiveInstallationUntouched(): void
    {
        $this->package($this->live, 'alt');
        $root = $this->stage('neu');
        unlink("$root/php-api/.htaccess");
        $this->fails(fn() => $this->runRelease('neu'), 'Pruefsummen');
        $this->assertFalse(is_link($this->live));
        $this->assertSame('alt', file_get_contents("$this->live/version.txt"));
        $this->assertFileExists("$this->live/php-api/.htaccess");
    }

    public function testInvalidPhpAndMissingWahldateiAreRejectedBeforeSwitch(): void
    {
        $root = $this->stage('syntax');
        file_put_contents("$root/php-api/index.php", '<?php broken syntax');
        $this->manifest('syntax');
        $this->fails(fn() => $this->runRelease('syntax'), 'PHP-Syntax');
        $this->assertFileDoesNotExist($this->live);
        $root = $this->stage('wahl');
        unlink("$root/Wahlen/test/gebiet.json");
        $this->manifest('wahl');
        $this->fails(fn() => $this->runRelease('wahl'), 'Wahldatei fehlt');
        $this->assertFileDoesNotExist($this->live);
    }

    public function testFirstInstallationNeedsConfigurationAndCanBeDeactivated(): void
    {
        $this->stage('ohne', false);
        $this->fails(fn() => $this->runRelease('ohne'), 'config.local.php fehlt');
        $this->stage('eins');
        $this->runRelease('eins');
        file_put_contents("$this->live/php-api/bilder/beleg.jpg", 'Beleg bleibt erhalten');
        $this->fails(fn() => $this->runRelease('eins', 'rollback'), 'keine vorherige');
        $this->runRelease('eins', 'restore');
        $this->assertFalse(is_link($this->live));
        $this->assertSame('Beleg bleibt erhalten', file_get_contents("$this->state/bilder/beleg.jpg"));
    }

    public function testMigrationAndRollbackKeepOldAndNewBelegeAndConfiguration(): void
    {
        $this->package($this->live, 'alt');
        mkdir("$this->live/php-api/bilder");
        file_put_contents("$this->live/php-api/bilder/alt.jpg", 'alter Beleg');
        $this->stage('eins', false);
        $this->runRelease('eins');
        $this->assertSame('eins', file_get_contents("$this->live/version.txt"));
        $this->assertSame('alter Beleg', file_get_contents("$this->live/php-api/bilder/alt.jpg"));
        $this->assertSame(['mail_from' => 'alt@example.com'], require "$this->live/php-api/config.local.php");
        file_put_contents("$this->live/php-api/bilder/neu.jpg", 'neuer Beleg');
        $this->stage('zwei', false);
        $this->runRelease('zwei');
        $this->runRelease('zwei', 'rollback');
        $this->assertSame('eins', file_get_contents("$this->live/version.txt"));
        $this->runRelease('eins', 'rollback');
        $this->assertSame('alt', file_get_contents("$this->live/version.txt"));
        $this->assertFalse(is_link($this->live), 'Auch ein Hoster ohne Apache-Symlink-Freigabe bekommt die alte Verzeichnisform zurueck.');
        $this->assertSame('neuer Beleg', file_get_contents("$this->live/php-api/bilder/neu.jpg"));
        // Auch nach der Rueckkehr zur Altinstallation muss der naechste Deploy dieselben Belege nutzen.
        $this->stage('drei');
        $this->runRelease('drei');
        $this->assertSame('neuer Beleg', file_get_contents("$this->live/php-api/bilder/neu.jpg"));
    }

    public function testLateHealthFailureCannotRevertANewerDeployment(): void
    {
        foreach (['eins', 'zwei'] as $id) { $this->stage($id); $this->runRelease($id); }
        $this->fails(fn() => $this->runRelease('eins', 'restore'), 'inzwischen geaendert');
        $this->assertSame('zwei', file_get_contents("$this->live/version.txt"));
        $this->runRelease('zwei', 'restore');
        $this->assertSame('eins', file_get_contents("$this->live/version.txt"));
    }

    public function testDamagedPreviousVersionAndConcurrentActivationAreRejected(): void
    {
        foreach (['eins', 'zwei'] as $id) { $this->stage($id); $this->runRelease($id); }
        unlink("$this->state/releases/eins/controlcenter/index.html");
        $this->fails(fn() => $this->runRelease('zwei', 'rollback'), 'Pruefsummen');
        $this->stage('drei');
        $lock = fopen("$this->state/lock", 'c');
        flock($lock, LOCK_EX);
        try { $this->fails(fn() => $this->runRelease('drei'), 'anderes Deployment'); }
        finally { flock($lock, LOCK_UN); fclose($lock); }
        $this->assertSame('zwei', file_get_contents("$this->live/version.txt"));
    }

    public function testInterruptedInitialMigrationIsRecoveredBeforeCheckingNewUpload(): void
    {
        $this->package($this->live, 'alt');
        $legacy = "$this->state/releases/abbruch-legacy";
        file_put_contents("$this->state/migration.json", json_encode($legacy));
        rename($this->live, $legacy);
        $root = $this->stage('neu');
        unlink("$root/version.txt");
        $this->fails(fn() => $this->runRelease('neu'), 'Pruefsummen');
        $this->assertSame('alt', file_get_contents("$this->live/version.txt"));
        $this->assertFalse(is_link($this->live));
    }

    public function testPathsCannotEscapeTheInstallation(): void
    {
        $this->fails(fn() => deployPaths($this->home, '../web', 'app'), 'ungueltig');
        $this->fails(fn() => deployPaths($this->home, 'web', "app'; touch x"), 'ungueltig');
        $this->fails(fn() => $this->runRelease('../other'), 'Versionskennung');
    }

    public function testWindowsArchiveUnpacksWithMatchingManifestAndHiddenFiles(): void
    {
        $archive = getenv('WAHL_DEPLOY_ARCHIVE');
        if (!$archive) $this->markTestSkipped('Archiv wird von test:deploy unter Windows gebaut.');
        $transfer = "$this->home/transfer";
        mkdir($transfer);
        exec('tar -xzf ' . escapeshellarg($archive) . ' -C ' . escapeshellarg($transfer) . ' 2>&1', $output, $status);
        $this->assertSame(0, $status, implode("\n", $output));
        $id = trim(file_get_contents("$transfer/wahlassistent/version.txt"));
        $files = json_decode(file_get_contents("$transfer/$id-upload.json"), true, 512, JSON_THROW_ON_ERROR);
        deployVerify("$transfer/wahlassistent", $files);
        $this->assertFileExists("$transfer/wahlassistent/php-api/.htaccess");
        $this->assertFileExists("$transfer/helper-$id.php");
        $this->assertDirectoryDoesNotExist("$transfer/wahlassistent/php-api/bilder");
        $this->assertFileDoesNotExist("$transfer/wahlassistent/helper-$id.php");
    }

    public function testSshEntryPointUsesTheGivenHomeAndArguments(): void
    {
        $this->stage('ssh');
        $helper = "$this->home/.wahlassistent-deploy/helper.php";
        copy(__DIR__ . '/../../server/deploy-release.php', $helper);
        exec('cd ' . escapeshellarg($this->home) . ' && ' . escapeshellarg(PHP_BINARY)
            . ' -q -d register_argc_argv=1 ' . escapeshellarg($helper) . ' web app activate ssh 2>&1', $output, $status);
        $this->assertSame(0, $status, implode("\n", $output));
        $this->assertSame('ssh', file_get_contents("$this->live/version.txt"));
        $this->assertContains('WAHLASSISTENT_DEPLOY_OK:activate:ssh', $output);
    }

    public function testCgiEntryPointWithChangedDirectoryAndRelativeArgvExecutesAndReportsErrors(): void
    {
        $this->stage('cgi');
        $helper = "$this->home/.wahlassistent-deploy/helper.php";
        copy(__DIR__ . '/../../server/deploy-release.php', $helper);
        $invoke = function (string $action) use ($helper): array {
            $args = var_export(['.wahlassistent-deploy/helper.php', 'web', 'app', $action, 'cgi'], true);
            $code = 'unset($_SERVER[\'SCRIPT_FILENAME\']); chdir(' . var_export(dirname($helper), true)
                . '); $_SERVER[\'argv\'] = ' . $args . '; require ' . var_export($helper, true) . ';';
            exec('cd ' . escapeshellarg($this->home) . ' && ' . escapeshellarg(PHP_BINARY)
                . ' -r ' . escapeshellarg($code) . ' 2>&1', $output, $status);
            return [$output, $status];
        };
        [$output, $status] = $invoke('activate');
        $this->assertSame(0, $status, implode("\n", $output));
        $this->assertContains('WAHLASSISTENT_DEPLOY_OK:activate:cgi', $output);
        $this->assertSame('cgi', file_get_contents("$this->live/version.txt"));
        [$output, $status] = $invoke('diagnose');
        $this->assertSame(1, $status);
        $this->assertContains('Unbekannte Aktion.', $output);
        $this->assertNotContains('WAHLASSISTENT_DEPLOY_OK:diagnose:cgi', $output);
    }

    public function testApacheServesTheSwitchedVersionAndProtectsConfigurationAndBelege(): void
    {
        if (getenv('WAHL_DEPLOY_HTTP_TEST') !== '1') $this->markTestSkipped('Apache-Pruefung im Wegwerf-Container: npm run test:deploy.');
        $this->package($this->live, 'alt');
        $this->stage('neu', false);
        $this->runRelease('neu');
        $config = "ServerName localhost\n<VirtualHost *:80>\nDocumentRoot $this->home/web\n"
            . "<Directory $this->home/web>\nRequire all granted\nAllowOverride FileInfo AuthConfig\nOptions +FollowSymLinks -Indexes\n</Directory>\n</VirtualHost>\n";
        file_put_contents('/etc/apache2/sites-available/000-default.conf', $config);
        exec('apache2ctl -k start 2>&1', $output, $status);
        $this->assertSame(0, $status, implode("\n", $output));
        try {
            $context = stream_context_create(['http' => ['ignore_errors' => true, 'timeout' => 3]]);
            // Apache braucht nach dem Start einen Moment, ausschliesslich im lokalen Test.
            for ($attempt = 0; $attempt < 50; $attempt++) {
                if (@file_get_contents('http://127.0.0.1/app/version.txt', false, $context) === 'neu') break;
                usleep(100000);
            }
            $this->assertSame('neu', file_get_contents('http://127.0.0.1/app/version.txt', false, $context));
            $this->assertSame('ok', file_get_contents('http://127.0.0.1/app/php-api/index.php', false, $context));
            foreach (['config.local.php', 'bilder/'] as $path) {
                file_get_contents("http://127.0.0.1/app/php-api/$path", false, $context);
                $this->assertStringContainsString('403', $http_response_header[0]);
            }
            $this->runRelease('neu', 'restore');
            $this->assertSame('alt', file_get_contents('http://127.0.0.1/app/version.txt', false, $context));
        } finally { exec('apache2ctl -k stop 2>&1'); }
    }
}
