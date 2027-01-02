import { test, expect } from "@playwright/test";
import http from "node:http";
import express from "express";
import { mkdtempSync, readFileSync } from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { historyState, sampleFeeds, getHealth, reportSuccess, reportFailure, FEED_IDS } from "../server/services/healthService.js";
import { addFeedMinutes, buildRow, vet, FEED_STATES } from "../server/services/dailyRecord.js";

/* Feed history: minutes of each day a feed was healthy, warning, failing or unknown.
   The rule every test here serves: nobody knowing is never written as healthy. */

const MIN = 60_000, NOW = Date.parse("2027-03-10T12:00:00+10:00");
const say = (o) => historyState({ level: "ok", now: NOW, ...o });

test.describe("what can be said about a feed", () => {
  test("an on-demand feed is known for an hour after it was last used, and not before or after", () => {
    const used = (state) => say({ kind: "on-demand", state });
    expect(used({})).toBe("unknown");
    expect(used({ lastSuccessAt: NOW - 59 * MIN })).toBe("healthy");
    expect(used({ lastSuccessAt: NOW - 61 * MIN })).toBe("unknown");
    expect(used({ lastFailureAt: NOW - MIN, consecutiveFailures: 1 })).toBe("warning");
    expect(say({ kind: "on-demand", level: "error", state: { lastFailureAt: NOW - MIN, consecutiveFailures: 3 } })).toBe("failing");
    expect(say({ kind: "on-demand", level: "error", state: { lastFailureAt: NOW - 61 * MIN, consecutiveFailures: 3 } })).toBe("unknown");
  });

  test("a heartbeat that has never been heard is unknown until it is late, then failing", () => {
    expect(say({ kind: "heartbeat", state: {} })).toBe("unknown");
    expect(say({ kind: "heartbeat", level: "error", state: {} })).toBe("failing");
    expect(say({ kind: "heartbeat", state: { lastSuccessAt: NOW } })).toBe("healthy");
    expect(say({ kind: "heartbeat", state: { lastSuccessAt: NOW, consecutiveFailures: 2 } })).toBe("warning");
  });

  test("what only Home Assistant can tell is unknown while it is not telling, whatever the level says", () => {
    for (const kind of ["state", "bom", "coverage", "heartbeat"]) {
      for (const level of ["ok", "warn", "error"]) {
        expect(say({ kind, level, connected: false, state: { lastSuccessAt: NOW } })).toBe("unknown");
        expect(say({ kind, level, present: false, state: { lastSuccessAt: NOW } })).toBe("unknown");
      }
    }
  });

  test("the link itself: dead is failing, still starting is unknown", () => {
    const link = (o) => say({ kind: "link", staleMs: 10 * MIN, state: {}, ...o });
    expect(link({ level: "error", connected: false, upMs: MIN })).toBe("unknown");
    expect(link({ level: "error", connected: false, upMs: 11 * MIN })).toBe("failing");
    expect(link({ level: "error", connected: false, upMs: MIN, state: { everConnected: true } })).toBe("failing");
    expect(link({})).toBe("healthy");
  });

  test("a level nobody has defined is unknown", () => expect(say({ kind: "state", level: undefined })).toBe("unknown"));
});

test.describe("the day's minutes", () => {
  const DAY = "2027-03-10";
  const row = (feeds) => buildRow(DAY, { depth: {}, features: {}, rows: [], since: null, now: new Date("2027-03-11T04:02:00+10:00"), machine: feeds && { samples: [], starts: [], feeds } });

  test("minutes nobody watched are unknown, and the four states fill the day", () => {
    const r = row({ weather: { healthy: 600, failing: 30 } });
    expect(r.feeds.quality).toBe("partial");
    expect(r.feeds.value.weather).toEqual({ healthy: 600, warning: 0, failing: 30, unknown: 810 });
    for (const id of FEED_IDS) expect(FEED_STATES.reduce((a, s) => a + r.feeds.value[id][s], 0)).toBe(1440);
    expect(r.feeds.value.plex).toEqual({ healthy: 0, warning: 0, failing: 0, unknown: 1440 });
    expect(vet(r)).toBe(null);
  });

  test("a day watched from end to end is measured; a day never watched is missing, not fault-free", () => {
    expect(row({ weather: { healthy: 1438 } }).feeds.quality).toBe("measured");
    expect(row(null).feeds).toEqual({ value: null, quality: "missing", backfilled: false });
    expect(row({}).feeds.value).toBe(null);
  });

  test("the time that passed is what is added; a hang is added to nothing", () => {
    const t = {};
    addFeedMinutes(t, { fuel: { said: "healthy", worked: 2, failed: 1 } }, MIN, MIN);
    addFeedMinutes(t, { fuel: { said: "failing", worked: 0, failed: 3 } }, 2 * MIN, MIN);
    addFeedMinutes(t, { fuel: { said: "healthy", worked: 1, failed: 0 } }, 30 * MIN, MIN); // asleep or stuck
    addFeedMinutes(t, { fuel: { said: "healthy", worked: 0, failed: 0 } }, -5 * MIN, MIN); // the clock went back
    expect(t).toEqual({ fuel: { healthy: 1, failing: 2, worked: 3, failed: 4 } });
  });

  test("a feed's error text cannot reach the record", () => {
    expect(vet(row({ weather: { healthy: 5, lastError: "12 Madeup Street" } }))).toBe(null);
    expect(JSON.stringify(row({ weather: { healthy: 5, lastError: "12 Madeup Street" } }))).not.toContain("Madeup");
    expect(vet(row({ fuel: { healthy: 5, worked: "12 Madeup Street" } }))).toBeTruthy();
  });
});

test.describe("the newly watched feeds", () => {
  let upstream, app, answer, saved, realFetch;
  const listen = (handler) => new Promise((ok) => { const s = http.createServer(handler); s.listen(0, "127.0.0.1", () => ok(s)); });
  const url = (s, p = "") => `http://127.0.0.1:${s.address().port}${p}`;
  const calls = (id) => { const { said, worked, failed } = sampleFeeds()[id]; return [said, worked, failed]; };

  test.beforeEach(async () => {
    saved = { ...process.env };
    realFetch = globalThis.fetch;
    answer = { status: 200, body: "" };
    upstream = await listen((_q, r) => { r.statusCode = answer.status; if (answer.type) r.setHeader("Content-Type", answer.type); r.end(answer.body); });
    Object.assign(process.env, { PLEX_BASE_URL: url(upstream), PLEX_TOKEN: "test", NEWS_RSS_URL: url(upstream), IMMICH_URL: url(upstream), IMMICH_API_KEY: "test", FUEL_API_KEY: "test", ANTHROPIC_API_KEY: "test", ANTHROPIC_BASE_URL: url(upstream) });
    const [plex, news, fuel, voice, radar, recipe] = await Promise.all(["plex", "news", "fuel", "voice", "radar", "recipe"].map((n) => import(`../server/routes/${n}.js`)));
    app = await listen(express().use(express.json(), plex.default, news.default, fuel.default, voice.default, radar.default, recipe.default));
    for (const id of FEED_IDS) reportSuccess(id); // other spec files share this process
    sampleFeeds(); // empty the counters
  });
  test.afterEach(async () => {
    globalThis.fetch = realFetch;
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    for (const s of [app, upstream]) { s.closeAllConnections(); await new Promise((ok) => s.close(ok)); }
  });
  const get = (p) => realFetch(url(app, p));
  const post = (p, body) => realFetch(url(app, p), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  test("Plex: an answer, a refusal", async () => {
    answer.body = "<MediaContainer size=\"0\"></MediaContainer>";
    await get("/api/plex/sessions");
    expect(calls("plex")).toEqual(["healthy", 1, 0]);
    answer.status = 401;
    await get("/api/plex/sessions");
    expect(calls("plex")).toEqual(["warning", 0, 1]);
  });

  test("news: a page with no headlines in it is not the feed", async () => {
    answer.body = "<rss><channel><item><title>Invented headline</title></item></channel></rss>";
    await get("/api/news");
    expect(calls("news")).toEqual(["healthy", 1, 0]);
    answer.body = "<html>Please log in</html>";
    expect((await get("/api/news")).status).toBe(200); // what the page receives is unchanged
    expect(calls("news")).toEqual(["warning", 0, 1]);
  });

  test("fuel: a saved price is not an answer from the feed", async () => {
    const ok = (body) => new Response(JSON.stringify(body), { status: 200 });
    globalThis.fetch = async (u) => ok(String(u).includes("Prices") ? { SitePrices: [] } : { S: [] });
    await get("/api/fuel");
    expect(calls("fuel")).toEqual(["healthy", 1, 0]);
    await get("/api/fuel");
    expect(calls("fuel").slice(1)).toEqual([0, 0]); // from the saved copy: nobody was asked
  });

  test("radar: a refusal, then frames, then the saved frames, which are not an answer", async () => {
    const real = https.request;
    let reply = { status: 503, body: "" };
    https.request = () => {
      const req = Object.assign(new EventEmitter(), { destroy() {}, setTimeout() { return req; }, write() {} });
      req.end = () => setImmediate(() => {
        const res = Object.assign(new PassThrough(), { statusCode: reply.status, statusMessage: "", headers: {}, rawHeaders: [] });
        req.emit("response", res);
        res.end(reply.body);
      });
      return req;
    };
    try {
      expect((await get("/api/weather/radar/meta")).status).toBe(502);
      expect(calls("radar")).toEqual(["warning", 0, 1]);
      reply = { status: 200, body: JSON.stringify({ host: "https://tiles.invalid", radar: { past: [{ time: 1, path: "/a" }] } }) };
      expect((await get("/api/weather/radar/meta")).status).toBe(200);
      expect(calls("radar")).toEqual(["healthy", 1, 0]);
      expect((await get("/api/weather/radar/meta")).status).toBe(200);
      expect(calls("radar").slice(1)).toEqual([0, 0]);
    } finally {
      https.request = real;
    }
  });

  test("recipes: a refusal is a failure; an answer with no recipe in it says nothing either way", async () => {
    answer = { status: 401, body: "{}" };
    expect((await get("/api/recipe?dish=invented%20refused%20dish")).status).toBe(502);
    expect(calls("recipes")).toEqual(["warning", 0, 1]);
    answer = { status: 200, type: "application/json", body: JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: "That is not a dish." }] }) };
    expect((await get("/api/recipe?dish=invented%20nothing%20dish")).status).toBe(502);
    expect(calls("recipes").slice(1)).toEqual([0, 0]);
  });

  test("photos: one blip on a page of photos is one failure, and a missing photo is none", async () => {
    const { searchRandomResult } = await import("../server/services/immichClient.js");
    answer = { status: 200, body: "[]" };
    expect((await searchRandomResult(1)).ok).toBe(true);
    expect(calls("photos")).toEqual(["healthy", 1, 0]);
    answer.status = 404;
    await searchRandomResult(1);
    expect(calls("photos")).toEqual(["healthy", 1, 0]);
    answer.status = 500;
    for (let i = 0; i < 5; i += 1) await searchRandomResult(1);
    expect(calls("photos")).toEqual(["warning", 0, 5]); // five calls, still one fault
  });

  test("speech-to-text and the microphone are judged from what the agent already sends", async () => {
    await post("/api/voice/ambient", { rms: 100 });
    expect(sampleFeeds().mic.said).toBe("healthy");
    await post("/api/voice/unheard", { reason: "no-speech" });
    expect(calls("stt").slice(1)).toEqual([0, 0]); // nobody spoke, so it was never asked
    await post("/api/voice/unheard", { reason: "empty-transcript" });
    expect(calls("stt")).toEqual(["healthy", 1, 0]);
    for (let i = 0; i < 3; i += 1) await post("/api/voice/unheard", { reason: "stt-unreachable" });
    expect(calls("stt")).toEqual(["failing", 0, 3]);
    await post("/api/voice/transcript", { text: "invented words" });
    expect(calls("stt")).toEqual(["healthy", 1, 0]);
  });
});

test.describe("the running service", () => {
  // Its own process: the service starts once per process, and daily-record.spec.js starts it too.
  const run = (body) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "feeds-"));
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { readFileSync } from "node:fs";
      import { startDailyRecord } from "./server/services/dailyRecord.js";
      const dir = ${JSON.stringify(dir)}, wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
      const read = async () => ({ depth: { days: {} }, features: { days: {} }, rows: [] });
      const saved = () => Object.values(JSON.parse(readFileSync(dir + "/state.json", "utf8")).days)[0];
      ${body}`], { encoding: "utf8", timeout: 20_000 });
    expect(r.stderr).not.toContain("Error:");
    expect(r.status).toBe(0);
    return JSON.parse(r.stdout.trim().split("\n").at(-1));
  };

  test("a house with no Home Assistant, asked nothing: every feed is unknown and none is healthy", () => {
    const [now, later] = run(`
      import { sampleFeeds } from "./server/services/healthService.js";
      console.log(JSON.stringify([sampleFeeds(), sampleFeeds(Date.now() + 11 * 60_000)])); process.exit(0);`);
    expect(Object.keys(now)).toEqual([...FEED_IDS]);
    expect(Object.values(now).map((f) => f.said).filter((s) => s !== "unknown")).toEqual([]);
    expect(later.ha.said).toBe("unknown"); // and not healthy once the start-up grace is over
  });

  test("a day's totals carry on across a restart", () => {
    const go = (dir) => `
      await startDailyRecord({ dir: ${JSON.stringify(dir)}, read, sampleMs: 300, feedMs: 50, look: () => ({ fuel: { said: "failing", worked: 0, failed: 1 } }) });
      await wait(1000); console.log(JSON.stringify(Object.values(JSON.parse(readFileSync(${JSON.stringify(dir)} + "/state.json", "utf8")).days)[0])); process.exit(0);`;
    const dir = mkdtempSync(path.join(os.tmpdir(), "feeds-"));
    const before = run(go(dir)), after = run(go(dir));
    expect(before.feeds.fuel.failed).toBeGreaterThan(0);
    expect(after.feeds.fuel.failed).toBeGreaterThan(before.feeds.fuel.failed * 1.5); // a fresh count would be about the same
    expect(after.starts.length).toBe(2);
  });

  test("every newly watched feed can be seen to fail", () => {
    const said = run(`
      import { FEED_IDS, sampleFeeds, reportSuccess, reportFailure } from "./server/services/healthService.js";
      const added = ["photos", "stt", "plex", "radar", "fuel", "news", "recipes"];
      const real = Date.now; let t = real(); Date.now = () => t;
      for (let i = 0; i < 3; i += 1) { t += 61_000; for (const id of added) reportFailure(id, "no answer"); }
      reportSuccess("mic"); t += 11 * 60_000;
      const seen = sampleFeeds(t);
      console.log(JSON.stringify([...added, "mic"].map((id) => id + " " + seen[id].said))); process.exit(0);`);
    expect(said).toEqual(["photos", "stt", "plex", "radar", "fuel", "news", "recipes", "mic"].map((id) => `${id} failing`));
  });

  test("what it sees is on disk, so a restart loses minutes and not the day", () => {
    const day = run(`
      await startDailyRecord({ dir, read, sampleMs: 300, feedMs: 50, look: () => ({ fuel: { said: "failing", worked: 0, failed: 1 } }) });
      await wait(1500); console.log(JSON.stringify(saved())); process.exit(0);`);
    expect(day.feeds.fuel.failing).toBeGreaterThan(0);
    expect(day.feeds.fuel.failed).toBeGreaterThan(1);
    expect(day.feeds.fuel.healthy).toBeUndefined();
  });

  test("a look that throws costs the history and nothing else: the process lives and samples go on", () => {
    const day = run(`
      await startDailyRecord({ dir, read, sampleMs: 300, feedMs: 50, look: () => { throw new TypeError("invented"); } });
      await wait(1500); console.log(JSON.stringify(saved())); process.exit(0);`);
    expect(day.samples.length).toBeGreaterThan(0);
    expect(day.feeds).toEqual({});
  });

  test("a feed that cannot be judged is unknown, and the watchdog reaches the feeds after it", () => {
    const seen = run(`
      import { EventEmitter } from "node:events";
      import { startHealthService, sampleFeeds, reportSuccess } from "./server/services/healthService.js";
      const manager = Object.assign(new EventEmitter(), { getStatus: () => ({ connected: true }), getStates: () => [], getState() { throw new TypeError("invented"); } });
      startHealthService({ manager }); manager.emit("status", { connected: true }); reportSuccess("weather");
      console.log(JSON.stringify(sampleFeeds())); process.exit(0);`);
    expect([seen.wan.said, seen.bom.said, seen.weather.said, seen.ha.said]).toEqual(["unknown", "unknown", "healthy", "healthy"]);
  });
});

test.describe("nothing else moves", () => {
  test("only photos, the microphone and speech-to-text were added to the phone's alerts", () => {
    const table = readFileSync("server/services/healthService.js", "utf8");
    const added = [...table.matchAll(/^  (\w+): \{ label.*wall: false(.*) \}/gm)].map((m) => [m[1], !m[2].includes("notify: false")]);
    expect(Object.fromEntries(added)).toEqual({ photos: true, mic: true, stt: true, plex: false, radar: false, fuel: false, news: false, recipes: false });
  });

  test("the wall's health list is the twelve it was, even when a new feed is failing", () => {
    for (let i = 0; i < 5; i += 1) reportFailure("plex", "no answer");
    const { feeds, overall } = getHealth();
    expect(feeds.map((f) => f.id)).toEqual(["ha", "wan", "motion", "motionCoverage", "weather", "bom", "calendar", "cameras", "ai", "tts", "vision", "commute"]);
    expect(overall).toBe("ok");
    reportSuccess("plex");
  });

  test("the new feeds say nothing in words that could carry a detail", () => {
    for (const f of ["plex", "fuel", "news", "radar"]) {
      for (const m of readFileSync(`server/routes/${f}.js`, "utf8").matchAll(/reportFailure\((.*)\);/g)) expect(m[1]).not.toMatch(/err|message/i);
    }
  });
});
