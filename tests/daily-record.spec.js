import { test, expect } from "@playwright/test";
import { readFileSync, readdirSync } from "node:fs";
import { mkdtemp, readFile, writeFile, appendFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildRow, vet, daysDue, writeDue, readDaily, startKind, startDailyRecord, SOURCES } from "../server/services/dailyRecord.js";
import { cleanRow, buildDigest } from "../server/routes/presentations.js";
import { mergeDelta } from "../server/routes/census.js";
import { makeLedger } from "../src/v3/core/census.js";
import { itemName } from "../src/v3/core/presentation-log.js";

/* The permanent daily record. Every name and sentence here is invented. */

const H = 3_600_000;
const DAY = "2027-03-10";
const T0 = Date.parse("2027-03-10T00:00:00+10:00");
const NOW = new Date("2027-03-11T04:02:00+10:00"); // the scheduled run for DAY
const fullDay = (over = {}) => ({ entries: [1, 1, 1, 0], dwellMs: [20 * H, 2 * H, 2 * H, 0], reasons: {}, byDepth: [{}, {}, {}, {}], ...over });
const row = (source, startH, endH, over = {}) => ({ surface: "glance", id: `${source}:x`, source, evidenceKey: null, decision: null, shown: true, start: T0 + startH * H, end: T0 + endH * H, ...over });
const before = row("bom", -48, -47); // so the log is known to have been running
const inputs = (over = {}) => ({
  depth: { days: { [DAY]: fullDay() } },
  features: { days: { [DAY]: { "attn:bom:offered": 7, "voice:mic:heard": 3, "intent:show.sky:matched": 2 } } },
  rows: [before, row("bom", 9, 10)],
  machine: { samples: Array.from({ length: 288 }, () => ({ mem: 150, cpu: 0.5, hostMem: 30, load: 5, temp: 50 })), starts: ["planned"] },
  since: "2027-03-01",
  now: NOW,
  ...over
});
const build = (over) => buildRow(DAY, inputs(over));

test.describe("zero, missing, partial, estimated and backfilled stay apart", () => {
  test("a day counted from end to end: a zero is a real zero", () => {
    const r = build();
    expect(r.items.shown).toMatchObject({ quality: "measured", backfilled: false });
    expect(r.items.shown.value).toMatchObject({ bom: 1, commute: 0 });
    expect(r.items.glassMinutes.value.bom).toBe(60);
    expect(r.voice.requests).toEqual({ value: 3, quality: "measured", backfilled: false });
    expect(r.voice.misheard).toEqual({ value: 0, quality: "measured", backfilled: false });
    expect(r.wall.minutes.value).toEqual({ photo: 1200, glance: 120, spread: 120, subject: 0 });
    expect(r.machine.restarts.value).toEqual({ planned: 1, unplanned: 0, unknown: 0 });
    expect(r.notes).toEqual([]);
    expect(vet(r)).toBe(null);
  });

  test("nothing counted is null and missing, in every metric, never 0", () => {
    const r = build({ depth: {}, features: {}, rows: [], machine: null, since: null });
    const metrics = [...Object.values(r.wall), ...Object.values(r.items), ...Object.values({ ...r.voice, responseTime: null }).filter(Boolean), ...Object.values(r.voice.responseTime), ...Object.values(r.machine), r.feeds];
    expect(metrics).toHaveLength(20);
    for (const m of metrics) expect(m).toEqual({ value: null, quality: "missing", backfilled: false });
    expect(vet(r)).toBe(null);
  });

  test("what is not built yet reads as missing, not as no faults", () => {
    expect(build().feeds.quality).toBe("missing");
    expect(build().voice.responseTime.textToSound.quality).toBe("missing");
  });

  test("a wall that was up for half the day is partial", () => {
    const r = build({ depth: { days: { [DAY]: fullDay({ dwellMs: [10 * H, H, H, 0] }) } } });
    expect([r.wall.pageMinutes.quality, r.items.shown.quality, r.voice.requests.quality]).toEqual(["partial", "partial", "partial"]);
  });

  test("before the test marker existed the counts are estimated, and say why", () => {
    const r = build({ since: null });
    expect(r.items.shown.quality).toBe("estimated");
    expect(r.notes).toContain("may-include-testing");
    expect(r.wall.pageMinutes.quality).toBe("measured");
    expect(r.voice.requests.quality).toBe("missing");        // nobody was counting
    expect(r.wall.testingMinutes.quality).toBe("missing");
    expect(build({ since: DAY }).voice.requests.quality).toBe("partial"); // started during this day
  });

  test("late is marked backfilled; on time is not", () => {
    expect(build({ now: new Date("2027-03-20T04:02:00+10:00") }).items.shown.backfilled).toBe(true);
    expect(build().items.shown.backfilled).toBe(false);
  });

  test("the log running before the day is the difference between none and not known", () => {
    expect(build({ rows: [before] }).items.shown.value).toBe(null); // four hours at glance and spread, no rows
    expect(build({ rows: [before] }).notes).toContain("log-disagrees-with-depth");
    const quiet = build({ rows: [before], depth: { days: { [DAY]: fullDay({ dwellMs: [24 * H, 0, 0, 0] }) } } });
    expect(quiet.items.shown).toMatchObject({ quality: "measured", value: { bom: 0 } });
    expect(build({ rows: [row("bom", 30, 31)] }).items.shown.quality).toBe("missing");
    expect(build({ rows: [row("bom", 9, 10)] }).items.shown.quality).toBe("partial");
  });

  test("a missing temperature is missing while the rest of the machine is measured", () => {
    const r = build({ machine: { samples: Array.from({ length: 288 }, () => ({ mem: 1, cpu: 1, hostMem: 1, load: 1, temp: null })), starts: [] } });
    expect(r.machine.tempC.quality).toBe("missing");
    expect(r.machine.serverMemMb.quality).toBe("measured");
  });

  test("an item up over midnight gives each day its own minutes, and one showing", () => {
    const rows = [before, row("bom", -1, 2)];
    expect(build({ rows }).items.glassMinutes.value.bom).toBe(120);
    expect(build({ rows }).items.shown.value.bom).toBe(0);
  });
});

test.describe("private details cannot enter the record", () => {
  const SECRETS = ["Dentist with Dr Invented", "Zebulon", "12 Madeup Street", "zebulon@example.test", "0400 000 000", "please collect grandma", "turn off the lamp in zebulon's room"];

  test("through every input that carries text", () => {
    for (const s of SECRETS) {
      const r = build({
        rows: [
          before,
          row("bom", 1, 2, { id: s, evidenceKey: s, decision: { action: s, over: s } }),
          row(s, 2, 3), row(null, 3, 4, { id: s }), row(null, 4, 5, { id: `leave-by:${s}:2027-03-10` }), row(null, 5, 6, { id: `${s}:x` }),
          row(s, 6, 7, { surface: "voice" })
        ],
        depth: { days: { [DAY]: fullDay({ reasons: { [s]: 4 }, byDepth: [{ [s]: 1 }, {}, {}, {}], note: s }) }, updated: s },
        features: { days: { [DAY]: { [`attn:${s}:offered`]: 1, [`intent:${s}:matched`]: 1, [s]: 3, [`voice:mic:${s}`]: 2 } }, roster: [s] },
        machine: { samples: [{ mem: 1, cpu: 1, hostMem: 1, load: 1, temp: s, host: s }], starts: [s] }
      });
      const text = JSON.stringify(r).toLowerCase();
      for (const word of s.toLowerCase().split(/[^a-z0-9@.']+/).filter((w) => w.length > 5)) expect(text, `${s} leaked`).not.toContain(word);
      expect(text).not.toContain(s.toLowerCase());
      // And it was counted, so this did not pass by dropping the rows.
      expect(r.items.shown.value.other).toBe(3);
      expect(r.items.shown.value["leave-by"]).toBe(1);
      expect(r.notes).toContain("unlisted-source");
      expect(vet(r)).toBe(null);
    }
  });

  test("the gate refuses a row that holds one anyway, without repeating it", () => {
    for (const s of SECRETS) {
      const spoil = [
        (r) => { r.notes.push(s); }, (r) => { r[s] = 1; }, (r) => { r.items.shown.value[s] = 1; }, (r) => { r.voice.requests.value = s; },
        (r) => { r.day = s; }, (r) => { r.written = s; }, (r) => { r.feeds = [s]; }, (r) => { r.wall.minutes.quality = s; }
      ];
      for (const f of spoil) {
        const r = build();
        f(r);
        expect(vet(r)).toBeTruthy();
        expect(vet(r)).not.toContain(s);
      }
    }
  });

  test("a day that fails the gate is not written, and holds up no other day", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "daily-"));
    const held = inputs();
    held.features.days["2027-03-09"] = { "attn:bom:offered": "Zebulon" }; // text where a count should be
    expect(await writeDue({ dir, inputs: held, now: NOW })).toEqual(["2027-03-08", DAY]);
    expect(await readFile(path.join(dir, "daily.jsonl"), "utf8")).not.toContain("Zebulon");
  });
});

test.describe("the file", () => {
  const tmp = () => mkdtemp(path.join(os.tmpdir(), "daily-"));

  test("one row a day, gaps filled, nothing written twice, nothing before four", async () => {
    const dir = await tmp();
    const held = inputs();
    expect(daysDue([], held, new Date("2027-03-11T03:59:00+10:00")).at(-1)).toBe("2027-03-09");
    expect(await writeDue({ dir, inputs: held, now: NOW })).toEqual(["2027-03-08", "2027-03-09", DAY]);
    expect(await writeDue({ dir, inputs: held, now: NOW })).toEqual([]);
    expect(await writeDue({ dir, inputs: held, now: new Date("2027-03-14T04:00:00+10:00") })).toEqual(["2027-03-11", "2027-03-12", "2027-03-13"]);
    const { rows } = await readDaily(dir);
    expect([...rows.keys()]).toHaveLength(6);
    expect(rows.get("2027-03-11").items.shown.backfilled).toBe(true);
    expect(rows.get("2027-03-13").items.shown.backfilled).toBe(false);
  });

  test("a torn last line costs that day only, and the day is written again", async () => {
    const dir = await tmp();
    await writeDue({ dir, inputs: inputs(), now: NOW });
    const file = path.join(dir, "daily.jsonl");
    const text = await readFile(file, "utf8");
    await writeFile(file, text.slice(0, -40), "utf8");
    expect(await writeDue({ dir, inputs: inputs(), now: NOW })).toEqual([DAY]);
    const { rows, unreadable } = await readDaily(dir);
    expect([rows.size, unreadable]).toEqual([3, 1]);
  });

  test("the first row for a day stands", async () => {
    const dir = await tmp();
    await writeDue({ dir, inputs: inputs(), now: NOW });
    await appendFile(path.join(dir, "daily.jsonl"), JSON.stringify({ ...build(), v: 99 }) + "\n");
    expect((await readDaily(dir)).rows.get(DAY).v).toBe(1);
  });

  test("a file that cannot be opened is an error, not an empty record", async () => {
    const dir = await tmp();
    await import("node:fs/promises").then((fs) => fs.mkdir(path.join(dir, "daily.jsonl")));
    await expect(readDaily(dir)).rejects.toThrow();
  });

  test("one impossible date does not fill the record with empty days", () => {
    const held = inputs();
    held.depth.days["1970-01-01"] = fullDay();
    expect(daysDue([], held, NOW)[0]).toBe("2027-03-08");
  });

  test("the running service writes the days, remembers itself, and does not sample its own start", async () => {
    const dir = await tmp();
    const day = (n) => new Date(Date.now() - n * 24 * H).toLocaleDateString("en-CA", { timeZone: "Australia/Brisbane" });
    await startDailyRecord({ dir, sampleMs: 1000, read: async () => ({ depth: { days: { [day(3)]: fullDay() } }, features: { days: {}, roster: ["voice:mic"] }, rows: [] }) });
    const state = async () => JSON.parse(await readFile(path.join(dir, "state.json"), "utf8"));
    expect((await readDaily(dir)).rows.has(day(3))).toBe(true);
    const first = await state();
    expect(first.since).toBe(day(0));
    expect(Object.values(first.days)[0]).toEqual({ samples: [], starts: ["unknown"] });
    await expect.poll(async () => Object.values((await state().catch(() => first)).days)[0].samples.length).toBeGreaterThan(0);
    const [sample] = Object.values((await state()).days)[0].samples;
    expect(sample.mem).toBeGreaterThan(1);
    expect(sample.cpu).toBeGreaterThanOrEqual(0);
  });

  test("a start on the same code was not planned", () => {
    expect([startKind("a", "b"), startKind("a", "a"), startKind(undefined, "a"), startKind("a", null)]).toEqual(["planned", "unplanned", "unknown", "unknown"]);
  });
});

test.describe("every item has a name", () => {
  const read = (f) => readFileSync(f, "utf8");
  const js = (dir) => readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith(".js")).map((f) => read(path.join(dir, String(f))));

  test("the insight rules' own names, without the title that follows", () => {
    expect(itemName({ id: "leave-by:Dentist with Dr Invented:2027" })).toBe("leave-by");
    expect(itemName({ id: "bom:1", source: "bom" })).toBe("bom");
    expect(itemName({ id: "Dentist: with Dr Invented" })).toBe(null);
  });

  test("no name the house can produce is missing from the list", () => {
    const v3 = js("src/v3");
    const found = new Set();
    for (const t of [...v3, read("src/js/services/candidateSources.js"), ...js("src/js/core")]) {
      for (const m of t.matchAll(/^\s*(?:return \{ )?source: "([a-zA-Z]+)",?/gm)) found.add(m[1]);
      for (const m of t.matchAll(/author: "([a-zA-Z]+)"/g)) found.add(m[1]);
    }
    for (const f of ["insightRules", "predictiveRules"]) for (const m of read(`src/js/services/${f}.js`).matchAll(/id: `([a-z-]+):/g)) found.add(m[1]);
    expect(found.size).toBeGreaterThan(20);
    expect([...found].filter((n) => !SOURCES.includes(n))).toEqual([]);
  });
});

test.describe("our testing is kept apart", () => {
  test("the log keeps the label, and only the label", () => {
    const raw = { surface: "glance", id: "bom:1", source: "bom", start: 1, end: 2 };
    expect(cleanRow({ ...raw, probe: true }, 10).probe).toBe(true);
    expect(cleanRow(raw, 10)).not.toHaveProperty("probe");
    expect(cleanRow({ ...raw, probe: "Zebulon" }, 10)).not.toHaveProperty("probe");
  });

  test("labelled rows leave every total of the record and the digest", () => {
    const rows = [before, row("bom", 9, 10), row("bom", 11, 12, { probe: true })];
    expect(build({ rows }).items.shown.value.bom).toBe(1);
    expect(build({ rows }).items.glassMinutes.value.bom).toBe(60);
    expect(buildDigest(rows.slice(1), {}, { today: DAY, days: 2 }).rows).toBe(1);
  });

  test("dwell under test is counted to the millisecond, and as testing", () => {
    const t = { from: 2000, until: 5000 };
    const l = makeLedger(0, 0, () => t);
    l.enter(1, "someone", 1000);
    l.enter(2, "a probe", 3000);
    l.enter(0, "someone", 7000);
    const d = l.drain(8000);
    expect(d.dwellMs).toEqual([1000 + 1000, 1000, 2000, 0]);
    expect(d.probeMs).toBe(3000);
    expect(d.entries).toEqual([2, 1, 0, 0]);
    l.restore(d);
    expect(l.drain(8000).probeMs).toBe(3000);
    expect(makeLedger(0, 0).drain(10)).not.toHaveProperty("probeMs");
  });

  test("testing time adds up in the day, and the day still counts as whole", () => {
    const delta = { day: DAY, entries: [0, 0, 0, 0], dwellMs: [0, 0, 0, 0], probeMs: H };
    const once = mergeDelta({ days: { [DAY]: fullDay({ dwellMs: [20 * H, H, H, 0] }) } }, delta);
    const depth = mergeDelta(once, delta);
    expect(depth.days[DAY].probeMs).toBe(2 * H);
    const r = build({ depth });
    expect(r.wall.testingMinutes).toMatchObject({ value: 120, quality: "measured" });
    expect(r.wall.pageMinutes).toMatchObject({ value: 1440, quality: "measured" });
  });
});

/* On the page: the same wall, moved once as the house and once as a test. */
test("a probe moves the wall and no count moves with it", async ({ page }) => {
  const posts = [];
  await page.route("**/api/presentations", (r) => { posts.push(r.request().postDataJSON().row); return r.fulfill({ status: 201, json: { ok: true } }); });
  await page.route("**/api/census/**", (r) => r.fulfill({ json: { ok: true } }));
  await page.goto("/v3/");
  await page.waitForFunction(() => typeof window.__v3Features === "function" && typeof window.__v3Census === "function" && typeof window.__v3Probe === "function");
  const mount = () => page.evaluate(async () => {
    await window.__v3Subject("show.status");
    window.__setDepth(3, "spec");
    await window.__v3Subject("__none__");
  });
  const read = () => page.evaluate(() => ({ shown: window.__v3Features().counts["subject:show.status:shown"] ?? 0, entries: window.__v3Census().entries[3] }));

  await mount();
  const asHouse = await read();
  expect(asHouse.shown).toBe(1); // the counters do work
  await expect.poll(() => posts.filter((p) => p.id === "show.status").length).toBe(1);
  expect(posts.find((p) => p.id === "show.status").source).toBe("debug");
  expect(posts.find((p) => p.id === "show.status").probe).toBeUndefined();

  await page.evaluate(() => { window.__setDepth(0, "spec"); window.__v3Probe(); });
  const mark = await read();
  await mount();
  expect(await read()).toEqual(mark);
  await expect.poll(() => posts.filter((p) => p.id === "show.status").length).toBe(2);
  expect(posts.filter((p) => p.id === "show.status")[1].probe).toBe(true);

  // A probe often reloads the page; the mark holds, and it lapses by itself.
  await page.reload();
  await page.waitForFunction(() => typeof window.__v3ProbeWindow === "function");
  const w = await page.evaluate(() => window.__v3ProbeWindow());
  expect(w.until - w.from).toBeGreaterThanOrEqual(10 * 60_000);
  expect(w.until - w.from).toBeLessThan(11 * 60_000);
});

test("a request by voice is counted, and neither its words nor its speaker are", async ({ page }) => {
  const say = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  const body = `retry: 600000\n\n${say("voice_unheard", { reason: "x" })}${say("voice_transcript", { text: "zebulon wants marmalade", speaker: "Zebulon" })}`;
  await page.route("**/api/voice/stream", (r) => r.fulfill({ contentType: "text/event-stream", body }));
  await page.route("**/api/census/**", (r) => r.fulfill({ json: { ok: true } }));
  await page.goto("/v3/");
  await page.waitForFunction(() => typeof window.__v3Features === "function");
  await expect.poll(() => page.evaluate(() => window.__v3Features().counts["voice:mic:heard"])).toBe(1);
  await expect.poll(() => page.evaluate(() => window.__v3Features().counts["voice:mic:misheard"]), { timeout: 15_000 }).toBe(1);
  const all = await page.evaluate(() => window.__v3Features());
  expect(all.counts["voice:mic:unheard"]).toBe(1);
  expect(all.roster).toContain("voice:mic");
  expect(JSON.stringify(all).toLowerCase()).not.toMatch(/zebulon|marmalade/);
});
