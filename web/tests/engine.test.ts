/** The wasm engine through the same wrapper the workers use. Run after `bun run wasm`. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Studio, gunzip } from "../src/wasm.ts";
import { splitLyrics, type Project } from "../src/model.ts";

const gen = new URL("../public/gen/", import.meta.url);
const studio = new Studio(new WebAssembly.Module(readFileSync(new URL("studio.wasm", gen))));
studio.loadLexicon(await gunzip(readFileSync(new URL("mandarin.txt.gz", gen)).buffer as ArrayBuffer));
const demo: Project = JSON.parse(readFileSync(new URL("../public/demo.json", import.meta.url), "utf8"));

describe("engine", () => {
  test("the demo splits into ten render phrases, read with the lexicon", () => {
    const a = studio.analyze(demo);
    expect(a.phrases.length).toBe(10);
    expect(a.warnings).toEqual([]);
    expect(a.notes.slice(0, 3).map((n) => n.pinyin)).toEqual(["chang2", "ting2", "wai4"]);
  });

  test("analysis warnings identify the lane or note for translation", () => {
    const warnings = studio.analyze({
      ...demo, notes: [{ start: 0, len: 1, midi: 60, lyric: "🦊" }],
      laneStrokes: { obsolete: [] },
    }).warnings;
    expect(warnings).toEqual([
      { code: "unknownLane", id: "obsolete" },
      { code: "unreadNote", note: 1, lyric: "🦊" },
    ]);
  });

  test("a phrase renders, the same every time", () => {
    const req = JSON.stringify(studio.analyze(demo).phrases[0].request);
    const t = performance.now();
    const a = studio.render(req);
    const secs = (performance.now() - t) / 1000;
    console.log(`wasm: ${(a.audio.length / 48000).toFixed(1)} s of voice in ${secs.toFixed(1)} s (${(a.audio.length / 48000 / secs).toFixed(1)}x real time)`);
    const b = studio.render(req);
    expect(a.audio.length).toBeGreaterThan(48000);
    // not Math.max(...audio): a line of a slow song is more samples than a spread call takes
    let peak = 0;
    for (const s of a.audio) peak = Math.max(peak, Math.abs(s));
    expect(peak).toBeGreaterThan(0.1);
    expect(a.audio).toEqual(b.audio);
    expect(a.artic.length).toBe(17);
    expect(a.f0.length).toBe(a.voicing.length);
  }, 60000);

  test("a bad request is an error, and the engine still works after it", () => {
    expect(() => studio.render("{}")).toThrow();
    expect(studio.analyze(demo).phrases.length).toBe(10);
  });
});

test("the lexicon reads whether or not the host already gunzipped it", async () => {
  const gz = readFileSync(new URL("mandarin.txt.gz", gen));
  const a = await gunzip(gz.buffer.slice(gz.byteOffset, gz.byteOffset + gz.byteLength) as ArrayBuffer);
  const plain = new TextEncoder().encode(a);
  expect(await gunzip(plain.buffer as ArrayBuffer)).toBe(a);
  expect(a.startsWith("㐀\tqiu1")).toBe(true);
});

test("lyrics split one per note", () => {
  expect(splitLyrics("晚风，吹过 hang2 - 河")).toEqual(["晚", "风", "吹", "过", "hang2", "-", "河"]);
  expect(splitLyrics("  长亭　wai4\n-  ", "space")).toEqual(["长亭", "wai4", "-"]);
  expect(splitLyrics("𠮷，AB -", "character")).toEqual(["𠮷", "A", "B", "-"]);
});
