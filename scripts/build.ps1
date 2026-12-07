# Build the static site into web\dist.
# Equivalent to `cd web && bun run build`, plus a check of the files the page needs.
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "env.ps1")

Assert-Toolchain

if (-not (Test-Path (Join-Path $Web "node_modules"))) {
    Write-Host "installing web dependencies (bun install)..."
    Push-Location $Web
    try { & $BunExe install } finally { Pop-Location }
}

Push-Location $Web
try {
    & $BunExe run build
    if ($LASTEXITCODE -ne 0) { throw "bun run build failed (exit $LASTEXITCODE)" }
} finally { Pop-Location }

$required = @("index.html", "demo.json", "gen\studio.wasm", "gen\mandarin.txt.gz")
foreach ($rel in $required) {
    if (-not (Test-Path (Join-Path $Dist $rel))) { throw "build output is missing $rel" }
}
$files = @(Get-ChildItem $Dist -Recurse -File)
$mb = [math]::Round((($files | Measure-Object -Property Length -Sum).Sum) / 1MB, 1)
Write-Host ""
Write-Host "static site: $Dist"
Write-Host "  $($files.Count) files, $mb MB"
Write-Host "preview:     pwsh scripts/preview.ps1  ->  http://127.0.0.1:5319/"
