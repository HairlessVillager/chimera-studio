/// <reference lib="webworker" />
/**
 * A render worker: one engine instance. Analyses projects and renders phrases on request. If the
 * engine traps (a bug), the instance is rebuilt for the next request.
 */
import { Studio, gunzip } from "./wasm.ts";
import type { Project } from "./model.ts";

export type ToWorker =
  | { type: "init"; wasm: WebAssembly.Module; lexicon?: ArrayBuffer }
  | { type: "analyze"; id: number; project: Project }
  | { type: "render"; id: number; request: string };

declare const self: DedicatedWorkerGlobalScope;

let module: WebAssembly.Module | null = null;
let plans = new Map<string, ReturnType<Studio["preview"]>>();
let lexicon = "";
let studio: Studio | null = null;

function engine(): Studio {
  if (!studio) {
    studio = new Studio(module!);
    if (lexicon) studio.loadLexicon(lexicon);
  }
  return studio;
}

self.onmessage = async (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  try {
    if (m.type === "init") {
      module = m.wasm;
      if (m.lexicon) lexicon = await gunzip(m.lexicon);
      engine();
      self.postMessage({ type: "ready" });
    } else if (m.type === "analyze") {
      const analysis = engine().analyze(m.project);
      const next = new Map<string, ReturnType<Studio["preview"]>>();
      const previews = analysis.phrases.map(p => {
        const key = JSON.stringify(p.request);
        const preview = next.get(key) ?? plans.get(key) ?? engine().preview(key);
        next.set(key, preview);
        return preview;
      });
      plans = next;
      self.postMessage({ type: "analysis", id: m.id, analysis, previews });
    } else if (m.type === "render") {
      const r = engine().render(m.request);
      self.postMessage(
        { type: "rendered", id: m.id, result: r },
        [r.audio.buffer, r.f0.buffer, r.voicing.buffer, r.level.buffer, r.defaultF0.buffer, ...r.artic.map((a) => a.buffer), ...r.defaultArtic.map((a) => a.buffer)],
      );
    }
  } catch (err) {
    studio = null;
    self.postMessage({ type: "error", id: "id" in m ? m.id : -1, message: String(err) });
  }
};
