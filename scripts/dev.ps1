# Start the dev server on Windows using the Bun bundled in .tools/.
# Equivalent to `cd web && bun run dev`, but works from a fresh shell without Bun on PATH.
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "env.ps1")

Assert-Toolchain

if (-not (Test-Path (Join-Path $Web "node_modules"))) {
    Write-Host "installing web dependencies (bun install)..."
    Push-Location $Web
    try { & $BunExe install } finally { Pop-Location }
}

Push-Location $Web
try { & $BunExe run dev } finally { Pop-Location }
