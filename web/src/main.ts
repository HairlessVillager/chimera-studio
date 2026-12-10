import "./style.css";
import { Editor, type EditTool } from "./editor.ts";
import { Renderer } from "./renderer.ts";
import { FS, Player, wav } from "./audio.ts";
import { METERS, parseMeter, DEFAULT_VOICE, LANES, emptyProject, lane, splitLyrics, type Note, type Project, type VoiceSettings } from "./model.ts";
import { prune } from "./curve.ts";

const BASE = import.meta.env.BASE_URL;
const SAVE_KEY = "chimera-studio:project";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ------------------------------------------------------------ state

let project: Project = emptyProject();
const undo: string[] = [];
const redo: string[] = [];
let saved = "";
let playhead = 0;
let playbackRequested = false;
let hintArea: "roll" | "lane" | null = null;

const renderer = new Renderer();
const player = new Player();

const editor = new Editor(
  {
    project: () => project,
    analysis: () => renderer.analysis,
    phrase: (i) => renderer.phrase(i),
    last: (i) => renderer.last(i),
    playhead: () => (player.playing ? player.position() : playhead),
    setPlayhead: (s) => {
      playhead = s;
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
  for (const [k, pts] of Object.entries(p.curves)) {
    prune(pts);
    if (!pts.length) delete p.curves[k];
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
  // `vibrato` (a built-in depth) is gone: the vibrato lane draws it now
  const { vibrato: _, ...voice } = (p.voice ?? {}) as Partial<VoiceSettings> & { vibrato?: number };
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
  next.curves = curves;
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

function play(): void {
  playbackRequested = !renderer.playbackReady;
  if (playbackRequested) return;
  const { samples, origin } = renderer.mix(FS);
  player.play(samples, origin, playhead);
}

function stop(): void {
  playbackRequested = false;
  if (player.playing) playhead = player.position();
  player.stop();
  editor.invalidate();
}

player.onEnded = () => {
  playbackRequested = false;
  playhead = 0;
  editor.invalidate();
};

function toggle(): void {
  if (player.playing || playbackRequested) stop();
  else play();
}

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
  for (const group of ["常规", "发音器官"] as const) {
    const g = document.createElement("span");
    g.className = "group";
    g.textContent = group;
    box.append(g);
    for (const l of LANES.filter((x) => x.group === group)) {
      const b = document.createElement("button");
      b.dataset.lane = l.id;
      b.textContent = l.label;
      b.title = l.hint;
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
  if (confirm("清空当前工程？（可以撤销）")) load(emptyProject());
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
    alert(`打不开这个文件：${err}`);
  }
  (e.target as HTMLInputElement).value = "";
});
$("export").onclick = () => {
  const { done, total } = renderer.progress();
  if (done < total && !confirm(`还有 ${total - done} 句没渲染完，先导出已完成的部分？`)) return;
  const { samples } = renderer.mix(FS);
  download(wav(samples), "song.wav");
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
    return "编辑歌词 · Enter 或 Tab 跳到下一个音符 · Esc 取消";
  }
  if (hintArea === "lane") {
    const l = lane(editor.lane);
    const draw = l.id === "pitch" ? "在音符范围内绘制" : "左键绘制绝对值";
    return `${l.label} · ${l.hint} · ${draw} · 右键或 Alt 删点 · 蓝线为默认值，红线为曲线值`;
  }
  if (editor.tool === "pitch") {
    return "音高工具 · 沿钢琴卷帘的音高行绘制 · 右键或 Alt 删点 · 点击标尺定位播放";
  }
  if (editor.selected.size) {
    const [index] = editor.selected;
    const note = project.notes[index];
    const info = renderer.analysis?.notes[index];
    const actions = "Ctrl+Shift+←/→ 移动歌词 · ↑↓ 移调（Shift 八度） · Delete 删除";
    if (editor.selected.size === 1 && note) {
      return [`「${note.lyric}」`, info?.pinyin, info?.ipa && `[${info.ipa}]`, `${note.len} 拍`, "Enter 改歌词", actions]
        .filter(Boolean).join(" · ");
    }
    return `选中 ${editor.selected.size} 个音符 · ${actions}`;
  }
  if (hintArea === "roll") {
    return "双击空白处添加四分音符，第二下按住左右拖动可改长度 · 双击音符改歌词，拖动移动，拖右缘改长度 · 拖空白处框选 · Shift+滚轮左右滚动、Ctrl+滚轮缩放 · 点击标尺定位播放";
  }
  return "空格播放或停止 · Ctrl+Z 撤销 · Ctrl+Shift+Z 重做";
}

function updateEditorHint(): void {
  const warning = renderer.error || (hintArea === null ? renderer.analysis?.warnings.join("；") : "");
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

renderer.onChange = () => {
  if (renderer.error) playbackRequested = false;
  if (playbackRequested && renderer.playbackReady) {
    if (player.playing) playhead = player.position();
    play();
  }
  const { done, total } = renderer.progress();
  $("status").textContent = total ? (done < total ? `渲染中 ${done}/${total} 句（${renderer.threads} 线程）` : `已渲染 ${total} 句`) : "没有音符";
  syncControls();
  editor.invalidate();
};

// ------------------------------------------------------------ keys

window.addEventListener("keydown", (e) => {
  if (fillDialog.open) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "l") {
    e.preventDefault();
    openFillDialog();
    return;
  }
  const t = e.target as HTMLElement;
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
    const order = notesInFillOrder();
    // Move the leading edge first so adjacent selected lyrics survive the shift.
    if (e.key === "ArrowRight") order.reverse();
    order.forEach(({ n, i }, index) => {
      if (!editor.selected.has(i)) return;
      const destination = order[index - 1];
      if (destination) destination.n.lyric = n.lyric;
      n.lyric = "-";
    });
    commit();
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

function loop(): void {
  if (player.playing) editor.follow(player.position());
  editor.frame(player.playing);
  requestAnimationFrame(loop);
}

async function start(): Promise<void> {
  $("status").textContent = "加载引擎…";
  try {
    await renderer.init(BASE);
  } catch (err) {
    $("status").textContent = `引擎加载失败：${err}`;
    return;
  }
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
  requestAnimationFrame(loop);
}

void start();
