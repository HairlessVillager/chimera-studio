/** Playback of the mixed song, and WAV export. */

export const FS = 48000;

export class Player {
  private ctx: AudioContext | null = null;
  private src: AudioBufferSourceNode | null = null;
  /** ctx time when song time `from` played */
  private t0 = 0;
  private from = 0;
  playing = false;
  onEnded: () => void = () => {};

  /** Play `samples` (whose sample 0 is song time `origin`) from song time `from`. */
  play(samples: Float32Array, origin: number, from: number): void {
    this.stop();
    if (!samples.length) return;
    this.ctx ??= new AudioContext();
    void this.ctx.resume();
    const buf = this.ctx.createBuffer(1, samples.length, FS);
    buf.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.ctx.destination);
    const at = Math.max(0, from - origin);
    if (at >= buf.duration) return;
    src.start(0, at);
    src.onended = () => {
      if (this.src === src) {
        this.playing = false;
        this.src = null;
        this.onEnded();
      }
    };
    this.src = src;
    this.t0 = this.ctx.currentTime;
    this.from = from;
    this.playing = true;
  }

  stop(): void {
    if (this.src) {
      const s = this.src;
      this.src = null;
      s.stop();
    }
    this.playing = false;
  }

  /** Song time (s) being heard now. */
  position(): number {
    return this.ctx && this.playing ? this.from + (this.ctx.currentTime - this.t0) : this.from;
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
