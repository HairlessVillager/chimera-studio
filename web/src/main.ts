import "./style.css";
import { Editor, type EditTool } from "./editor.ts";
import { Renderer } from "./renderer.ts";
import { FS, Player, wav } from "./audio.ts";
import { DEFAULT_VOICE, LANES, emptyProject, lane, splitLyrics, type Project, type VoiceSettings } from "./model.ts";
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
    selectionChanged: showSelection,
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
  syncControls();
  editor.invalidate();
}

function load(p: Project, record = true): void {
  // `vibrato` (a built-in depth) is gone: the vibrato lane draws it now
  const { vibrato: _, ...voice } = (p.voice ?? {}) as Partial<VoiceSettings> & { vibrato?: number };
  const next: Project = { ...emptyProject(), ...p, voice: { ...DEFAULT_VOICE, ...voice } };
  // curves used to be offsets from a rendered default; absolute values can't be recovered from
  // them, so an old project starts with no curves rather than with wrong ones
  if ((p as Partial<Project>).version !== 2) {
    next.version = 2;
    next.curves = {};
    console.warn("old project: curves were offsets; cleared them (curves now hold absolute values)");
  }
  if (record && saved) undo.push(saved);
  project = next;
  saved = JSON.stringify(project);
  editor.selected.clear();
  editor.fitPitch();
  changed();
  showSelection();
}

function step(from: string[], to: string[]): void {
  const s = from.pop();
  if (s === undefined) return;
  to.push(saved);
  project = JSON.parse(s);
  saved = s;
  editor.selected = new Set([...editor.selected].filter((i) => i < project.notes.length));
  changed();
  showSelection();
}

// ------------------------------------------------------------ playback

function play(): void {
  const { samples, origin } = renderer.mix(FS);
  player.play(samples, origin, playhead);
  $("play").textContent = "■ 停止";
}

function stop(): void {
  if (player.playing) playhead = player.position();
  player.stop();
  $("play").textContent = "▶ 播放";
  editor.invalidate();
}

player.onEnded = () => {
  playhead = 0;
  $("play").textContent = "▶ 播放";
  editor.invalidate();
};

function toggle(): void {
  if (player.playing) stop();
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
  ["vrate", () => project.voice.vibratoRate, (v: number) => (project.voice.vibratoRate = Math.max(2, Math.min(9, v)))],
  ["pressure", () => project.voice.pressure, (v: number) => (project.voice.pressure = Math.max(3, Math.min(16, v)))],
  ["tension", () => project.voice.tension, (v: number) => (project.voice.tension = Math.max(0, Math.min(1, v)))],
  ["breath", () => project.voice.breathiness, (v: number) => (project.voice.breathiness = Math.max(0, Math.min(1, v)))],
  ["bright", () => project.voice.brightness, (v: number) => (project.voice.brightness = Math.max(0, Math.min(1, v)))],
  ["rough", () => project.voice.roughness, (v: number) => (project.voice.roughness = Math.max(0, Math.min(1, v)))],
] as const;
for (const [id, get, set] of numbers) num(id, get, set);

$<HTMLInputElement>("tones").addEventListener("change", (e) => {
  project.tones = (e.target as HTMLInputElement).checked;
  commit();
});
$<HTMLSelectElement>("snap").addEventListener("change", (e) => {
  editor.snap = parseFloat((e.target as HTMLSelectElement).value);
  editor.invalidate();
});

function syncControls(): void {
  for (const [id] of numbers) ($(id) as HTMLElement & { sync?: () => void }).sync?.();
  $<HTMLInputElement>("tones").checked = project.tones;
  for (const b of document.querySelectorAll<HTMLButtonElement>("#lanes button[data-lane]")) {
    b.classList.toggle("on", b.dataset.lane === editor.lane);
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>("#lanes button[data-tool]")) {
    b.classList.toggle("on", b.dataset.tool === editor.tool);
  }
  const l = lane(editor.lane);
  // the roll draws pitch, and only in the pitch lane is what it draws the shown lane's curve
  const rolling = editor.tool === "pitch" && l.id === "pitch";
  const rest =
    l.id === "pitch"
      ? "引擎规划（含声调）"
      : l.id === "vibrato"
        ? "0（不颤）"
        : l.id === "loudness" || l.id === "tension" || l.id === "breathiness" || l.id === "brightness" || l.id === "vibratoRate"
          ? "顶部的声音设置"
          : "引擎规划";
  const base = l.id === "vibrato" ? "0（不颤）" : l.default ? "顶部的声音设置" : l.id === "pitch" ? "引擎规划的音高" : "引擎规划的器官目标";
  $("lane-hint").textContent = rolling
    ? `${l.label}：${l.hint}。在卷帘或下面的轨道上画：线的高度就是音高，画的是什么就唱什么；右键（或 Alt）删点。蓝线是${base}，红线是你画的值，橙线是实际唱出的音高。`
    : `${l.label}：${l.hint}。左键画绝对值，右键（或 Alt）删点；蓝线是${base}，红线是你画的值；没画到的地方按${rest}。`;
}

// lane buttons
{
  const box = $("lanes");
  for (const group of ["常用", "发音器官"] as const) {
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
  // the clear button is in the markup; it goes after the lanes so its `right` class ends the bar
  box.append($("clear-lane"));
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

$("clear-lane").onclick = () => editor.clearLane();
$("play").onclick = toggle;
$("rewind").onclick = () => {
  playhead = 0;
  if (player.playing) play();
  editor.scroll = 0;
  editor.invalidate();
};
$("undo").onclick = () => step(undo, redo);
$("redo").onclick = () => step(redo, undo);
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

// fill lyrics: one character (or pinyin word, or "-") per note, from the first selected note on
$("fill").onclick = () => {
  const dlg = $<HTMLDialogElement>("fill-dialog");
  $<HTMLTextAreaElement>("fill-text").value = "";
  dlg.showModal();
};
$("fill-ok").onclick = () => {
  const words = splitLyrics($<HTMLTextAreaElement>("fill-text").value);
  const order = project.notes.map((n, i) => ({ n, i })).sort((a, b) => a.n.start - b.n.start);
  const first = editor.selected.size ? order.findIndex((o) => editor.selected.has(o.i)) : 0;
  order.slice(Math.max(0, first)).forEach((o, k) => {
    if (k < words.length) o.n.lyric = words[k];
  });
  $<HTMLDialogElement>("fill-dialog").close();
  commit();
};
$("fill-cancel").onclick = () => $<HTMLDialogElement>("fill-dialog").close();

// ------------------------------------------------------------ status

function showSelection(): void {
  const a = renderer.analysis;
  const sel = [...editor.selected];
  if (sel.length === 1) {
    const n = project.notes[sel[0]];
    const info = a?.notes[sel[0]];
    const tone = $<HTMLInputElement>("note-tone");
    tone.disabled = false;
    tone.checked = !n?.noTone;
    $("sel").textContent = n ? `「${n.lyric}」 ${info?.pinyin ?? ""} [${info?.ipa ?? ""}]  ${n.len} 拍` : "";
  } else {
    $<HTMLInputElement>("note-tone").disabled = sel.length === 0;
    $("sel").textContent = sel.length ? `选中 ${sel.length} 个音符` : "";
  }
}

$<HTMLInputElement>("note-tone").addEventListener("change", (e) => {
  const on = (e.target as HTMLInputElement).checked;
  for (const i of editor.selected) if (project.notes[i]) project.notes[i].noTone = !on;
  commit();
});

renderer.onChange = () => {
  const { done, total } = renderer.progress();
  const a = renderer.analysis;
  const warn = renderer.error || (a?.warnings.length ? a.warnings.join("；") : "");
  $("status").textContent = total ? (done < total ? `渲染中 ${done}/${total} 句（${renderer.threads} 线程）` : `已渲染 ${total} 句`) : "没有音符";
  $("warn").textContent = warn;
  showSelection();
  syncControls();
  editor.invalidate();
};

// ------------------------------------------------------------ keys

window.addEventListener("keydown", (e) => {
  const t = e.target as HTMLElement;
  if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT") return;
  const mod = e.ctrlKey || e.metaKey;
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
    showSelection();
    editor.invalidate();
  } else if (e.key === "Delete" || e.key === "Backspace") {
    if (!editor.selected.size) return;
    project.notes = project.notes.filter((_, i) => !editor.selected.has(i));
    editor.selected.clear();
    commit();
    showSelection();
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
