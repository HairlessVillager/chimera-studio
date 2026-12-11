#!/usr/bin/env bash
# Build the engine for the browser and gather what the page serves from upstream.
# Output goes to web/public/gen/ (a build product: gitignored, never edited).
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
upstream="${CHIMERA_UPSTREAM:-$here/chimera-vocal-synth}"
# The engine is a git submodule, so after a plain clone the directory exists but is empty.
if [ ! -f "$upstream/public/data/mandarin.txt.gz" ]; then
  echo "The upstream engine is not checked out at $upstream." >&2
  echo "It is a git submodule: run 'git submodule update --init' (or clone with --recurse-submodules)." >&2
  exit 1
fi
cd "$here"
cargo build -p studio-wasm --release --target wasm32-unknown-unknown
gen="$here/web/public/gen"
mkdir -p "$gen"
cp target/wasm32-unknown-unknown/release/studio_wasm.wasm "$gen/studio.wasm"
# the Mandarin lexicon and its licence, straight from upstream
cp "$upstream/public/data/mandarin.txt.gz" "$gen/mandarin.txt.gz"
cp "$upstream/public/data/MANDARIN-PINYIN-LICENSE.txt" "$gen/MANDARIN-PINYIN-LICENSE.txt"
cp "$upstream/public/data/CMUDICT-LICENSE.txt" "$gen/CMUDICT-LICENSE.txt"
cp "$upstream/LICENSE" "$gen/CHIMERA-LICENSE.txt"
echo "web/public/gen: $(du -h "$gen/studio.wasm" | cut -f1) wasm"
