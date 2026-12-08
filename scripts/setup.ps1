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
$upstreamManifest = Join-Path $Root "chimera-vocal-synth\crates\chimera\Cargo.toml"
if (-not (Test-Path $upstreamManifest)) {
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
        throw "The upstream engine is a git submodule and is not checked out, and git is not on PATH to fetch it (see README > 环境准备)."
    }
    Write-Host "fetching the upstream submodule..."
    Push-Location $Root
    try { & git submodule update --init chimera-vocal-synth } finally { Pop-Location }
    if (-not (Test-Path $upstreamManifest)) {
        throw "git submodule update --init did not produce chimera-vocal-synth\crates\chimera\Cargo.toml (see README > 环境准备)."
    }
}
Write-Host "chimera-vocal-synth: ok"

Write-Host "== vendored crates =="
# Optional: without vendor\ (and the .cargo\config.toml that points at it) Cargo just fetches
# from crates.io, so a fresh clone can build online. Offline machines need it, so warn loudly.
if (-not (Test-Path (Join-Path $Root "vendor"))) {
    Write-Warning "vendor\ is missing, so offline builds are unavailable; Cargo will fetch from crates.io. To regenerate it, move .cargo\config.toml aside and run 'cargo vendor --locked vendor' (see README > 环境准备)."
} else {
    Write-Host "vendor: ok"
}

Write-Host "== web dependencies =="
Push-Location $Web
try { & $BunExe install } finally { Pop-Location }

Write-Host ""
Write-Host "setup complete."
Write-Host "  dev server:   pwsh scripts/dev.ps1    -> http://127.0.0.1:5318/"
Write-Host "  static build: pwsh scripts/build.ps1  -> web\dist\"
