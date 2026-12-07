import { defineConfig } from "vite";

// A static site: relative paths, so dist/ works from any folder or host.
export default defineConfig({
  base: "./",
  worker: { format: "es" },
  build: { target: "es2022" },
});
