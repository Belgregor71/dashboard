import { test, expect } from "@playwright/test";
import http from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import express from "express";
import voiceRoutes from "../server/routes/voice.js";
import { makeVoiceTiming, END_WAIT_MS, ANSWER_WAIT_MS } from "../server/services/voiceTiming.js";
import { addVoiceTimes, buildRow, vet, VOICE_BANDS } from "../server/services/dailyRecord.js";

/* How long the voice takes (docs/VOICE-TIMING.md). Every sentence here is invented. */

test.describe("one request", () => {
  let t, v;
  test.beforeEach(() => { t = 1_000_000; v = makeVoiceTiming({ now: () => t }); });
  const ask = (gap = 500) => { v.level(); t += gap; return v.text(); };

  test("two times: the first is the gap plus the usual wait, the second starts when the text arrives", () => {
    const turn = ask(500);
    t += 1234;
    v.answer({ turn, spoken: true });
    expect(v.recent()).toEqual([{ stopToTextEstimatedMs: 500 + END_WAIT_MS, textToSoundMs: 1234, answer: "spoken" }]);
    expect(v.take()).toEqual({ text: [980], sound: [1234], silent: 0, unknown: 0 });
    expect(v.take()).toEqual({ text: [], sound: [], silent: 0, unknown: 0 });
  });

  test("the LAST loudness frame counts, and only for the request it belongs to", () => {
    v.level(); t += 3000;
    const first = ask(400);
    v.answer({ turn: first, spoken: false });
    t += 10_000;
    v.answer({ turn: v.text(), spoken: false }); // text with no recording before it
    expect(v.recent().map((r) => r.stopToTextEstimatedMs)).toEqual([880, null]);
    v.answer({ turn: ask(36_000), spoken: false });
    expect(v.take().text).toEqual([880]); // too old to be this request's
  });

  test("no spoken answer is counted as that, and has no time", () => {
    v.answer({ turn: ask(), spoken: false });
    expect(v.recent()[0]).toMatchObject({ textToSoundMs: null, answer: "none" });
    expect(v.take()).toMatchObject({ sound: [], silent: 1, unknown: 0 });
  });

  test("a replaced request is discarded, even if its answer turns up late", () => {
    const old = ask();
    t += 300;
    const next = ask();
    t += 100;
    v.answer({ turn: old, spoken: true });
    expect(v.take()).toEqual({ text: [], sound: [], silent: 0, unknown: 0 });
    t += 600;
    v.answer({ turn: next, spoken: true });
    expect(v.take()).toEqual({ text: [980], sound: [700], silent: 0, unknown: 0 });
    expect(v.recent().map((r) => r.answer)).toEqual(["replaced", "spoken"]);
  });

  test("a page that never answers is not known, which is neither silent nor zero; a second report changes nothing", () => {
    const turn = ask();
    t += ANSWER_WAIT_MS + 1;
    v.answer({ turn, spoken: true });
    v.answer({ turn, spoken: false });
    expect(v.take()).toMatchObject({ sound: [], silent: 0, unknown: 1 });
  });

  test("testing leaves nothing behind", () => {
    v.answer({ turn: ask(), spoken: true, test: true });
    expect(v.take()).toEqual({ text: [], sound: [], silent: 0, unknown: 0 });
    expect(v.recent()).toEqual([]);
  });

  test("only the last twenty are held", () => {
    for (let i = 0; i < 25; i += 1) v.answer({ turn: ask(i), spoken: false });
    expect(v.recent()).toHaveLength(20);
    expect(v.recent()[0].stopToTextEstimatedMs).toBe(5 + END_WAIT_MS);
  });
});

test.describe("the day's row", () => {
  const DAY = "2027-03-10";
  const row = (voice) => buildRow(DAY, { depth: {}, features: {}, rows: [], since: null, now: new Date("2027-03-11T04:02:00+10:00"), machine: { samples: [], starts: [], voice } });
  const day = (over) => row({ minutes: 1440, text: [], sound: [], silent: 0, unknown: 0, ...over }).voice.responseTime;

  test("counts by band, the first always marked estimated and the second measured", () => {
    const r = day({ text: [999, 1000, 1999, 2000], sound: [999, 1000, 2999, 3000, 9000], silent: 2, unknown: 1 });
    expect(r.stopToText).toEqual({ quality: "estimated", backfilled: false, value: { fast: 1, medium: 2, slow: 1, typicalMs: 1999, slowestMs: 2000 } });
    expect(r.textToSound).toEqual({ quality: "measured", backfilled: false, value: { fast: 1, medium: 2, slow: 2, typicalMs: 2999, slowestMs: 9000, noSpokenAnswer: 2, notKnown: 1 } });
    expect(VOICE_BANDS).toEqual({ stopToText: [1000, 2000], textToSound: [1000, 3000] });
  });

  test("a day with no requests has no typical time; a day nobody watched is missing", () => {
    expect(day({}).textToSound.value).toMatchObject({ fast: 0, typicalMs: null, slowestMs: null, noSpokenAnswer: 0 });
    expect(day({ minutes: 600 }).textToSound.quality).toBe("partial");
    expect(day({ minutes: 600 }).stopToText.quality).toBe("estimated");
    for (const voice of [undefined, { ...{ minutes: 0, text: [], sound: [], silent: 0, unknown: 0 } }]) {
      const r = row(voice).voice.responseTime;
      expect([r.stopToText.quality, r.textToSound.quality, r.textToSound.value]).toEqual(["missing", "missing", null]);
    }
  });

  test("what waits for the night keeps no order, and the row passes the privacy check", () => {
    const tally = {};
    addVoiceTimes(tally, { text: [900, 700], sound: [2000, 100], silent: 1, unknown: 0 }, 60_000, 60_000);
    addVoiceTimes(tally, { text: [800], sound: [], silent: 0, unknown: 1 }, 600_000, 60_000); // a hang: not watched
    expect(tally).toEqual({ minutes: 1, text: [700, 800, 900], sound: [100, 2000], silent: 1, unknown: 1 });
    expect(vet(row(tally))).toBe(null);
    expect(vet(row({ minutes: 1440, text: ["invented words"], sound: [], silent: 0, unknown: 0 }))).toBeTruthy();
  });
});

test("the running service saves a request's times, and a fault in them costs the feeds nothing", () => {
  // Its own process: the service starts once per process.
  const run = (voice) => {
    const dir = mkdtempSync(path.join(tmpdir(), "voice-"));
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { readFileSync } from "node:fs";
      import { startDailyRecord } from "./server/services/dailyRecord.js";
      import { voiceTiming } from "./server/services/voiceTiming.js";
      const dir = ${JSON.stringify(dir)};
      await startDailyRecord({ dir, sampleMs: 300, feedMs: 50, read: async () => ({ depth: { days: {} }, features: { days: {} }, rows: [] }) ${voice} });
      voiceTiming.level(); voiceTiming.answer({ turn: voiceTiming.text(), spoken: true });
      await new Promise((ok) => setTimeout(ok, 1500));
      console.log(JSON.stringify(Object.values(JSON.parse(readFileSync(dir + "/state.json", "utf8")).days)[0])); process.exit(0);`], { encoding: "utf8", timeout: 20_000 });
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout.trim().split("\n").at(-1));
  };
  const day = run("");
  expect(day.voice).toMatchObject({ silent: 0, unknown: 0 });
  expect([day.voice.text.length, day.voice.sound.length]).toEqual([1, 1]); // once, not once per look
  expect(day.voice.minutes).toBeGreaterThan(0);
  const broken = run(", voice: () => { throw new TypeError('invented'); }");
  expect(broken.voice).toEqual({});
  expect(broken.feeds.weather.unknown).toBeGreaterThan(0);
});

test.describe("the routes", () => {
  let server, port;
  test.beforeAll(async () => {
    server = http.createServer(express().use(express.json(), voiceRoutes));
    await new Promise((ok) => server.listen(0, "0.0.0.0", ok));
    port = server.address().port;
  });
  test.afterAll(() => { server.closeAllConnections(); server.close(); });
  const call = (path, body, host = "127.0.0.1") => fetch(`http://${host}:${port}${path}`, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const recent = async () => (await (await call("/api/voice/timing")).json()).recent;

  test("a request through the real routes: a doorbell's \"speaking\" is not an answer, and no words come back", async () => {
    let id;
    const events = new Promise((ok) => {
      const req = http.get(`http://127.0.0.1:${port}/api/voice/stream`, (res) => res.on("data", (b) => {
        const hit = /event: voice_transcript\ndata: (.*)/.exec(String(b));
        if (hit) { ok(JSON.parse(hit[1])); req.destroy(); }
      }));
      req.on("error", () => {});
    });
    await new Promise((ok) => setTimeout(ok, 200));
    await call("/api/voice/level", { rms: 900 });
    await call("/api/voice/transcript", { text: "marmalade for zebulon" });
    id = (await events).turn;
    const before = (await recent()).length;
    await call("/api/voice/speaking", { speaking: true });
    await call("/api/voice/speaking", { speaking: false });
    expect(await recent()).toHaveLength(before);
    expect((await call("/api/voice/answer", { turn: id, spoken: true })).status).toBe(204);
    const all = await recent();
    expect(all).toHaveLength(before + 1);
    expect(all.at(-1).answer).toBe("spoken");
    expect(all.at(-1).stopToTextEstimatedMs).toBeGreaterThanOrEqual(END_WAIT_MS);
    expect(Object.keys(all.at(-1))).toEqual(["stopToTextEstimatedMs", "textToSoundMs", "answer"]);
    expect(JSON.stringify(all)).not.toMatch(/marmalade|zebulon/i);
  });

  test("a malformed report is refused, and so is anyone but the kiosk", async () => {
    for (const body of [{}, { turn: "1", spoken: true }, { turn: 1, spoken: "yes" }]) expect((await call("/api/voice/answer", body)).status).toBe(400);
    const lan = Object.values(networkInterfaces()).flat().find((i) => i?.family === "IPv4" && !i.internal)?.address;
    test.skip(!lan, "no LAN address on this machine");
    expect((await call("/api/voice/answer", { turn: 1, spoken: true }, lan)).status).toBe(403);
    expect((await call("/api/voice/timing", undefined, lan)).status).toBe(403);
  });
});

/* ── The page: which sound is the answer ──────────────────────────────────────
   The stream is a stand-in on this page only, so nothing reaches another test. */
test.describe("the page", () => {
  const wav = (seconds, rate = 8000) => {
    const n = Math.floor(rate * seconds), b = Buffer.alloc(44 + n * 2);
    b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
    b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
    return b;
  };

  async function boot(page, { tts, converse, assist } = {}) {
    const log = [];
    await page.clock.install({ time: new Date("2026-07-06T12:00:00") }); // awake
    await page.addInitScript(() => {
      // What the room hears and what the page reports, in the order they happen.
      window.__order = [];
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        for (const e of ["playing", "ended"]) this.addEventListener(e, () => window.__order.push(e), { capture: true, once: true });
        window.__order.push("asked to play");
        return play.call(this);
      };
      const realFetch = window.fetch;
      window.fetch = (url, o) => { if (String(url).includes("/api/voice/answer")) window.__order.push("reported"); return realFetch(url, o); };
      const Real = window.EventSource;
      window.EventSource = function (url, o) {
        if (!String(url).includes("/api/voice/stream")) return new Real(url, o);
        const fake = Object.assign(new EventTarget(), { readyState: 1, close() {} });
        window.__say = (text, turn) => fake.dispatchEvent(new MessageEvent("voice_transcript", { data: JSON.stringify({ text, source: "mic", turn }) }));
        return fake;
      };
      let real;
      Object.defineProperty(window, "CONFIG", { configurable: true, get: () => real, set: (v) => {
        real = v ?? {};
        real.features = { ...real.features, voiceSession: true, voiceHalfDuplex: true, voiceStreaming: true, v3LatestWins: true, v3CastVoice: false };
      } });
    });
    await page.route("**/api/voice/answer", (r) => { log.push(["answer", r.request().postDataJSON()]); return r.fulfill({ status: 204 }); });
    await page.route("**/api/voice/speaking", (r) => { log.push(["speaking", r.request().postDataJSON().speaking]); return r.fulfill({ status: 204 }); });
    await page.route("**/api/tts/speak", tts ?? ((r) => { log.push(["tts"]); return r.fulfill({ contentType: "audio/wav", body: wav(0.3) }); }));
    await page.route("**/api/voice/assist", (r) => r.fulfill({ json: assist ?? { handled: false } }));
    await page.route("**/api/voice/converse", converse ?? ((r) => r.fulfill({ status: 502, json: { reply: null } })));
    await page.goto("/v3/");
    await page.waitForFunction(() => window.__say && window.__v3Voice && window.__v3Alert);
    return log;
  }
  const answers = (log) => log.filter(([k]) => k === "answer").map(([, b]) => b);
  const idle = (page) => expect.poll(() => page.evaluate(() => window.__v3Voice().busy), { timeout: 15_000 }).toBe(false);
  const spokeThen = (log) => log.filter(([k, v]) => k === "speaking" && v === true).length;
  const chunk = (text) => ({ contentType: "text/event-stream", body: `event: chunk\ndata: ${JSON.stringify({ text })}\n\nevent: done\ndata: ${JSON.stringify({ reply: text, source: "claude" })}\n\n` });

  test("its own answer is reported once, when it starts to play", async ({ page }) => {
    const log = await boot(page);
    await page.evaluate(() => window.__say("what time is it", 41));
    await idle(page);
    expect(answers(log)).toEqual([{ turn: 41, spoken: true }]);
    // Not when it is asked for, which would flatter the figure, nor when it has finished.
    expect(await page.evaluate(() => window.__order)).toEqual(["asked to play", "playing", "reported", "ended"]);
  });

  test("the streamed reply is reported once, however many sentences it has", async ({ page }) => {
    const log = await boot(page, { converse: (r) => r.fulfill({ contentType: "text/event-stream", body: `${["One invented line.", "Two invented lines."].map((t) => `event: chunk\ndata: ${JSON.stringify({ text: t })}\n\n`).join("")}event: done\ndata: ${JSON.stringify({ reply: "One invented line. Two invented lines.", source: "claude" })}\n\n` }) });
    await page.evaluate(() => window.__say("zzz tell me about pirates", 42));
    await idle(page);
    expect(log.filter(([k]) => k === "tts")).toHaveLength(2);
    expect(answers(log)).toEqual([{ turn: 42, spoken: true }]);
  });

  test("an answer that is only shown or done is reported as not spoken", async ({ page }) => {
    const log = await boot(page, { assist: { handled: true, speech: null } });
    await page.evaluate(() => window.__say("turn on the lights in the invented room", 43));
    await idle(page);
    expect(answers(log)).toEqual([{ turn: 43, spoken: false }]);
    expect(log.filter(([k]) => k === "tts")).toEqual([]);
  });

  test("the doorbell speaking while a request waits is not its answer", async ({ page }) => {
    let go; const held = new Promise((ok) => (go = ok));
    const log = await boot(page, { converse: async (r) => { await held; await r.fulfill(chunk("An invented reply.")); } });
    await page.evaluate(() => window.__say("zzz tell me about pirates", 44));
    await page.evaluate(() => { window.__v3Alert("binary_sensor.doorbell_ringing", "on"); });
    await page.waitForTimeout(1500);
    expect(answers(log)).toEqual([]);
    go();
    await idle(page);
    expect(answers(log)).toEqual([{ turn: 44, spoken: true }]);
  });

  test("the doorbell and a typed request, with nothing asked aloud, report nothing", async ({ page }) => {
    const log = await boot(page);
    await page.evaluate(() => window.__v3Alert("binary_sensor.doorbell_ringing", "on"));
    await expect.poll(() => spokeThen(log), { timeout: 10_000 }).toBeGreaterThan(0); // it really did speak
    await page.evaluate(() => window.__v3Transcript("what time is it"));
    expect(spokeThen(log)).toBeGreaterThan(1);
    expect(answers(log)).toEqual([]);
  });

  test("a timer going off after its request was answered adds nothing", async ({ page }) => {
    const log = await boot(page);
    await page.evaluate(() => window.__say("set a timer for one minute", 45));
    await idle(page);
    expect(answers(log)).toEqual([{ turn: 45, spoken: true }]);
    const before = log.filter(([k]) => k === "tts").length;
    await page.clock.fastForward(61_000);
    await expect.poll(() => log.filter(([k]) => k === "tts").length, { timeout: 15_000 }).toBeGreaterThan(before);
    await page.waitForTimeout(500);
    expect(answers(log)).toHaveLength(1);
  });

  test("a request replaced by a newer one never reports", async ({ page }) => {
    const log = await boot(page, { converse: async (r) => { await new Promise((ok) => setTimeout(ok, 2500)); await r.fulfill(chunk("Too late.")).catch(() => {}); } });
    await page.evaluate(() => window.__say("zzz tell me about pirates", 46));
    await page.waitForTimeout(400);
    await page.evaluate(() => window.__say("what time is it", 47));
    await idle(page);
    await page.waitForTimeout(2600);
    expect(answers(log)).toEqual([{ turn: 47, spoken: true }]);
  });

  test("the excuse played when the voice cannot be reached is not an answer", async ({ page }) => {
    const log = await boot(page, {
      tts: (r) => r.fulfill({ json: { excuse: ["/invented-excuse.wav"] } }),
      converse: (r) => r.fulfill(chunk("An invented reply."))
    });
    let played = 0;
    await page.route("**/invented-excuse.wav", (r) => { played += 1; return r.fulfill({ contentType: "audio/wav", body: wav(0.3) }); });
    await page.evaluate(() => window.__say("zzz tell me about pirates", 48));
    await idle(page);
    expect(played).toBe(1);
    expect(spokeThen(log)).toBe(1); // the room heard something
    expect(answers(log)).toEqual([{ turn: 48, spoken: false }]);
  });

  test("a request made while testing says so", async ({ page }) => {
    const log = await boot(page);
    await page.evaluate(() => { window.__v3Probe(); window.__say("what time is it", 49); });
    await idle(page);
    expect(answers(log)).toEqual([{ turn: 49, spoken: true, test: true }]);
  });
});
