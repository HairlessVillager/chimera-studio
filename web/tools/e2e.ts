/**
 * Smoke test of the built site in Chromium: it loads, renders the demo, edits re-render only what
 * they touch, and nothing errors. `bun run build && bun run preview`, then
 * `bun tools/e2e.ts [url] [screenshot.png]`.
 */
import { deepStrictEqual } from "node:assert";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const url = process.argv[2] ?? "http://127.0.0.1:5319/";
const shot = process.argv[3] ?? "/tmp/studio-e2e.png";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? "/usr/bin/chromium", args: ["--autoplay-policy=no-user-gesture-required"] });
const page = await browser.newPage({ locale: "en-US", viewport: { width: 1400, height: 820 } });
const errors: string[] = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(String(e)));

const fail = async (msg: string) => {
  await page.screenshot({ path: shot });
  console.error(`FAIL: ${msg}\nerrors: ${errors.join("\n") || "none"}\nscreenshot: ${shot}`);
  await browser.close();
  process.exit(1);
};
const status = () => page.locator("#status").textContent();
const waitRendered = async (what: string, ms = 60000) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    const s = (await status()) ?? "";
    if (await page.locator('#status[data-state="rendered"]').count()) return { s, secs: (Date.now() - t) / 1000 };
    await page.waitForTimeout(100);
  }
  return fail(`${what}: still "${await status()}"`);
};

await page.goto(url);
await page.evaluate(() => localStorage.clear());
await page.reload();
const first = await waitRendered("first render");
const demo = JSON.parse(readFileSync(new URL("../public/demo.json", import.meta.url), "utf8"));
const loaded = await page.evaluate(() => JSON.parse(localStorage.getItem("chimera-studio:project")!));
deepStrictEqual(loaded, demo);
const language = page.locator("#language");
deepStrictEqual(await page.locator("html").getAttribute("lang"), "en");
deepStrictEqual(await status(), "Rendered 10 phrases");
deepStrictEqual(await page.locator("[data-lane=jaw]").textContent(), "Jaw opening");
await page.click("#fill");
deepStrictEqual(await page.locator("#fill-text").getAttribute("aria-label"), "Lyrics");
deepStrictEqual(await page.locator("#fill-mode option:checked").textContent(), "Automatic (Chinese characters or whole pinyin syllables)");
await page.click("#fill-cancel");
for (const [locale, lyrics, jaw, progress] of [
  ["ja", "歌詞", "顎の開き", "10フレーズのレンダリング完了"],
  ["ko", "가사", "턱 벌림", "프레이즈 10개 렌더링 완료"],
  ["ru", "Текст песни", "Раскрытие челюсти", "Готово: 10 фраз"],
]) {
  await language.selectOption(locale);
  deepStrictEqual(await page.locator("html").getAttribute("lang"), locale);
  deepStrictEqual(await page.locator("#fill-text").getAttribute("aria-label"), lyrics);
  deepStrictEqual(await page.locator("[data-lane=jaw]").textContent(), jaw);
  deepStrictEqual(await status(), progress);
}
await language.selectOption("zh-CN");
deepStrictEqual(await status(), "已渲染 10 句");
deepStrictEqual(await page.locator("[data-lane=jaw]").textContent(), "开口（下巴）");
deepStrictEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("chimera-studio:project")!)), demo);
console.log(`demo: ${first!.s} in ${first!.secs.toFixed(1)} s`);
if (await page.locator("header :is(#rewind, #play, #undo, #redo)").count()) {
  await fail("removed controls are still in the header");
}

// a lane stroke over the first line re-renders that line only
await page.click('#lanes button[data-lane="jaw"]');
const lane = page.locator("#lane");
const box = (await lane.boundingBox())!;
const roll = (await page.locator("#roll").boundingBox())!;
// 90 px per beat from the key strip's edge (56 px) and one row per semitone (32 px)
const KEYS = 56, RULER = 22, ROW = 32, PX = 90;
const bx = (beat: number) => box.x + KEYS + beat * PX;
await page.mouse.move(bx(2), box.y + box.height * 0.3);
await page.mouse.down();
for (let b = 2; b <= 6; b += 0.25) await page.mouse.move(bx(b), box.y + box.height * 0.3);
await page.mouse.up();
await page.waitForTimeout(250);
const during = (await status()) ?? "";
if (!await page.locator('#status[data-state="rendering"][data-done="9"][data-total="10"]').count()) await fail(`a stroke over line 1 should re-render it alone: "${during}"`);
const second = await waitRendered("after a stroke");
console.log(`stroke on line 1: "${during}" → ${second!.s} in ${second!.secs.toFixed(1)} s`);
// Lift the pen, then draw backwards in the same parameter lane.
const jawStrokes = () => page.evaluate(() => JSON.parse(localStorage.getItem("chimera-studio:project")!).laneStrokes.jaw as [number, number][][]);
const firstJawStroke = (await jawStrokes()).at(-1)!;
await page.mouse.move(bx(8), box.y + box.height * 0.7);
await page.mouse.down();
await page.mouse.move(bx(7), box.y + box.height * 0.65);
await page.mouse.up();
const jaw = await jawStrokes();
if (!jaw.some(s => JSON.stringify(s) === JSON.stringify(firstJawStroke)) ||
    jaw.at(-1)!.length < 2 || firstJawStroke.at(-1)![0] >= jaw.at(-1)![0][0]) await fail("parameter strokes joined across a gap");

// a new note in the empty space before the first line
await page.mouse.dblclick(roll.x + KEYS + 1.5 * PX, roll.y + RULER + 8 * ROW + ROW / 2);
await page.waitForTimeout(300);
const n = await page.evaluate(() => JSON.parse(localStorage.getItem("chimera-studio:project")!).notes.length);
if (n !== demo.notes.length + 1) await fail(`double-click added no note (${n} notes)`);
await waitRendered("after adding a note");

// Changing language preserves the selected note and its lyrics.
await language.selectOption("en");
if (!(await page.locator("#editor-hint").textContent())?.includes("Enter to edit lyrics")) await fail("lost selection on language change");

// lyric edit through the input
await page.keyboard.press("Enter");
await page.keyboard.type("好");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

// undo removes the note again
await page.keyboard.press("Control+z");
await page.waitForTimeout(300);
const m = await page.evaluate(() => JSON.parse(localStorage.getItem("chimera-studio:project")!).notes.length);
if (m !== demo.notes.length) await fail(`undo left ${m} notes`);
await waitRendered("after undo");

// the pitch cursor draws the pitch curve on the roll itself (over 外, beats 6..7.5, midi 72)
await page.click('#lanes button[data-tool="pitch"]');
// the roll fits the notes in view when a project loads (Editor.fitPitch), so its top row is not
// the default 80: work it out the same way to put the stroke two semitones under the note
const top = await page.evaluate(
  ({ row, ruler }) => {
    const p = JSON.parse(localStorage.getItem("chimera-studio:project")!);
    const midis = p.notes.filter((n: { len: number }) => n.len > 0).map((n: { midi: number }) => n.midi);
    const hi = Math.max(...midis), lo = Math.min(...midis);
    const rows = Math.max(4, Math.floor((document.getElementById("roll")!.clientHeight - ruler) / row));
    const spare = Math.max(0, rows - (hi - lo + 1));
    return Math.max(40, Math.min(108, hi + Math.min(4, Math.floor(spare / 2))));
  },
  { row: ROW, ruler: RULER },
);
const ry = (midi: number) => roll.y + RULER + (top - midi) * ROW + ROW / 2;
const pitchStrokes = () => page.evaluate(() => JSON.parse(localStorage.getItem("chimera-studio:project")!).pitchStrokes as [number, number][][]);
await page.mouse.move(bx(6.2), ry(70));
await page.mouse.down();
for (let b = 6.2; b <= 7.4; b += 0.2) await page.mouse.move(bx(b), ry(70 - (b - 6.2) * 2));
await page.mouse.up();
await page.waitForTimeout(250);
const firstStroke = (await pitchStrokes()).at(-1)!;
if (firstStroke.length < 2) await fail("the pitch cursor drew no line");
await page.mouse.move(bx(9.5), ry(70));
await page.mouse.down();
await page.mouse.move(bx(9), ry(71));
await page.mouse.up();
const strokes = await pitchStrokes();
const secondStroke = strokes.at(-1)!;
if (!strokes.some(s => JSON.stringify(s) === JSON.stringify(firstStroke)) ||
    secondStroke.length < 2 || secondStroke[0][0] <= firstStroke.at(-1)![0]) {
  await fail("two separate pitch strokes were joined");
}
await waitRendered("after a pitch stroke");
await page.click('#lanes button[data-tool="lyric"]');

// Space starts and stops playback without a toolbar button.
const audio = await page.evaluateHandle(() => {
  const calls = { started: 0, stopped: 0 };
  const { start, stop } = AudioBufferSourceNode.prototype;
  AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof start>) {
    start.apply(this, args);
    calls.started++;
  };
  AudioBufferSourceNode.prototype.stop = function (...args: Parameters<typeof stop>) {
    stop.apply(this, args);
    calls.stopped++;
  };
  return calls;
});
await page.keyboard.press("Space");
if (!(await audio.jsonValue()).started) await fail("Space didn't start playback");
const playing = await audio.jsonValue();
await language.selectOption("zh-CN");
deepStrictEqual(await audio.jsonValue(), playing);
await page.keyboard.press("Space");
if (!(await audio.jsonValue()).stopped) await fail("Space didn't stop playback");

await page.screenshot({ path: shot });

// Play immediately after drawing +200 cents on a sustained C4. Measure the buffer actually
// sent to Web Audio: a stale mix would still sing C4, even with the correct curve on screen.
await page.evaluate(() => {
  const key = "chimera-studio:project";
  const p = JSON.parse(localStorage.getItem(key)!);
  Object.assign(p, { bpm: 60, notes: [{ start: 0, len: 3, midi: 60, lyric: "啊" }], curves: {}, pitchStrokes: [], laneStrokes: {} });
  localStorage.setItem(key, JSON.stringify(p));
});
await page.reload();
await waitRendered("sustained C4");
deepStrictEqual(await language.inputValue(), "zh-CN");
deepStrictEqual(await status(), "已渲染 1 句");
await language.selectOption("en");
deepStrictEqual(await status(), "Rendered 1 phrase");
await page.click('#lanes button[data-lane="pitch"]');
const played = await page.evaluateHandle(() => {
  const measurement = { hz: 0 };
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...args: Parameters<typeof start>) {
    start.apply(this, args);
    const buffer = this.buffer!;
    const samples = buffer.getChannelData(0);
    const at = Math.floor(buffer.sampleRate * 1.5);
    let best = -Infinity;
    for (let lag = Math.floor(buffer.sampleRate / 330); lag <= buffer.sampleRate / 240; lag++) {
      let dot = 0, energy = 0;
      for (let i = at; i < at + 2048; i++) {
        dot += samples[i] * samples[i + lag];
        energy += samples[i + lag] ** 2;
      }
      const score = dot / Math.sqrt(energy);
      if (score > best) {
        best = score;
        measurement.hz = buffer.sampleRate / lag;
      }
    }
  };
  return measurement;
});
const pitchBox = (await lane.boundingBox())!;
await page.mouse.move(pitchBox.x + KEYS + PX * 0.25, pitchBox.y + 10);
await page.mouse.down();
await page.mouse.move(pitchBox.x + KEYS + PX * 2.75, pitchBox.y + 10, { steps: 5 });
await page.mouse.up();
await page.keyboard.press("Space");
await page.waitForFunction(m => m.hz > 0, played);
const { hz } = await played.jsonValue();
if (Math.abs(hz - 293.66) > 5) await fail(`+200 cents on C4 played ${hz} Hz; expected D4`);
console.log(`pitch lane +200 cents: playback measured ${hz.toFixed(1)} Hz`);
if (errors.length) await fail(`console errors`);
console.log(`ok, screenshot ${shot}`);
await browser.close();
