import workletUrl from "./preview-processor.ts?worker&url";
import type { Timeline } from "./preview-processor.ts";
import type { Project } from "./model.ts";

export const FS = 48000;

export class Player {
  private ctx?: AudioContext;
  private loaded?: Promise<void>;
  private node?: AudioWorkletNode;
  private generation = 0;
  private t0?: number;
  private from = 0;
  playing = false;
  pose?: Float64Array;
  onPitch = (_index: number, _time: number, _hz: number, _voicing: number) => {};
  onEnded = () => {};
  onError = (_message: string) => {};

  /** Unlock the audio context during the user gesture, even if analysis is still pending. */
  async prepare() {
    this.ctx ??= new AudioContext({ sampleRate: FS, latencyHint: "interactive" });
    this.loaded ??= this.ctx.audioWorklet.addModule(workletUrl).catch(error => {
      this.loaded = undefined;
      throw error;
    });
    await Promise.all([this.loaded, this.ctx.resume()]);
  }

  async play(module: WebAssembly.Module, phrases: Timeline, body: Project["body"], from: number) {
    this.stop();
    if (!phrases.some(p => p.start + p.plan.duration > from)) {
      this.onEnded();
      return;
    }
    const generation = this.generation;
    this.from = from;
    this.playing = true;
    try {
      await this.prepare();
      if (generation !== this.generation) return;
      const node = new AudioWorkletNode(this.ctx!, "studio-preview", {
        numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1],
        processorOptions: { module, phrases, body, from },
      });
      this.node = node;
      const fail = (message: string) => {
        if (this.node !== node) return;
        this.stop();
        this.onError(message);
      };
      node.onprocessorerror = () => fail("AudioWorklet processor failed");
      node.port.onmessage = ({ data }) => {
        if (this.node !== node) return;
        if (data.type === "started") this.t0 = data.time;
        if (data.type === "pitch") this.onPitch(data.index, data.time, data.hz, data.voicing);
        if (data.type === "pose") this.pose = data.pose;
        if (data.type === "error") fail(data.message);
        if (data.type === "ended") {
          this.stop();
          this.onEnded();
        }
      };
      node.connect(this.ctx!.destination);
    } catch (error) {
      if (generation !== this.generation) return;
      this.stop();
      this.onError(String(error));
    }
  }

  stop() {
    this.generation++;
    if (this.node) {
      this.node.port.postMessage("stop");
      this.node.disconnect();
      this.node.port.close();
      this.node = undefined;
    }
    this.playing = false;
    this.t0 = undefined;
    this.pose = undefined;
  }

  position() {
    return this.t0 === undefined ? this.from : this.from + this.ctx!.currentTime - this.t0;
  }
}

/** 16-bit mono WAV. */
export function wav(samples: Float32Array, fs = FS): Blob {
  const n = samples.length;
  const b = new DataView(new ArrayBuffer(44 + 2 * n));
  const str = (o: number, s: string) => [...s].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  b.setUint32(4, 36 + 2 * n, true);
  str(8, "WAVEfmt ");
  b.setUint32(16, 16, true);
  b.setUint16(20, 1, true);
  b.setUint16(22, 1, true);
  b.setUint32(24, fs, true);
  b.setUint32(28, fs * 2, true);
  b.setUint16(32, 2, true);
  b.setUint16(34, 16, true);
  str(36, "data");
  b.setUint32(40, 2 * n, true);
  for (let i = 0; i < n; i++) b.setInt16(44 + 2 * i, Math.max(-1, Math.min(1, samples[i])) * 32767, true);
  return new Blob([b.buffer], { type: "audio/wav" });
}
