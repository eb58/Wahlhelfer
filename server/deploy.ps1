param(
    [string] $Server = "56759440.ssh.w1.strato.hosting",
    [string] $User = "stu512072182",
    [int] $Port = 22,
    [string] $Webroot = "Seniorenclub",
    [string] $AppPath = "wahlassistent",
    [switch] $SkipUpload,
    [switch] $Rollback,
    [string] $BaseUrl = ''
)

$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
$deployRoot = [System.IO.Path]::GetFullPath((Join-Path $projectRoot '.deploy'))
$deployDir = [System.IO.Path]::GetFullPath((Join-Path $deployRoot 'wahlassistent'))
# Belege bleiben beim Hoster gemeinsam erhalten. config.local.php entsteht aus STRATO_DB_*
# oder wird unveraendert aus der laufenden Version uebernommen; Rollback stellt ihren Stand wieder her.
$apiFiles = @(".htaccess", "belege-umbenennen.php", "config.php", "config.local.example.php", "create-user.php", "import-wahllokale.php",
    "index.php", "lib.php", "migration-stimmzettelmeldung.sql", "migration-zugang.sql", "schema.sql", "wahllokalImport.php")
$sshOpt = @('-o', 'UpdateHostKeys=no')
$remoteApp = "${Webroot}/${AppPath}"
$release = (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 12)
foreach ($path in @($Webroot, $AppPath)) {
    if ($path -cnotmatch '^[a-zA-Z0-9_-]+(/[a-zA-Z0-9_-]+)*$') { throw 'Webroot/AppPath ungueltig.' }
}
if ($Rollback -and $SkipUpload) { throw '-Rollback und -SkipUpload sind nicht kombinierbar.' }
if (!$BaseUrl -and !$SkipUpload) {
    if ($Server -ne '56759440.ssh.w1.strato.hosting' -or $Webroot -ne 'Seniorenclub') { throw 'Fuer dieses Ziel -BaseUrl angeben (vollstaendige App-URL).' }
    $BaseUrl = "https://senioren-luebars.berlin/$AppPath/"
}
if ($BaseUrl -and $BaseUrl -notmatch '^https://[^?#]+/?$') { throw '-BaseUrl muss eine HTTPS-App-URL ohne Query/Fragment sein.' }
$BaseUrl = $BaseUrl.TrimEnd('/')
$hash = [System.Security.Cryptography.SHA256]::Create()
try { $appKey = -join ($hash.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($remoteApp)) | ForEach-Object { $_.ToString('x2') }) }
finally { $hash.Dispose() }
$remoteState = ".wahlassistent-deploy/$appKey"
$remoteRelease = "$remoteState/releases/$release"
$remoteHelper = ".wahlassistent-deploy/helper-$release.php"
$remoteArchive = "$remoteState/$release.tar.gz"
$remoteTransfer = "$remoteState/transfer-$release"

function Read-Env([string] $path) {
    $values = @{}
    if (Test-Path $path) {
        foreach ($line in Get-Content -LiteralPath $path -Encoding UTF8) {
            # Wie Docker Compose: ohne Anfuehrungszeichen beginnt mit " #" ein Kommentar.
            if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$') {
                $value = $Matches[2]
                $values[$Matches[1]] = if ($value -match '^([''"])(.*)\1$') { $Matches[2] } else { $value -replace '\s+#.*$', '' }
            }
        }
    }
    $values
}

function ConvertTo-PhpString([string] $value) {
    "'" + $value.Replace('\', '\\').Replace("'", "\'") + "'"
}

function Write-ConfigLocal([hashtable] $envValues, [string] $path) {
    $port = if ($envValues['STRATO_DB_PORT']) { [int] $envValues['STRATO_DB_PORT'] } else { 3306 }
    $php = @"
<?php
declare(strict_types=1);

// Erzeugt von server/deploy.ps1 aus den STRATO_*-Eintraegen der .env. Nicht von Hand aendern.
return [
    'db' => [
        'host' => $(ConvertTo-PhpString $envValues['STRATO_DB_HOST']),
        'port' => $port,
        'name' => $(ConvertTo-PhpString $envValues['STRATO_DB_NAME']),
        'user' => $(ConvertTo-PhpString $envValues['STRATO_DB_USER']),
        'password' => $(ConvertTo-PhpString $envValues['STRATO_DB_PASSWORD']),
    ],
    // Absender der Links an die Wahlvorsteher (STRATO_MAIL_FROM), ein Postfach der eigenen Domain.
    'mail_from' => $(ConvertTo-PhpString $envValues['STRATO_MAIL_FROM']),
];

"@
    # Ohne BOM: Bytes vor <?php gingen als Ausgabe an den Browser.
    [System.IO.File]::WriteAllText($path, $php.Replace("`r`n", "`n"), (New-Object System.Text.UTF8Encoding $false))
}

function Assert-Success([string] $message) {
    if ($LASTEXITCODE -ne 0) {
        throw $message
    }
}

function Invoke-Release([string] $action, [string] $prepare = '') {
    $output = @(ssh -p $Port @sshOpt "${User}@${Server}" "${prepare}php -q -d register_argc_argv=1 '$remoteHelper' '$Webroot' '$AppPath' '$action' '$release'")
    Assert-Success "Versionsaktion '$action' fehlgeschlagen."
    $receipt = "WAHLASSISTENT_DEPLOY_OK:${action}:$release"
    if ($output -notcontains $receipt) { throw "Versionsaktion '$action' wurde vom PHP-Helfer nicht bestaetigt. Keine erfolgreiche Ausfuehrung nachgewiesen." }
    $output | Where-Object { $_ -ne $receipt } | ForEach-Object { Write-Host $_ }
}

function Invoke-DeployRequest([string] $path, [switch] $Json) {
    $uri = "$BaseUrl/$path"
    try {
        $headers = @{ 'Cache-Control' = 'no-cache' }
        if ($Json) { return Invoke-RestMethod -Uri $uri -Headers $headers -TimeoutSec 30 }
        return Invoke-WebRequest -UseBasicParsing -Uri $uri -Headers $headers -TimeoutSec 30
    } catch {
        $reason = if ($_.Exception.Response) { 'HTTP ' + [int]$_.Exception.Response.StatusCode } else { $_.Exception.Message }
        throw "HTTP-Pruefung fehlgeschlagen: $uri ($reason)."
    }
}

function Test-Live([string] $expectedVersion = '') {
    if ($expectedVersion) {
        $version = Invoke-DeployRequest "version.txt?deploy=$release"
        if ($version.Content.Trim() -ne $expectedVersion) { throw 'Die neue Version ist unter der App-URL nicht erreichbar.' }
    }
    foreach ($page in @('erfassungsplatz/', 'controlcenter/')) {
        $response = Invoke-DeployRequest $page
        if ($response.StatusCode -ne 200) { throw "Seite $page nicht erreichbar." }
    }
    $health = Invoke-DeployRequest 'php-api/index.php/health' -Json
    if ($health.status -ne 'ok') { throw 'API/Datenbank nicht erreichbar.' }
    foreach ($path in @('config.local.php', 'bilder/')) {
        $status = 0
        try { $status = (Invoke-WebRequest -UseBasicParsing -Uri "$BaseUrl/php-api/$path" -TimeoutSec 30).StatusCode }
        catch { if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode } else { throw } }
        if ($status -ne 403) { throw "Zugriffssperre fuer php-api/$path fehlt (HTTP $status)." }
    }
}

if ($Rollback) {
    ssh -p $Port @sshOpt "${User}@${Server}" "mkdir -p '.wahlassistent-deploy'"
    Assert-Success 'Versionsablage nicht erreichbar.'
    scp -P $Port @sshOpt (Join-Path $PSScriptRoot 'deploy-release.php') "${User}@${Server}:$remoteHelper"
    Assert-Success 'Deployment-Helfer konnte nicht uebertragen werden.'
    Invoke-Release 'rollback'
    Test-Live
    Write-Host "Vorherige Version geprueft: $BaseUrl/controlcenter/" -ForegroundColor Green
    exit 0
}

Write-Host "Baue App..." -ForegroundColor Cyan
Push-Location $projectRoot
try {
    npm.cmd run build
    Assert-Success "Build fehlgeschlagen."
} finally {
    Pop-Location
}

Write-Host "Bereite Deploy-Paket vor..." -ForegroundColor Cyan
if (!$deployDir.StartsWith($deployRoot + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) { throw 'Paketpfad liegt ausserhalb von .deploy.' }
if ((Test-Path $deployRoot) -and ((Get-Item -LiteralPath $deployRoot).Attributes -band [System.IO.FileAttributes]::ReparsePoint)) { throw '.deploy darf kein Verweis sein.' }
if (Test-Path $deployDir) {
    if ((Get-Item -LiteralPath $deployDir).Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw 'Paketordner darf kein Verweis sein.' }
    Remove-Item -LiteralPath $deployDir -Recurse -Force
}
New-Item -ItemType Directory -Path "$deployDir\php-api" | Out-Null
Copy-Item -Path "$projectRoot\dist\*" -Destination $deployDir -Recurse -Force
# Die API liest daraus, welche Kalibrierung und welches Gebiet gelten - wie der Browser.
# Beide Dateien bringt der Build in dist/ mit.
Copy-Item -Path "$projectRoot\configuration.js" -Destination $deployDir -Force
foreach ($file in $apiFiles) {
    Copy-Item -Path (Join-Path $PSScriptRoot $file) -Destination "$deployDir\php-api" -Force
}
[System.IO.File]::WriteAllText((Join-Path $deployDir 'version.txt'), $release, (New-Object System.Text.UTF8Encoding $false))

$envValues = Read-Env (Join-Path $projectRoot ".env")
$configLocal = "$deployDir\php-api\config.local.php"
$fehlend = @("STRATO_DB_HOST", "STRATO_DB_NAME", "STRATO_DB_USER", "STRATO_DB_PASSWORD") | Where-Object { !$envValues[$_] }
if ($fehlend.Count -eq 0) {
    Write-ConfigLocal $envValues $configLocal
} elseif ($fehlend.Count -lt 4) {
    Write-Host "In .env fehlt: $($fehlend -join ', ')" -ForegroundColor Red
    exit 1
}

$manifest = @{}
Get-ChildItem -LiteralPath $deployDir -Recurse -File -Force | ForEach-Object {
    $relative = $_.FullName.Substring($deployDir.Length + 1).Replace('\', '/')
    $manifest[$relative] = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
}
$manifestFile = Join-Path $deployRoot "$release-upload.json"
[System.IO.File]::WriteAllText($manifestFile, ($manifest | ConvertTo-Json), (New-Object System.Text.UTF8Encoding $false))

# Wie bei senioren-luebars.berlin: ein komprimierter Transfer statt scp fuer jede Datei.
# Windows-bsdtar vermeidet die Laufwerksbuchstaben-Probleme von Git-/MSYS-tar.
$tar = Join-Path $env:SystemRoot 'System32/tar.exe'
if (!(Test-Path -LiteralPath $tar)) { $tar = 'tar.exe' }
$archive = Join-Path $deployRoot "$release.tar.gz"
$helperFile = Join-Path $deployRoot "helper-$release.php"
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'deploy-release.php') -Destination $helperFile
& $tar --format ustar -czf $archive -C $deployRoot 'wahlassistent' "$release-upload.json" "helper-$release.php"
Assert-Success 'Deploy-Archiv konnte nicht erstellt werden.'
Write-Host ("Archiv: {0:N0} KB" -f ((Get-Item -LiteralPath $archive).Length / 1KB)) -ForegroundColor DarkGray

if ($SkipUpload) {
    Write-Host "Upload uebersprungen. Archiv liegt in $archive" -ForegroundColor Yellow
    exit 0
}

Write-Host "Lade Archiv fuer Version $release hoch..." -ForegroundColor Cyan
ssh -p $Port @sshOpt "${User}@${Server}" "mkdir -p '$remoteState/releases' && test ! -e '$remoteRelease' && mkdir '$remoteTransfer'"
Assert-Success 'Transferverzeichnis konnte nicht angelegt werden.'
scp -P $Port @sshOpt $archive "${User}@${Server}:$remoteArchive"
Assert-Success 'Upload abgebrochen; die laufende Version bleibt unveraendert.'
$prepare = "tar -xzf '$remoteArchive' -C '$remoteTransfer' && " +
    "mv '$remoteTransfer/wahlassistent' '$remoteRelease' && " +
    "mv '$remoteTransfer/$release-upload.json' '$remoteState/$release-upload.json' && " +
    "mv '$remoteTransfer/helper-$release.php' '$remoteHelper' && rmdir '$remoteTransfer' && rm -- '$remoteArchive' && " +
    "find '$remoteRelease' -type d -exec chmod 755 {} \; && find '$remoteRelease' -type f -exec chmod 644 {} \; && "
Invoke-Release 'activate' $prepare
try { Test-Live $release }
catch {
    $failure = $_
    Write-Host 'HTTP-Pruefung fehlgeschlagen; stelle die vorherige Version wieder her.' -ForegroundColor Yellow
    Invoke-Release 'restore'
    throw "Deployment zurueckgenommen: $failure"
}
Write-Host "Version geprueft: $BaseUrl/controlcenter/" -ForegroundColor Green
