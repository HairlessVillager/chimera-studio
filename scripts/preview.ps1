# Serve the built site (web\dist) on http://127.0.0.1:5319.
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "env.ps1")

if (-not (Test-Path (Join-Path $Dist "index.html"))) {
    throw "web\dist is missing. Build it first: pwsh scripts/build.ps1"
}

Push-Location $Web
try { & $BunExe run preview } finally { Pop-Location }
