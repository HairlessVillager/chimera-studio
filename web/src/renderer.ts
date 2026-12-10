/**
 * Background rendering: one worker analyses the project (phrases, lyric readings), a pool renders
 * phrases. Renders are cached by their request (the engine is deterministic and each phrase starts
 * from silence), so an edit re-renders only the phrases it changed.
 */
import type { Analysis, Project, Rendered } from "./model.ts";
import type { ToWorker } from "./worker.ts";

type FromWorker =
  | { type: "ready" }
  | { type: "analysis"; id: number; analysis: Analysis }
  | { type: "rendered"; id: number; result: Rendered }
  | { type: "error"; id: number; message: string };

interface Job {
  key: string;
  id: number;
}

const CACHE_LIMIT = 96;

export class Renderer {
  analysis: Analysis | null = null;
  /** each phrase's request, as JSON (its cache key) */
  private keys: string[] = [];
  private cache = new Map<string, Rendered>();
  /** the last render shown for each phrase: the default line stays while a re-render runs */
  private shown: (Rendered | undefined)[] = [];
  private pending = new Set<string>();
  private queue: Job[] = [];
  private analyst!: Worker;
  private pool: Worker[] = [];
  private idle: Worker[] = [];
  private nextId = 1;
  private analysisId = 0;
  private analyzing = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  error = "";
  /** called whenever the analysis or a phrase's render changes */
  onChange: () => void = () => {};

  async init(base: string): Promise<void> {
    const [wasm, lexicon] = await Promise.all([
      WebAssembly.compileStreaming(fetch(`${base}gen/studio.wasm`, { cache: "no-cache" })),
      fetch(`${base}gen/mandarin.txt.gz`).then((r) => {
        if (!r.ok) throw new Error(`mandarin.txt.gz: ${r.status}`);
        return r.arrayBuffer();
      }),
    ]);
    const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
    const make = () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    const start = (w: Worker) =>
      new Promise<void>((resolve, reject) => {
        w.onmessage = (e: MessageEvent<FromWorker>) => (e.data.type === "ready" ? resolve() : reject(new Error((e.data as { message?: string }).message ?? "worker failed")));
        w.onerror = (e) => reject(new Error(e.message));
        w.postMessage({ type: "init", wasm, lexicon: lexicon.slice(0) } satisfies ToWorker);
      });
    this.analyst = make();
    this.pool = Array.from({ length: n }, make);
    await Promise.all([this.analyst, ...this.pool].map(start));
    this.analyst.onmessage = (e: MessageEvent<FromWorker>) => this.fromAnalyst(e.data);
    for (const w of this.pool) {
      w.onmessage = (e: MessageEvent<FromWorker>) => this.fromPool(w, e.data);
      this.idle.push(w);
    }
  }

  get threads(): number {
    return this.pool.length;
  }

  /** The project changed: analyse it (debounced) and render what changed. */
  update(p: Project, delay = 120): void {
    if (this.timer) clearTimeout(this.timer);
    this.analyzing = true;
    this.analysisId = this.nextId++;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.analyst.postMessage({ type: "analyze", id: this.analysisId, project: p } satisfies ToWorker);
    }, delay);
  }

  get playbackReady(): boolean {
    return !this.analyzing && !this.error && this.keys.every(k => this.cache.has(k));
  }

  phrase(i: number): Rendered | undefined {
    return this.cache.get(this.keys[i]);
  }

  /** Phrase i's render, or the one it had before the current re-render (for the default line). */
  last(i: number): Rendered | undefined {
    return this.phrase(i) ?? this.shown[i];
  }

  /** phrases rendered / phrases in the project */
  progress(): { done: number; total: number } {
    return { done: this.keys.filter((k) => this.cache.has(k)).length, total: this.keys.length };
  }

  private fromAnalyst(m: FromWorker): void {
    if (!("id" in m) || m.id !== this.analysisId) return;
    if (m.type === "error") {
      this.error = m.message;
      this.onChange();
      return;
    }
    if (m.type !== "analysis") return;
    this.analyzing = false;
    this.error = "";
    const old = this.analysis;
    const oldShown = this.shown;
    this.analysis = m.analysis;
    this.keys = m.analysis.phrases.map((p) => JSON.stringify(p.request));
    // keep showing a phrase's last render (for the default line) while its new one runs
    this.shown = m.analysis.phrases.map((p, i) => {
      const o = old?.phrases[i];
      return o && o.start === p.start && o.notes.join() === p.notes.join() ? oldShown[i] : undefined;
    });
    const wanted = new Set(this.keys);
    this.queue = this.queue.filter((j) => wanted.has(j.key));
    const queued = new Set(this.queue.map((j) => j.key));
    for (const k of this.keys) {
      if (!this.cache.has(k) && !this.pending.has(k) && !queued.has(k)) {
        this.queue.push({ key: k, id: this.nextId++ });
        queued.add(k);
      }
    }
    this.trim(wanted);
    this.pump();
    this.onChange();
  }

  private fromPool(w: Worker, m: FromWorker): void {
    const job = (w as Worker & { job?: Job }).job;
    (w as Worker & { job?: Job }).job = undefined;
    if (job) this.pending.delete(job.key);
    if (m.type === "rendered" && job) {
      this.cache.set(job.key, m.result);
      this.keys.forEach((k, i) => {
        if (k === job.key) this.shown[i] = m.result;
      });
    } else if (m.type === "error") this.error = m.message;
    this.idle.push(w);
    this.pump();
    this.onChange();
  }

  private pump(): void {
    while (this.idle.length && this.queue.length) {
      const job = this.queue.shift()!;
      if (this.cache.has(job.key) || this.pending.has(job.key)) continue;
      const w = this.idle.shift()!;
      (w as Worker & { job?: Job }).job = job;
      this.pending.add(job.key);
      w.postMessage({ type: "render", id: job.id, request: job.key } satisfies ToWorker);
    }
  }

  /** Keep the cache small: renders of the current phrases stay, older ones go first (undo hits the rest). */
  private trim(wanted: Set<string>): void {
    if (this.cache.size <= CACHE_LIMIT) return;
    for (const k of this.cache.keys()) {
      if (this.cache.size <= CACHE_LIMIT) break;
      if (!wanted.has(k)) this.cache.delete(k);
    }
  }

  /** The song so far: every rendered phrase mixed, from `origin` s. */
  mix(fs: number): { samples: Float32Array; origin: number } {
    const a = this.analysis;
    if (!a || !a.phrases.length) return { samples: new Float32Array(0), origin: 0 };
    const origin = Math.min(0, ...a.phrases.map((p) => p.start));
    let end = 0;
    const parts: { off: number; audio: Float32Array }[] = [];
    a.phrases.forEach((p, i) => {
      const r = this.phrase(i);
      if (!r) return;
      const off = Math.round((p.start - origin) * fs);
      parts.push({ off, audio: r.audio });
      end = Math.max(end, off + r.audio.length);
    });
    const out = new Float32Array(end);
    for (const { off, audio } of parts) {
      for (let i = 0; i < audio.length; i++) out[off + i] += audio[i];
    }
    return { samples: out, origin };
  }
}
