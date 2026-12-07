/** The project the editor edits, and the analysis/render results it gets back from the engine. */

export interface Note {
  /** start (beats) */
  start: number;
  /** length (beats) */
  len: number;
  midi: number;
  /** a character, toned pinyin ("hang2"), or "-" to continue the previous vowel */
  lyric: string;
  /** sing the note flat, without its Mandarin tone */
  noTone?: boolean;
}

export interface VoiceSettings {
  pressure: number;
  tension: number;
  breathiness: number;
  brightness: number;
  roughness: number;
  /** vibrato rate (Hz), offset by the `vibratoRate` lane; the vibrato's depth is the `vibrato` lane */
  vibratoRate: number;
}

export interface Project {
  bpm: number;
  body: { female: number; child: number };
  voice: VoiceSettings;
  tones: boolean;
  notes: Note[];
  /** lane id → points [beat, value], sorted by beat */
  curves: Record<string, [number, number][]>;
}

export const DEFAULT_VOICE: VoiceSettings = { pressure: 9, tension: 0.55, breathiness: 0.15, brightness: 0.25, roughness: 0.1, vibratoRate: 6 };

export function emptyProject(): Project {
  return { bpm: 100, body: { female: 1, child: 0 }, voice: { ...DEFAULT_VOICE }, tones: true, notes: [], curves: {} };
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
 * Where a lane's default (its value with no curve drawn) comes from. A lane is drawn as its value,
 * and stored as the offset from this default (what the engine takes).
 */
export type LaneBase =
  /** the voice settings: the same all along */
  | { from: "voice"; value: (v: VoiceSettings) => number }
  /**
   * what the phrase sings rendered without this lane's curve, at a frame (`midi`: the note there,
   * if any); null where it has none. Where nothing was rendered the offset is drawn from
   * `fallback`, or not at all.
   */
  | { from: "render"; value: (r: Rendered, frame: number, midi: number | null) => number | null; fallback?: number };

export interface Lane {
  id: string;
  label: string;
  /** what + and − do */
  hint: string;
  unit: string;
  /** the value's drawing range */
  lo: number;
  hi: number;
  /** decimals shown */
  digits: number;
  group: "常用" | "发音器官";
  base: LaneBase;
}

const voice = (value: (v: VoiceSettings) => number): LaneBase => ({ from: "voice", value });

/** An articulator lane: its value is where the articulator is (its target, offset). */
function artic(id: (typeof ARTIC_KEYS)[number], label: string, hint: string, unit = "cm"): Lane {
  const k = ARTIC_KEYS.indexOf(id);
  const [lo, hi] = ARTIC_RANGE[id];
  return { id, label, hint, unit, lo, hi, digits: 2, group: "发音器官", base: { from: "render", value: (r, i) => r.artic[k][i] } };
}

export const LANES: Lane[] = [
  {
    id: "pitch", label: "音高偏移", hint: "+高 / −低", unit: "音分", lo: -200, hi: 200, digits: 0, group: "常用",
    // cents from the note, where voiced; where nothing was sung, from the note itself
    base: { from: "render", value: (r, i, midi) => (midi === null || r.voicing[i] < 0.3 || !(r.f0[i] > 20) ? null : 100 * (hzToMidi(r.f0[i]) - midi)), fallback: 0 },
  },
  // percent of the voice's lung pressure
  { id: "loudness", label: "力度", hint: "+用力（受输出限幅，主要变音色）/ −轻声", unit: "%", lo: 20, hi: 180, digits: 0, group: "常用", base: voice(() => 100) },
  { id: "tension", label: "张力", hint: "+紧 / −松", unit: "", lo: 0, hi: 1, digits: 2, group: "常用", base: voice((v) => v.tension) },
  { id: "breathiness", label: "气声", hint: "+气多 / −实", unit: "", lo: 0, hi: 1, digits: 2, group: "常用", base: voice((v) => v.breathiness) },
  { id: "brightness", label: "明亮度", hint: "+亮 / −暗", unit: "", lo: 0, hi: 1, digits: 2, group: "常用", base: voice((v) => v.brightness) },
  { id: "vibrato", label: "颤音幅度", hint: "颤音深度（不画就没有颤音）", unit: "音分", lo: 0, hi: 150, digits: 0, group: "常用", base: voice(() => 0) },
  { id: "vibratoRate", label: "颤音频率", hint: "+快 / −慢，默认是顶部的颤音速度", unit: "Hz", lo: 1, hi: 12, digits: 1, group: "常用", base: voice((v) => v.vibratoRate) },
  artic("jaw", "开口（下巴）", "+张大 / −合拢"),
  artic("lipAp", "唇开合", "+张 / −闭"),
  artic("lipProt", "唇前突", "+噘嘴 / −收"),
  artic("lipWidth", "唇展", "+咧开 / −圆", ""),
  artic("tbX", "舌位前后", "+前 / −后"),
  artic("tbY", "舌位高低", "+高 / −低"),
  artic("ttX", "舌尖前后", "+前 / −后（只在辅音摆放舌尖时生效）"),
  artic("ttY", "舌尖高低", "+高 / −低（只在辅音摆放舌尖时生效）"),
  artic("ttCurl", "卷舌", "+卷 / −平", ""),
  artic("root", "舌根", "+前推 / −后缩"),
  artic("velum", "鼻音（软腭）", "+鼻音多 / −少", "cm²"),
  artic("larynx", "喉位", "+升高 / −降低"),
  artic("epilarynx", "会厌收紧", "+鼻腔共鸣感（twang）", ""),
  artic("ventricular", "室带", "+沙哑、嘶吼", ""),
];

export function lane(id: string): Lane {
  return LANES.find((l) => l.id === id) ?? LANES[0];
}

/** Piecewise-linear value of a curve, fading to 0 over `fadeBeats` outside its points (as the engine does). */
export function curveAt(pts: [number, number][] | undefined, beat: number, fadeBeats: number): number {
  if (!pts || pts.length === 0) return 0;
  const first = pts[0], last = pts[pts.length - 1];
  if (beat <= first[0]) {
    const u = (first[0] - beat) / fadeBeats;
    return u >= 1 ? 0 : first[1] * (1 - u);
  }
  if (beat >= last[0]) {
    const u = (beat - last[0]) / fadeBeats;
    return u >= 1 ? 0 : last[1] * (1 - u);
  }
  let lo = 0, hi = pts.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (pts[m][0] <= beat) lo = m;
    else hi = m;
  }
  const a = pts[lo], b = pts[hi];
  return a[1] + ((b[1] - a[1]) * (beat - a[0])) / (b[0] - a[0]);
}

/** The engine's fade (s) from a curve's ends to 0 (studio-core `curves::FADE`). */
export const FADE_S = 0.03;

export const midiName = (m: number) => ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"][((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
export const hzToMidi = (f: number) => 69 + 12 * Math.log2(f / 440);


/** Lyrics text → one entry per note: Han characters one by one; Latin words (pinyin, with an
 * optional tone number) whole; "-" (continue the vowel) as is; punctuation and spaces dropped. */
export function splitLyrics(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/[\u3400-\u9fff\uf900-\ufaff]|[A-Za-zāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜüÜ]+[1-5]?|[-~～ー+]/g)) out.push(m[0]);
  return out;
}
