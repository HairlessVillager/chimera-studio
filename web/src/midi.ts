/**
 * Standard MIDI Files: just enough to list a file's tracks and turn one of them into score notes.
 *
 * The editor sings one note at a time, so a track's notes come back in time order; notes that
 * share a start are ordered low to high, which leaves the highest one sounding when the engine
 * cuts each note off where the next begins. Positions are in beats, like the project's.
 */
import { METERS, type Meter } from "./model.ts";

export interface MidiNote {
  /** start in beats (quarter notes) */
  start: number;
  /** length in beats */
  len: number;
  midi: number;
}

export interface MidiTrack {
  /** the track's name meta event, or null if it has none */
  name: string | null;
  /** the track's notes, in time order (chords low to high) */
  notes: MidiNote[];
}

export interface MidiSong {
  /** ticks per quarter note */
  division: number;
  /** the file's first tempo, in beats per minute */
  bpm: number | null;
  /** the file's first time signature, if the project has that meter */
  meter: Meter | null;
  tracks: MidiTrack[];
}

/** The lowest and highest midi of a track's notes, or null when it has none. */
export function noteRange(notes: readonly MidiNote[]): [number, number] | null {
  if (!notes.length) return null;
  let lo = notes[0].midi;
  let hi = lo;
  for (const { midi } of notes) {
    if (midi < lo) lo = midi;
    if (midi > hi) hi = midi;
  }
  return [lo, hi];
}

/** Read a `.mid` file. Throws when it is not a Standard MIDI File this editor can time. */
export function parseMidi(input: ArrayBuffer | Uint8Array): MidiSong {
  const data = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const ascii = (at: number) => String.fromCharCode(data[at], data[at + 1], data[at + 2], data[at + 3]);

  if (data.length < 14 || ascii(0) !== "MThd") throw new Error("not a Standard MIDI File");
  const headerLength = view.getUint32(4);
  if (headerLength < 6 || 8 + headerLength > data.length) throw new Error("invalid MIDI header");
  const format = view.getUint16(8);
  if (format > 2) throw new Error(`unsupported MIDI format ${format}`);
  const division = view.getUint16(12);
  if (division & 0x8000) throw new Error("SMPTE-timed MIDI files are not supported");
  if (!division) throw new Error("invalid MIDI division");

  const tracks: MidiTrack[] = [];
  let bpm: number | null = null;
  let meter: Meter | null = null;
  let at = 8 + headerLength;
  while (at + 8 <= data.length) {
    const id = ascii(at);
    const size = view.getUint32(at + 4);
    const start = at + 8;
    const end = start + size;
    if (end > data.length) throw new Error("truncated MIDI chunk");
    if (id === "MTrk") {
      const track = parseTrack(data, start, end, division);
      tracks.push({ name: track.name, notes: track.notes });
      bpm ??= track.bpm;
      meter ??= track.meter;
    }
    at = end;
  }
  return { division, bpm, meter, tracks };
}

interface ParsedTrack extends MidiTrack {
  bpm: number | null;
  meter: Meter | null;
}

/** One `MTrk` chunk: its events, with note pairs closed by their note-offs. */
function parseTrack(data: Uint8Array, start: number, end: number, division: number): ParsedTrack {
  /** channel << 8 | note → the starts of its open notes (oldest first) */
  const open = new Map<number, number[]>();
  const notes: MidiNote[] = [];
  let name: string | null = null;
  let bpm: number | null = null;
  let meter: Meter | null = null;
  let running = 0;
  let tick = 0;
  let lastTick = 0;
  let at = start;

  const close = (key: number, when: number) => {
    const starts = open.get(key);
    const from = starts?.shift();
    if (from === undefined) return;
    if (!starts!.length) open.delete(key);
    const len = (when - from) / division;
    // a note-on and its note-off at the same tick never sounds
    if (len > 0) notes.push({ start: from / division, len, midi: key & 0xff });
  };

  while (at < end) {
    let delta = 0;
    for (;;) {
      if (at >= end) throw new Error("truncated MIDI track");
      const byte = data[at++];
      delta = delta * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) break;
    }
    tick += delta;
    lastTick = tick;
    if (at >= end) throw new Error("truncated MIDI track");

    let status = data[at];
    if (status & 0x80) at++;
    else status = running;
    const kind = status & 0xf0;

    if (status === 0xff) {
      if (at >= end) throw new Error("truncated MIDI track");
      const type = data[at++];
      const [length, next] = variable(data, at, end);
      at = next;
      if (at + length > end) throw new Error("truncated MIDI event");
      if (type === 0x03 && name === null) {
        name = text(data.subarray(at, at + length));
      } else if (type === 0x51 && length === 3 && bpm === null) {
        const microseconds = (data[at] << 16) | (data[at + 1] << 8) | data[at + 2];
        if (microseconds > 0) bpm = 60_000_000 / microseconds;
      } else if (type === 0x58 && length >= 2 && meter === null) {
        const signature = `${data[at]}/${2 ** data[at + 1]}`;
        if (Object.hasOwn(METERS, signature)) meter = signature as Meter;
      }
      at += length;
      // meta events end a run of channel messages sent with running status
      running = 0;
      if (type === 0x2f) break;
    } else if (status === 0xf0 || status === 0xf7) {
      const [length, next] = variable(data, at, end);
      at = next + length;
      if (at > end) throw new Error("truncated MIDI event");
      running = 0;
    } else if (kind === 0x80 || kind === 0x90) {
      if (at + 1 >= end) throw new Error("truncated MIDI event");
      const key = ((status & 0x0f) << 8) | data[at];
      const velocity = data[at + 1];
      at += 2;
      running = status;
      if (kind === 0x90 && velocity > 0) {
        let starts = open.get(key);
        if (!starts) open.set(key, (starts = []));
        starts.push(tick);
      } else {
        close(key, tick);
      }
    } else if (kind === 0xa0 || kind === 0xb0 || kind === 0xe0) {
      if (at + 1 >= end) throw new Error("truncated MIDI event");
      at += 2;
      running = status;
    } else if (kind === 0xc0 || kind === 0xd0) {
      if (at >= end) throw new Error("truncated MIDI event");
      at += 1;
      running = status;
    } else {
      throw new Error(`unsupported MIDI event 0x${status.toString(16)}`);
    }
  }

  // a note left on at the end of its track stops with the track's last event
  for (const [key, starts] of open) for (const from of starts) {
    const len = (lastTick - from) / division;
    if (len > 0) notes.push({ start: from / division, len, midi: key & 0xff });
  }
  // one voice sings one note: at a shared start the highest comes last, so the engine's cut
  // leaves that note sounding (a chord collapses to its top note instead of falling silent)
  notes.sort((a, b) => a.start - b.start || a.midi - b.midi);
  return { name, notes, bpm, meter };
}

function variable(data: Uint8Array, at: number, end: number): [number, number] {
  let value = 0;
  for (let i = 0; i < 4; i++) {
    if (at >= end) throw new Error("truncated MIDI track");
    const byte = data[at++];
    value = value * 128 + (byte & 0x7f);
    if (!(byte & 0x80)) return [value, at];
  }
  throw new Error("invalid MIDI variable-length quantity");
}

function text(bytes: Uint8Array): string | null {
  const decoded = new TextDecoder().decode(bytes).replaceAll("\0", "").trim();
  return decoded || null;
}
