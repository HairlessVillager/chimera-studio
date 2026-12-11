/**
 * The engine (studio-wasm) over its C ABI: JSON in and out through linear memory, audio as f32.
 * Used by the render workers, and by the tests under bun.
 */
import type { Analysis, Project, Rendered, LivePhrase } from "./model.ts";

import { GESTURE_RECORD, writeGestures } from "../../chimera-vocal-synth/src/wasm/wire.ts";
import type { Gesture } from "../../chimera-vocal-synth/src/wasm/types.ts";

type Fn = (...a: number[]) => number;
type Exports = { memory: WebAssembly.Memory } & Record<string, Fn>;

const enc = new TextEncoder();
const dec = new TextDecoder();

export class Studio {
  private readonly x: Exports;

  constructor(module: WebAssembly.Module) {
    this.x = new WebAssembly.Instance(module, {}).exports as unknown as Exports;
  }

  /** Call `fn(ptr, len)` with `bytes` and parse its JSON result. */
  private call<T>(fn: string, bytes: Uint8Array): T {
    const x = this.x;
    const p = x.studio_alloc(bytes.length);
    new Uint8Array(x.memory.buffer, p, bytes.length).set(bytes);
    const status = x[fn](p, bytes.length);
    x.studio_free(p, bytes.length);
    const out = JSON.parse(dec.decode(new Uint8Array(x.memory.buffer, x.studio_result_ptr(), x.studio_result_len())));
    if (status !== 0) throw new Error(out.error ?? `${fn} failed`);
    return out as T;
  }

  loadLexicon(text: string): boolean {
    return this.call<{ loaded: boolean }>("studio_load_lexicon", enc.encode(text)).loaded;
  }

  analyze(project: Project): Analysis {
    return this.call<Analysis>("studio_analyze", enc.encode(JSON.stringify(project)));
  }

  preview(request: string) {
    const { gestures, display, ...plan } = this.call<Omit<LivePhrase, "records"> & {
      gestures: Gesture[];
      display: { rate: number; defaultF0: number[]; defaultArtic: number[][] };
    }>("studio_preview", enc.encode(request));
    const records = new Uint8Array(gestures.length * GESTURE_RECORD);
    writeGestures(records.buffer, 0, gestures, gestures.length);
    return { live: { ...plan, records }, display: {
      rate: display.rate, defaultF0: Float32Array.from(display.defaultF0),
      defaultArtic: display.defaultArtic.map(values => Float32Array.from(values)),
    } };
  }

  /** Render one phrase from its request (as JSON text: also the cache key). */
  render(request: string): Rendered {
    const meta = this.call<
      Omit<Rendered, "audio" | "f0" | "voicing" | "level" | "artic" | "defaultF0" | "defaultArtic"> & {
        f0: number[];
        voicing: number[];
        level: number[];
        artic: number[][];
        defaultF0: number[];
        defaultArtic: number[][];
      }
    >("studio_render", enc.encode(request));
    const x = this.x;
    const audio = new Float32Array(x.memory.buffer, x.studio_audio_ptr(), x.studio_audio_len()).slice();
    return {
      ...meta,
      f0: Float32Array.from(meta.f0),
      voicing: Float32Array.from(meta.voicing),
      level: Float32Array.from(meta.level),
      artic: meta.artic.map((a) => Float32Array.from(a)),
      defaultF0: Float32Array.from(meta.defaultF0),
      defaultArtic: meta.defaultArtic.map((a) => Float32Array.from(a)),
      audio,
    };
  }
}

/**
 * The text of a `.gz` file as fetched. Static hosts differ: some send it as is (gzip bytes), some
 * with `Content-Encoding: gzip`, which the browser has already undone. Gzip's magic bytes decide.
 */
export async function gunzip(bytes: ArrayBuffer): Promise<string> {
  const head = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
  if (head[0] !== 0x1f || head[1] !== 0x8b) return dec.decode(bytes);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).text();
}
