import type { LaneId } from "./i18n.ts";

/** The project the editor edits, and the analysis/render results it gets back from the engine. */

export interface Note {
  /** start (beats) */
  start: number;
  /** length (beats) */
  len: number;
  midi: number;
  /** sung lyrics, or "-" to continue the previous vowel */
  lyric: string;
}

export interface VoiceSettings {
  pressure: number;
  tension: number;
  breathiness: number;
  brightness: number;
  roughness: number;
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

export const DEFAULT_VOICE: VoiceSettings = { pressure: 9, tension: 0.55, breathiness: 0.15, brightness: 0.25, roughness: 0.1 };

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

/** Packed gesture records match the upstream engine_schedule ABI. */
export interface LivePhrase {
  records: Uint8Array;
  duration: number;
  initial: Record<string, number | boolean>;
  changes: [number, Record<string, number>][];
}

export interface Analysis {
  phrases: PhraseJob[];
  notes: NoteInfo[];
  warnings: ({ code: "unknownLane"; id: string } | { code: "unreadNote"; note: number; lyric: string })[];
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
  id: LaneId;
  unit: string;
  /** the panel's display range (cents from the note for pitch) */
  lo: number;
  hi: number;
  /** decimals shown */
  digits: number;
  group: "general" | "articulators";
  /**
   * The default value drawn as the blue line where it is a constant (the voice settings); lanes
   * whose default comes from the plan read it from the render instead.
   */
  default?: (v: VoiceSettings) => number;
}

/** An articulator lane: its value is the target position of the articulator, in engine units. */
function artic(id: LaneId & (typeof ARTIC_KEYS)[number], unit = "cm"): Lane {
  const [lo, hi] = ARTIC_RANGE[id];
  return { id, unit, lo, hi, digits: 2, group: "articulators" };
}

export const LANES: Lane[] = [
  {
    id: "pitch", unit: "cents", lo: -200, hi: 200, digits: 0, group: "general",
  },
  { id: "pressure", unit: "cmH₂O", lo: 0, hi: 30, digits: 1, group: "general", default: (v) => v.pressure },
  { id: "tension", unit: "", lo: 0, hi: 1, digits: 2, group: "general", default: (v) => v.tension },
  { id: "breathiness", unit: "", lo: 0, hi: 1, digits: 2, group: "general", default: (v) => v.breathiness },
  { id: "brightness", unit: "", lo: 0, hi: 1, digits: 2, group: "general", default: (v) => v.brightness },
  { id: "roughness", unit: "", lo: 0, hi: 1, digits: 2, group: "general", default: (v) => v.roughness },
  { id: "vibrato", unit: "cents", lo: 0, hi: 150, digits: 0, group: "general", default: () => 0 },
  { id: "vibratoRate", unit: "Hz", lo: 2, hi: 7, digits: 1, group: "general", default: () => 4 },
  artic("jaw"),
  artic("lipAp"),
  artic("lipProt"),
  artic("lipWidth", ""),
  artic("tbX"),
  artic("tbY"),
  artic("ttX"),
  artic("ttY"),
  artic("ttCurl", ""),
  artic("root"),
  artic("velum", "cm²"),
  artic("larynx"),
  artic("epilarynx", ""),
  artic("ventricular", ""),
];

export function lane(id: string): Lane {
  return LANES.find((l) => l.id === id) ?? LANES[0];
}

export const midiName = (m: number) => ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"][((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
export const hzToMidi = (f: number) => 69 + 12 * Math.log2(f / 440);


/** Assign Han characters, kana runs, English or Russian words, and toned pinyin to notes. */
export function splitLyrics(text: string, mode: "auto" | "space" | "character" = "auto"): string[] {
  if (mode === "space") return text.match(/\S+/gu) ?? [];
  if (mode === "character") return text.normalize("NFC").match(/[\p{L}\p{N}]\p{M}*|[-~～ー+]/gu) ?? [];
  const words = /\p{Script=Han}|[\p{Script=Hiragana}\p{Script=Katakana}ーｰ]+|(?:[вкс]\s+)?\p{Script=Cyrillic}[\p{Script=Cyrillic}\u0301]*(?:-\p{Script=Cyrillic}[\p{Script=Cyrillic}\u0301]*)*|[\p{Script=Latin}\p{M}]+(?:['’\-][\p{Script=Latin}\p{M}]+)*[1-5]?|[-~～+]/giu;
  return text.normalize("NFC").match(words) ?? [];
}
