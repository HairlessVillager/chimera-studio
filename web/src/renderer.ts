/**
 * Background rendering: one worker analyses the project (phrases, lyric readings), a pool renders
 * phrases. Renders are cached by their request (the engine is deterministic and each phrase starts
 * from silence), so an edit re-renders only the phrases it changed.
 *
 * The studio has two rendering modes over that one pipeline:
 * - "live" plays each phrase through the audio worklet as it streams, synthesizing during playback;
 * - "offline" renders every phrase to PCM in the worker pool and plays the finished mix.
 * Offline renders and exports share a phrase's job: whichever asks first, the other waits on it.
 */
import type { Analysis, Project, Rendered } from "./model.ts";
import type { Studio } from "./wasm.ts";
import type { ToWorker } from "./worker.ts";

export type RenderMode = "live" | "offline";

type FromWorker =
  | { type: "ready" }
  | { type: "analysis"; id: number; analysis: Analysis; previews: ReturnType<Studio["preview"]>[] }
  | { type: "rendered"; id: number; result: Rendered }
  | { type: "error"; id: number; message: string };

interface Job {
  key: string;
  id: number;
}

/** A phrase's render, while it runs: playback (offline mode) or an export waits on it. */
interface Request {
  promise: Promise<Rendered>;
  resolve: (result: Rendered) => void;
  reject: (error: Error) => void;
  /** an export asked for it: leaving offline mode must not cancel it */
  exported: boolean;
}

const CACHE_LIMIT = 96;

export class Renderer {
  analysis: Analysis | null = null;
  /** Set with setMode: it starts or stops the offline render, not just a label. */
  mode: RenderMode = "live";
  /** each phrase's request, as JSON (its cache key) */
  private keys: string[] = [];
  private cache = new Map<string, Rendered>();
  /** Plans and reference curves, available before any audio has been rendered. */
  previews: ReturnType<Studio["preview"]>[] = [];
  private traces = new Map<string, Pick<Rendered, "f0" | "voicing" | "rate">>();
  module!: WebAssembly.Module;
  exporting = false;
  private exportKeys: string[] = [];

  private queue: Job[] = [];
  private requests = new Map<string, Request>();
  private pending = new Set<string>();
  private analyst!: Worker;
  private pool: Worker[] = [];
  private idle: Worker[] = [];
  private nextId = 1;
  private analysisId = 0;
  private analyzing = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  error = "";
  /** called whenever the analysis, a phrase's render or the mode changes */
  onChange: () => void = () => {};

  async init(base: string): Promise<void> {
    const [wasm, lexicon] = await Promise.all([
      WebAssembly.compileStreaming(fetch(`${base}gen/studio.wasm`, { cache: "no-cache" })),
      fetch(`${base}gen/mandarin.txt.gz`).then((r) => {
        if (!r.ok) throw new Error(`mandarin.txt.gz: ${r.status}`);
        return r.arrayBuffer();
      }),
    ]);
    this.module = wasm;
    this.analyst = this.makeWorker();
    await new Promise<void>((resolve, reject) => {
      this.analyst.onmessage = (e: MessageEvent<FromWorker>) =>
        e.data.type === "ready" ? resolve() : reject(new Error(e.data.type === "error" ? e.data.message : "Analysis worker failed"));
      this.analyst.onerror = e => reject(new Error(e.message));
      this.analyst.postMessage({ type: "init", wasm, lexicon } satisfies ToWorker, [lexicon]);
    });
    this.analyst.onmessage = (e: MessageEvent<FromWorker>) => this.fromAnalyst(e.data);
  }

  private makeWorker() {
    return new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  }

  /** The render workers start on demand: live playback does not need them until an export. */
  private startPool() {
    // the switch can be clicked while the engine is still compiling: start the workers later
    if (this.pool.length || !this.module) return;
    const count = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
    this.pool = Array.from({ length: count }, () => this.makeWorker());
    for (const w of this.pool) {
      w.onmessage = (e: MessageEvent<FromWorker>) => {
        if (e.data.type !== "ready") this.fromPool(w, e.data);
      };
      w.onerror = e => this.fromPool(w, { type: "error", id: -1, message: e.message });
      w.postMessage({ type: "init", wasm: this.module } satisfies ToWorker);
      this.idle.push(w);
    }
  }

  get threads(): number {
    return this.pool.length;
  }

  /** Switch rendering modes. Offline starts rendering every phrase; live drops those jobs. */
  setMode(mode: RenderMode): void {
    const changed = this.mode !== mode;
    this.mode = mode;
    if (changed) this.error = "";
    if (mode === "offline") {
      this.startPool();
      this.enqueueOffline();
    } else {
      this.dropPlaybackRequests();
    }
    this.pump();
    if (changed) this.onChange();
  }

  /** Edits update lyrics and playback plans. PCM is rendered ahead in offline mode only. */
  update(p: Project, delay = 120): void {
    if (this.timer) clearTimeout(this.timer);
    this.analyzing = true;
    this.error = "";
    this.onChange();
    this.analysisId = this.nextId++;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.analyst.postMessage({ type: "analyze", id: this.analysisId, project: p } satisfies ToWorker);
    }, delay);
  }

  /** The score is analysed: playback plans and export requests can be made. */
  get ready(): boolean {
    return !!this.analysis && !this.analyzing;
  }

  /** Playback can start: offline mode also needs every phrase's PCM. */
  get playbackReady(): boolean {
    if (!this.ready) return false;
    return this.mode === "live" || this.keys.every(key => this.cache.has(key));
  }

  phrase(i: number) {
    return this.cache.get(this.keys[i]) ?? this.traces.get(this.keys[i]);
  }

  recordPitch(i: number, time: number, hz: number, voicing: number) {
    if (!this.playbackReady || !this.previews[i]) return;
    const key = this.keys[i];
    let trace = this.traces.get(key);
    if (!trace) {
      const rate = 30;
      const frames = Math.ceil(this.previews[i].live.duration * rate) + 1;
      trace = { rate, f0: new Float32Array(frames), voicing: new Float32Array(frames) };
      this.traces.set(key, trace);
    }
    const frame = Math.round(time * trace.rate);
    trace.f0[frame] = hz;
    trace.voicing[frame] = voicing;
  }

  /** Phrase i's render, or the one it had before the current re-render (for the default line). */
  last(i: number) {
    return this.cache.get(this.keys[i]) ?? this.previews[i]?.display;
  }

  /** phrases rendered / phrases in the project */
  progress(): { done: number; total: number } {
    const keys = this.exporting ? this.exportKeys : this.keys;
    return { done: keys.filter(k => this.cache.has(k)).length, total: keys.length };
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
    this.analysis = m.analysis;
    this.previews = m.previews;
    this.keys = m.analysis.phrases.map((p) => JSON.stringify(p.request));
    const wanted = new Set(this.keys);
    this.trim(wanted);
    for (const key of this.traces.keys()) if (!wanted.has(key)) this.traces.delete(key);
    this.enqueueOffline();
    this.onChange();
  }

  /** Ask for every phrase's PCM: an edit only renders the phrases it changed. */
  private enqueueOffline(): void {
    if (this.mode !== "offline" || !this.analysis) return;
    this.startPool();
    const wanted = new Set(this.keys);
    for (const [key, request] of this.requests) {
      if (request.exported || wanted.has(key)) continue;
      this.requests.delete(key);
      this.queue = this.queue.filter(job => job.key !== key);
    }
    for (const key of this.keys) {
      if (this.cache.has(key)) continue;
      void this.request(key, false).catch(() => {});
    }
    this.pump();
  }

  /** Back to live: jobs that only offline playback asked for are no longer needed. */
  private dropPlaybackRequests(): void {
    for (const [key, request] of this.requests) {
      if (!request.exported) this.requests.delete(key);
    }
    this.queue = this.queue.filter(job => this.requests.has(job.key));
  }

  /** The phrase's render, starting one if needed; the same job serves playback and export. */
  private request(key: string, forExport: boolean): Promise<Rendered> {
    const cached = this.cache.get(key);
    if (cached) return Promise.resolve(cached);
    let request = this.requests.get(key);
    if (!request) {
      let resolve!: (result: Rendered) => void;
      let reject!: (error: Error) => void;
      const promise = new Promise<Rendered>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      request = { promise, resolve, reject, exported: false };
      this.requests.set(key, request);
      this.queue.push({ key, id: this.nextId++ });
    }
    if (forExport) request.exported = true;
    return request.promise;
  }

  async exportSong(fs: number): Promise<Float32Array | undefined> {
    if (this.exporting || !this.ready) return;
    this.startPool();
    this.error = "";
    this.exporting = true;
    // Keep an immutable snapshot while the editor continues to accept changes.
    const analysis = this.analysis!;
    const keys = this.keys;
    this.exportKeys = keys;
    this.onChange();
    try {
      const requests = new Map<string, Promise<Rendered>>();
      for (const key of keys) {
        if (!requests.has(key)) requests.set(key, this.request(key, true));
      }
      this.pump();
      const phrases = await Promise.all(keys.map(key => requests.get(key)!));
      return this.mix(fs, analysis, phrases);
    } catch (err) {
      this.error = String(err);
      return undefined;
    } finally {
      this.exporting = false;
      this.exportKeys = [];
      this.trim(new Set(this.keys));
      this.enqueueOffline();
      this.onChange();
    }
  }

  /** Offline playback: the whole song, once every phrase has been rendered. */
  mixAll(fs: number): { samples: Float32Array; origin: number } {
    const analysis = this.analysis;
    if (!analysis || !analysis.phrases.length) return { samples: new Float32Array(0), origin: 0 };
    const phrases: Rendered[] = [];
    for (const key of this.keys) {
      const rendered = this.cache.get(key);
      if (!rendered) return { samples: new Float32Array(0), origin: 0 };
      phrases.push(rendered);
    }
    return { samples: this.mix(fs, analysis, phrases), origin: Math.min(0, ...analysis.phrases.map(p => p.start)) };
  }

  private fromPool(w: Worker, m: FromWorker): void {
    const slot = w as Worker & { job?: Job };
    const job = slot.job;
    if (!job) return;
    slot.job = undefined;
    this.pending.delete(job.key);
    const request = this.requests.get(job.key);
    if (m.type === "rendered") {
      this.cache.set(job.key, m.result);
      if (request) {
        this.requests.delete(job.key);
        request.resolve(m.result);
      }
    } else {
      const error = new Error(m.type === "error" ? m.message : "Unexpected render reply");
      this.error = error.message;
      if (request) {
        this.requests.delete(job.key);
        request.reject(error);
      }
    }
    this.idle.push(w);
    this.pump();
    this.onChange();
  }

  private pump(): void {
    while (this.idle.length && this.queue.length) {
      const job = this.queue.shift()!;
      if (this.cache.has(job.key) || this.pending.has(job.key) || !this.requests.has(job.key)) continue;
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
  private mix(fs: number, a: Analysis, phrases: Rendered[]): Float32Array {
    if (!a.phrases.length) return new Float32Array(0);
    const origin = Math.min(0, ...a.phrases.map((p) => p.start));
    let end = 0;
    const parts: { off: number; audio: Float32Array }[] = [];
    a.phrases.forEach((p, i) => {
      const r = phrases[i];
      const off = Math.round((p.start - origin) * fs);
      parts.push({ off, audio: r.audio });
      end = Math.max(end, off + r.audio.length);
    });
    const out = new Float32Array(end);
    for (const { off, audio } of parts) {
      for (let i = 0; i < audio.length; i++) out[off + i] += audio[i];
    }
    return out;
  }
}
