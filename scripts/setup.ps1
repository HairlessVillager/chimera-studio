# One-time Windows setup: check the toolchain, add the wasm target, install web dependencies.
# It does not touch the upstream checkout or vendor\: those are reported with the fix if missing.
$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "env.ps1")

Write-Host "== Rust =="
if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    throw "cargo not found. Install Rust 1.89+ from https://rustup.rs and reopen the shell."
}
if (Get-Command rustup -ErrorAction SilentlyContinue) {
    $targets = @(& rustup target list --installed 2>$null)
    if ($targets -notcontains "wasm32-unknown-unknown") {
        Write-Host "adding the wasm32-unknown-unknown target..."
        & rustup target add wasm32-unknown-unknown
        if ($LASTEXITCODE -ne 0) { throw "rustup target add failed" }
    } else {
        Write-Host "wasm32-unknown-unknown: installed"
    }
} else {
    Write-Warning "rustup not found; make sure the wasm32-unknown-unknown target is installed."
}

Write-Host "== upstream engine =="
if (-not (Test-Path (Join-Path $Root "chimera-vocal-synth\crates\chimera\Cargo.toml"))) {
    throw "Upstream engine not found at chimera-vocal-synth\. Cargo.toml depends on chimera-vocal-synth\crates\chimera; place the upstream checkout there (see README > 环境准备)."
}
Write-Host "chimera-vocal-synth: ok"

Write-Host "== vendored crates =="
if (-not (Test-Path (Join-Path $Root "vendor"))) {
    throw "vendor\ is missing. Regenerate it with 'cargo vendor --locked vendor' and temporarily move .cargo\config.toml aside first (see README > 环境准备)."
}
Write-Host "vendor: ok"

Write-Host "== web dependencies =="
Push-Location $Web
try { & $BunExe install } finally { Pop-Location }

Write-Host ""
Write-Host "setup complete."
Write-Host "  dev server:   pwsh scripts/dev.ps1    -> http://127.0.0.1:5318/"
Write-Host "  static build: pwsh scripts/build.ps1  -> web\dist\"
