import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// A static site: relative paths, so dist/ works from any folder or host.
export default defineConfig({
  base: "./",
  worker: { format: "es" },
  build: { target: "es2022" },
  server: {
    fs: { allow: [fileURLToPath(new URL(".", import.meta.url)), fileURLToPath(new URL("../chimera-vocal-synth/src", import.meta.url))] },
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
