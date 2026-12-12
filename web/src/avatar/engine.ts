/**
 * The engine's JSON interface on the main thread, for the head.
 *
 * The head is upstream's own (`src/ui/render/anatomy3d.ts`, `src/ui/analysis.ts`), and those
 * modules read the engine through upstream's `src/wasm/chimera.ts`. The Studio's wasm is built
 * from the same engine and exports the same `chimera_call` beside the Studio's own calls, so
 * `vite.config.ts` points that one import here: the head uses the module the renderer already
 * compiled instead of fetching a second wasm for it.
 *
 * `startHeadEngine` must run before the head's modules are imported: `src/wasm/engine.ts` reads
 * the engine's catalogue as it loads.
 */
type Fn = (...a: number[]) => number;
type Exports = { memory: WebAssembly.Memory } & Record<string, Fn>;

let exports: Exports | null = null;
const enc = new TextEncoder();
const dec = new TextDecoder();

/** Instantiate the Studio's compiled wasm for the head. Calling it again keeps the first instance. */
export function startHeadEngine(module: WebAssembly.Module): void {
  exports ??= new WebAssembly.Instance(module, {}).exports as unknown as Exports;
}

/** Call the engine's JSON interface (`crates/chimera-wasm/src/api.rs`); throws on an engine error. */
export function call<T>(fn: string, args: Record<string, unknown> = {}): T {
  const x = exports;
  if (!x) throw new Error("the head's engine is not running (startHeadEngine first)");
  const bytes = enc.encode(JSON.stringify({ fn, ...args }));
  const p = x.chimera_alloc(bytes.length);
  new Uint8Array(x.memory.buffer, p, bytes.length).set(bytes);
  const status = x.chimera_call(p, bytes.length);
  x.chimera_free(p, bytes.length);
  const out = JSON.parse(dec.decode(new Uint8Array(x.memory.buffer, x.chimera_result_ptr(), x.chimera_result_len())));
  if (status !== 0) throw new Error(`engine ${fn}: ${out.error}`);
  return out as T;
}
