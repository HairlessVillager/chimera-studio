/**
 * The piano roll (notes, lyrics, the pitch the voice sang) and the parameter lane (one curve at a
 * time, over what the voice did), on two canvases that share one horizontal view.
 */
import { FADE_S, curveAt, hzToMidi, lane, midiName, type Analysis, type Lane, type Note, type Project, type Rendered } from "./model.ts";

export interface EditorHost {
  project(): Project;
  analysis(): Analysis | null;
  phrase(i: number): Rendered | undefined;
  /** phrase i sung without its pitch offset (the previous one while that re-renders) */
  base(i: number): Rendered | undefined;
  /** song time (s) of the playhead */
  playhead(): number;
  setPlayhead(sec: number): void;
  /** an edit is done: record it for undo, render, save */
  commit(): void;
  /** the selection changed */
  selectionChanged(): void;
}

const KEYS = 56;
const FONT = '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", "Source Han Sans SC", system-ui, sans-serif';
const RULER = 22;
const MIN_LEN = 1 / 16;
const C = {
  bg: "#15171c",
  rowBlack: "#111318",
  rowLine: "#1e2129",
  beat: "#262a34",
  bar: "#3a4050",
  text: "#c8ccd6",
  dim: "#7b8294",
  note: "#3fa37a",
  noteSel: "#7ee0b5",
  noteUnread: "#c0574f",
  phrase: "rgba(120,140,255,0.06)",
  pending: "rgba(255,200,80,0.10)",
  f0: "#ffb547",
  /** a lane's value where it differs from the default */
  edit: "#ff5a5a",
  /** a lane's default */
  ref: "rgba(110,150,220,0.55)",
  play: "#ff5d73",
};

/** What a drag on the roll does: edit the notes and their lyrics, or draw the pitch curve. */
export type EditTool = "lyric" | "pitch";

type Drag =
  | { kind: "move"; x0: number; y0: number; orig: Map<number, Note>; moved: boolean }
  | { kind: "resize"; x0: number; orig: Map<number, Note>; moved: boolean }
  | { kind: "box"; x0: number; y0: number; x1: number; y1: number }
  | {
      kind: "draw";
      /** the lane the stroke writes */
      lane: string;
      /** where its values are read off: the lane panel, or (pitch only) the roll's rows */
      space: "lane" | "roll";
      erase: boolean;
      lastBeat: number;
      /** last y of the canvas the stroke is on, so a jump fills the line between, not the values */
      lastY: number;
      before: [number, number][];
      lo: number;
      hi: number;
    }
  | { kind: "seek" };

export class Editor {
  pxPerBeat = 90;
  /** beat at the left edge */
  scroll = 0;
  /** midi of the top row */
  topMidi = 80;
  rowH = 32;
  snap = 0.25;
  lane = "pitch";
  /** lyrics: the roll moves and resizes notes; pitch: the roll draws the pitch curve */
  tool: EditTool = "lyric";
  selected = new Set<number>();
  private drag: Drag | null = null;
  private dirty = true;

  constructor(
    private host: EditorHost,
    private roll: HTMLCanvasElement,
    private lanes: HTMLCanvasElement,
    private lyric: HTMLInputElement,
  ) {
    roll.addEventListener("pointerdown", (e) => this.rollDown(e));
    lanes.addEventListener("pointerdown", (e) => this.laneDown(e));
    for (const c of [roll, lanes]) {
      c.addEventListener("pointermove", (e) => this.move(e, c));
      c.addEventListener("pointerup", (e) => this.up(e, c));
      c.addEventListener("wheel", (e) => this.wheel(e), { passive: false });
      c.addEventListener("contextmenu", (e) => e.preventDefault());
    }
    roll.addEventListener("dblclick", (e) => this.dbl(e));
    lyric.addEventListener("keydown", (e) => this.lyricKey(e));
    lyric.addEventListener("blur", () => this.lyricCommit(false));
    new ResizeObserver(() => this.invalidate()).observe(roll);
    new ResizeObserver(() => this.invalidate()).observe(lanes);
  }

  invalidate(): void {
    this.dirty = true;
  }

  // ------------------------------------------------------------ geometry

  private get p(): Project {
    return this.host.project();
  }
  private secToBeat(s: number): number {
    return (s * this.p.bpm) / 60;
  }
  private beatToSec(b: number): number {
    return (b * 60) / this.p.bpm;
  }
  private x(beat: number): number {
    return KEYS + (beat - this.scroll) * this.pxPerBeat;
  }
  private beatAt(x: number): number {
    return this.scroll + (x - KEYS) / this.pxPerBeat;
  }
  private y(midi: number): number {
    return RULER + (this.topMidi - midi) * this.rowH;
  }
  private midiAt(y: number): number {
    return Math.floor(this.topMidi - (y - RULER) / this.rowH) + 1;
  }
  /** The midi at a y of the roll, unrounded, where a note's row is centred on its own pitch. */
  private midiAtF(y: number): number {
    return this.topMidi - (y - RULER - this.rowH / 2) / this.rowH;
  }
  /** Where a midi sits on the roll: the centre of its row. */
  private yPitch(midi: number): number {
    return this.y(midi) + this.rowH / 2;
  }
  /** The note sung at `beat` (the earliest one covering it, as `defaults` reads it), or -1. */
  private noteIndexAt(beat: number): number {
    const notes = this.p.notes;
    let hit = -1;
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      if (n.len > 0 && beat >= n.start && beat < n.start + n.len && (hit < 0 || n.start < notes[hit].start)) hit = i;
    }
    return hit;
  }
  private snapBeat(b: number): number {
    return this.snap > 0 ? Math.round(b / this.snap) * this.snap : b;
  }
  private local(e: PointerEvent | MouseEvent | WheelEvent, c: HTMLCanvasElement): { x: number; y: number } {
    const r = c.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private noteAt(x: number, y: number): { i: number; edge: boolean } | null {
    const notes = this.p.notes;
    for (let i = notes.length - 1; i >= 0; i--) {
      const n = notes[i];
      const x0 = this.x(n.start), x1 = this.x(n.start + n.len), y0 = this.y(n.midi);
      if (x >= x0 && x <= x1 && y >= y0 && y <= y0 + this.rowH) return { i, edge: x1 - x < Math.min(8, (x1 - x0) / 3) };
    }
    return null;
  }

  /** Scroll so song time `sec` is in view (during playback). */
  follow(sec: number): void {
    const b = this.secToBeat(sec);
    const w = (this.roll.clientWidth - KEYS) / this.pxPerBeat;
    if (b > this.scroll + w * 0.9 || b < this.scroll) {
      this.scroll = Math.max(0, b - w * 0.1);
      this.invalidate();
    }
  }

  /** Scroll vertically so the notes are in view: as much of their range as the roll holds. */
  fitPitch(): void {
    const notes = this.p.notes.filter((n) => n.len > 0);
    if (!notes.length) return;
    const hi = Math.max(...notes.map((n) => n.midi));
    const lo = Math.min(...notes.map((n) => n.midi));
    const rows = Math.max(4, Math.floor((this.roll.clientHeight - RULER) / this.rowH));
    // the rows left over after the notes' own range go half above them, at most four
    const spare = Math.max(0, rows - (hi - lo + 1));
    this.topMidi = Math.max(40, Math.min(108, hi + Math.min(4, Math.floor(spare / 2))));
    this.invalidate();
  }

  // ------------------------------------------------------------ pointer: roll

  private rollDown(e: PointerEvent): void {
    this.lyricCommit(false);
    const { x, y } = this.local(e, this.roll);
    this.roll.setPointerCapture(e.pointerId);
    // the pitch tool draws on the roll itself: the rows are the pitches
    if (this.tool === "pitch" && x >= KEYS && y >= RULER) {
      this.startDraw(e, "pitch", "roll", x, y);
      this.invalidate();
      return;
    }
    if (y < RULER || x < KEYS) {
      if (x >= KEYS) {
        this.host.setPlayhead(Math.max(0, this.beatToSec(this.beatAt(x))));
        this.drag = { kind: "seek" };
      }
      this.invalidate();
      return;
    }
    const hit = this.noteAt(x, y);
    if (hit) {
      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        if (this.selected.has(hit.i)) this.selected.delete(hit.i);
        else this.selected.add(hit.i);
      } else if (!this.selected.has(hit.i)) {
        this.selected = new Set([hit.i]);
      }
      const orig = new Map([...this.selected].map((i) => [i, { ...this.p.notes[i] }]));
      this.drag = hit.edge ? { kind: "resize", x0: x, orig, moved: false } : { kind: "move", x0: x, y0: y, orig, moved: false };
    } else {
      if (!e.shiftKey) this.selected.clear();
      this.drag = { kind: "box", x0: x, y0: y, x1: x, y1: y };
    }
    this.host.selectionChanged();
    this.invalidate();
  }

  private move(e: PointerEvent, c: HTMLCanvasElement): void {
    const { x, y } = this.local(e, c);
    const d = this.drag;
    if (!d) {
      if (c === this.roll) {
        if (this.tool === "pitch") {
          this.roll.style.cursor = x > KEYS && y > RULER ? "crosshair" : "default";
          return;
        }
        const hit = x > KEYS && y > RULER ? this.noteAt(x, y) : null;
        this.roll.style.cursor = hit ? (hit.edge ? "ew-resize" : "move") : "default";
      }
      return;
    }
    const notes = this.p.notes;
    if (d.kind === "seek") {
      this.host.setPlayhead(Math.max(0, this.beatToSec(this.beatAt(x))));
    } else if (d.kind === "move") {
      const db = this.snapBeat((x - d.x0) / this.pxPerBeat);
      const dm = -Math.round((y - d.y0) / this.rowH);
      for (const [i, n] of d.orig) {
        notes[i].start = Math.max(0, n.start + db);
        notes[i].midi = Math.max(24, Math.min(108, n.midi + dm));
      }
      d.moved ||= db !== 0 || dm !== 0;
    } else if (d.kind === "resize") {
      const db = (x - d.x0) / this.pxPerBeat;
      for (const [i, n] of d.orig) {
        const end = this.snapBeat(n.start + n.len + db);
        notes[i].len = Math.max(this.snap || MIN_LEN, end - n.start);
      }
      d.moved = true;
    } else if (d.kind === "box") {
      d.x1 = x;
      d.y1 = y;
    } else if (d.kind === "draw") {
      this.drawTo(x, y, d);
    }
    this.invalidate();
  }

  private up(e: PointerEvent, c: HTMLCanvasElement): void {
    const d = this.drag;
    this.drag = null;
    if (c.hasPointerCapture(e.pointerId)) c.releasePointerCapture(e.pointerId);
    if (!d) return;
    if ((d.kind === "move" || d.kind === "resize") && d.moved) this.host.commit();
    if (d.kind === "draw") {
      this.endStroke(d);
      this.host.commit();
    }
    if (d.kind === "box") {
      const [bx0, bx1] = [Math.min(d.x0, d.x1), Math.max(d.x0, d.x1)];
      const [by0, by1] = [Math.min(d.y0, d.y1), Math.max(d.y0, d.y1)];
      if (bx1 - bx0 > 3 || by1 - by0 > 3) {
        this.p.notes.forEach((n, i) => {
          const x0 = this.x(n.start), x1 = this.x(n.start + n.len), y0 = this.y(n.midi);
          if (x1 >= bx0 && x0 <= bx1 && y0 + this.rowH >= by0 && y0 <= by1) this.selected.add(i);
        });
        this.host.selectionChanged();
      }
    }
    this.invalidate();
  }

  private dbl(e: MouseEvent): void {
    // the roll draws pitch in the pitch tool; adding notes is the lyric tool's job
    if (this.tool !== "lyric") return;
    const { x, y } = this.local(e, this.roll);
    if (x < KEYS || y < RULER) return;
    const hit = this.noteAt(x, y);
    if (hit) {
      this.editLyric(hit.i);
      return;
    }
    const start = Math.max(0, this.snap > 0 ? Math.floor(this.beatAt(x) / this.snap) * this.snap : this.beatAt(x));
    const n: Note = { start, len: Math.max(this.snap, 1), midi: this.midiAt(y), lyric: "啊" };
    this.p.notes.push(n);
    this.selected = new Set([this.p.notes.length - 1]);
    this.host.commit();
    this.host.selectionChanged();
    this.invalidate();
  }

  private wheel(e: WheelEvent): void {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const { x } = this.local(e, e.currentTarget as HTMLCanvasElement);
      const at = this.beatAt(x);
      this.pxPerBeat = Math.max(12, Math.min(600, this.pxPerBeat * Math.exp(-e.deltaY * 0.002)));
      this.scroll = Math.max(0, at - (x - KEYS) / this.pxPerBeat);
    } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      const dx = e.shiftKey ? e.deltaY : e.deltaX;
      this.scroll = Math.max(0, this.scroll + dx / this.pxPerBeat);
    } else if (e.currentTarget === this.roll) {
      this.topMidi = Math.max(40, Math.min(108, this.topMidi - Math.sign(e.deltaY) * 2));
    }
    this.invalidate();
  }

  // ------------------------------------------------------------ lyrics

  private editing = -1;

  editLyric(i: number): void {
    const n = this.p.notes[i];
    if (!n) return;
    this.editing = i;
    this.selected = new Set([i]);
    this.host.selectionChanged();
    const left = Math.max(KEYS, this.x(n.start));
    this.lyric.style.left = `${left}px`;
    this.lyric.style.top = `${this.y(n.midi) - 2}px`;
    this.lyric.style.width = `${Math.max(64, n.len * this.pxPerBeat)}px`;
    this.lyric.value = n.lyric;
    this.lyric.hidden = false;
    this.lyric.focus();
    this.lyric.select();
  }

  private lyricCommit(next: boolean): void {
    const i = this.editing;
    if (i < 0) return;
    this.editing = -1;
    this.lyric.hidden = true;
    const n = this.p.notes[i];
    if (n && this.lyric.value.trim() !== n.lyric) {
      n.lyric = this.lyric.value.trim();
      this.host.commit();
    }
    if (next) {
      // the next note in time
      const order = this.p.notes.map((m, k) => ({ m, k })).sort((a, b) => a.m.start - b.m.start);
      const at = order.findIndex((o) => o.k === i);
      if (at >= 0 && at + 1 < order.length) this.editLyric(order[at + 1].k);
    }
    this.invalidate();
  }

  private lyricKey(e: KeyboardEvent): void {
    e.stopPropagation();
    if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      this.lyricCommit(true);
    } else if (e.key === "Escape") {
      this.editing = -1;
      this.lyric.hidden = true;
    }
  }

  // ------------------------------------------------------------ the lane

  /** Pick the cursor: lyrics (the roll edits notes) or pitch (the roll draws the pitch curve). */
  setTool(t: EditTool): void {
    this.tool = t;
    // the roll draws pitch, so show that lane below too
    if (t === "pitch") this.lane = "pitch";
    this.roll.style.cursor = t === "pitch" ? "crosshair" : "default";
    this.invalidate();
  }

  /** A lane's value range and where its values sit (10 px margins). */
  private laneScale(l: Lane): { lo: number; hi: number; y: (v: number) => number } {
    const h = this.lanes.clientHeight;
    const { lo, hi } = l;
    return { lo, hi, y: (v) => 10 + ((hi - Math.max(lo, Math.min(hi, v))) / (hi - lo)) * (h - 20) };
  }

  private laneValue(y: number): number {
    const l = lane(this.lane);
    const { lo, hi } = this.laneScale(l);
    const v = hi - ((y - 10) / (this.lanes.clientHeight - 20)) * (hi - lo);
    return Math.max(lo, Math.min(hi, v));
  }

  /**
   * The lane's value at `y`: the panel's scale, or on the roll the pitch at that row, in cents above
   * the note sung there. Null where the roll has no note, so the stroke skips that column.
   */
  private valueAt(space: "lane" | "roll", beat: number, y: number): number | null {
    if (space === "lane") return this.laneValue(y);
    const i = this.noteIndexAt(beat);
    if (i < 0) return null;
    return 100 * (this.midiAtF(y) - this.p.notes[i].midi);
  }

  private laneDown(e: PointerEvent): void {
    this.lyricCommit(false);
    const { x, y } = this.local(e, this.lanes);
    if (x < KEYS) return;
    this.lanes.setPointerCapture(e.pointerId);
    this.startDraw(e, this.lane, "lane", x, y);
  }

  /** Begin a stroke on lane `id`, its values read off `space`. */
  private startDraw(e: PointerEvent, id: string, space: "lane" | "roll", x: number, y: number): void {
    const erase = e.button === 2 || e.altKey;
    const b = this.beatAt(x);
    const pts = (this.p.curves[id] ??= []);
    const d: Drag = { kind: "draw", lane: id, space, erase, lastBeat: b, lastY: y, before: pts.map((q) => [q[0], q[1]]), lo: b, hi: b };
    this.drag = d;
    if (erase) this.p.curves[id] = pts.filter((q) => Math.abs(this.x(q[0]) - x) > 3);
    else {
      const v = this.valueAt(space, b, y);
      const o = v === null ? null : this.offsetFor(id, b, v);
      if (o !== null) insert(pts, b, o, 2 / this.pxPerBeat);
    }
    this.invalidate();
  }

  private drawTo(x: number, y: number, d: Extract<Drag, { kind: "draw" }>): void {
    const b = this.beatAt(x);
    if (Math.abs(b - d.lastBeat) * this.pxPerBeat < 2) return;
    const lo = Math.min(b, d.lastBeat), hi = Math.max(b, d.lastBeat);
    const pts = this.p.curves[d.lane] ?? [];
    if (d.erase) {
      this.p.curves[d.lane] = pts.filter((q) => q[0] < lo || q[0] > hi);
    } else {
      // the stroke replaces what was drawn under it. It draws the value itself: a straight line in
      // the canvas from the last point to this one, each column's offset from that column's default
      // (every 2 px, so a fast move that skips columns still follows the line drawn, not the
      // default's shape)
      const kept = pts.filter((q) => q[0] <= lo || q[0] >= hi);
      const steps = lane(d.lane).base.from === "render" ? Math.max(1, Math.floor(Math.abs(b - d.lastBeat) * this.pxPerBeat)) : 1;
      for (let i = 1; i <= steps; i++) {
        const u = i / steps;
        const bb = d.lastBeat + (b - d.lastBeat) * u;
        const v = this.valueAt(d.space, bb, d.lastY + (y - d.lastY) * u);
        if (v === null) continue;
        const o = this.offsetFor(d.lane, bb, v);
        if (o !== null) insert(kept, bb, o, 0);
      }
      this.p.curves[d.lane] = kept;
    }
    d.lastBeat = b;
    d.lastY = y;
    d.lo = Math.min(d.lo, b);
    d.hi = Math.max(d.hi, b);
  }

  /**
   * The offset that puts the lane at `value` at `beat`: the value less the lane's default there.
   * Null where the lane has no default there (nothing rendered and no fallback).
   */
  private offsetFor(id: string, beat: number, value: number): number | null {
    const l = lane(id);
    const base = this.defaults(l, [beat])[0] ?? (l.base.from === "render" ? l.base.fallback : undefined);
    return base === null || base === undefined ? null : value - base;
  }

  /**
   * End a stroke: anchor the curve just outside it at the values it had there, so only what the
   * stroke covered changes (without anchors, the stroke's ends would join the next points drawn
   * elsewhere with a slope).
   */
  private endStroke(d: Extract<Drag, { kind: "draw" }>): void {
    const pts = this.p.curves[d.lane] ?? [];
    const eps = 3 / this.pxPerBeat;
    const fade = this.secToBeat(FADE_S);
    for (const at of [d.lo - eps, d.hi + eps]) {
      const v = curveAt(d.before, at, fade);
      // an anchor is needed only where the old curve has points beyond it to join
      const beyond = at < d.lo ? d.before.some((q) => q[0] < at) : d.before.some((q) => q[0] > at);
      if (beyond || d.erase) insert(pts, at, v, 0);
    }
    this.p.curves[d.lane] = pts;
  }

  clearLane(): void {
    delete this.p.curves[this.lane];
    this.host.commit();
    this.invalidate();
  }

  // ------------------------------------------------------------ drawing

  /** Draw if anything changed (or always while `live`). */
  frame(live: boolean): void {
    if (!this.dirty && !live) return;
    this.dirty = false;
    this.drawRoll();
    this.drawLane();
  }

  private ctx(c: HTMLCanvasElement): CanvasRenderingContext2D {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(c.clientWidth * dpr), h = Math.round(c.clientHeight * dpr);
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return g;
  }

  private grid(g: CanvasRenderingContext2D, w: number, top: number, h: number): void {
    const b0 = Math.floor(this.scroll), b1 = Math.ceil(this.beatAt(w));
    const step = this.pxPerBeat < 24 ? 4 : 1;
    for (let b = b0; b <= b1; b++) {
      if (b % step) continue;
      g.fillStyle = b % 4 === 0 ? C.bar : C.beat;
      g.fillRect(Math.round(this.x(b)), top, 1, h);
    }
    if (this.snap > 0 && this.snap * this.pxPerBeat >= 10) {
      g.fillStyle = "rgba(255,255,255,0.025)";
      for (let b = Math.floor(this.scroll / this.snap) * this.snap; b <= b1; b += this.snap) g.fillRect(Math.round(this.x(b)), top, 1, h);
    }
  }

  private drawRoll(): void {
    const c = this.roll, g = this.ctx(c);
    const w = c.clientWidth, h = c.clientHeight;
    const p = this.p, a = this.host.analysis();
    g.fillStyle = C.bg;
    g.fillRect(0, 0, w, h);
    // rows
    for (let m = this.topMidi; this.y(m) < h; m--) {
      const yy = this.y(m);
      if ([1, 3, 6, 8, 10].includes(((m % 12) + 12) % 12)) {
        g.fillStyle = C.rowBlack;
        g.fillRect(KEYS, yy, w - KEYS, this.rowH);
      }
      g.fillStyle = C.rowLine;
      g.fillRect(KEYS, yy + this.rowH - 1, w - KEYS, 1);
    }
    this.grid(g, w, RULER, h - RULER);
    // phrases: rendered or not yet
    if (a) {
      a.phrases.forEach((ph, i) => {
        const x0 = this.x(this.secToBeat(ph.from)), x1 = this.x(this.secToBeat(ph.to));
        g.fillStyle = this.host.phrase(i) ? C.phrase : C.pending;
        g.fillRect(x0, RULER, x1 - x0, h - RULER);
      });
    }
    // notes
    p.notes.forEach((n, i) => {
      const x0 = this.x(n.start), x1 = this.x(n.start + n.len), yy = this.y(n.midi);
      if (x1 < KEYS || x0 > w) return;
      const info = a?.notes[i];
      g.fillStyle = this.selected.has(i) ? C.noteSel : info?.unread ? C.noteUnread : C.note;
      g.globalAlpha = info && info.phrase < 0 ? 0.35 : 1;
      g.fillRect(x0 + 1, yy + 1, Math.max(2, x1 - x0 - 2), this.rowH - 2);
      g.globalAlpha = 1;
    });
    // the pitch the voice sang
    if (a) {
      g.strokeStyle = C.f0;
      g.lineWidth = 1.5;
      g.globalAlpha = 0.85;
      a.phrases.forEach((ph, i) => {
        const r = this.host.phrase(i);
        if (!r) return;
        g.beginPath();
        let pen = false;
        for (let k = 0; k < r.f0.length; k++) {
          const xx = this.x(this.secToBeat(ph.start + k / r.rate));
          if (xx < KEYS - 2 || xx > w + 2 || r.voicing[k] < 0.3 || !(r.f0[k] > 20)) {
            pen = false;
            continue;
          }
          const yy = this.y(hzToMidi(r.f0[k])) + this.rowH / 2;
          if (pen) g.lineTo(xx, yy);
          else g.moveTo(xx, yy);
          pen = true;
        }
        g.stroke();
      });
      g.globalAlpha = 1;
    }
    // with the pitch tool, the line the roll edits: where the voice is told to sing
    if (this.tool === "pitch") this.drawPitchTarget(g, w);
    // lyrics on top of the trace, pinyin above the note
    g.textBaseline = "middle";
    p.notes.forEach((n, i) => {
      const x0 = this.x(n.start), x1 = this.x(n.start + n.len), yy = this.y(n.midi);
      if (x1 < KEYS || x0 > w) return;
      const info = a?.notes[i];
      g.save();
      g.beginPath();
      g.rect(x0, yy - this.rowH, x1 - x0, this.rowH * 2);
      g.clip();
      g.font = `12px ${FONT}`;
      const text = n.lyric || "∅";
      const tw = g.measureText(text).width;
      g.fillStyle = "rgba(8,10,14,0.78)";
      g.fillRect(x0 + 2, yy + 2, tw + 5, this.rowH - 4);
      g.fillStyle = "#ffffff";
      g.fillText(text, x0 + 4, yy + this.rowH / 2 + 0.5);
      if (info?.pinyin && info.pinyin !== n.lyric) {
        g.fillStyle = C.dim;
        g.font = `10px ${FONT}`;
        g.fillText(info.pinyin, x0 + 3, yy - 6);
      }
      g.restore();
    });
    // selection box
    const d = this.drag;
    if (d?.kind === "box") {
      g.strokeStyle = C.noteSel;
      g.setLineDash([4, 3]);
      g.strokeRect(Math.min(d.x0, d.x1), Math.min(d.y0, d.y1), Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
      g.setLineDash([]);
    }
    // keys
    g.fillStyle = "#0e1014";
    g.fillRect(0, RULER, KEYS, h - RULER);
    g.font = `10px ${FONT}`;
    for (let m = this.topMidi; this.y(m) < h; m--) {
      const black = [1, 3, 6, 8, 10].includes(((m % 12) + 12) % 12);
      const yy = this.y(m);
      g.fillStyle = black ? "#2a2e38" : "#d9dce3";
      g.fillRect(0, yy, black ? KEYS * 0.6 : KEYS - 2, this.rowH - 1);
      if (m % 12 === 0) {
        g.fillStyle = "#333";
        g.fillText(midiName(m), KEYS - 28, yy + this.rowH / 2);
      }
    }
    // ruler
    g.fillStyle = "#0e1014";
    g.fillRect(0, 0, w, RULER);
    g.fillStyle = C.dim;
    for (let b = Math.floor(this.scroll); this.x(b) < w; b++) {
      if (b % 4 === 0) g.fillText(String(b / 4 + 1), this.x(b) + 3, RULER / 2);
    }
    this.playheadLine(g, h);
  }

  private playheadLine(g: CanvasRenderingContext2D, h: number): void {
    const xx = this.x(this.secToBeat(this.host.playhead()));
    if (xx >= KEYS) {
      g.fillStyle = C.play;
      g.fillRect(Math.round(xx), 0, 1.5, h);
    }
  }

  /**
   * With the pitch tool, the roll shows where the voice is told to sing: the default (the pitch it
   * sings with no pitch curve) in the lane's reference blue, and the curve's value in red wherever
   * the offset changes it — the line under the pointer as it is drawn. A line per note (the curve
   * is cents above its note). Where the voice is unvoiced (a consonant) the default is unknown:
   * the note's last one stands in.
   */
  private drawPitchTarget(g: CanvasRenderingContext2D, w: number): void {
    const l = lane("pitch");
    const xs: number[] = [];
    for (let x = KEYS; x <= w; x += 1) xs.push(x);
    const beats = xs.map((x) => this.beatAt(x));
    const offs = beats.map((b) => curveAt(this.p.curves.pitch, b, this.secToBeat(FADE_S)));
    const base = this.defaults(l, beats);
    const fallback = l.base.from === "render" ? (l.base.fallback ?? 0) : 0;
    // below this the offset changes nothing anyone can hear
    const eps = (l.hi - l.lo) * 0.005;
    const def = new Path2D(), edit = new Path2D();
    let prev = -1, held = fallback, pen = false;
    for (let i = 0; i < xs.length; i++) {
      const ni = this.noteIndexAt(beats[i]);
      if (ni < 0) {
        prev = -1;
        pen = false;
        continue;
      }
      const cont = ni === prev;
      if (!cont) held = fallback;
      prev = ni;
      held = base[i] ?? held;
      const sung = this.p.notes[ni].midi + held / 100;
      if (cont) def.lineTo(xs[i], this.yPitch(sung));
      else def.moveTo(xs[i], this.yPitch(sung));
      if (Math.abs(offs[i]) <= eps) {
        pen = false;
        continue;
      }
      if (cont && pen) edit.lineTo(xs[i], this.yPitch(sung + offs[i] / 100));
      else edit.moveTo(xs[i], this.yPitch(sung + offs[i] / 100));
      pen = true;
    }
    g.lineWidth = 1.25;
    g.strokeStyle = C.ref;
    g.stroke(def);
    g.lineWidth = 2;
    g.strokeStyle = C.edit;
    g.lineCap = "round";
    g.globalAlpha = 0.9;
    g.stroke(edit);
    g.globalAlpha = 1;
    g.lineCap = "butt";
    g.lineWidth = 1;
  }

  private drawLane(): void {
    const c = this.lanes, g = this.ctx(c);
    const w = c.clientWidth, h = c.clientHeight;
    const l = lane(this.lane), p = this.p;
    const s = this.laneScale(l);
    g.fillStyle = C.bg;
    g.fillRect(0, 0, w, h);
    this.grid(g, w, 0, h);
    const pts = p.curves[l.id];
    const fade = this.secToBeat(FADE_S);
    const xs: number[] = [];
    for (let xx = KEYS; xx <= w; xx += 1) xs.push(xx);
    const beats = xs.map((xx) => this.beatAt(xx));
    const offs = beats.map((b) => curveAt(pts, b, fade));
    // 0 gets a line and a label where it is well inside the range (pitch), not just off one end
    const zero = l.lo < 0 && l.hi > 0 && Math.min(s.y(l.lo) - s.y(0), s.y(0) - s.y(l.hi)) >= 14;
    if (zero) {
      g.fillStyle = C.bar;
      g.fillRect(KEYS, Math.round(s.y(0)), w - KEYS, 1);
    }
    // the default, and the value (default + offset) drawn from it
    const base = this.defaults(l, beats);
    g.strokeStyle = C.ref;
    g.lineWidth = 1.25;
    g.beginPath();
    base.forEach((v, i) => {
      if (v === null) return;
      if (i > 0 && base[i - 1] !== null) g.lineTo(xs[i], s.y(v));
      else g.moveTo(xs[i], s.y(v));
    });
    g.stroke();
    this.offsetLine(g, l, s.y, xs, offs, base);
    // scale
    g.fillStyle = "#0e1014";
    g.fillRect(0, 0, KEYS, h);
    g.fillStyle = C.dim;
    g.font = `10px ${FONT}`;
    g.textBaseline = "middle";
    const fmt = (v: number) => (zero && v > 0 ? "+" : "") + v.toFixed(l.digits);
    g.fillText(fmt(s.hi), 4, s.y(s.hi));
    if (zero) g.fillText("0", 4, s.y(0));
    g.fillText(fmt(s.lo), 4, s.y(s.lo));
    g.fillStyle = C.text;
    g.font = `11px ${FONT}`;
    g.fillText(l.unit, 4, (s.y(s.lo) + s.y((s.lo + s.hi) / 2)) / 2);
    this.playheadLine(g, h);
  }

  /**
   * A lane's default at each beat: the voice settings' value, or what the phrase there sings
   * rendered without the lane's curve. Null where nothing was rendered.
   */
  private defaults(l: Lane, beats: number[]): (number | null)[] {
    const lb = l.base;
    if (lb.from === "voice") {
      const v = lb.value(this.p.voice);
      return beats.map(() => v);
    }
    const a = this.host.analysis();
    if (!a) return beats.map(() => null);
    const notes = [...this.p.notes].filter((n) => n.len > 0).sort((x, y) => x.start - y.start);
    // until a phrase's default is rendered (just after switching lanes), its own render less the
    // curve it was made with (its request's, in its own time, s) stands in: close, but off where
    // the voice lags the curve
    const base = a.phrases.map((ph, i) => {
      const r = this.host.base(i);
      if (r) return { r, less: undefined };
      const own = this.host.phrase(i);
      const less = (ph.request as { curves?: Record<string, [number, number][]> }).curves?.[l.id] ?? [];
      return own ? { r: own, less } : undefined;
    });
    return beats.map((beat) => {
      const sec = this.beatToSec(beat);
      for (let i = 0; i < a.phrases.length; i++) {
        const b = base[i];
        if (!b) continue;
        const t = sec - a.phrases[i].start;
        const f = t * b.r.rate;
        if (f < 0 || f > b.r.f0.length - 1) continue;
        const n = notes.find((q) => beat >= q.start && beat < q.start + q.len);
        const midi = n ? n.midi : null;
        // between the render's frames (every HOP samples), a straight line: not a staircase
        const k = Math.floor(f), u = f - k;
        const v0 = lb.value(b.r, k, midi), v1 = k + 1 < b.r.f0.length ? lb.value(b.r, k + 1, midi) : v0;
        const v = v0 === null ? (u >= 0.5 ? v1 : null) : v1 === null ? (u < 0.5 ? v0 : null) : v0 + (v1 - v0) * u;
        // the request's curves are resampled lines, 0 outside them: no fade
        return v !== null && b.less ? v - curveAt(b.less, t, 1e-9) : v;
      }
      return null;
    });
  }

  /**
   * The value, the offset drawn from `base` (the default, per column), in red where it differs
   * from the default; nothing where the offset is ~0 (the default line alone). Where `base`
   * is null the offset is drawn from the lane's fallback, or not at all.
   */
  private offsetLine(g: CanvasRenderingContext2D, l: Lane, y: (v: number) => number, xs: number[], offs: number[], base: (number | null)[]): void {
    const path = new Path2D();
    // below this the offset is invisibly small
    const eps = (l.hi - l.lo) * 0.005;
    const fallback = l.base.from === "render" ? l.base.fallback : undefined;
    for (let i = 1; i < xs.length; i++) {
      const o0 = offs[i - 1], o1 = offs[i];
      if (Math.abs(o0) <= eps && Math.abs(o1) <= eps) continue;
      // a step between "drawn from the default" and "drawn from the fallback" isn't a line
      if ((base[i - 1] === null) !== (base[i] === null)) continue;
      const b0 = base[i - 1] ?? fallback, b1 = base[i] ?? fallback;
      if (b0 === undefined || b1 === undefined) continue;
      path.moveTo(xs[i - 1], y(b0 + o0));
      path.lineTo(xs[i], y(b1 + o1));
    }
    g.lineWidth = 2;
    g.lineCap = "round";
    g.strokeStyle = C.edit;
    g.stroke(path);
    g.lineCap = "butt";
  }



}

/** Insert (b, v) into sorted points, replacing any within `eps` beats. */
function insert(pts: [number, number][], b: number, v: number, eps: number): void {
  for (let i = pts.length - 1; i >= 0; i--) if (Math.abs(pts[i][0] - b) <= eps) pts.splice(i, 1);
  let i = 0;
  while (i < pts.length && pts[i][0] < b) i++;
  pts.splice(i, 0, [b, v]);
}
