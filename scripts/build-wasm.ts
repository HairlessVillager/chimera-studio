#!/usr/bin/env bun
// Cross-platform version of build-wasm.sh: compile the engine for the browser and gather
// what the page serves from upstream. Output goes to web/public/gen/ (a build product:
// gitignored, never edited). Uses Bun's child_process + fs, so it runs on Windows too.
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(dirname(fileURLToPath(import.meta.url))); // scripts/..
const upstream = process.env.CHIMERA_UPSTREAM ?? join(here, "chimera-vocal-synth");
const gen = join(here, "web/public/gen");

const build = spawnSync(
  "cargo",
  ["build", "-p", "studio-wasm", "--release", "--target", "wasm32-unknown-unknown"],
  { cwd: here, stdio: "inherit" },
);
if (build.error) {
  console.error(`cargo failed to start: ${build.error.message}`);
  process.exit(1);
}
if (build.status !== 0) process.exit(build.status ?? 1);

await mkdir(gen, { recursive: true });
await copyFile(
  join(here, "target/wasm32-unknown-unknown/release/studio_wasm.wasm"),
  join(gen, "studio.wasm"),
);
// the Mandarin lexicon and its licence, straight from upstream
const copies: Array<[string, string]> = [
  ["public/data/mandarin.txt.gz", "mandarin.txt.gz"],
  ["public/data/MANDARIN-PINYIN-LICENSE.txt", "MANDARIN-PINYIN-LICENSE.txt"],
  ["LICENSE", "CHIMERA-LICENSE.txt"],
];
for (const [from, to] of copies) {
  await copyFile(join(upstream, from), join(gen, to));
}

const size = (await stat(join(gen, "studio.wasm"))).size;
console.log(`web/public/gen: ${(size / 1048576).toFixed(1)} MB wasm`);
