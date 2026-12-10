/** The project the editor edits, and the analysis/render results it gets back from the engine. */

export interface Note {
  /** start (beats) */
  start: number;
  /** length (beats) */
  len: number;
  midi: number;
  /** a character, toned pinyin ("hang2"), or "-" to continue the previous vowel */
  lyric: string;
}

export interface VoiceSettings {
  pressure: number;
  tension: number;
  breathiness: number;
  brightness: number;
  roughness: number;
  /** vibrato rate (Hz), the `vibratoRate` lane sets it absolutely */
  vibratoRate: number;
}

export const METERS = {
  "4/4": { bar: 4, unit: 1 },
  "3/4": { bar: 3, unit: 1 },
  "2/4": { bar: 2, unit: 1 },
  "6/8": { bar: 3, unit: 0.5 },
} as const;

export type Meter = keyof typeof METERS;

export function parseMeter(value: unknown): Meter {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(METERS, value) ? value as Meter : "4/4";
}

export interface Project {
  /** project format: 2 = curves hold absolute values */
  version: number;
  bpm: number;
  meter: Meter;
  body: { female: number; child: number };
  voice: VoiceSettings;
  notes: Note[];
  /** lane id → points [beat, absolute value], sorted by beat */
  laneStrokes?: Record<string, [number, number][][]>;
  pitchStrokes?: [number, number][][];
  curves: Record<string, [number, number][]>;
}

export const DEFAULT_VOICE: VoiceSettings = { pressure: 9, tension: 0.55, breathiness: 0.15, brightness: 0.25, roughness: 0.1, vibratoRate: 6 };

export function emptyProject(): Project {
  return { version: 2, bpm: 100, meter: "4/4", body: { female: 1, child: 0 }, voice: { ...DEFAULT_VOICE }, notes: [], curves: {} };
}

// ---------------------------------------------------------------- engine results

export interface NoteInfo {
  pinyin: string;
  ipa: string;
  phrase: number;
  unread: boolean;
}

export interface PhraseJob {
  notes: number[];
  /** song time (s) of the request's 0 */
  start: number;
  from: number;
  to: number;
  request: unknown;
}

export interface Analysis {
  phrases: PhraseJob[];
  notes: NoteInfo[];
  warnings: string[];
}

export interface PlannedSegment {
  ipa: string;
  t0: number;
  t1: number;
  kind: string;
}

/** A rendered phrase (times relative to its request's 0). */
export interface Rendered {
  rate: number;
  f0: Float32Array;
  voicing: Float32Array;
  level: Float32Array;
  artic: Float32Array[];
  /** the plan's own pitch (Hz; no curve, no vibrato), per frame */
  defaultF0: Float32Array;
  /** the plan's own articulator targets (no curve), per frame, by articulator */
  defaultArtic: Float32Array[];
  segments: PlannedSegment[];
  overrides: number;
  audio: Float32Array;
}

// ---------------------------------------------------------------- lanes

/** The engine's articulator order (upstream `ArticKey::NAMES`). */
export const ARTIC_KEYS = ["jaw", "tbX", "tbY", "ttX", "ttY", "ttCurl", "root", "lipAp", "lipProt", "lipWidth", "labiodental", "velum", "larynx", "epilarynx", "ventricular", "lateral", "dorsum"] as const;

/** Each articulator's range (upstream `ARTIC_SPECS`): its lane's drawing range. */
export const ARTIC_RANGE: Record<(typeof ARTIC_KEYS)[number], [number, number]> = {
  jaw: [-0.1, 2.6], tbX: [1.0, 4.8], tbY: [4.8, 9.2], ttX: [3.5, 8.0], ttY: [5.0, 10.8], ttCurl: [0, 1], root: [-1, 1],
  lipAp: [-0.4, 2.4], lipProt: [-0.2, 1.5], lipWidth: [0, 1], labiodental: [0, 1], velum: [-0.25, 1.4], larynx: [-1.6, 1.6],
  epilarynx: [0, 1], ventricular: [0, 1], lateral: [0, 1], dorsum: [0, 1],
};

/**
 * A parameter lane. Its curve holds the value itself (absolute), not an offset from a default:
 * `lo..hi` is the value range the panel draws, and the engine is told the same values.
 */
export interface Lane {
  id: string;
  label: string;
  hint: string;
  unit: string;
  /** the panel's display range (cents from the note for pitch) */
  lo: number;
  hi: number;
  /** decimals shown */
  digits: number;
  group: "常规" | "发音器官";
  /**
   * The default value drawn as the blue line where it is a constant (the voice settings); lanes
   * whose default comes from the plan read it from the render instead.
   */
  default?: (v: VoiceSettings) => number;
}

/** An articulator lane: its value is the target position of the articulator, in engine units. */
function artic(id: (typeof ARTIC_KEYS)[number], label: string, hint: string, unit = "cm"): Lane {
  const [lo, hi] = ARTIC_RANGE[id];
  return { id, label, hint, unit, lo, hi, digits: 2, group: "发音器官" };
}

export const LANES: Lane[] = [
  {
    id: "pitch", label: "音高偏移", hint: "0 是当前音符的音高，正值升高，负值降低", unit: "音分", lo: -200, hi: 200, digits: 0, group: "常规",
  },
  { id: "pressure", label: "气压", hint: "绝对肺压（cmH₂O）", unit: "cmH₂O", lo: 0, hi: 30, digits: 1, group: "常规", default: (v) => v.pressure },
  { id: "tension", label: "张力", hint: "绝对张力（0..1）", unit: "", lo: 0, hi: 1, digits: 2, group: "常规", default: (v) => v.tension },
  { id: "breathiness", label: "气声", hint: "绝对气声（0..1）", unit: "", lo: 0, hi: 1, digits: 2, group: "常规", default: (v) => v.breathiness },
  { id: "brightness", label: "明亮度", hint: "绝对明亮度（0..1）", unit: "", lo: 0, hi: 1, digits: 2, group: "常规", default: (v) => v.brightness },
  { id: "vibrato", label: "颤音幅度", hint: "绝对深度（音分），0 = 不颤", unit: "音分", lo: 0, hi: 150, digits: 0, group: "常规", default: () => 0 },
  { id: "vibratoRate", label: "颤音频率", hint: "绝对速度（Hz）", unit: "Hz", lo: 1, hi: 12, digits: 1, group: "常规", default: (v) => v.vibratoRate },
  artic("jaw", "开口（下巴）", "下巴的目标位置（大 = 张开）"),
  artic("lipAp", "唇开合", "唇开合的目标位置（大 = 张）"),
  artic("lipProt", "唇前突", "唇前突的目标位置（大 = 噘嘴）"),
  artic("lipWidth", "唇展", "唇展的目标位置（大 = 咧开）", ""),
  artic("tbX", "舌位前后", "舌位前后的目标位置（大 = 前）"),
  artic("tbY", "舌位高低", "舌位高低的目标位置（大 = 高）"),
  artic("ttX", "舌尖前后", "舌尖前后的目标位置（只在辅音摆放舌尖时生效）"),
  artic("ttY", "舌尖高低", "舌尖高低的目标位置（只在辅音摆放舌尖时生效）"),
  artic("ttCurl", "卷舌", "卷舌的目标位置（大 = 卷）", ""),
  artic("root", "舌根", "舌根的目标位置（大 = 前推）"),
  artic("velum", "鼻音（软腭）", "软腭的目标位置（大 = 鼻音多）", "cm²"),
  artic("larynx", "喉位", "喉位的目标位置（大 = 升高）"),
  artic("epilarynx", "会厌收紧", "会厌收紧的目标位置（大 = 更紧）", ""),
  artic("ventricular", "室带", "室带的目标位置（大 = 沙哑、嘶吼）", ""),
];

export function lane(id: string): Lane {
  return LANES.find((l) => l.id === id) ?? LANES[0];
}

export const midiName = (m: number) => ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"][((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
export const hzToMidi = (f: number) => 69 + 12 * Math.log2(f / 440);


/** Lyrics text → one entry per note: Han characters one by one; Latin words (pinyin, with an
 * optional tone number) whole; "-" (continue the vowel) as is; punctuation and spaces dropped. */
export function splitLyrics(text: string, mode: "auto" | "space" | "character" = "auto"): string[] {
  if (mode === "space") return text.match(/\S+/gu) ?? [];
  if (mode === "character") return text.normalize("NFC").match(/[\p{L}\p{N}]\p{M}*|[-~～ー+]/gu) ?? [];
  const out: string[] = [];
  for (const m of text.matchAll(/[\u3400-\u9fff\uf900-\ufaff]|[A-Za-zāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜüÜ]+[1-5]?|[-~～ー+]/g)) out.push(m[0]);
  return out;
}
