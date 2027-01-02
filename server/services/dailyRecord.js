import { readFile, writeFile, appendFile, mkdir, rename } from "fs/promises";
import { execFile } from "child_process";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { readDepthCensus } from "../routes/census.js";
import { readFeatureCensus } from "../routes/censusFeatures.js";
import { readLogged, RETENTION_MS } from "../routes/presentations.js";
import { readCpuTemperature } from "../routes/system.js";
import { houseDay } from "./occupancyDays.js";
import { FEED_IDS, sampleFeeds } from "./healthService.js";
import { voiceTiming } from "./voiceTiming.js";

/* ═══ THE PERMANENT DAILY RECORD ═════════════════════════════════════════════
   One line per day in data/daily/daily.jsonl, kept for ever. The counts and the
   wall's log it is made from are deleted after 30 and 90 days.

   A METRIC IS NEVER A BARE NUMBER. Each is `{ value, quality, backfilled }`:
     measured   counted all day. A 0 here is a real zero.
     partial    counted for part of the day.
     estimated  complete, but something about it is not certain; `notes` says what.
     missing    value is null. Nobody was counting. Never a zero.
   `backfilled` is true when the row was written later than the day after.

   PRIVATE BY CONSTRUCTION. The log's ids hold calendar titles, so ids are never
   copied; a source not on SOURCES is counted as "other", without its name; and
   `vet()` refuses a row holding any word that is not in this file.

   Nothing on the wall reads this. DAILY_RECORD=0 turns it off.
   ═══════════════════════════════════════════════════════════════════════════ */

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DAY_MS = 86_400_000;
const SAMPLE_MS = 5 * 60_000;
const FEED_MS = 60_000;
/* Milliseconds: under the first is fast, under the second medium, the rest slow. A change here
   changes what every later day's counts mean, so `typicalMs` and `slowestMs` go beside them. */
export const VOICE_BANDS = { stopToText: [1000, 2000], textToSound: [1000, 3000] };
export const FEED_STATES = ["healthy", "warning", "failing", "unknown"];
/* Not midnight: an item can stay up past it and is only logged when it closes.
   In 91 days of the log one was still up at 00:15 and none at 04:00. */
const WRITE_HOUR = 4;
const WHOLE_DAY = 0.97; // a deploy costs a few minutes; that is still a whole day

export const SOURCES = Object.freeze([
  // the glance and the spread
  "bom", "weather", "outlook", "nextEvent", "commute", "departure", "cameraTrigger", "robot", "nowPlaying",
  "plex", "tonightsMenu", "arrival", "awayRecap", "memory", "delight", "predictive", "holidays", "resolution",
  "moment", "timer", "doorbell", "voice", "briefing", "dinner", "command", "debug",
  // the insight rules, which carry no source and are named by their id's first part
  "leave-by", "bin-weather", "fuel-low", "tomorrow-rain", "rain-incoming", "bin-last-chance", "bin-night", "on-this-day"
]);
const NOTES = ["may-include-testing", "page-hours-unknown", "log-cut-by-retention", "unlisted-source", "log-disagrees-with-depth"];
const QUALITIES = ["measured", "partial", "estimated", "missing"];
const DEPTH_NAMES = ["photo", "glance", "spread", "subject"];

const KEYS = new Set([
  "v", "day", "written", "notes", "value", "quality", "backfilled",
  "wall", "minutes", "pageMinutes", "testingMinutes", ...DEPTH_NAMES,
  "items", "shown", "glassMinutes", "offered", "spoken", "other", ...SOURCES,
  "voice", "requests", "unheard", "misheard", "commandsMatched", "responseTime",
  "stopToText", "textToSound", "fast", "medium", "slow", "typicalMs", "slowestMs", "noSpokenAnswer", "notKnown",
  "feeds", ...FEED_IDS, ...FEED_STATES, "worked", "failed", "machine", "serverMemMb", "serverCpuPct", "hostMemPct", "hostLoadPct", "tempC", "typical", "worst",
  "restarts", "planned", "unplanned"
]);
const WORDS = new Set([...NOTES, ...QUALITIES]);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const AT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** The reason a row may not be kept, or null. Everything not known is refused. */
export function vet(row) {
  const walk = (x, key) => {
    if (x === null || typeof x === "boolean") return null;
    if (typeof x === "number") return Number.isFinite(x) ? null : `${key} is not a number`;
    if (typeof x === "string") {
      if (key === "day" ? DAY_RE.test(x) : key === "written" ? AT_RE.test(x) : WORDS.has(x)) return null;
      return `unexpected text under ${KEYS.has(key) ? key : "an unknown key"}`;
    }
    if (Array.isArray(x)) return x.map((y) => walk(y, key)).find(Boolean) ?? null;
    if (typeof x !== "object") return "unexpected type";
    for (const [k, y] of Object.entries(x)) {
      if (!KEYS.has(k)) return "unknown key";   // never echoed: the key may be the secret
      const bad = walk(y, k);
      if (bad) return bad;
    }
    return null;
  };
  if (!row || typeof row !== "object" || Array.isArray(row)) return "not a row";
  return walk(row, "row");
}

// Brisbane has no daylight saving, so a day is always 24 hours from here.
const startOf = (day) => Date.parse(`${day}T00:00:00+10:00`);
const nextDay = (day) => houseDay(new Date(startOf(day) + DAY_MS + 1));
const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

/** What an item is called in the record. An old row without a source is named by
 *  its id's first part, and only ever by a name already on the list. */
function nameOf(row) {
  const name = row.source ?? String(row.id ?? "").split(":")[0];
  return SOURCES.includes(name) ? name : "other";
}

/**
 * One day's row. Pure.
 *
 * @param {string} day
 * @param {object} inputs  depth and features (the two censuses), rows (the wall's
 *                         log), machine ({samples, starts} for the day, or null),
 *                         since (first day a page that marks tests and counts
 *                         voice was seen, or null), now
 */
export function buildRow(day, { depth, features, rows, machine = null, since = null, now = new Date() }) {
  const from = startOf(day), to = from + DAY_MS;
  const backfilled = houseDay(now) > nextDay(day);
  const notes = new Set();
  const metric = (value, quality) => ({ value: quality === "missing" ? null : value, quality, backfilled });
  const missing = metric(null, "missing");

  /* ── The wall ── */
  const d = depth?.days?.[day];
  const dwell = Array.isArray(d?.dwellMs) && d.dwellMs.length === 4 ? d.dwellMs : null;
  const testing = d?.probeMs ?? 0;
  const alive = dwell ? dwell.reduce((a, b) => a + b, 0) + testing : 0;
  const pageQ = !dwell ? "missing" : alive / DAY_MS >= WHOLE_DAY ? "measured" : "partial";
  // Before the test marker existed, nothing can say which counts were ours.
  const marked = since != null && day > since;
  const counted = (q) => {
    if (q === "missing" || marked) return q;
    notes.add("may-include-testing");
    return q === "measured" ? "estimated" : q;
  };
  const sinceQ = since == null || day < since ? "missing" : day === since ? "partial" : pageQ;
  const wall = {
    minutes: metric(dwell && Object.fromEntries(DEPTH_NAMES.map((n, i) => [n, round(dwell[i] / 60_000)])), counted(pageQ)),
    pageMinutes: metric(round(alive / 60_000), pageQ),
    testingMinutes: metric(round(testing / 60_000), sinceQ)
  };

  /* ── What was on the glass ── */
  const counts = features?.days?.[day] ?? null;
  const items = Object.fromEntries(SOURCES.map((s) => [s, { shown: 0, glassMinutes: 0, offered: 0, spoken: 0 }]));
  const item = (name) => {
    if (name === "other") notes.add("unlisted-source");
    return (items[name] ??= { shown: 0, glassMinutes: 0, offered: 0, spoken: 0 });
  };
  const real = (rows ?? []).filter((r) => r.shown !== false && r.probe !== true);
  let onGlass = 0;
  for (const r of real) {
    const ms = Math.min(r.end, to) - Math.max(r.start, from);
    const mine = r.start >= from && r.start < to;
    if (!mine && !(ms > 0)) continue;
    const it = item(nameOf(r));
    if (r.surface === "voice") { if (mine) it.spoken += 1; continue; }
    if (mine) it.shown += 1;
    it.glassMinutes += Math.max(0, ms) / 60_000;
    onGlass += Math.max(0, ms);
  }
  const firstRow = (rows ?? []).reduce((a, r) => Math.min(a, r.start), Infinity);
  let itemsQ;
  if (!(firstRow < to)) itemsQ = "missing";                       // the log did not exist yet
  else if (firstRow > from || from < now.getTime() - RETENTION_MS) { itemsQ = "partial"; notes.add("log-cut-by-retention"); }
  else if (pageQ === "missing") { itemsQ = "estimated"; notes.add("page-hours-unknown"); counted("measured"); }
  else itemsQ = counted(pageQ);
  // An hour at glance or spread with nothing logged is a broken log, not a quiet day.
  if (itemsQ !== "missing" && onGlass === 0 && dwell && dwell[1] + dwell[2] > 60 * 60_000) {
    itemsQ = "missing";
    notes.add("log-disagrees-with-depth");
  }
  const offeredQ = counts ? counted(pageQ === "missing" ? "partial" : pageQ) : "missing";
  for (const [key, n] of Object.entries(counts ?? {})) {
    const [ns, source, outcome] = key.split(":");
    if (ns === "attn" && outcome === "offered") item(nameOf({ source })).offered += n;
  }
  const names = Object.keys(items);
  const pick = (field) => Object.fromEntries(names.map((s) => [s, round(items[s][field])]));

  /* ── Voice ── */
  const tally = (test) => Object.entries(counts ?? {}).reduce((a, [k, n]) => (test(k) ? a + n : a), 0);
  const mic = (outcome) => metric(counts?.[`voice:mic:${outcome}`] ?? 0, counts ? sinceQ : "missing");

  /* ── How long the voice took: durations and counts, never which request or when ── */
  const spoke = machine?.voice;
  const voiceQ = !spoke?.minutes ? "missing" : (spoke.minutes * 60_000) / DAY_MS >= WHOLE_DAY ? "measured" : "partial";
  const bands = (ms, [fast, medium]) => ({
    fast: ms.filter((x) => x < fast).length,
    medium: ms.filter((x) => x >= fast && x < medium).length,
    slow: ms.filter((x) => x >= medium).length,
    typicalMs: ms.length ? median(ms) : null, // no requests has no typical time, and never 0
    slowestMs: ms.length ? Math.max(...ms) : null
  });
  const responseTime = voiceQ === "missing" ? { stopToText: missing, textToSound: missing } : {
    // Estimated whatever the day: how long the microphone waited is assumed, not seen.
    stopToText: metric(bands(spoke.text, VOICE_BANDS.stopToText), "estimated"),
    textToSound: metric({ ...bands(spoke.sound, VOICE_BANDS.textToSound), noSpokenAnswer: spoke.silent, notKnown: spoke.unknown }, voiceQ)
  };

  /* ── The feeds: minutes of the day in each state ──
     Minutes nobody was watching (a restart, a hang) are added to unknown, never to healthy. */
  const watched = machine?.feeds ?? {};
  const feeds = {};
  let feedMin = 0;
  for (const id of FEED_IDS) {
    const tally = watched[id] ?? {};
    const sum = FEED_STATES.reduce((a, s) => a + (tally[s] ?? 0), 0);
    feedMin = Math.max(feedMin, sum);
    feeds[id] = Object.fromEntries(FEED_STATES.map((s) => [s, round(tally[s] ?? 0)]));
    feeds[id].unknown = round(feeds[id].unknown + Math.max(0, DAY_MS / 60_000 - sum));
    for (const k of ["worked", "failed"]) if (k in tally) feeds[id][k] = tally[k];
  }
  const feedsQ = !feedMin ? "missing" : (feedMin * 60_000) / DAY_MS >= WHOLE_DAY ? "measured" : "partial";

  /* ── The machine ── */
  const samples = machine?.samples ?? [];
  const machineQ = !samples.length ? "missing" : (samples.length * SAMPLE_MS) / DAY_MS >= WHOLE_DAY ? "measured" : "partial";
  const gauge = (key) => {
    const seen = samples.map((s) => s[key]).filter(Number.isFinite);
    return seen.length ? metric({ typical: median(seen), worst: Math.max(...seen) }, machineQ) : missing;
  };
  const starts = { planned: 0, unplanned: 0, unknown: 0 };
  for (const kind of machine?.starts ?? []) starts[kind in starts ? kind : "unknown"] += 1;

  return {
    v: 1,
    day,
    written: now.toISOString(),
    wall,
    items: {
      shown: metric(pick("shown"), itemsQ),
      glassMinutes: metric(pick("glassMinutes"), itemsQ),
      spoken: metric(pick("spoken"), itemsQ),
      offered: metric(pick("offered"), offeredQ)
    },
    voice: {
      requests: mic("heard"),
      unheard: mic("unheard"),
      misheard: mic("misheard"),
      commandsMatched: metric(tally((k) => /^intent:.*:matched$/.test(k)), offeredQ),
      responseTime
    },
    feeds: metric(feeds, feedsQ),
    machine: {
      serverMemMb: gauge("mem"),
      serverCpuPct: gauge("cpu"),
      hostMemPct: gauge("hostMem"),
      hostLoadPct: gauge("load"),
      tempC: gauge("temp"),
      restarts: metric(starts, machineQ)
    },
    notes: NOTES.filter((n) => notes.has(n))
  };
}

/* ── The file ─────────────────────────────────────────────────────────────── */

/** Rows by day, and how many lines could not be read. Throws if the file is
 *  there but cannot be opened: that must never look like an empty record. */
export async function readDaily(dir = path.join(ROOT, "data", "daily")) {
  let raw = "";
  try {
    raw = await readFile(path.join(dir, "daily.jsonl"), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const rows = new Map();
  let unreadable = 0;
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (!DAY_RE.test(row?.day)) throw new Error("no day");
      if (!rows.has(row.day)) rows.set(row.day, row); // the first row written stands
    } catch {
      unreadable += 1;
    }
  }
  return { rows, unreadable, torn: raw !== "" && !raw.endsWith("\n") };
}

/** Every finished day without a row, oldest first, gaps included. Pure. */
export function daysDue(have, { depth, features, rows }, now = new Date()) {
  const held = [...Object.keys(depth?.days ?? {}), ...Object.keys(features?.days ?? {})];
  const first = (rows ?? []).reduce((a, r) => Math.min(a, r.start), Infinity);
  if (Number.isFinite(first)) held.push(houseDay(new Date(first)));
  // No log is kept longer than this, so an older date is a wrong clock, not history.
  const oldest = houseDay(new Date(now.getTime() - RETENTION_MS));
  const from = [...held.filter((d) => DAY_RE.test(d) && d >= oldest), ...have].sort()[0];
  const last = houseDay(new Date(now.getTime() - DAY_MS - WRITE_HOUR * 3_600_000));
  const due = [];
  const has = new Set(have);
  for (let day = from; day && day <= last; day = nextDay(day)) if (!has.has(day)) due.push(day);
  return due;
}

/** Write what is due. Returns the days written. A day the gate refuses is left
 *  out and said so; it must not hold up the days after it. */
export async function writeDue({ dir = path.join(ROOT, "data", "daily"), inputs, state = {}, now = new Date() }) {
  const { rows: have, torn } = await readDaily(dir);
  const due = daysDue([...have.keys()], inputs, now);
  const lines = [], wrote = [];
  for (const day of due) {
    const row = buildRow(day, { ...inputs, machine: state.days?.[day] ?? null, since: state.since ?? null, now });
    const bad = vet(row);
    if (bad) {
      console.warn(`[daily-record] ${day} REFUSED: ${bad}`);
      continue;
    }
    lines.push(JSON.stringify(row));
    wrote.push(day);
  }
  if (!lines.length) return [];
  await mkdir(dir, { recursive: true });
  await appendFile(path.join(dir, "daily.jsonl"), `${torn ? "\n" : ""}${lines.join("\n")}\n`, "utf8");
  return wrote;
}

/* ── Running it ───────────────────────────────────────────────────────────── */

async function gather() {
  const [depth, features, rows] = await Promise.all([readDepthCensus(), readFeatureCensus(), readLogged()]);
  return { depth, features, rows };
}

const codeVersion = () => new Promise((resolve) => {
  execFile("git", ["rev-parse", "HEAD"], { cwd: ROOT }, (error, out) => resolve(error ? null : out.trim()));
});

/** A start on new code was a deploy. A start on the same code was not planned. */
export function startKind(previous, current) {
  if (!previous || !current) return "unknown";
  return previous === current ? "unplanned" : "planned";
}

/** Add the time since the last look to each feed's state. A longer gap than two looks is time
 *  nobody was watching, so it is left out here and the row counts it as unknown. Pure but for `tally`. */
export function addFeedMinutes(tally, seen, elapsedMs, everyMs = FEED_MS) {
  const minutes = elapsedMs > 0 && elapsedMs <= everyMs * 2 ? elapsedMs / 60_000 : 0;
  for (const [id, { said, worked, failed }] of Object.entries(seen)) {
    const feed = (tally[id] ??= {});
    feed[said] = (feed[said] ?? 0) + minutes;
    if (worked !== undefined) {
      feed.worked = (feed.worked ?? 0) + worked;
      feed.failed = (feed.failed ?? 0) + failed;
    }
  }
}

/** Add what the voice did since the last look. Sorted, so the order of the day's requests is not kept. */
export function addVoiceTimes(tally, seen, elapsedMs, everyMs = FEED_MS) {
  const sorted = (a = [], b) => [...a, ...b].sort((x, y) => x - y);
  tally.minutes = (tally.minutes ?? 0) + (elapsedMs > 0 && elapsedMs <= everyMs * 2 ? elapsedMs / 60_000 : 0);
  tally.text = sorted(tally.text, seen.text);
  tally.sound = sorted(tally.sound, seen.sound);
  tally.silent = (tally.silent ?? 0) + seen.silent;
  tally.unknown = (tally.unknown ?? 0) + seen.unknown;
}

let timer = null;

/** Returns the first pass, for tests. */
export function startDailyRecord({ dir = path.join(ROOT, "data", "daily"), read = gather, sampleMs = SAMPLE_MS, feedMs = FEED_MS, look = sampleFeeds, voice = voiceTiming.take } = {}) {
  if (timer) return;
  const stateFile = path.join(dir, "state.json");
  let state = null, lastCpu = process.cpuUsage(), lastAt = Date.now(), busy = false, wroteFor = null;

  const boot = (async () => {
    let loaded = {};
    try { loaded = JSON.parse(await readFile(stateFile, "utf8")); } catch { /* first start, or a torn file: today starts again */ }
    const version = await codeVersion();
    state = { since: loaded.since ?? null, version, days: loaded.days ?? {} };
    today().starts.push(startKind(loaded.version, version));
  })();

  const today = () => (state.days[houseDay()] ??= { samples: [], starts: [] });

  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await boot;
      const at = Date.now(), cpu = process.cpuUsage(lastCpu);
      // Not the moments after a start: booting is busy, and would be the day's worst every time.
      if (at - lastAt >= sampleMs / 2) {
        today().samples.push({
          mem: round(process.memoryUsage().rss / 1_048_576),
          cpu: round((cpu.user + cpu.system) / 1000 / (at - lastAt) * 100, 2),
          hostMem: round((1 - os.freemem() / os.totalmem()) * 100),
          load: round(os.loadavg()[0] / (os.cpus().length || 1) * 100),
          temp: await readCpuTemperature()
        });
        lastCpu = process.cpuUsage();
        lastAt = at;
      }
      if (!state.since && (await read()).features?.roster?.includes("voice:mic")) state.since = houseDay();

      // Once on starting, then once a day: this name changes at WRITE_HOUR, not at midnight.
      const round4 = houseDay(new Date(at - WRITE_HOUR * 3_600_000));
      if (wroteFor !== round4) {
        const wrote = await writeDue({ dir, inputs: await read(), state });
        wroteFor = round4;
        if (wrote.length) console.log(`[daily-record] wrote ${wrote.length} day(s), latest ${wrote.at(-1)}`);
        for (const day of Object.keys(state.days)) if (startOf(day) < at - 3 * DAY_MS) delete state.days[day];
      }
      await mkdir(dir, { recursive: true });
      await writeFile(`${stateFile}.tmp`, JSON.stringify(state), "utf8");
      await rename(`${stateFile}.tmp`, stateFile);
    } catch (error) {
      console.warn("[daily-record] failed, will retry:", error?.message || error);
    } finally {
      busy = false;
    }
  };

  let lookedAt = Date.now();
  const each = (what, fn) => {
    try { fn(); } catch (error) { console.warn(`[daily-record] ${what} not read:`, error?.message || error); }
  };
  const watch = () => {
    if (!state) return; // still starting; the gap is counted as unknown
    const at = Date.now(), elapsed = at - lookedAt;
    lookedAt = at;
    each("feeds", () => addFeedMinutes((today().feeds ??= {}), look(at), elapsed, feedMs));
    each("voice times", () => addVoiceTimes((today().voice ??= {}), voice(), elapsed, feedMs));
  };
  setInterval(watch, feedMs).unref?.();

  timer = setInterval(tick, sampleMs);
  timer.unref?.();
  return tick();
}
