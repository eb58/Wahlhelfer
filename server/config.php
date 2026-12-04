<?php
declare(strict_types=1);

$env = static fn(string $name, string $fallback = ''): string => getenv($name) !== false && getenv($name) !== '' ? (string) getenv($name) : $fallback;

$config = [
    'db' => [
        'host' => $env('WAHL_DB_HOST', '127.0.0.1'),
        'port' => (int) $env('WAHL_DB_PORT', '3306'),
        'name' => $env('WAHL_DB_NAME', 'wahlassistent'),
        'user' => $env('WAHL_DB_USER', 'wahlassistent'),
        'password' => $env('WAHL_DB_PASSWORD'),
        'charset' => 'utf8mb4',
    ],
    // Originalbelege; die API legt dort selbst eine .htaccess an, die jeden Direktabruf sperrt.
    'bilder_path' => $env('WAHL_BILDER_PATH', __DIR__ . '/bilder'),
    // Leer = aus configuration.js im App-Ordner ablesen, wie im Browser.
    'kalibrierung' => $env('WAHL_KALIBRIERUNG'),
    'gebiet' => $env('WAHL_GEBIET'),
    // Absender der Links an die Wahlvorsteher (PHP mail()); beim Hoster ein Postfach dieser Domain.
    'mail_from' => $env('WAHL_MAIL_FROM'),
    'mail_from_name' => $env('WAHL_MAIL_FROM_NAME', 'Wahlamt'),
    // Nur lokal: Mails als Dateien in diesen Ordner schreiben statt sie zu versenden.
    'mail_outbox' => $env('WAHL_MAIL_OUTBOX'),
    // Adresse der App fuer die Links; leer = aus der Anfrage abgeleitet.
    'app_url' => $env('WAHL_APP_URL'),
];

$localConfig = __DIR__ . '/config.local.php';
if (is_file($localConfig)) {
    $config = array_replace_recursive($config, require $localConfig);
}

return $config;
