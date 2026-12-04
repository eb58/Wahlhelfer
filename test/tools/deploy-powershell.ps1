$ErrorActionPreference = 'Stop'

# Nur die Funktionen laden, niemals den eigentlichen Deploy-Ablauf ausfuehren.
$path = Join-Path $PSScriptRoot '../../server/deploy.ps1'
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($path, [ref]$null, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
$ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $false) |
    ForEach-Object { Invoke-Expression $_.Extent.Text }

$Server = 'test.invalid'
$User = 'test'
$Port = 22
$sshOpt = @()
$remoteHelper = 'helper.php'
$Webroot = 'web'
$AppPath = 'app'
$release = 'testversion'
$BaseUrl = 'https://test.invalid/app'
$script:fakeExit = 0
$script:fakeOutput = @()
function ssh { $global:LASTEXITCODE = $script:fakeExit; $script:fakeOutput }

function Assert-Fails([scriptblock] $action, [string] $expected) {
    $failure = $null
    try { & $action } catch { $failure = $_.Exception.Message }
    if (!$failure -or !$failure.Contains($expected)) { throw "Erwarteter Fehler fehlt: $expected ($failure)" }
}

# Genau der Fehler beim Hoster: Status 0 ohne ausgefuehrte Aktion ist kein Erfolg.
Assert-Fails { Invoke-Release 'activate' } 'nicht bestaetigt'
Assert-Fails { Invoke-Release 'restore' } 'nicht bestaetigt'
$script:fakeOutput = @('WAHLASSISTENT_DEPLOY_OK:activate:andere-version')
Assert-Fails { Invoke-Release 'activate' } 'nicht bestaetigt'
$script:fakeOutput = @('WAHLASSISTENT_DEPLOY_OK:activate:testversion')
Invoke-Release 'activate'
$script:fakeExit = 1
Assert-Fails { Invoke-Release 'activate' } 'fehlgeschlagen'

# Fehler sollen den angefragten Pfad nennen, nicht nur den Inhalt einer fremden 404-Seite.
function Invoke-WebRequest { throw 'Verbindung unterbrochen' }
Assert-Fails { Invoke-DeployRequest 'version.txt' } 'https://test.invalid/app/version.txt'
class DeployHttpFailure : System.Exception {
    [object] $Response
    DeployHttpFailure() : base('<html>Fremde Fehlerseite</html>') {
        $this.Response = [pscustomobject]@{ StatusCode = 404 }
    }
}
function Invoke-WebRequest { throw [DeployHttpFailure]::new() }
Assert-Fails { Invoke-DeployRequest 'version.txt' } 'HTTP 404'
try { Invoke-DeployRequest 'version.txt' } catch {
    if ($_.Exception.Message.Contains('<html>')) { throw 'HTML-Fehlerseite darf nicht als Fehlermeldung erscheinen.' }
}
Write-Host 'PowerShell: Aktionsbestaetigungen, Fehlerpfad und Syntax geprueft.'
