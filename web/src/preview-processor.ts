import { GESTURE_RECORD } from "../../chimera-vocal-synth/src/wasm/wire.ts";
import type { LivePhrase, Project } from "./model.ts";

declare const sampleRate: number;
declare const currentTime: number;
declare class AudioWorkletProcessor { readonly port: MessagePort }
declare function registerProcessor(name: string, ctor: unknown): void;

type Exports = { memory: WebAssembly.Memory } & Record<string, (...args: number[]) => number>;
export type Timeline = { start: number; plan: LivePhrase }[];
type Active = { index: number; handle: number; start: number; end: number; plan: LivePhrase; change: number };
const SOURCE = ["f0", "glide", "pressure", "breathiness", "tension", "fry", "roughness", "vibratoDepth", "vibratoRate", "drift", "voiced", "brightness"];

class PreviewProcessor extends AudioWorkletProcessor {
  private readonly x: Exports;
  private active: Active[] = [];
  private frame: number;
  private next = 0;
  private stopped = false;
  private blocks = 0;
  private readonly body: Project["body"];
  private readonly phrases: Timeline;

  constructor({ processorOptions: options }: { processorOptions: { module: WebAssembly.Module; from: number; body: Project["body"]; phrases: Timeline } }) {
    super();
    this.x = new WebAssembly.Instance(options.module, {}).exports as unknown as Exports;
    this.frame = Math.round(options.from * sampleRate);
    this.body = options.body;
    this.phrases = options.phrases;
    this.port.onmessage = () => { this.stopped = true; };
  }

  private source(h: number, patch: LivePhrase["initial"]) {
    const values = new Float64Array(this.x.memory.buffer, this.x.engine_values(h), 32);
    values.fill(NaN);
    for (let i = 0; i < SOURCE.length; i++) {
      const value = patch[SOURCE[i]];
      if (value !== undefined) values[i] = Number(value);
    }
    this.x.engine_set_source(h);
  }

  private enter(plan: LivePhrase, start: number, end: number) {
    const x = this.x, h = x.engine_new(sampleRate);
    x.engine_set_body(h, this.body.female, this.body.child);
    this.source(h, plan.initial);
    const offset = Math.max(0, this.frame - start) / sampleRate;
    const batch = 4000 * GESTURE_RECORD;
    for (let i = 0; i < plan.records.length; i += batch) {
      const records = plan.records.subarray(i, i + batch);
      new Uint8Array(x.memory.buffer, x.engine_records(h), records.length).set(records);
      x.engine_schedule(h, records.length / GESTURE_RECORD, -offset, 0);
    }
    let change = 0;
    while (change < plan.changes.length && plan.changes[change][0] <= offset) change++;
    if (change) this.source(h, plan.changes[change - 1][1]);
    this.active.push({ index: this.next - 1, handle: h, start, end, plan, change });
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]) {
    if (this.stopped) return false;
    const out = outputs[0][0];
    const limit = this.frame + out.length;
    if (!this.blocks) this.port.postMessage({ type: "started", time: currentTime });
    try {
      while (this.next < this.phrases.length) {
        const { start, plan } = this.phrases[this.next];
        const begin = Math.round(start * sampleRate);
        if (begin >= limit) break;
        this.next++;
        const end = begin + Math.round(plan.duration * sampleRate);
        if (end > this.frame) this.enter(plan, begin, end);
      }
      this.blocks++;
      let loudest = -1;
      let pose: Float64Array | undefined;
      for (let i = this.active.length - 1; i >= 0; i--) {
        const a = this.active[i];
        let pos = Math.max(this.frame, a.start);
        const end = Math.min(limit, a.end);
        while (pos < end) {
          const event = a.plan.changes[a.change];
          const when = event ? a.start + Math.round(event[0] * sampleRate) : Infinity;
          if (when <= pos) {
            this.source(a.handle, event[1]);
            a.change++;
            continue;
          }
          const n = Math.min(end, when, pos + 4096) - pos;
          const ptr = this.x.engine_render(a.handle, n);
          const samples = new Float32Array(this.x.memory.buffer, ptr, n);
          for (let k = 0; k < n; k++) out[pos - this.frame + k] += samples[k];
          pos += n;
        }
        if (this.blocks % 12 === 0) {
          const ptr = this.x.engine_telemetry(a.handle);
          const values = new Float64Array(this.x.memory.buffer, ptr, 33);
          this.port.postMessage({ type: "pitch", index: a.index, time: (end - a.start) / sampleRate, hz: values[3], voicing: values[4] });
          if (values[6] > loudest) {
            loudest = values[6];
            pose = values.slice(16);
          }
        }
        if (end === a.end) {
          this.x.engine_free(a.handle);
          this.active.splice(i, 1);
        }
      }
      if (this.blocks % 12 === 0) this.port.postMessage({ type: "pose", pose });
      this.frame = limit;
      if (this.next < this.phrases.length || this.active.length) return true;
      this.port.postMessage({ type: "ended" });
    } catch (error) {
      this.port.postMessage({ type: "error", message: String(error) });
    }
    return false;
  }
}

registerProcessor("studio-preview", PreviewProcessor);
