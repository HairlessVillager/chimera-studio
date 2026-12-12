import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

// Vite and Rollup name modules with forward slashes on every platform; a path with backslashes
// returned from `resolveId` would be a second copy of the same file (and so a second engine
// instance, which is exactly what the head must not get).
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url)).replace(/\\/g, "/");

// The head in the piano roll's corner is upstream's own: `src/ui/render/anatomy3d.ts` and the
// modules it draws with. Two things it expects are not on the Studio's side:
//
// - `three`, which lives in web/node_modules and so is not on the path from the submodule. The
//   aliases below resolve it from there, `addons/` included.
// - its engine facade (`src/wasm/chimera.ts`), which fetches `chimera.wasm`. The Studio's wasm is
//   the same engine and already compiled, so `studio-avatar-engine` replaces that one import with
//   `src/avatar/engine.ts`: upstream's modules then call the engine through the Studio's module,
//   and no second wasm is fetched. Only the import from the upstream engine facade is replaced;
//   upstream itself stays as it is.
const avatarEngine = here("./src/avatar/engine.ts");
const three = here("./node_modules/three");
const studioAvatarEngine: Plugin = {
  name: "studio-avatar-engine",
  enforce: "pre",
  resolveId(source, importer) {
    const from = importer?.replace(/\\/g, "/") ?? "";
    if (source === "./chimera.ts" && from.includes("chimera-vocal-synth/src/wasm/")) return avatarEngine;
    return null;
  },
};

// A static site: relative paths, so dist/ works from any folder or host.
export default defineConfig({
  base: "./",
  worker: { format: "es" },
  // the head's own chunk carries three (loaded only when the head starts); the editor's chunks
  // stay well under this, so the default 500 kB warning would only be about the lazy one
  build: { target: "es2022", chunkSizeWarningLimit: 650 },
  plugins: [studioAvatarEngine],
  resolve: {
    alias: [
      { find: /^three$/, replacement: `${three}/build/three.module.js` },
      { find: /^three\/addons\/(.*)$/, replacement: `${three}/examples/jsm/$1` },
    ],
  },
  server: {
    fs: { allow: [here("."), here("../chimera-vocal-synth/src")] },
    watch: {
      // On Windows a watch on a file that is momentarily locked fails with EBUSY, and that
      // error is fatal: the whole dev server exits. Two things put such files in the tree:
      // editors writing temp/backup files next to the file they save (`editor.ts~RF1a2b.TMP`,
      // `~$notes.docx`) and Bun, which drops a `<script>.<pid>.<uuid>.tmpdir/` beside a script
      // it runs (`bun tools/e2e.ts`). Both patterns are ignored here, with Vite's own defaults
      // restated because an explicit `ignored` replaces them.
      ignored: [
        "**/.git/**",
        "**/node_modules/**",
        // editor lore: Windows temp files, vim swap files, Office lock files
        "**/*.TMP",
        "**/*.tmp",
        "**/*~RF*",
        "**/~$*",
        "**/*.swp",
        "**/*.swx",
        // Bun's per-run script scratch dir
        "**/*.tmpdir",
        "**/*.tmpdir/**",
      ],
    },
  },
});
