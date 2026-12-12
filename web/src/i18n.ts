import { ja } from "./locales/ja.ts";
import { ko } from "./locales/ko.ts";
import { ru } from "./locales/ru.ts";

const zh = {
  pageTitle: "CHIMERA Studio · 物理建模歌声编辑器",
  language: "界面语言",
  meter: "拍号",
  replay: "光标归位",
  replayTip: "关闭时从暂停处继续播放",
  fill: "填词",
  fillTip: "填词（Ctrl+L）",
  demo: "示例",
  file: "文件",
  newProject: "新建",
  open: "打开",
  save: "保存",
  exportWav: "导出 WAV",
  importMidi: "导入 MIDI",
  midiTitle: "选择 MIDI 轨道",
  midiHelp: "这个文件有多个轨道。选择要导入的一条；当前工程的音符会被替换，可以撤销。",
  midiTrack: (n: number) => `轨道 ${n}`,
  midiNotes: (n: number) => `${n} 个音符`,
  midiRange: (low: string, high: string) => `音区 ${low}–${high}`,
  midiNoNotes: "这个 MIDI 文件里没有音符。",
  midiFailed: (detail: unknown) => `打不开这个 MIDI 文件：${detail}`,
  importAction: "导入",
  gender: "性别",
  genderTip: "0 男声 … 1 女声",
  child: "童声",
  childTip: "0 成人 … 1 童声",
  pressure: "气压",
  pressureTip: "肺压（cmH₂O），整体力度",
  tension: "张力",
  breath: "气声",
  bright: "明亮度",
  rough: "粗糙",
  roughTip: "抖动、粗糙",
  showHead: "显示头像",
  showHeadTip: "卷帘右下角的头像，关掉可以只看音符",
  headAlt: "随播放显示发音器官动作的三维头像",
  cursor: "光标",
  lyric: "歌词",
  lyricTip: "双击空白处添加四分音符，第二下按住拖动可改长度。拖动音符移动，拖右缘改长度，拖空白处框选。Shift+点击连续选择，Ctrl/Cmd+点击逐个加选或取消",
  pitch: "音高",
  pitchTip: "在钢琴卷帘上直接画音高曲线：线的高度就是实际音高",
  defaultHint: "空格播放或停止 · Ctrl+Z 撤销 · Ctrl+Shift+Z 重做",
  fillHelp: "从时间最早的选中音符开始填词。没有选中音符时，从第一个音符开始。用 - 延长上一个字的元音。",
  split: "分割方式",
  auto: "自动（按文字识别）",
  space: "按空格分割",
  character: "按字符分割",
  sample: "长亭外，古道边，芳草碧连天",
  cancel: "取消",
  apply: "填入",
  general: "常规",
  articulators: "发音器官",
  cents: "音分",
  confirmNew: "清空当前工程？（可以撤销）",
  editing: "编辑歌词 · Enter 或 Tab 跳到下一个音符 · Esc 取消",
  drawPitch: "在音符范围内绘制",
  drawValue: "左键绘制绝对值",
  laneHelp: "右键或 Alt 删点 · 蓝线为默认值，红线为曲线值",
  pitchHelp: "音高工具 · 沿钢琴卷帘的音高行绘制 · 右键或 Alt 删点 · 点击标尺定位播放",
  noteActions: "Ctrl+Shift+←/→ 移动歌词 · ↑↓ 移调（Shift 八度） · Delete 删除",
  editLyric: "Enter 改歌词",
  rollHelp: "双击空白处添加四分音符，第二下按住左右拖动可改长度 · 双击音符改歌词，拖动移动，拖右缘改长度 · 拖空白处框选 · Shift+滚轮左右滚动、Ctrl+滚轮缩放 · 点击标尺定位播放",
  empty: "没有音符",
  play: "播放", pause: "暂停", previewReady: "可实时试听", planning: "正在分析乐谱…",
  renderLive: "实时渲染",
  realtimeTip: "开：边播边合成（实时渲染）；关：先渲染整首再播放（离线渲染）",
  loading: "加载引擎…",
  warningSeparator: "；",
  openFailed: (detail: unknown) => `打不开这个文件：${detail}`,
  engineFailed: (detail: unknown) => `引擎加载失败：${detail}`,
  renderFailed: (detail: string) => `渲染失败：${detail}`,
  exportPartial: (n: number) => `还有 ${n} 句没渲染完，先导出已完成的部分？`,
  rendering: (done: number, total: number, threads: number) => `渲染中 ${done}/${total} 句（${threads} 线程）`,
  rendered: (n: number) => `已渲染 ${n} 句`,
  selected: (n: number) => `选中 ${n} 个音符`,
  beats: (n: number) => `${n} 拍`,
  unknownLane: (id: string) => `已忽略未知参数轨「${id}」`,
  unreadNote: (note: number, lyric: string) => `第 ${note} 个音符「${lyric}」无法读音，将唱作 a`,
  lanes: {
    pitch: { label: "音高偏移", hint: "0 是当前音符的音高，正值升高，负值降低" },
    pressure: { label: "气压", hint: "绝对肺压（cmH₂O）" },
    tension: { label: "张力", hint: "绝对张力（0..1）" },
    breathiness: { label: "气声", hint: "绝对气声（0..1）" },
    brightness: { label: "明亮度", hint: "绝对明亮度（0..1）" },
    roughness: { label: "粗糙度", hint: "绝对粗糙度（0..1）：抖动、沙哑" },
    vibrato: { label: "颤音幅度", hint: "绝对深度（音分），0 = 不颤" },
    vibratoRate: { label: "颤音频率", hint: "绝对速度（Hz）" },
    jaw: { label: "开口（下巴）", hint: "下巴的目标位置（大 = 张开）" },
    lipAp: { label: "唇开合", hint: "唇开合的目标位置（大 = 张）" },
    lipProt: { label: "唇前突", hint: "唇前突的目标位置（大 = 噘嘴）" },
    lipWidth: { label: "唇展", hint: "唇展的目标位置（大 = 咧开）" },
    tbX: { label: "舌位前后", hint: "舌位前后的目标位置（大 = 前）" },
    tbY: { label: "舌位高低", hint: "舌位高低的目标位置（大 = 高）" },
    ttX: { label: "舌尖前后", hint: "舌尖前后的目标位置（只在辅音摆放舌尖时生效）" },
    ttY: { label: "舌尖高低", hint: "舌尖高低的目标位置（只在辅音摆放舌尖时生效）" },
    ttCurl: { label: "卷舌", hint: "卷舌的目标位置（大 = 卷）" },
    root: { label: "舌根", hint: "舌根的目标位置（大 = 前推）" },
    velum: { label: "鼻音（软腭）", hint: "软腭的目标位置（大 = 鼻音多）" },
    larynx: { label: "喉位", hint: "喉位的目标位置（大 = 升高）" },
    epilarynx: { label: "会厌收紧", hint: "会厌收紧的目标位置（大 = 更紧）" },
    ventricular: { label: "室带", hint: "室带的目标位置（大 = 沙哑、嘶吼）" },
  },
};

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

const en: typeof zh = {
  pageTitle: "CHIMERA Studio · Physical Modeling Vocal Editor",
  language: "Interface language",
  meter: "Time signature",
  replay: "Return to cursor",
  replayTip: "When off, resume from the paused position",
  fill: "Fill lyrics",
  fillTip: "Fill lyrics (Ctrl+L)",
  demo: "Demo",
  file: "File",
  newProject: "New",
  open: "Open",
  save: "Save",
  exportWav: "Export WAV",
  importMidi: "Import MIDI",
  midiTitle: "Choose a MIDI track",
  midiHelp: "This file has several tracks. Choose one to import; the current notes will be replaced (you can undo).",
  midiTrack: (n) => `Track ${n}`,
  midiNotes: (n) => count(n, "note"),
  midiRange: (low, high) => `Range ${low}–${high}`,
  midiNoNotes: "This MIDI file has no notes.",
  midiFailed: (detail) => `Could not read this MIDI file: ${detail}`,
  importAction: "Import",
  gender: "Gender",
  genderTip: "0 male … 1 female",
  child: "Child voice",
  childTip: "0 adult … 1 child",
  pressure: "Pressure",
  pressureTip: "Lung pressure (cmH₂O), controls overall intensity",
  tension: "Tension",
  breath: "Breathiness",
  bright: "Brightness",
  rough: "Roughness",
  roughTip: "Jitter and roughness",
  showHead: "Show head",
  showHeadTip: "The head in the roll's corner. Turn it off to see just the notes",
  headAlt: "3D head showing articulator movement during playback",
  cursor: "Cursor",
  lyric: "Lyrics",
  lyricTip: "Double-click empty space to add a quarter note. Hold and drag on the second click to set its length. Drag notes to move, drag their right edge to resize, or drag empty space to select. Shift+click selects a range. Ctrl/Cmd+click toggles individual notes.",
  pitch: "Pitch",
  pitchTip: "Draw pitch directly on the piano roll. The curve height sets the actual pitch.",
  defaultHint: "Space to play or stop · Ctrl+Z to undo · Ctrl+Shift+Z to redo",
  fillHelp: "Fill from the earliest selected note, or from the first note if none are selected. Use - to sustain the previous vowel.",
  split: "Split by",
  auto: "Automatic (by script)",
  space: "Spaces",
  character: "Characters",
  sample: "chang2 ting2 wai4",
  cancel: "Cancel",
  apply: "Apply",
  general: "General",
  articulators: "Articulators",
  cents: "cents",
  confirmNew: "Clear the current project? You can undo this.",
  editing: "Editing lyrics · Enter or Tab for next note · Esc to cancel",
  drawPitch: "Draw within a note",
  drawValue: "Left-drag to draw absolute values",
  laneHelp: "Right-click or Alt to erase points · Blue shows the default, red shows the curve",
  pitchHelp: "Pitch tool · Draw along the piano roll · Right-click or Alt to erase points · Click the ruler to set playback position",
  noteActions: "Ctrl+Shift+←/→ to shift lyrics · ↑↓ to transpose (Shift for octaves) · Delete to remove",
  editLyric: "Enter to edit lyrics",
  rollHelp: "Double-click empty space to add a quarter note, hold and drag on the second click to set its length · Double-click a note to edit lyrics, drag to move, drag its right edge to resize · Drag empty space to select · Shift+wheel to scroll, Ctrl+wheel to zoom · Click the ruler to set playback position",
  empty: "No notes",
  play: "Play", pause: "Pause", previewReady: "Ready to play", planning: "Analyzing score…",
  renderLive: "Live render",
  realtimeTip: "On: synthesize while playing (live). Off: render the whole song first, then play (offline).",
  loading: "Loading engine…",
  warningSeparator: "; ",
  openFailed: (detail: unknown) => `Could not open file: ${detail}`,
  engineFailed: (detail: unknown) => `Engine failed to load: ${detail}`,
  renderFailed: (detail: string) => `Render failed: ${detail}`,
  exportPartial: (n: number) => `${count(n, "phrase")} still pending. Export the finished audio?`,
  rendering: (done: number, total: number, threads: number) => `Rendering ${done}/${count(total, "phrase")} (${count(threads, "thread")})`,
  rendered: (n: number) => `Rendered ${count(n, "phrase")}`,
  selected: (n: number) => `${count(n, "note")} selected`,
  beats: (n: number) => `${count(n, "beat")}`,
  unknownLane: (id: string) => `Unknown curve lane “${id}” ignored`,
  unreadNote: (note: number, lyric: string) => `Cannot read “${lyric}” at note ${note}. Singing “a” instead.`,
  lanes: {
    pitch: { label: "Pitch offset", hint: "Relative to the note in cents. Positive raises pitch, negative lowers it" },
    pressure: { label: "Pressure", hint: "Absolute lung pressure (cmH₂O)" },
    tension: { label: "Tension", hint: "Absolute tension (0–1)" },
    breathiness: { label: "Breathiness", hint: "Absolute breathiness (0–1)" },
    brightness: { label: "Brightness", hint: "Absolute brightness (0–1)" },
    roughness: { label: "Roughness", hint: "Absolute roughness (0–1): jitter and rasp" },
    vibrato: { label: "Vibrato depth", hint: "Depth in cents (0 disables vibrato)" },
    vibratoRate: { label: "Vibrato rate", hint: "Rate in Hz" },
    jaw: { label: "Jaw opening", hint: "Jaw position (higher opens the mouth)" },
    lipAp: { label: "Lip opening", hint: "Lip aperture (higher opens the lips)" },
    lipProt: { label: "Lip protrusion", hint: "Lip protrusion (higher pushes the lips forward)" },
    lipWidth: { label: "Lip spread", hint: "Lip width (higher spreads the lips)" },
    tbX: { label: "Tongue body front/back", hint: "Tongue body position (higher moves forward)" },
    tbY: { label: "Tongue body height", hint: "Tongue body height (higher raises it)" },
    ttX: { label: "Tongue tip front/back", hint: "Tongue tip position (higher moves forward during consonant articulation)" },
    ttY: { label: "Tongue tip height", hint: "Tongue tip height (higher raises it during consonant articulation)" },
    ttCurl: { label: "Tongue tip curl", hint: "Tongue tip curl (higher increases curl)" },
    root: { label: "Tongue root", hint: "Tongue root position (higher pushes it forward)" },
    velum: { label: "Nasality (velum)", hint: "Velum opening (higher increases nasality)" },
    larynx: { label: "Larynx height", hint: "Larynx position (higher raises it)" },
    epilarynx: { label: "Epilaryngeal narrowing", hint: "Epilaryngeal constriction (higher tightens it)" },
    ventricular: { label: "False vocal folds", hint: "False vocal fold constriction (higher adds rasp and growl)" },
  },
};

export type LaneId = keyof typeof zh.lanes;
export type Messages = typeof zh;
export const messages = { "zh-CN": zh, en, ja, ko, ru };
export type Locale = keyof typeof messages;

function isLocale(value: string | null): value is Locale {
  return value !== null && Object.hasOwn(messages, value);
}

export function preferredLocale(saved: string | null, languages: readonly string[]): Locale {
  if (isLocale(saved)) return saved;
  for (const language of languages) {
    const base = language.toLowerCase().split("-")[0];
    if (base === "zh") return "zh-CN";
    if (isLocale(base)) return base;
  }
  return "zh-CN";
}

export let strings = zh;
export function setLocale(locale: Locale): void {
  strings = messages[locale];
}

type TextKey = { [K in keyof typeof zh]: typeof zh[K] extends string ? K : never }[keyof typeof zh];

export function translatePage(): void {
  for (const [binding, attribute] of [["msg", null], ["tip", "title"], ["aria", "aria-label"], ["placeholder", "placeholder"]] as const) {
    for (const el of document.querySelectorAll<HTMLElement>(`[data-${binding}]`)) {
      const text = strings[el.dataset[binding] as TextKey];
      if (typeof text !== "string") throw new Error(`Unknown message: ${el.dataset[binding]}`);
      if (attribute) el.setAttribute(attribute, text);
      else el.textContent = text;
    }
  }
}
