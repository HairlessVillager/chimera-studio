import "./style.css";
import { preferredLocale, setLocale, strings, translatePage, type Locale } from "./i18n.ts";
import { Editor, type EditTool } from "./editor.ts";
import { Renderer, type RenderMode } from "./renderer.ts";
import { FS, Player, wav } from "./audio.ts";
import { METERS, parseMeter, DEFAULT_VOICE, LANES, emptyProject, lane, midiName, splitLyrics, type Note, type Project, type Rendered, type VoiceSettings } from "./model.ts";
import { prune } from "./curve.ts";
import { noteRange, parseMidi, type MidiSong, type MidiTrack } from "./midi.ts";
import { startHeadEngine } from "./avatar/engine.ts";
import type { Head } from "./avatar/head.ts";

const BASE = import.meta.env.BASE_URL;
const SAVE_KEY = "chimera-studio:project";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ------------------------------------------------------------ state

let project: Project = emptyProject();
const undo: string[] = [];
const redo: string[] = [];
let saved = "";
let playhead = 0;
/** song time where the current playback began: pausing returns the cursor here */
let playStart = 0;
let playbackRequested = false;
let hintArea: "roll" | "lane" | null = null;

const renderer = new Renderer();
const player = new Player();

/** where the header's mode switch keeps its state: a view setting, like the language */
const MODE_KEY = "chimera-studio:render-mode";
/** real-time rendering is the default; the last choice is remembered */
renderer.mode = localStorage.getItem(MODE_KEY) === "offline" ? "offline" : "live";
/** where the header's cursor switch keeps its state: a view setting, like the language */
const REPLAY_KEY = "chimera-studio:replay";
/** returning the cursor to where playback started is the default; the last choice is remembered */
let replay = localStorage.getItem(REPLAY_KEY) !== "0";

let head: Head | null = null;

const editor = new Editor(
  {
    project: () => project,
    analysis: () => renderer.analysis,
    phrase: (i) => renderer.phrase(i),
    last: (i) => renderer.last(i),
    playhead: () => (player.playing ? player.position() : playhead),
    setPlayhead: (s) => {
      playhead = s;
      // seeking during playback starts the transport again from here
      if (player.playing || playbackRequested) playStart = s;
      if (player.playing) play();
      editor.invalidate();
    },
    commit,
    selectionChanged: updateEditorHint,
  },
  $<HTMLCanvasElement>("roll"),
  $<HTMLCanvasElement>("lane"),
  $<HTMLInputElement>("lyric"),
);

/** Normalise what the UI may leave untidy (curve points in order, numbers sane). */
function tidy(p: Project): void {
  for (const strokes of Object.values(p.laneStrokes ?? {})) {
    for (const points of strokes) prune(points);
  }
}

/** An edit is done. */
function commit(): void {
  tidy(project);
  const now = JSON.stringify(project);
  if (now === saved) return;
  undo.push(saved);
  if (undo.length > 200) undo.shift();
  redo.length = 0;
  saved = now;
  changed();
}

function changed(): void {
  try {
    localStorage.setItem(SAVE_KEY, saved);
  } catch (err) {
    console.error("saving the project locally failed:", err);
  }
  renderer.update(project);
  if (player.playing) playbackRequested = true;
  syncControls();
  editor.invalidate();
}

type SavedProject = Omit<Project, "notes" | "meter"> & { meter?: unknown; tones?: boolean; notes?: (Note & { noTone?: boolean })[] };

function load(p: SavedProject, record = true): void {
  // Older projects stored vibrato defaults alongside the voice settings.
  const { vibrato: _depth, vibratoRate: _rate, ...voice } = (p.voice ?? {}) as Partial<VoiceSettings> & { vibrato?: number; vibratoRate?: number };
  const { tones: _tones, notes = [], ...settings } = p;
  const next: Project = {
    ...emptyProject(),
    ...settings,
    meter: parseMeter(p.meter),
    voice: { ...DEFAULT_VOICE, ...voice },
    notes: notes.map(({ noTone: _noTone, ...note }) => note),
  };
  // curves used to be offsets from a rendered default; absolute values can't be recovered from
  // them, so an old project starts with no curves rather than with wrong ones
  if ((p as Partial<Project>).version !== 2) {
    next.version = 2;
    next.curves = {};
    console.warn("old project: curves were offsets; cleared them (curves now hold absolute values)");
  }
  const { loudness, pitch, ...curves } = next.curves;
  if (pitch?.length) (next.pitchStrokes ??= []).push(pitch);
  if (loudness?.length && !curves.pressure?.length) {
    curves.pressure = loudness.map(([beat, percent]) => [beat, next.voice.pressure * percent / 100]);
  }
  for (const [id, points] of Object.entries(curves)) {
    if (points.length) ((next.laneStrokes ??= {})[id] ??= []).push(points);
  }
  next.curves = {};
  if (record && saved) undo.push(saved);
  project = next;
  saved = JSON.stringify(project);
  editor.clearSelection();
  editor.fitPitch();
  changed();
}

function step(from: string[], to: string[]): void {
  const s = from.pop();
  if (s === undefined) return;
  to.push(saved);
  project = JSON.parse(s);
  saved = s;
  editor.selected = new Set([...editor.selected].filter((i) => i < project.notes.length));
  changed();
}

// ------------------------------------------------------------ playback

function play(from = playhead): void {
  // a new transport run starts here; restarts that keep it running (an edit being rendered) do not
  if (!player.playing && !playbackRequested) playStart = from;
  playbackRequested = !renderer.playbackReady;
  if (playbackRequested) {
    updateStatus();
    return;
  }
  if (renderer.mode === "offline") {
    const { samples, origin } = renderer.mixAll(FS);
    player.playBuffer(samples, origin, from);
  } else {
    const phrases = renderer.analysis!.phrases.map((p, i) => ({ start: p.start, plan: renderer.previews[i].live }));
    void player.playLive(renderer.module, phrases, project.body, from);
  }
  updateStatus();
}

function stop(): void {
  playbackRequested = false;
  if (player.playing) playhead = replay ? playStart : player.position();
  player.stop();
  updateStatus();
  editor.invalidate();
}

player.onEnded = () => {
  playbackRequested = false;
  updateStatus();
  playhead = 0;
  editor.invalidate();
};

function toggle(): void {
  if (player.playing || playbackRequested) stop();
  else {
    // unlock the audio context while this click still counts as the user's gesture
    void player.unlock().catch(error => player.onError(String(error)));
    play();
  }
}

/** The header's switch: real-time rendering on, offline rendering off. */
function setRenderMode(mode: RenderMode): void {
  if (mode === renderer.mode) return;
  // switching stops playback, which resumes from here once the other mode can play
  const resuming = player.playing || playbackRequested;
  const from = player.playing ? player.position() : playhead;
  if (resuming) {
    playbackRequested = false;
    player.stop();
    playhead = from;
  }
  renderer.setMode(mode);
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch (err) {
    console.error("saving the render mode locally failed:", err);
  }
  updateStatus();
  editor.invalidate();
  if (resuming) play(from);
}
$("realtime-toggle").onclick = () => setRenderMode(renderer.mode === "offline" ? "live" : "offline");

/** The header's switch: after a pause the cursor goes back to where this playback started. */
function applyReplay(): void {
  const button = $<HTMLButtonElement>("replay-toggle");
  button.classList.toggle("on", replay);
  button.setAttribute("aria-pressed", String(replay));
}
$("replay-toggle").onclick = () => {
  replay = !replay;
  try {
    localStorage.setItem(REPLAY_KEY, replay ? "1" : "0");
  } catch (err) {
    console.error("saving the cursor switch locally failed:", err);
  }
  applyReplay();
};

player.onPitch = (i, time, hz, voicing) => renderer.recordPitch(i, time, hz, voicing);
player.onError = message => {
  playbackRequested = false;
  renderer.error = message;
  updateStatus();
};

// ------------------------------------------------------------ controls

function num(id: string, get: () => number, set: (v: number) => void): void {
  const el = $<HTMLInputElement>(id);
  el.addEventListener("change", () => {
    const v = parseFloat(el.value);
    if (Number.isFinite(v)) {
      set(v);
      commit();
    }
  });
  (el as HTMLInputElement & { sync?: () => void }).sync = () => {
    if (document.activeElement !== el) el.value = String(+get().toFixed(3));
  };
}

const numbers = [
  ["bpm", () => project.bpm, (v: number) => (project.bpm = Math.max(30, Math.min(300, v)))],
  ["female", () => project.body.female, (v: number) => (project.body.female = Math.max(0, Math.min(1, v)))],
  ["child", () => project.body.child, (v: number) => (project.body.child = Math.max(0, Math.min(1, v)))],
  ["pressure", () => project.voice.pressure, (v: number) => (project.voice.pressure = Math.max(3, Math.min(16, v)))],
  ["tension", () => project.voice.tension, (v: number) => (project.voice.tension = Math.max(0, Math.min(1, v)))],
  ["breath", () => project.voice.breathiness, (v: number) => (project.voice.breathiness = Math.max(0, Math.min(1, v)))],
  ["bright", () => project.voice.brightness, (v: number) => (project.voice.brightness = Math.max(0, Math.min(1, v)))],
  ["rough", () => project.voice.roughness, (v: number) => (project.voice.roughness = Math.max(0, Math.min(1, v)))],
] as const;
for (const [id, get, set] of numbers) num(id, get, set);

const meter = $<HTMLSelectElement>("meter");
for (const name of Object.keys(METERS)) meter.add(new Option(name, name));
meter.addEventListener("change", () => {
  project.meter = parseMeter(meter.value);
  commit();
});

function syncControls(): void {
  meter.value = project.meter;
  for (const [id] of numbers) ($(id) as HTMLElement & { sync?: () => void }).sync?.();
  for (const b of document.querySelectorAll<HTMLButtonElement>("#lanes button[data-lane]")) {
    b.classList.toggle("on", b.dataset.lane === editor.lane);
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>("#lanes button[data-tool]")) {
    b.classList.toggle("on", b.dataset.tool === editor.tool);
  }
  updateEditorHint();
}

// lane buttons
{
  const box = $("lane-parameters");
  for (const group of ["general", "articulators"] as const) {
    const g = document.createElement("span");
    g.className = "group";
    g.dataset.msg = group;
    box.append(g);
    for (const l of LANES.filter((x) => x.group === group)) {
      const b = document.createElement("button");
      b.dataset.lane = l.id;
      b.onclick = () => {
        editor.setLane(l.id);
        syncControls();
        editor.invalidate();
      };
      box.append(b);
    }
  }
}

// the cursor: lyrics (the roll edits notes and their text) or pitch (the roll draws the curve)
function setTool(t: EditTool): void {
  editor.setTool(t);
  syncControls();
  editor.invalidate();
}
for (const b of document.querySelectorAll<HTMLButtonElement>("#lanes button[data-tool]")) {
  b.onclick = () => setTool(b.dataset.tool as EditTool);
}

$("new").onclick = () => {
  if (confirm(strings.confirmNew)) load(emptyProject());
};
$("demo").onclick = async () => load(await (await fetch(`${BASE}demo.json`)).json());
$("save").onclick = () => download(new Blob([JSON.stringify(project, null, 1)], { type: "application/json" }), "project.chimera.json");
$("open").onclick = () => $<HTMLInputElement>("file").click();
$<HTMLInputElement>("file").addEventListener("change", async (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  try {
    load(JSON.parse(await f.text()));
  } catch (err) {
    alert(strings.openFailed(err));
  }
  (e.target as HTMLInputElement).value = "";
});

// ------------------------------------------------------------ MIDI import

const midiDialog = $<HTMLDialogElement>("midi-dialog");
const midiTrackList = $("midi-tracks");
const midiOk = $<HTMLButtonElement>("midi-ok");
/** the file the dialog is listing tracks of, until it closes */
let midiSong: MidiSong | null = null;

/** Replace the score with one track of a MIDI file; the voice settings stay. */
function importMidiTrack(song: MidiSong, track: MidiTrack): void {
  // the project's tempo range is 30–300, so an unusual MIDI tempo is clamped rather than ignored
  const tempo = song.bpm === null ? project.bpm : Math.max(30, Math.min(300, Math.round(song.bpm)));
  load({
    ...emptyProject(),
    bpm: tempo,
    meter: song.meter ?? project.meter,
    body: { ...project.body },
    voice: { ...project.voice },
    // MIDI has no lyrics: stand in the syllable a new note gets in the roll
    notes: track.notes.map(({ start, len, midi }) => ({ start, len, midi, lyric: "啊" })),
  });
}

/** The track picker: one radio row per track with its note count and pitch range. */
function chooseMidiTrack(song: MidiSong): void {
  midiSong = song;
  midiTrackList.replaceChildren();
  let chosen = false;
  song.tracks.forEach((track, i) => {
    const row = document.createElement("label");
    row.className = "midi-track";
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "midi-track";
    radio.value = String(i);
    radio.disabled = track.notes.length === 0;
    if (!radio.disabled && !chosen) {
      radio.checked = true;
      chosen = true;
    }
    const name = document.createElement("span");
    name.className = "midi-track-name";
    name.textContent = track.name ?? strings.midiTrack(i + 1);
    const count = document.createElement("span");
    count.className = "midi-track-notes";
    count.textContent = strings.midiNotes(track.notes.length);
    const range = noteRange(track.notes);
    const span = document.createElement("span");
    span.className = "midi-track-range";
    span.textContent = range ? strings.midiRange(midiName(range[0]), midiName(range[1])) : "—";
    row.append(radio, name, count, span);
    midiTrackList.append(row);
  });
  midiOk.disabled = !chosen;
  midiDialog.showModal();
}

$("import-midi").onclick = () => $<HTMLInputElement>("midi-file").click();
$<HTMLInputElement>("midi-file").addEventListener("change", async (e) => {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  try {
    const song = parseMidi(await file.arrayBuffer());
    const playable = song.tracks.filter((t) => t.notes.length);
    if (!playable.length) {
      alert(strings.midiNoNotes);
    } else if (song.tracks.length === 1) {
      importMidiTrack(song, playable[0]);
    } else {
      chooseMidiTrack(song);
    }
  } catch (err) {
    alert(strings.midiFailed(err));
  }
});
$("midi-cancel").onclick = () => midiDialog.close();
midiOk.onclick = () => {
  const picked = midiTrackList.querySelector<HTMLInputElement>("input:checked");
  const song = midiSong;
  midiDialog.close();
  if (song && picked) importMidiTrack(song, song.tracks[Number(picked.value)]);
};
midiDialog.addEventListener("close", () => {
  midiSong = null;
});

$("export").onclick = async () => {
  const samples = await renderer.exportSong(FS);
  if (samples) download(wav(samples), "song.wav");
};

function download(blob: Blob, name: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const fillDialog = $<HTMLDialogElement>("fill-dialog");
const fillText = $<HTMLTextAreaElement>("fill-text");
const fillMode = $<HTMLSelectElement>("fill-mode");
let initialFillMode: string;

function notesInFillOrder() {
  return project.notes.map((n, i) => ({ n, i })).sort((a, b) => a.n.start - b.n.start);
}

function openFillDialog(): void {
  fillDialog.showModal();
  const selected = notesInFillOrder().filter(({ i }) => editor.selected.has(i));
  fillText.defaultValue = selected.map(({ n }) => n.lyric).join(" ");
  fillText.value = fillText.defaultValue;
  fillText.select();
  initialFillMode = fillMode.value;
}
$("fill").onclick = openFillDialog;
$("fill-ok").onclick = () => {
  const mode = fillMode.value;
  fillDialog.close();
  if (fillText.value === fillText.defaultValue && mode === initialFillMode) return;
  const words = splitLyrics(fillText.value, mode === "space" || mode === "character" ? mode : "auto");
  const order = notesInFillOrder();
  const first = editor.selected.size ? order.findIndex((o) => editor.selected.has(o.i)) : 0;
  order.slice(Math.max(0, first)).forEach((o, k) => {
    if (k < words.length) o.n.lyric = words[k];
  });
  commit();
};
$("fill-cancel").onclick = () => fillDialog.close();

// ------------------------------------------------------------ status

function editorHint(): string {
  if (document.activeElement === $("lyric")) {
    return strings.editing;
  }
  if (hintArea === "lane") {
    const l = lane(editor.lane);
    const draw = l.id === "pitch" ? strings.drawPitch : strings.drawValue;
    return [strings.lanes[l.id].label, strings.lanes[l.id].hint, draw, strings.laneHelp].join(" · ");
  }
  if (editor.tool === "pitch") {
    return strings.pitchHelp;
  }
  if (editor.selected.size) {
    const [index] = editor.selected;
    const note = project.notes[index];
    const info = renderer.analysis?.notes[index];
    const actions = strings.noteActions;
    if (editor.selected.size === 1 && note) {
      return [note.lyric, info?.pinyin, info?.ipa && `[${info.ipa}]`, strings.beats(note.len), strings.editLyric, actions]
        .filter(Boolean).join(" · ");
    }
    return `${strings.selected(editor.selected.size)} · ${actions}`;
  }
  if (hintArea === "roll") {
    return strings.rollHelp;
  }
  return strings.defaultHint;
}

function updateEditorHint(): void {
  const warning = renderer.error ? strings.renderFailed(renderer.error) : hintArea === null && renderer.analysis?.warnings
    .map(w => w.code === "unknownLane" ? strings.unknownLane(w.id) : strings.unreadNote(w.note, w.lyric))
    .join(strings.warningSeparator);
  const text = warning || editorHint();
  const footer = $("editor-hint");
  footer.classList.toggle("warning", Boolean(warning));
  footer.textContent = text;
  footer.title = text;
}

for (const [selector, area] of [[".roll-wrap, .lane-tools", "roll"], ["#lane, #lane-parameters", "lane"]] as const) {
  for (const element of document.querySelectorAll(selector)) {
    element.addEventListener("pointerenter", () => {
      hintArea = area;
      updateEditorHint();
    });
    element.addEventListener("pointerleave", () => {
      hintArea = null;
      updateEditorHint();
    });
  }
}
$("lyric").addEventListener("focus", updateEditorHint);
$("lyric").addEventListener("blur", updateEditorHint);

let engineState: "loading" | "ready" | "failed" = "loading";
let engineError: unknown;

function updateStatus(): void {
  const el = $("status");
  const { done, total } = renderer.progress();
  el.dataset.done = String(done);
  el.dataset.total = String(total);
  el.dataset.mode = renderer.mode;
  el.dataset.playing = String(player.playing || playbackRequested);
  const realtime = $<HTMLButtonElement>("realtime-toggle");
  const on = renderer.mode === "live";
  realtime.classList.toggle("on", on);
  realtime.setAttribute("aria-pressed", String(on));
  $<HTMLButtonElement>("export").disabled = !renderer.ready || !total || renderer.exporting;
  if (engineState !== "ready") {
    el.dataset.state = engineState;
    el.textContent = engineState === "failed" ? strings.engineFailed(engineError) : strings.loading;
  } else if (renderer.error) {
    el.dataset.state = "failed";
    el.textContent = strings.renderFailed(renderer.error);
  } else if (renderer.exporting) {
    el.dataset.state = "rendering";
    el.textContent = strings.rendering(done, total, renderer.threads);
  } else if (!renderer.ready) {
    el.dataset.state = "analyzing";
    el.textContent = strings.planning;
  } else if (!renderer.playbackReady) {
    el.dataset.state = "rendering";
    el.textContent = strings.rendering(done, total, renderer.threads);
  } else {
    el.dataset.state = total ? "ready" : "empty";
    el.textContent = total ? (renderer.mode === "offline" ? strings.rendered(total) : strings.previewReady) : strings.empty;
  }
}

renderer.onChange = () => {
  if (renderer.error) playbackRequested = false;
  if (playbackRequested && renderer.playbackReady) {
    play(player.playing ? player.position() : playhead);
  }
  updateStatus();
  syncControls();
  editor.invalidate();
};

// ------------------------------------------------------------ keys

window.addEventListener("keydown", (e) => {
  if (fillDialog.open || midiDialog.open) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "l") {
    e.preventDefault();
    openFillDialog();
    return;
  }
  const t = e.target as HTMLElement;
  if ((e.key === " " || e.key === "Enter") && t.closest("#file-menu, #file-menu-trigger")) return;
  if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT") return;
  if (e.key === " ") {
    e.preventDefault();
    toggle();
  } else if (mod && e.key.toLowerCase() === "z") {
    e.preventDefault();
    if (e.shiftKey) step(redo, undo);
    else step(undo, redo);
  } else if (mod && e.key.toLowerCase() === "y") {
    e.preventDefault();
    step(redo, undo);
  } else if (mod && e.key.toLowerCase() === "a") {
    e.preventDefault();
    editor.selected = new Set(project.notes.map((_, i) => i));
    updateEditorHint();
    editor.invalidate();
  } else if (e.key === "Delete" || e.key === "Backspace") {
    if (!editor.selected.size) return;
    project.notes = project.notes.filter((_, i) => !editor.selected.has(i));
    editor.clearSelection();
    commit();
  } else if (mod && e.shiftKey && !e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight") && editor.selected.size) {
    e.preventDefault();
    editor.shiftSelectedLyrics(e.key === "ArrowRight" ? 1 : -1);
  } else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && editor.selected.size) {
    e.preventDefault();
    const d = (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 12 : 1);
    for (const i of editor.selected) project.notes[i].midi += d;
    commit();
  } else if (e.key === "Enter" && editor.selected.size === 1) {
    e.preventDefault();
    editor.editLyric([...editor.selected][0]);
  }
});

// ------------------------------------------------------------ start

/** The plan's or the last render's articulation at a song time, for the head while the voice is
 *  silent (the live pose takes over when it plays). */
function articulationAt(seconds: number): Float64Array | null {
  const analysis = renderer.analysis;
  if (!analysis) return null;
  for (let i = 0; i < analysis.phrases.length; i++) {
    const start = analysis.phrases[i].start;
    const rendered = renderer.last(i) as Rendered | undefined;
    if (!rendered) continue;
    const frames = rendered.defaultArtic?.[0]?.length ?? 0;
    if (!frames || seconds < start || seconds >= start + frames / rendered.rate) continue;
    const at = Math.min(frames - 1, Math.floor((seconds - start) * rendered.rate));
    // a preview has the plan's targets but no rendered articulation yet
    const source = rendered.artic?.[0]?.length ? rendered.artic : rendered.defaultArtic;
    const values = new Float64Array(source.length);
    for (let k = 0; k < source.length; k++) values[k] = source[k][at] ?? 0;
    return values;
  }
  return null;
}

// ------------------------------------------------------------ head

/** where the header's switch keeps its state: a view setting, so it lives beside the language,
 *  not in the project */
const HEAD_KEY = "chimera-studio:head";
/** the head is shown unless it was switched off */
let showHead = localStorage.getItem(HEAD_KEY) !== "0";
/** the head cannot be drawn in this browser: the switch goes dead rather than click into nothing */
let headFailed = false;

/** the header's switch: the head is drawn only while it is on (its chunk is not fetched off) */
function applyHead(): void {
  const box = $("head");
  const button = $<HTMLButtonElement>("head-toggle");
  const usable = !headFailed && engineState !== "failed";
  box.classList.toggle("off", !showHead);
  button.classList.toggle("on", showHead && usable);
  button.setAttribute("aria-pressed", String(showHead && usable));
  button.disabled = !usable;
}

$("head-toggle").onclick = () => {
  showHead = !showHead;
  try {
    localStorage.setItem(HEAD_KEY, showHead ? "1" : "0");
  } catch (err) {
    console.error("saving the head's switch locally failed:", err);
  }
  applyHead();
  if (showHead) void startHead();
};

/** The head in the roll's corner. It is upstream's 3D head, so it needs the engine on the main
 *  thread (the renderer's compiled wasm) and the head's own chunk: start it once the editor can
 *  run, and leave the editor working if the browser has no WebGL. */
async function startHead(): Promise<void> {
  // once the engine can be called, when the head is wanted, and only once
  if (head || headFailed || !showHead || engineState !== "ready") return;
  try {
    startHeadEngine(renderer.module);
    const { Head } = await import("./avatar/head.ts");
    const canvas = $<HTMLCanvasElement>("head-canvas");
    head = new Head(canvas, {
      body: () => project.body,
      playhead: () => (player.playing ? player.position() : playhead),
      live: () => (player.playing ? player.pose ?? null : null),
      sample: articulationAt,
    });
  } catch (error) {
    console.warn("the head could not start:", error);
    headFailed = true;
    const box = $("head");
    box.dataset.reason = "unavailable";
    box.classList.add("failed");
    applyHead();
  }
}

function loop(): void {
  if (player.playing) editor.follow(player.position());
  editor.frame(player.playing);
  if (showHead) head?.frame(performance.now());
  requestAnimationFrame(loop);
}

async function start(): Promise<void> {
  // the switch shows its state whether or not the engine comes up
  applyReplay();
  applyHead();
  try {
    await renderer.init(BASE);
  } catch (err) {
    engineState = "failed";
    engineError = err;
    applyHead();
    updateStatus();
    return;
  }
  engineState = "ready";
  renderer.setMode(renderer.mode);
  const stored = localStorage.getItem(SAVE_KEY);
  let p: Project | null = null;
  if (stored) {
    try {
      p = JSON.parse(stored);
    } catch {
      p = null;
    }
  }
  if (!p || !p.notes?.length) p = await (await fetch(`${BASE}demo.json`)).json();
  load(p!, false);
  void startHead();
  requestAnimationFrame(loop);
}

const localeKey = "chimera-studio:locale";
const language = $<HTMLSelectElement>("language");

function applyLanguage(locale: Locale): void {
  setLocale(locale);
  language.value = locale;
  document.documentElement.lang = locale;
  translatePage();
  for (const button of document.querySelectorAll<HTMLButtonElement>("#lane-parameters [data-lane]")) {
    const { label, hint } = strings.lanes[lane(button.dataset.lane!).id];
    button.textContent = label;
    button.title = hint;
  }
  updateStatus();
  updateEditorHint();
  editor.invalidate();
}

applyLanguage(preferredLocale(localStorage.getItem(localeKey), navigator.languages));
language.addEventListener("change", () => {
  const locale = preferredLocale(language.value, []);
  applyLanguage(locale);
  localStorage.setItem(localeKey, locale);
});

void start();
