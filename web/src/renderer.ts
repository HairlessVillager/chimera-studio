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
  /** the lane whose default is rendered (see `watch`), if any */
  private baseLane: string | null = null;
  /**
   * each phrase's request without the watched lane's curve, as JSON: its render is the phrase's
   * default for that lane. The same key as the phrase's own when it has no such curve, and
   * unchanged by that lane's edits, so it costs a render only when needed.
   */
  private baseKeys: string[] = [];
  /** each phrase's last finished default render's key, drawn while an edit re-renders it */
  private shownBase: (string | undefined)[] = [];
  private pending = new Set<string>();
  private queue: Job[] = [];
  private analyst!: Worker;
  private pool: Worker[] = [];
  private idle: Worker[] = [];
  private nextId = 1;
  private analysisId = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  error = "";
  /** called whenever the analysis or a phrase's render changes */
  onChange: () => void = () => {};

  async init(base: string): Promise<void> {
    const [wasm, lexicon] = await Promise.all([
      WebAssembly.compileStreaming(fetch(`${base}gen/studio.wasm`)),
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
    this.timer = setTimeout(() => {
      this.timer = null;
      this.analysisId = this.nextId++;
      this.analyst.postMessage({ type: "analyze", id: this.analysisId, project: p } satisfies ToWorker);
    }, delay);
  }

  phrase(i: number): Rendered | undefined {
    return this.cache.get(this.keys[i]);
  }

  /**
   * Render each phrase without lane `id`'s curve too (its default), or nothing more (null); the
   * last call wins. Defaults render after the phrases themselves.
   */
  watch(id: string | null): void {
    if (id === this.baseLane) return;
    this.baseLane = id;
    this.planBase(() => undefined);
    this.pump();
    this.onChange();
  }

  /** Phrase i without the watched lane's curve (while that re-renders, the previous one, if any). */
  base(i: number): Rendered | undefined {
    const k = this.cache.has(this.baseKeys[i]) ? this.baseKeys[i] : this.shownBase[i];
    return k === undefined ? undefined : this.cache.get(k);
  }

  /** phrases rendered / phrases in the project */
  progress(): { done: number; total: number } {
    return { done: this.keys.filter((k) => this.cache.has(k)).length, total: this.keys.length };
  }

  private fromAnalyst(m: FromWorker): void {
    if (m.type === "error") {
      this.error = m.message;
      this.onChange();
      return;
    }
    if (m.type !== "analysis" || m.id !== this.analysisId) return;
    this.error = "";
    const old = this.analysis?.phrases ?? [];
    const oldBase = this.baseKeys.map((k, i) => (this.cache.has(k) ? k : this.shownBase[i]));
    this.analysis = m.analysis;
    this.keys = m.analysis.phrases.map((p) => JSON.stringify(p.request));
    // a phrase that is still the same phrase (start, notes) keeps showing its last default
    this.planBase((i) => {
      const o = old[i], p = m.analysis.phrases[i];
      return o && o.start === p.start && o.notes.join() === p.notes.join() ? oldBase[i] : undefined;
    });
    this.pump();
    this.onChange();
  }

  /** Work out the defaults' keys (`carry`: what to show for phrase i until its default is in), and queue. */
  private planBase(carry: (i: number) => string | undefined): void {
    const phrases = this.analysis?.phrases ?? [];
    const lane = this.baseLane;
    this.baseKeys = phrases.map((p, i) => {
      const r = p.request as { curves?: Record<string, unknown> };
      if (lane === null || !r.curves || !(lane in r.curves)) return this.keys[i];
      const curves = { ...r.curves };
      delete curves[lane];
      return JSON.stringify({ ...r, curves });
    });
    this.shownBase = this.baseKeys.map((k, i) => (this.cache.has(k) ? k : carry(i)));
    const wanted = new Set([...this.keys, ...this.baseKeys]);
    // drop queued work nobody needs any more, then queue what isn't rendered or on its way: the
    // phrases first, their defaults after
    this.queue = this.queue.filter((j) => wanted.has(j.key));
    const queued = new Set(this.queue.map((j) => j.key));
    for (const k of [...this.keys, ...this.baseKeys]) {
      if (!this.cache.has(k) && !this.pending.has(k) && !queued.has(k)) {
        this.queue.push({ key: k, id: this.nextId++ });
        queued.add(k);
      }
    }
    // phrases go ahead of defaults queued earlier
    const phrase = new Set(this.keys);
    this.queue.sort((x, y) => Number(!phrase.has(x.key)) - Number(!phrase.has(y.key)));
    this.trim(wanted);
  }

  private fromPool(w: Worker, m: FromWorker): void {
    const job = (w as Worker & { job?: Job }).job;
    (w as Worker & { job?: Job }).job = undefined;
    if (job) this.pending.delete(job.key);
    if (m.type === "rendered" && job) {
      this.cache.set(job.key, m.result);
      this.baseKeys.forEach((k, i) => k === job.key && (this.shownBase[i] = k));
    }
    else if (m.type === "error") this.error = m.message;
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
      if (!wanted.has(k) && !this.shownBase.includes(k)) this.cache.delete(k);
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
