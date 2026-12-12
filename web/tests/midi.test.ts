import { describe, expect, test } from "bun:test";
import { noteRange, parseMidi } from "../src/midi.ts";

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
const utf8 = (text: string) => [...new TextEncoder().encode(text)];
const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];

function vlq(n: number): number[] {
  const out = [n & 0x7f];
  while ((n = Math.floor(n / 128))) out.unshift((n & 0x7f) | 0x80);
  return out;
}

function chunk(id: string, body: number[]): number[] {
  return [...ascii(id), ...u32(body.length), ...body];
}

function file(...tracks: number[][]): Uint8Array {
  return new Uint8Array([
    ...ascii("MThd"), ...u32(6),
    0, 1, // format 1
    0, tracks.length,
    0x01, 0xe0, // 480 ticks per quarter note
    ...tracks.flatMap((track) => chunk("MTrk", track)),
  ]);
}

const endOfTrack = [0x00, 0xff, 0x2f, 0x00];

describe("MIDI import", () => {
  test("tracks keep their names, notes, tempo and meter", () => {
    const song = parseMidi(file(
      [
        // name, tempo (120 bpm), 3/4, then C4 and D4
        0x00, 0xff, 0x03, 0x05, ...ascii("Piano"),
        0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20,
        0x00, 0xff, 0x58, 0x04, 0x03, 0x02, 0x18, 0x08,
        0x00, 0x90, 0x3c, 0x64,
        ...vlq(480), 0x80, 0x3c, 0x40,
        0x00, 0x90, 0x3e, 0x64,
        // notes off through running status: the 0x90 above still applies
        ...vlq(240), 0x3e, 0x00,
        ...endOfTrack,
      ],
      [
        // a UTF-8 track name, and two overlapping notes
        0x00, 0xff, 0x03, ...vlq(9), ...utf8("主旋律"),
        0x00, 0x90, 0x48, 0x64,
        ...vlq(480), 0x90, 0x4c, 0x64,
        ...vlq(480), 0x80, 0x48, 0x00,
        0x00, 0x80, 0x4c, 0x00,
        ...endOfTrack,
      ],
    ));

    expect(song.division).toBe(480);
    expect(song.bpm).toBeCloseTo(120, 6);
    expect(song.meter).toBe("3/4");
    expect(song.tracks.map((t) => t.name)).toEqual(["Piano", "主旋律"]);
    expect(song.tracks[0].notes).toEqual([
      { start: 0, len: 1, midi: 60 },
      { start: 1, len: 0.5, midi: 62 },
    ]);
    expect(song.tracks[1].notes).toEqual([
      { start: 0, len: 2, midi: 72 },
      { start: 1, len: 1, midi: 76 },
    ]);
    expect(noteRange(song.tracks[0].notes)).toEqual([60, 62]);
    expect(noteRange(song.tracks[1].notes)).toEqual([72, 76]);
    expect(noteRange([])).toBeNull();
  });

  test("a chord stays in time order, zero-length notes are dropped, and an open note ends with its track", () => {
    const song = parseMidi(file([
      0x00, 0x90, 0x3c, 0x64, // C4
      0x00, 0x90, 0x40, 0x64, // E4, same start
      ...vlq(480), 0x80, 0x3c, 0x00,
      0x00, 0x80, 0x40, 0x00,
      0x00, 0x90, 0x43, 0x64, // G4 on and off at the same tick: never sounds
      0x00, 0x80, 0x43, 0x00,
      0x00, 0x90, 0x45, 0x64, // A4 has no note-off
      ...vlq(240), 0xb0, 0x07, 0x64, // a controller event is the track's last moment
      ...endOfTrack,
    ]));

    expect(song.tracks[0].notes).toEqual([
      { start: 0, len: 1, midi: 60 },
      { start: 0, len: 1, midi: 64 },
      { start: 1, len: 0.5, midi: 69 },
    ]);
  });

  test("a file that is not a Standard MIDI File is rejected", () => {
    expect(() => parseMidi(new TextEncoder().encode("not a midi file"))).toThrow();
    expect(() => parseMidi(new Uint8Array([...ascii("MThd"), ...u32(6), 0, 0, 0, 0, 0x80, 0x00]))).toThrow();
  });
});
