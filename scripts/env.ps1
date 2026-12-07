# Shared environment for the Windows helper scripts (dot-source it, do not run it).
# Sets up Bun, keeps its cache inside the repo, and provides the toolchain checks.
$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$Web = Join-Path $Root "web"
$Dist = Join-Path $Web "dist"

# Bun: the copy in .tools\ wins, then whatever is on PATH.
$BunDir = Join-Path $Root ".tools\bun"
$BunExe = Join-Path $BunDir "bun.exe"
if (Test-Path $BunExe) {
    $env:PATH = "$BunDir;$env:PATH"
} else {
    $cmd = Get-Command bun -ErrorAction SilentlyContinue
    if (-not $cmd) {
        throw "Bun not found. Put bun.exe in .tools\bun\ or install Bun 1.4+ from https://bun.sh (see README > 环境准备)."
    }
    $BunExe = $cmd.Source
}
# Keep Bun's cache inside the workspace instead of %USERPROFILE%\.bun.
$env:BUN_INSTALL_CACHE_DIR = Join-Path $Root ".bun-cache"

# The Rust toolchain, the wasm target, the upstream engine and the vendored crates.
function Assert-Toolchain {
    if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
        throw "cargo not found. Install Rust 1.89+ from https://rustup.rs and reopen the shell."
    }
    if (Get-Command rustup -ErrorAction SilentlyContinue) {
        $targets = @(& rustup target list --installed 2>$null)
        if ($targets -notcontains "wasm32-unknown-unknown") {
            throw "The wasm32-unknown-unknown target is missing. Run: rustup target add wasm32-unknown-unknown"
        }
    } else {
        Write-Warning "rustup not found; make sure rustc can target wasm32-unknown-unknown."
    }
    if (-not (Test-Path (Join-Path $Root "chimera-vocal-synth\crates\chimera\Cargo.toml"))) {
        throw "Upstream engine not found at chimera-vocal-synth\. Cargo.toml depends on chimera-vocal-synth\crates\chimera (see README > 环境准备)."
    }
    if (-not (Test-Path (Join-Path $Root "vendor"))) {
        Write-Warning "vendor\ is missing, so the offline crates are unavailable. See README > 环境准备 for how to regenerate it."
    }
}
