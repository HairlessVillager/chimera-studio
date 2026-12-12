/**
 * Smoke test of the built site in Chromium: edits prepare the score, playback streams audio in
 * real-time mode and plays the finished mix in offline mode, and export synthesizes the entire
 * song. Run `bun run build`, then `bun tools/e2e.ts [url] [screenshot.png]`.
 */
import { deepStrictEqual } from "node:assert";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";

/** A small format-1 MIDI file: two named tracks at 120 bpm (Piano C4–G4, Lead C5–D5). */
function midiFile(): Uint8Array {
  const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
  const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
  const vlq = (n: number): number[] => {
    const out = [n & 0x7f];
    while ((n = Math.floor(n / 128))) out.unshift((n & 0x7f) | 0x80);
    return out;
  };
  const chunk = (id: string, body: number[]) => [...ascii(id), ...u32(body.length), ...body];
  const name = (text: string) => [0x00, 0xff, 0x03, ...vlq(text.length), ...ascii(text)];
  const note = (pitch: number, ticks: number) => [0x00, 0x90, pitch, 0x64, ...vlq(ticks), 0x80, pitch, 0x40];
  const end = [0x00, 0xff, 0x2f, 0x00];
  const piano = [...name("Piano"), 0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20, ...note(60, 480), ...note(64, 480), ...note(67, 480), ...end];
  const lead = [...name("Lead"), ...note(72, 960), ...note(74, 960), ...end];
  return new Uint8Array([...ascii("MThd"), ...u32(6), 0, 1, 0, 2, 0x01, 0xe0, ...chunk("MTrk", piano), ...chunk("MTrk", lead)]);
}

const url = process.argv[2] ?? "https://studio.test/";
const shot = process.argv[3] ?? (process.env.TEMP ?? "/tmp") + "/studio-e2e.png";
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
const playing = async () => (await page.locator("#status").getAttribute("data-playing")) === "true";
const waitForPlaying = async (what: string, want: boolean) => {
  const t = Date.now();
  while (Date.now() - t < 8000) {
    if ((await playing()) === want) return;
    await page.waitForTimeout(50);
  }
  await fail(`${what}: the transport did not ${want ? "start" : "stop"}`);
};
const waitReady = async (what: string, ms = 60000) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    const s = (await status()) ?? "";
    if (await page.locator('#status[data-state="ready"]').count()) return { s, secs: (Date.now() - t) / 1000 };
    await page.waitForTimeout(100);
  }
  return fail(`${what}: still "${await status()}"`);
};

if (!process.argv[2]) {
  const root = new URL("../dist/", import.meta.url);
  // Chromium loads worklet scripts outside Playwright's request interception.
  // Supply the exact built module as a blob in this server-free fixture.
  await page.addInitScript(() => {
    const add = Worklet.prototype.addModule;
    Worklet.prototype.addModule = async function(url, options) {
      const blob = URL.createObjectURL(await (await fetch(url)).blob());
      try { await add.call(this, blob, options); }
      finally { URL.revokeObjectURL(blob); }
    };
  });
  const mime: Record<string, string> = { js: "text/javascript", css: "text/css", html: "text/html", wasm: "application/wasm", json: "application/json" };
  await page.context().route("https://studio.test/**", async route => {
    const pathname = new URL(route.request().url()).pathname.slice(1) || "index.html";
    const file = new URL(pathname, root);
    if (!file.href.startsWith(root.href)) return route.abort();
    await route.fulfill({ body: readFileSync(file), contentType: mime[pathname.split(".").pop()!] ?? "application/octet-stream" });
  });
}
await page.goto(url);
await page.evaluate(() => localStorage.clear());
await page.reload();
const first = await waitReady("first render");
const demo = JSON.parse(readFileSync(new URL("../public/demo.json", import.meta.url), "utf8"));
const loaded = await page.evaluate(() => JSON.parse(localStorage.getItem("chimera-studio:project")!));
deepStrictEqual(loaded, demo);
const language = page.locator("#language");
deepStrictEqual(await page.locator("html").getAttribute("lang"), "en");
deepStrictEqual(await status(), "Ready to play");
deepStrictEqual(await page.locator("[data-lane=jaw]").textContent(), "Jaw opening");
await page.click("#fill");
deepStrictEqual(await page.locator("#fill-text").getAttribute("aria-label"), "Lyrics");
deepStrictEqual(await page.locator("#fill-mode option:checked").textContent(), "Automatic (by script)");
await page.click("#fill-cancel");
for (const [locale, lyrics, jaw, progress] of [
  ["ja", "歌詞", "顎の開き", "再生できます"],
  ["ko", "가사", "턱 벌림", "재생 준비 완료"],
  ["ru", "Текст песни", "Раскрытие челюсти", "Готово к прослушиванию"],
]) {
  await language.selectOption(locale);
  deepStrictEqual(await page.locator("html").getAttribute("lang"), locale);
  deepStrictEqual(await page.locator("#fill-text").getAttribute("aria-label"), lyrics);
  deepStrictEqual(await page.locator("[data-lane=jaw]").textContent(), jaw);
  deepStrictEqual(await status(), progress);
}
await language.selectOption("zh-CN");
deepStrictEqual(await status(), "可实时试听");
deepStrictEqual(await page.locator("[data-lane=jaw]").textContent(), "开口（下巴）");
deepStrictEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("chimera-studio:project")!)), demo);
console.log(`demo: ${first!.s} in ${first!.secs.toFixed(1)} s`);
if (await page.locator("header :is(#rewind, #undo, #redo)").count()) {
  await fail("removed controls are still in the header");
}

// The header's live-render switch sits next to the head's: on by default (audio is synthesized as
// it plays); off renders every phrase first and then plays the finished mix. The choice outlives
// a reload, as the language and the head's switch do.
const realtime = page.locator("#realtime-toggle");
deepStrictEqual(await realtime.getAttribute("aria-pressed"), "true");
deepStrictEqual(await realtime.getAttribute("title"), "开：边播边合成（实时渲染）；关：先渲染整首再播放（离线渲染）");
await realtime.click();
deepStrictEqual(await realtime.getAttribute("aria-pressed"), "false");
deepStrictEqual(await page.locator("#status").getAttribute("data-mode"), "offline");
await waitReady("offline render");
const phrases = await page.locator("#status").getAttribute("data-total");
deepStrictEqual(await status(), `已渲染 ${phrases} 句`);
deepStrictEqual(await page.locator("#status").getAttribute("data-done"), phrases);
deepStrictEqual(await page.evaluate(() => localStorage.getItem("chimera-studio:render-mode")), "offline");
await page.keyboard.press("Space");
await waitForPlaying("offline playback", true);
await page.waitForTimeout(300);
await page.keyboard.press("Space");
await waitForPlaying("offline pause", false);
await realtime.click();
await waitReady("back to live");
deepStrictEqual(await realtime.getAttribute("aria-pressed"), "true");
deepStrictEqual(await page.locator("#status").getAttribute("data-mode"), "live");
deepStrictEqual(await status(), "可实时试听");
deepStrictEqual(await page.evaluate(() => localStorage.getItem("chimera-studio:render-mode")), "live");
// a reload starts with an empty render cache, so later "no audio was synthesized" checks hold
await page.reload();
await waitReady("reload after the mode test");

// The header's cursor switch: on by default, a pause returns the cursor to where this playback
// began; off leaves it where playback stopped. The choice is remembered, like the other switches.
const replay = page.locator("#replay-toggle");
deepStrictEqual(await replay.getAttribute("aria-pressed"), "true");
deepStrictEqual(await replay.textContent(), "光标归位");
deepStrictEqual(await replay.getAttribute("title"), "关闭时从暂停处继续播放");
const replayRoll = (await page.locator("#roll").boundingBox())!;
const playheadBeat = () => page.evaluate(() => {
  const c = document.getElementById("roll") as HTMLCanvasElement;
  const g = c.getContext("2d")!;
  const dpr = c.width / c.clientWidth;
  const data = g.getImageData(0, Math.round((c.clientHeight - 4) * dpr), c.width, 1).data;
  for (let px = 0; px < c.width; px++) {
    const i = px * 4;
    if (data[i] > 240 && data[i + 1] < 110 && data[i + 2] > 95 && data[i + 2] < 135) return (px / dpr - 56) / 90;
  }
  return -1;
});
const waitUntilBeat = async (what: string, reached: (beat: number) => boolean) => {
  const t = Date.now();
  while (Date.now() - t < 8000) {
    if (reached(await playheadBeat())) return;
    await page.waitForTimeout(50);
  }
  await fail(`${what}: the playhead stuck at beat ${await playheadBeat()}`);
};
// seek to beat 2, play past it, then pause: the cursor comes back to beat 2
await page.mouse.click(replayRoll.x + 56 + 2 * 90, replayRoll.y + 5);
await page.waitForTimeout(100);
deepStrictEqual(Math.round((await playheadBeat()) * 100) / 100, 2);
await page.keyboard.press("Space");
await waitUntilBeat("replay on", (beat) => beat > 2.25);
await page.keyboard.press("Space");
await page.waitForTimeout(150);
if (Math.abs((await playheadBeat()) - 2) > 0.08) await fail(`the cursor did not return: beat ${await playheadBeat()}`);
// switched off, a pause leaves the cursor at the stopped position
await replay.click();
deepStrictEqual(await replay.getAttribute("aria-pressed"), "false");
deepStrictEqual(await page.evaluate(() => localStorage.getItem("chimera-studio:replay")), "0");
await page.keyboard.press("Space");
await waitUntilBeat("replay off", (beat) => beat > 2.45);
await page.keyboard.press("Space");
await page.waitForTimeout(150);
if ((await playheadBeat()) < 2.45) await fail(`the cursor moved back with the switch off: beat ${await playheadBeat()}`);
await page.reload();
await waitReady("reload with the cursor switch off");
deepStrictEqual(await replay.getAttribute("aria-pressed"), "false");
await replay.click();
deepStrictEqual(await page.evaluate(() => localStorage.getItem("chimera-studio:replay")), "1");

// The head in the roll's corner: upstream's head drawn small, its eyes and face turned to the pointer.
await page.waitForSelector('#head.ready, #head.failed[data-reason="unavailable"]', { timeout: 20000 }).catch(() => null);
if (!(await page.locator("#head.ready").count())) {
  // a browser with WebGL turned off leaves the editor working and the head hidden
  if (await page.locator('#head.failed[data-reason="unavailable"]').count()) console.log("head: not drawn (no WebGL)");
  else await fail("the head did not draw");
} else {
  const head = (await page.locator("#head").boundingBox())!;
  const wrap = (await page.locator(".roll-wrap").boundingBox())!;
  if ((await page.locator("#head-canvas").getAttribute("data-gaze")) !== "pointer") {
    await fail("the head's eyes are not aimed at the pointer");
  }
  const centre = { x: head.x + head.width / 2, y: head.y + head.height / 2 };
  if (head.x + head.width > wrap.x + wrap.width + 1 || head.y + head.height > wrap.y + wrap.height + 1 ||
      centre.x < wrap.x + wrap.width / 2 || centre.y < wrap.y + wrap.height / 2) {
    await fail("the head is not in the roll's bottom-right");
  }
  const atRest = await page.locator("#head-canvas").screenshot();
  await page.mouse.move(wrap.x + 4, wrap.y + wrap.height / 2);
  await page.waitForTimeout(600);
  const turned = await page.locator("#head-canvas").screenshot();
  if (atRest.equals(turned)) await fail("the head did not look at the pointer");
  await page.mouse.move(wrap.x + wrap.width / 2, wrap.y + wrap.height / 2);
  await page.waitForTimeout(300);
}

// The head's switch in the header: off hides it, and the choice outlives the project (as the
// language does). It starts the head again on demand, so the chunk is only fetched when shown.
if (await page.locator("#head-toggle").isDisabled()) {
  // no WebGL here: the switch is dead, and there is nothing to hide
  console.log("head: no switch test (the head cannot be drawn in this browser)");
} else {
  deepStrictEqual(await page.locator("#head-toggle").getAttribute("aria-pressed"), "true");
  await page.click("#head-toggle");
  if (await page.locator("#head-canvas").isVisible()) await fail("the head stayed on screen after it was switched off");
  deepStrictEqual(await page.evaluate(() => localStorage.getItem("chimera-studio:head")), "0");
  await page.reload();
  await waitReady("reload with the head switched off");
  deepStrictEqual(await page.locator("#head-toggle").getAttribute("aria-pressed"), "false");
  if (await page.locator("#head-canvas").isVisible()) await fail("the head came back after a reload with it off");
  await page.click("#head-toggle");
  deepStrictEqual(await page.evaluate(() => localStorage.getItem("chimera-studio:head")), "1");
  await page.waitForSelector('#head.ready, #head.failed[data-reason="unavailable"]', { timeout: 20000 }).catch(() => null);
  if (!(await page.locator('#head.ready, #head.failed[data-reason="unavailable"]').count())) {
    await fail("the head did not come back after it was switched on again");
  }
  // the header's buttons take Enter and Space: leave the focus where the rest of the test wants it
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

// Drawing a lane updates the plan without synthesizing audio.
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
await waitReady("after a stroke");
deepStrictEqual(await page.locator("#status").getAttribute("data-done"), "0");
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
await waitReady("after adding a note");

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
await waitReady("after undo");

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
await waitReady("after a pitch stroke");
await page.click('#lanes button[data-tool="lyric"]');

await page.keyboard.press("Space");
await waitForPlaying("playback before the language switch", true);
await language.selectOption("zh-CN");
deepStrictEqual(await page.locator("#status").getAttribute("data-playing"), "true");
await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
await page.keyboard.press("Space");
await waitForPlaying("pause after the language switch", false);

await page.screenshot({ path: shot });

// Play immediately after drawing +200 cents on a sustained C4. Measure the buffer actually
// sent to Web Audio: a stale mix would still sing C4, even with the correct curve on screen.
await page.evaluate(() => {
  const key = "chimera-studio:project";
  const p = JSON.parse(localStorage.getItem(key)!);
  Object.assign(p, { bpm: 60, notes: [{ start: 0, len: 3, midi: 60, lyric: "啊" }, { start: 4, len: 1, midi: 67, lyric: "啊" }], curves: {}, pitchStrokes: [], laneStrokes: {} });
  localStorage.setItem(key, JSON.stringify(p));
});
await page.reload();
await waitReady("sustained C4");
deepStrictEqual(await language.inputValue(), "zh-CN");
deepStrictEqual(await status(), "可实时试听");
await language.selectOption("en");
deepStrictEqual(await status(), "Ready to play");
await page.click('#lanes button[data-lane="pitch"]');
const played = await page.evaluateHandle(() => {
  const measurement = { hz: 0, starts: 0 };
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (this: AudioNode, ...args: any[]) {
    const result = Reflect.apply(connect, this, args);
    if (!(this instanceof AudioWorkletNode)) return result;
    const second = ++measurement.starts === 2;
    const analyser = this.context.createAnalyser();
    analyser.fftSize = 4096;
    Reflect.apply(connect, this, [analyser]);
    const samples = new Float32Array(analyser.fftSize);
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      let best = 0;
      let bestHz = 0;
      for (let lag = second ? 110 : 145; lag <= (second ? 138 : 200); lag++) {
        let dot = 0, energy = 0, base = 0;
        for (let i = 0; i < 2048; i++) {
          dot += samples[i] * samples[i + lag];
          energy += samples[i + lag] ** 2;
          base += samples[i] ** 2;
        }
        const score = dot / Math.sqrt(energy * base);
        if (base > 0.001 && score > best) {
          best = score;
          bestHz = analyser.context.sampleRate / lag;
        }
      }
      if (best > 0.97) measurement.hz = bestHz;
      if (Math.abs(measurement.hz - (second ? 392 : 293.66)) <= 5) clearInterval(timer);
    }, 25);
    return result;
  } as typeof connect;
  return measurement;
});
const pitchBox = (await lane.boundingBox())!;
await page.mouse.move(pitchBox.x + KEYS + PX * 0.25, pitchBox.y + 10);
await page.mouse.down();
await page.mouse.move(pitchBox.x + KEYS + PX * 2.75, pitchBox.y + 10, { steps: 5 });
await page.mouse.up();
const pressed = Date.now();
await page.keyboard.press("Space");
await page.waitForFunction(m => Math.abs(m.hz - 293.66) <= 5, played, { timeout: 8000 }).catch(async () =>
  fail(`live pitch ${JSON.stringify(await played.jsonValue())}, status ${await status()}, transport ${await page.locator("#status").getAttribute("data-playing")}`));
const { hz } = await played.jsonValue();
if (Math.abs(hz - 293.66) > 5) await fail(`+200 cents on C4 played ${hz} Hz; expected D4`);
console.log(`pitch lane +200 cents: playback measured ${hz.toFixed(1)} Hz after ${Date.now() - pressed} ms (includes score update and pitch glide)`);
deepStrictEqual(await page.locator("#status").getAttribute("data-done"), "0");
// Seek directly into the second vowel while the first phrase is playing.
await page.mouse.click(roll.x + KEYS + 4.3 * PX, roll.y + 5);
await page.waitForFunction(m => m.starts === 2 && Math.abs(m.hz - 392) <= 5, played, { timeout: 5000 });
await page.waitForFunction(() => document.getElementById("status")?.dataset.playing === "false");
await page.click("#file-menu-trigger");
const downloading = page.waitForEvent("download");
await page.click("#export");
const bytes = readFileSync((await (await downloading).path())!);
deepStrictEqual(bytes.toString("ascii", 0, 4), "RIFF");
if (bytes.readUInt32LE(40) < 5 * 48000 * 2) await fail("incomplete WAV");
const tail = new Int16Array(bytes.buffer, bytes.byteOffset + 44 + 48000 * 9, 24000);
if (!tail.some(sample => Math.abs(sample) > 100)) await fail("second phrase is silent");

// Importing a MIDI file: the first File item opens the picker; several tracks ask which one,
// showing each track's note count and pitch range.
const midiChooser = page.waitForEvent("filechooser");
// exporting disables its own button, which can leave the menu open: do not toggle it shut
if (!(await page.locator("#file-menu:popover-open").count())) await page.click("#file-menu-trigger");
await page.waitForSelector("#file-menu:popover-open");
deepStrictEqual(await page.locator("#file-menu button").first().textContent(), "Import MIDI");
await page.click("#import-midi");
await (await midiChooser).setFiles({ name: "two-tracks.mid", mimeType: "audio/midi", buffer: Buffer.from(midiFile()) });
await page.waitForSelector("#midi-dialog[open]");
deepStrictEqual(await page.locator("#midi-tracks .midi-track-name").allTextContents(), ["Piano", "Lead"]);
deepStrictEqual(await page.locator("#midi-tracks .midi-track-notes").allTextContents(), ["3 notes", "2 notes"]);
deepStrictEqual(await page.locator("#midi-tracks .midi-track-range").allTextContents(), ["Range C4–G4", "Range C5–D5"]);
deepStrictEqual(await page.locator("#midi-dialog input:checked").getAttribute("value"), "0");
await page.locator("#midi-dialog input[value='1']").check();
await page.click("#midi-ok");
await page.waitForFunction(() => JSON.parse(localStorage.getItem("chimera-studio:project")!).notes.length === 2);
const imported = await page.evaluate(() => JSON.parse(localStorage.getItem("chimera-studio:project")!));
deepStrictEqual(imported.notes, [
  { start: 0, len: 2, midi: 72, lyric: "啊" },
  { start: 2, len: 2, midi: 74, lyric: "啊" },
]);
deepStrictEqual([imported.bpm, imported.meter], [120, "4/4"]);
await waitReady("MIDI import");
console.log("MIDI import: picked the second of two tracks");

if (errors.length) await fail(`console errors`);
console.log(`ok, screenshot ${shot}`);
await browser.close();
