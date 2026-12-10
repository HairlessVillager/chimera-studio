/**
 * The piano roll (notes, lyrics, the pitch the voice sang) and the parameter lane (one curve at a
 * time), on two canvases that share one horizontal view.
 *
 * Curves store absolute values. The pitch lane displays them in cents from the current note.
 */
import { METERS, ARTIC_KEYS, lane, midiName, hzToMidi, type Analysis, type Lane, type Note, type Project, type Rendered } from "./model.ts";
import { cutPitchStrokes, drawSegment, insert, removeBetween, removeNear, valueAt as curveValueAt, type CurvePoint } from "./curve.ts";

export interface EditorHost {
  project(): Project;
  analysis(): Analysis | null;
  phrase(i: number): Rendered | undefined;
  /** phrase i's render, or its last one while a re-render runs (for the default line) */
  last(i: number): Rendered | undefined;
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
const SNAP = 0.25;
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
  f0: "#e3efff",
  /** the default line (no curve) */
  ref: "rgba(125,165,235,0.7)",
  /** the drawn curve */
  edit: "#ff5a5a",
  play: "#ff5d73",
};

/** What a drag on the roll does: edit the notes and their lyrics, or draw the pitch curve. */
export type EditTool = "lyric" | "pitch";

type Drag =
  | { kind: "move"; x0: number; y0: number; orig: Map<number, Note>; moved: boolean }
  | { kind: "resize"; x0: number; orig: Map<number, Note>; moved: boolean }
  | { kind: "create"; lastX: number; note: Note }
  | { kind: "box"; x0: number; y0: number; x1: number; y1: number }
  | {
      kind: "draw";
      /** the lane the stroke writes */
      lane: string;
      /** where its values come from: the lane panel, or (pitch only) the roll's rows */
      space: "lane" | "roll";
      erase: boolean;
      stroke?: CurvePoint[];
      lastBeat: number;
      lastY: number;
    }
  | { kind: "seek" };

export class Editor {
  pxPerBeat = 90;
  /** beat at the left edge */
  scroll = 0;
  /** midi of the top row */
  topMidi = 80;
  rowH = 32;
  lane = "pitch";
  /** lyrics: the roll moves and resizes notes; pitch: the roll draws the pitch curve */
  tool: EditTool = "lyric";
  selected = new Set<number>();
  private selectionAnchor = -1;
  private drag: Drag | null = null;
  private createdOnPress = false;
  private dirty = true;

  constructor(
    private host: EditorHost,
    private roll: HTMLCanvasElement,
    private lanes: HTMLCanvasElement,
    private lyric: HTMLInputElement,
  ) {
    roll.addEventListener("pointerdown", (e) => this.rollDown(e));
    // mousedown carries the native click count before the second button release.
    roll.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || e.detail !== 2 || this.drag?.kind !== "box") return;
      const { x0, y0 } = this.drag;
      this.drag = { kind: "create", lastX: x0, note: this.addNote(x0, y0) };
      this.createdOnPress = true;
    });
    lanes.addEventListener("pointerdown", (e) => this.laneDown(e));
    for (const c of [roll, lanes]) {
      c.addEventListener("pointermove", (e) => this.move(e, c));
      c.addEventListener("pointerup", (e) => this.up(e, c));
      c.addEventListener("pointercancel", (e) => this.cancel(e, c));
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
  /** Where a midi sits on the roll: the centre of its row (notes and the pitch trace). */
  private yPitch(midi: number): number {
    return this.y(midi) + this.rowH / 2;
  }
  private snapBeat(b: number): number {
    return Math.round(b / SNAP) * SNAP;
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

  private notesInTimeOrder(): number[] {
    const notes = this.p.notes;
    return notes.map((_, i) => i).sort((a, b) => notes[a].start - notes[b].start);
  }

  clearSelection(): void {
    this.selected.clear();
    this.selectionAnchor = -1;
  }

  shiftSelectedLyrics(direction: -1 | 1): void {
    const order = this.notesInTimeOrder();
    if (direction === 1) order.reverse();
    if (!this.selected.size || this.selected.has(order[0])) return;

    const notes = this.p.notes;
    const moved = new Set<number>();
    let anchor = -1;
    // Start at the destination edge to preserve lyrics on adjacent selected notes.
    order.forEach((source, index) => {
      if (!this.selected.has(source)) return;
      const destination = order[index - 1];
      notes[destination].lyric = notes[source].lyric;
      notes[source].lyric = "-";
      moved.add(destination);
      if (source === this.selectionAnchor) anchor = destination;
    });
    this.selected = moved;
    this.selectionAnchor = anchor;
    this.host.commit();
    this.host.selectionChanged();
    this.invalidate();
  }

  private selectRange(target: number): void {
    const order = this.notesInTimeOrder();
    if (!this.selected.has(this.selectionAnchor)) {
      this.selectionAnchor = order.find(i => this.selected.has(i)) ?? target;
    }
    const from = order.indexOf(this.selectionAnchor);
    const to = order.indexOf(target);
    this.selected = new Set(order.slice(Math.min(from, to), Math.max(from, to) + 1));
  }

  private rollDown(e: PointerEvent): void {
    this.createdOnPress = false;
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
      if (e.shiftKey) {
        this.selectRange(hit.i);
      } else if (e.ctrlKey || e.metaKey) {
        if (this.selected.has(hit.i)) this.selected.delete(hit.i);
        else {
          this.selected.add(hit.i);
          this.selectionAnchor = hit.i;
        }
      } else {
        if (!this.selected.has(hit.i)) this.selected = new Set([hit.i]);
        this.selectionAnchor = hit.i;
      }
      const orig = new Map([...this.selected].map((i) => [i, { ...this.p.notes[i] }]));
      this.drag = hit.edge ? { kind: "resize", x0: x, orig, moved: false } : { kind: "move", x0: x, y0: y, orig, moved: false };
    } else {
      if (!e.shiftKey) this.clearSelection();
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
        notes[i].len = Math.max(SNAP, end - n.start);
      }
      d.moved = true;
    } else if (d.kind === "create") {
      if (x !== d.lastX) {
        const end = this.snapBeat(this.beatAt(x));
        d.note.len = Math.max(SNAP, end - d.note.start);
        d.lastX = x;
      }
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
    if (d.kind === "draw" || d.kind === "create") this.host.commit();
    if (d.kind === "box") {
      const [bx0, bx1] = [Math.min(d.x0, d.x1), Math.max(d.x0, d.x1)];
      const [by0, by1] = [Math.min(d.y0, d.y1), Math.max(d.y0, d.y1)];
      if (bx1 - bx0 > 3 || by1 - by0 > 3) {
        this.p.notes.forEach((n, i) => {
          const x0 = this.x(n.start), x1 = this.x(n.start + n.len), y0 = this.y(n.midi);
          if (x1 >= bx0 && x0 <= bx1 && y0 + this.rowH >= by0 && y0 <= by1) this.selected.add(i);
        });
        this.host.selectionChanged();
      } else if (e.button === 0 && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        this.host.setPlayhead(Math.max(0, this.beatToSec(this.beatAt(d.x0))));
      }
    }
    this.invalidate();
  }

  /** A pointer lost mid-stroke: keep what was done, as a release would (no gesture is left hanging). */
  private cancel(e: PointerEvent, c: HTMLCanvasElement): void {
    if (c.hasPointerCapture(e.pointerId)) c.releasePointerCapture(e.pointerId);
    const d = this.drag;
    this.drag = null;
    if (d?.kind === "draw" || d?.kind === "create" || ((d?.kind === "move" || d?.kind === "resize") && d.moved)) this.host.commit();
    this.invalidate();
  }

  private dbl(e: MouseEvent): void {
    // the roll draws pitch in the pitch tool; adding notes is the lyric tool's job
    if (this.tool !== "lyric" || this.createdOnPress || e.shiftKey) return;
    const { x, y } = this.local(e, this.roll);
    if (x < KEYS || y < RULER) return;
    const hit = this.noteAt(x, y);
    if (hit) {
      this.editLyric(hit.i);
      return;
    }
    this.addNote(x, y);
    this.host.commit();
  }

  private addNote(x: number, y: number): Note {
    const start = Math.max(0, Math.floor(this.beatAt(x) / SNAP) * SNAP);
    const n: Note = { start, len: 1, midi: this.midiAt(y), lyric: "啊" };
    this.p.notes.push(n);
    this.selectionAnchor = this.p.notes.length - 1;
    this.selected = new Set([this.p.notes.length - 1]);
    this.host.selectionChanged();
    this.invalidate();
    return n;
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
    this.selectionAnchor = i;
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
      const order = this.notesInTimeOrder();
      const at = order.indexOf(i);
      if (at >= 0 && at + 1 < order.length) this.editLyric(order[at + 1]);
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
    if (this.tool === "lyric" && t === "pitch") this.clearSelection();
    this.tool = t;
    // the roll draws pitch, so show that lane below too
    if (t === "pitch") this.lane = "pitch";
    this.roll.style.cursor = t === "pitch" ? "crosshair" : "default";
    this.invalidate();
  }

  /** Show another lane. The pitch cursor only makes sense on the pitch lane, so leave it. */
  setLane(id: string): void {
    this.lane = id;
    if (this.tool === "pitch" && id !== "pitch") {
      this.tool = "lyric";
      this.roll.style.cursor = "default";
    }
    this.invalidate();
  }

  private pitchNoteAt(beat: number): Note | undefined {
    let current: Note | undefined;
    for (const note of this.p.notes) {
      if (note.start <= beat && beat < note.start + note.len && (!current || note.start < current.start)) {
        current = note;
      }
    }
    return current;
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

  private valueAt(id: string, space: "lane" | "roll", beat: number, y: number): number {
    if (space === "roll") return this.midiAtF(y);
    const value = this.laneValue(y);
    if (id !== "pitch") return value;
    const note = this.pitchNoteAt(beat);
    return note ? note.midi + value / 100 : NaN;
  }

  private laneDown(e: PointerEvent): void {
    this.lyricCommit(false);
    const { x, y } = this.local(e, this.lanes);
    if (x < KEYS) return;
    this.lanes.setPointerCapture(e.pointerId);
    this.startDraw(e, this.lane, "lane", x, y);
  }

  /** Begin a stroke on lane `id`: write the value under the pointer, or erase the points under it. */
  private startDraw(e: PointerEvent, id: string, space: "lane" | "roll", x: number, y: number): void {
    const erase = e.button === 2 || e.altKey;
    const b = this.beatAt(x);
    let stroke: CurvePoint[] | undefined;
    if (id === "pitch") {
      const strokes = this.p.pitchStrokes ??= [];
      if (erase) {
        const radius = 4 / this.pxPerBeat;
        cutPitchStrokes(strokes, b - radius, b + radius);
      } else {
        const v = this.valueAt(id, space, b, y);
        if (Number.isFinite(v)) {
          cutPitchStrokes(strokes, b, b);
          stroke = [[b, v]];
          strokes.push(stroke);
        }
      }
    } else if (erase) {
      const pts = this.p.curves[id];
      if (pts) removeNear(pts, b, 4 / this.pxPerBeat);
    } else {
      const v = this.valueAt(id, space, b, y);
      if (Number.isFinite(v)) insert((this.p.curves[id] ??= []), b, v);
    }
    this.drag = { kind: "draw", lane: id, space, erase, stroke, lastBeat: b, lastY: y };
    this.invalidate();
  }

  /** Extend a stroke: the straight line from the last pointer position is the curve. */
  private drawTo(x: number, y: number, d: Extract<Drag, { kind: "draw" }>): void {
    const b = this.beatAt(x);
    if (Math.abs(b - d.lastBeat) * this.pxPerBeat < 1.5) return;
    if (d.lane === "pitch") {
      const strokes = this.p.pitchStrokes ??= [];
      const lo = Math.min(b, d.lastBeat), hi = Math.max(b, d.lastBeat);
      if (d.erase) cutPitchStrokes(strokes, lo, hi);
      else {
        const v = this.valueAt(d.lane, d.space, b, y);
        if (Number.isFinite(v)) {
          if (!d.stroke) {
            d.stroke = [];
            strokes.push(d.stroke);
          }
          cutPitchStrokes(strokes, lo, hi, d.stroke);
          drawSegment(d.stroke, d.lastBeat, b, v);
        }
      }
    } else if (d.erase) {
      const pts = this.p.curves[d.lane];
      if (pts) removeBetween(pts, Math.min(b, d.lastBeat), Math.max(b, d.lastBeat));
    } else {
      const v = this.valueAt(d.lane, d.space, b, y);
      if (Number.isFinite(v)) drawSegment((this.p.curves[d.lane] ??= []), d.lastBeat, b, v);
    }
    d.lastBeat = b;
    d.lastY = y;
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
    const { unit, bar } = METERS[this.p.meter];
    const step = unit * this.pxPerBeat < 24 ? bar : unit;
    for (let b = Math.ceil(b0 / step) * step; b <= b1; b += step) {
      g.fillStyle = b % bar === 0 ? C.bar : C.beat;
      g.fillRect(Math.round(this.x(b)), top, 1, h);
    }
    if (SNAP * this.pxPerBeat >= 10) {
      g.fillStyle = "rgba(255,255,255,0.025)";
      for (let b = Math.floor(this.scroll / SNAP) * SNAP; b <= b1; b += SNAP) g.fillRect(Math.round(this.x(b)), top, 1, h);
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
    if (this.tool === "pitch") {
      for (const pts of this.p.pitchStrokes ?? []) this.drawPitchCurve(g, pts);
    }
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
    const { bar } = METERS[p.meter];
    for (let i = Math.floor(this.scroll / bar); this.x(i * bar) < w; i++) {
      g.fillText(String(i + 1), this.x(i * bar) + 3, RULER / 2);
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

  /** The pitch curve on the roll: absolute midi, one straight line through the points drawn. */
  private drawPitchCurve(g: CanvasRenderingContext2D, pts: CurvePoint[]): void {
    if (!pts?.length) return;
    g.strokeStyle = C.edit;
    g.fillStyle = C.edit;
    g.lineWidth = 2;
    g.lineCap = "round";
    g.globalAlpha = 0.9;
    if (pts.length === 1) {
      g.beginPath();
      g.arc(this.x(pts[0][0]), this.yPitch(pts[0][1]), 3, 0, Math.PI * 2);
      g.fill();
    } else {
      g.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const [b, v] = pts[i];
        if (i) g.lineTo(this.x(b), this.yPitch(v));
        else g.moveTo(this.x(b), this.yPitch(v));
      }
      g.stroke();
    }
    g.globalAlpha = 1;
    g.lineCap = "butt";
    g.lineWidth = 1;
  }

  /**
   * The lane's default, drawn under the curve: a constant (the voice setting) or, for pitch and the
   * articulators, the plan's own value from the render (no curve).
   */
  private drawLaneDefault(g: CanvasRenderingContext2D, l: Lane, s: { y: (v: number) => number }, w: number): void {
    g.strokeStyle = C.ref;
    g.lineWidth = 1.5;
    const constant = l.default?.(this.p.voice);
    if (constant !== undefined) {
      g.beginPath();
      g.moveTo(KEYS, s.y(constant));
      g.lineTo(w, s.y(constant));
      g.stroke();
      return;
    }
    const k = ARTIC_KEYS.indexOf(l.id as (typeof ARTIC_KEYS)[number]);
    if (l.id !== "pitch" && k < 0) return;
    const a = this.host.analysis();
    if (!a) return;
    g.beginPath();
    for (let i = 0; i < a.phrases.length; i++) {
      const r = this.host.last(i);
      if (!r) continue;
      const arr = l.id === "pitch" ? r.defaultF0 : r.defaultArtic[k];
      if (!arr) continue;
      const phrase = a.phrases[i];
      const from = this.secToBeat(phrase.from), to = this.secToBeat(phrase.to);
      // Share short rests at their midpoint so adjacent reference curves cannot cross.
      const previous = a.phrases[i - 1], next = a.phrases[i + 1];
      const lo = Math.max(from - 0.25, previous ? this.secToBeat((previous.to + phrase.from) / 2) : -Infinity);
      const hi = Math.min(to + 0.25, next ? this.secToBeat((phrase.to + next.from) / 2) : Infinity);
      let pen = false, prev = NaN;
      let prevNote: Note | undefined;
      for (let j = 0; j < arr.length; j++) {
        const beat = this.secToBeat(phrase.start + j / r.rate);
        if (beat < lo) continue;
        if (beat > hi) break;
        const xx = this.x(beat);
        if (xx < KEYS - 2 || xx > w + 2) {
          pen = false;
          continue;
        }
        let v = arr[j];
        if (l.id === "pitch") {
          const note = this.pitchNoteAt(beat);
          if (!note || !(v > 20)) {
            pen = false;
            continue;
          }
          if (note !== prevNote) pen = false;
          prevNote = note;
          v = 100 * (hzToMidi(v) - note.midi);
        }
        const yy = s.y(v);
        if (pen && (l.id !== "pitch" || Math.abs(v - prev) <= 100)) g.lineTo(xx, yy);
        else g.moveTo(xx, yy);
        pen = true;
        prev = v;
      }
    }
    g.stroke();
  }

  private drawLanePitch(g: CanvasRenderingContext2D, pts: CurvePoint[], y: (v: number) => number, width: number): void {
    if (pts.length === 1) {
      const [beat, midi] = pts[0];
      const note = this.pitchNoteAt(beat);
      if (note) {
        g.beginPath();
        g.arc(this.x(beat), y(100 * (midi - note.midi)), 3, 0, Math.PI * 2);
        g.fill();
      }
      return;
    }

    const notes = this.p.notes.filter((note) => note.len > 0).sort((a, b) => a.start - b.start);
    const end = Math.min(this.beatAt(width), pts[pts.length - 1][0]);
    let from = Math.max(this.scroll, pts[0][0]);
    let i = 0;
    g.beginPath();
    for (const note of notes) {
      const start = Math.max(note.start, from);
      const stop = Math.min(note.start + note.len, end);
      if (start >= stop) continue;
      const offsetY = (midi: number) => y(100 * (midi - note.midi));
      const first = curveValueAt(pts, start);
      const last = curveValueAt(pts, stop);
      if (first === null || last === null) continue;
      g.moveTo(this.x(start), offsetY(first));
      while (i < pts.length && pts[i][0] <= start) i++;
      while (i < pts.length && pts[i][0] < stop) {
        const [beat, midi] = pts[i++];
        g.lineTo(this.x(beat), offsetY(midi));
      }
      g.lineTo(this.x(stop), offsetY(last));
      from = stop;
    }
    g.stroke();
  }

  private drawLane(): void {
    const c = this.lanes, g = this.ctx(c);
    const w = c.clientWidth, h = c.clientHeight;
    const l = lane(this.lane), p = this.p;
    const s = this.laneScale(l);
    g.fillStyle = C.bg;
    g.fillRect(0, 0, w, h);
    this.grid(g, w, 0, h);
    // 0 gets a line (and a label) where it is well inside the range, not just off one end
    const zero = s.lo < 0 && s.hi > 0 && Math.min(s.y(s.lo) - s.y(0), s.y(0) - s.y(s.hi)) >= 14;
    if (zero) {
      g.fillStyle = C.bar;
      g.fillRect(KEYS, Math.round(s.y(0)), w - KEYS, 1);
    }
    this.drawLaneDefault(g, l, s, w);
    // The pitch lane projects the stored MIDI curve onto each note's offset scale.
    const strokes = l.id === "pitch" ? p.pitchStrokes ?? [] : [p.curves[l.id]];
    for (const pts of strokes) {
      if (!pts?.length) continue;
      g.strokeStyle = C.edit;
      g.fillStyle = C.edit;
      g.lineWidth = 2;
      g.lineCap = "round";
      g.globalAlpha = 0.9;
      if (l.id === "pitch") {
        this.drawLanePitch(g, pts, s.y, w);
      } else if (pts.length === 1) {
        g.beginPath();
        g.arc(this.x(pts[0][0]), s.y(pts[0][1]), 3, 0, Math.PI * 2);
        g.fill();
      } else {
        g.beginPath();
        for (let i = 0; i < pts.length; i++) {
          const [b, v] = pts[i];
          if (i) g.lineTo(this.x(b), s.y(v));
          else g.moveTo(this.x(b), s.y(v));
        }
        g.stroke();
      }
      g.globalAlpha = 1;
      g.lineCap = "butt";
      g.lineWidth = 1;
    }
    // scale
    g.fillStyle = "#0e1014";
    g.fillRect(0, 0, KEYS, h);
    g.fillStyle = C.dim;
    g.font = `10px ${FONT}`;
    g.textBaseline = "middle";
    const fmt = (v: number) => v.toFixed(l.digits);
    g.fillText(fmt(s.hi), 4, s.y(s.hi));
    const mid = (s.lo + s.hi) / 2;
    if (!zero || mid !== 0) g.fillText(fmt(mid), 4, s.y(mid));
    if (zero) g.fillText("0", 4, s.y(0));
    g.fillText(fmt(s.lo), 4, s.y(s.lo));
    g.fillStyle = C.text;
    g.font = `11px ${FONT}`;
    g.fillText(l.unit, 4, (s.y(s.lo) + s.y((s.lo + s.hi) / 2)) / 2);
    this.playheadLine(g, h);
  }
}
