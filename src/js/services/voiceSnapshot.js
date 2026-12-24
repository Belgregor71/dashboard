/* ═══ V3-SHARED-RUNTIME ═════════════════════════════════════════════════════
   Loaded by V3 (the wall). The incumbent that shared it was retired 2026-10-03.
   `src/js/` is not the old dashboard — it is V3's runtime library. A cleanup
   that retires "the legacy tree" takes this file out from under V3 with it.
   docs/design/V3-CUTOVER.md §1 · guarded by tests/v3-closure.spec.js
   ════════════════════════════════════════════════════════════════════════ */

/* ═══════════════════════════════════════════════════════════════════════════
   VOICE SNAPSHOT — the data the fast lane answers from.

   The whole point of the local lane is that answering costs NO NETWORK. So the
   snapshot is assembled from two zero-latency sources:

     1. The live HA entity cache (services/homeAssistant/state.js). Already in
        memory, already kept current by the SSE stream — reading it is a map
        lookup, not a request.
     2. A small prefetched cache of the HTTP-backed endpoints, refreshed on a
        timer rather than on demand.

   Nothing here fetches while someone is waiting for an answer. If the cache is
   cold the answerers see undefined and return null, and the turn falls through
   to Assist — which is the correct outcome, because a fast "I don't know" and a
   slow correct answer are both better than a three-second pause that ends in a
   fast "I don't know" anyway.
   ═══════════════════════════════════════════════════════════════════════════ */

import { getAllEntities } from "./homeAssistant/state.js";
import { looksLikeMutation } from "./localIntents.js";
import { getTodoEntityIds, openTodoSummaries, getShoppingEntityId } from "./homeAssistant/todoEntities.js";
import { menuFrom } from "./mealEvent.js";
import { isTvAudio } from "./mediaSource.js";
import { recognisedName } from "./personName.js";
import { getTimes } from "../vendor/suncalc.js";
import { on } from "../core/eventBus.js";
import { storeFresh } from "./houseStream.js";
import { refreshHolidays, withHolidays } from "./publicHolidays.js";
import { bomOutlook } from "./weather/bomOutlook.js";
import { withoutRestamps } from "./cameraRestamp.js";

/* Refreshed on a timer; never fetched at answer time. */
const cache = {
  weather: null,
  forecast: null,
  nowcast: null,
  calendar: null,
  bins: null,
  chores: null,
  commute: null,
  fuel: null,
  fetchedAt: 0
};

let lastReply = null;

/** Remember what was last said, so "say that again" is answerable locally. */
export function rememberReply(text) {
  if (typeof text === "string" && text.trim()) lastReply = text.trim();
}

async function getJson(url) {
  try {
    const res = await fetch(url);
    return res.ok ? await res.json() : null;
  } catch {
    return null;                       // upstreams may be down; the lane degrades
  }
}

/* Read per call off `window.CONFIG`, never at module load — this module is
   pure enough to be node-tested, and with no window the flag reads as off,
   which is the historical behaviour the specs see. Same helper, same reason,
   as localIntents' featureOn. */
function flag(name) {
  return Boolean(globalThis.window?.CONFIG?.features?.[name]);
}

/** Refresh the HTTP-backed half. Called on an init-once interval.
 *
 * ⚠ `commute` and `fuel` WERE DECLARED IN THE CACHE ABOVE AND NEVER FETCHED,
 * from the day this module was written until 2026-08-18 — so `self.commute` and
 * `self.fuel` matched their sentences, read `undefined`, returned null, and sent
 * every "how long's the drive" and "where's the cheapest petrol" on a 2-4 second
 * round trip to an agent that does not own the question. The answerers were
 * never wrong; they were never fed.
 *
 * ⚠ Adding commute here does NOT double the TomTom bill. The route bounds its
 * own upstream on a 4-minute window as of the same change — sized so a 5-minute
 * poller still always refreshes and every extra caller is free. Do not "fix"
 * this by removing the fetch; fix it at the route if it ever needs fixing.
 * `/api/fuel` has held a 2-hour cache since it was written.
 */
export async function refreshVoiceCache() {
  const viaStore = flag(VOICE_FLAG);
  // Attached before the first await, so no push can arrive unheard.
  if (viaStore && !storeAttached) {
    storeAttached = true;
    on("house:observation", onObservation);
  }
  // Skipped while fresh, and dropped at the moment it would be applied — the same
  // rule as houseSnapshot's, for the same reason. Checking when each fetch returns
  // is too early: Promise.all below waits for the slowest, and a push landing in
  // that gap was overwritten by the older reading (a voice answering in stale
  // weather, found by a spec that failed 2 runs in 60).
  const read = (key, url) => (viaStore && storeFresh(key) ? null : getJson(url));
  const settle = (key, value) => { if (!viaStore || !storeFresh(key)) applyVoice(key, value); };
  const [weather, forecast, nowcast, calendar, bins, commute, fuel, chores] = await Promise.all([
    read("weather", "/api/weather/now"),
    read("forecast", "/api/weather/forecast"),
    read("nowcast", "/api/weather/nowcast"),
    read("calendar", "/api/calendar/all"),
    read("bins", "/api/bins"),
    read("commute", "/api/commute/all"),
    getJson("/api/fuel"),
    // Flag-off is NO FETCH, not a discarded one — the off state has to be the
    // network behaviour the lane had before the roster existed.
    flag("choreRoster") ? getJson("/api/chores") : Promise.resolve(null),
    // Flag-off returns before any fetch; a held year is not re-read for a day.
    refreshHolidays()
  ]);
  settle("weather", weather);
  settle("forecast", forecast);
  settle("nowcast", nowcast);
  settle("calendar", calendar);
  settle("bins", bins);
  settle("commute", commute);
  if (fuel) cache.fuel = fuel;
  if (chores) cache.chores = chores;
  cache.fetchedAt = Date.now();
}

/* ── HOUSE-MIND S2: the observation store (features.v3HouseStoreVoice) ───────
   Same contract as houseSnapshot's: pushes land here as they arrive, a refresh
   skips a key the store delivered recently, and a stale or absent stream falls
   back to this module's own fetch (services/houseStream.js). Fuel and chores
   are not in the store and are always fetched here.
   ⚠ Shared with the incumbent, which never connects the stream: nothing is
   ever fresh there, so its fetches are exactly what they were. */
const VOICE_FLAG = "v3HouseStoreVoice";
const VOICE_KEYS = ["weather", "forecast", "nowcast", "calendar", "bins", "commute"];
let storeAttached = false;

/* One writer per key for both paths; only a good value overwrites. */
function applyVoice(key, value) {
  if (!value) return;
  if (key === "nowcast") cache.nowcast = value.nowcast ?? null;
  else if (key === "calendar") cache.calendar = Array.isArray(value) ? value : value.events ?? [];
  else cache[key] = value;
}

function onObservation({ key, value } = {}) {
  if (!flag(VOICE_FLAG) || !VOICE_KEYS.includes(key)) return;
  applyVoice(key, value);
  cache.fetchedAt = Date.now();
}

/* ── HA-derived, read live from the in-memory entity map ───────────────────── */

function friendlyName(entity) {
  const attr = entity?.attributes?.friendly_name;
  if (typeof attr === "string" && attr.trim()) return attr.trim().split(" ")[0];
  // person.greg_dee -> Greg
  const slug = entity?.entity_id?.split(".")[1] ?? "";
  const first = slug.split("_")[0];
  return first ? first.charAt(0).toUpperCase() + first.slice(1) : null;
}

function peopleFrom(entities) {
  return entities
    .filter((e) => e?.entity_id?.startsWith("person."))
    .map((e) => ({ name: friendlyName(e), home: e.state === "home" }))
    .filter((p) => p.name);
}

/* null when the house has no media players AT ALL — which is what a
   disconnected Home Assistant looks like from here. An empty array means the
   players exist and none of them is playing, which is a different sentence.

   ⚠⚠ TV AUDIO IS NOT MEDIA, AND THIS READER WAS THE ONE THAT NEVER LEARNT IT.
   `mediaSource.js` names the three readers that must share the rule — the
   incumbent's panels, `houseSnapshot`, and this one — and says in its own
   header that a rule living in only some of them is "a house that says one
   thing on the wall and another out loud." That is exactly what was measured on
   2026-08-15: `media_player.living_room` sat `playing` with `source: "TV"`, the
   screen correctly showed nothing playing, and the voice answered **"TV."**

   ⚠ Note the header's 2026-08-09 measurement has since MOVED — that player now
   carries `media_title: "TV"` where it used to carry none. The `source` test is
   what saved this, which is why that header says the source test is the whole
   test. Do not switch to a title check. */
function mediaFrom(entities) {
  const players = entities.filter((e) => e?.entity_id?.startsWith("media_player."));
  if (players.length === 0) return null;
  return players
    .filter((e) => e.state === "playing" && !isTvAudio(e))
    .map((e) => ({
      title: e.attributes?.media_title ?? null,
      artist: e.attributes?.media_artist ?? e.attributes?.media_series_title ?? null
    }))
    .filter((m) => m.title);
}

function numeric(entity) {
  const n = Number(entity?.state);
  return Number.isFinite(n) ? n : null;
}

function sleepFrom(byId) {
  const score = numeric(byId["sensor.cpap_total_myair_score"]);
  if (score == null) return null;
  const label = score >= 85 ? "solid" : score >= 70 ? "decent" : "a rough one";
  return { score, label, ahi: numeric(byId["sensor.cpap_ahi_events_per_hour"]) };
}

function vacuumFrom(entities) {
  // The Ecovacs robot has no problem sensors: its own `error` state is the fault.
  const stopped = entities.some((e) => e?.entity_id?.startsWith("vacuum.") && e.state === "error");
  return { problem: stopped ? "it's stopped and needs a hand" : null };
}

function downloadsFrom(byId) {
  const active = numeric(byId["sensor.qbittorrent_active_torrents"]) ?? numeric(byId["sensor.qbittorrent_downloading"]);
  if (active == null) return null;
  return { active };
}

/* NOT LOADED IS NOT EMPTY — the same distinction the calendar answerers make,
   and it bites harder here. openTodoSummaries() returns [] for an entity that
   is absent, which is indistinguishable from an entity whose list is genuinely
   empty. With Home Assistant disconnected that made the house say "the shopping
   list is empty" with total confidence, on the one morning someone was relying
   on it.

   So presence in the entity cache is the test: no entity, no answer. null falls
   the turn through to Assist instead. */
function todosFrom(byId) {
  try {
    const shoppingId = getShoppingEntityId();
    const shopping = byId[shoppingId] ? openTodoSummaries(shoppingId) : null;

    // getTodoEntityIds() falls back to a hard-coded default list when nothing
    // has been discovered yet, so those ids must be checked against the cache
    // too rather than trusted to exist.
    const present = getTodoEntityIds().filter((id) => byId[id]);
    const tasks = present.length ? present.flatMap((id) => openTodoSummaries(id)) : null;

    return { shopping, tasks };
  } catch {
    return { shopping: null, tasks: null };
  }
}

/* The last camera event is DERIVED, not remembered. Every HA binary_sensor
   carries last_changed, so "who was at the door" can be answered from the cache
   without this module subscribing to anything — which means no listener to leak
   and no state to go stale on a reconnect.

   One honest caveat: for a sensor that has returned to "off", last_changed is
   when it CLEARED, not when it fired. Eufy clears within a minute or two, so
   the reported time is close but not exact. Sensors still "on" are preferred
   precisely so the live case is exact. */
const MOTION_RE = /^binary_sensor\.(.+?)_(motion|person)_detected$/;
const EVENT_WINDOW_MS = 6 * 60 * 60 * 1000;

export function pickLastCameraEvent(list, byId = null) {
  const index = byId ?? Object.fromEntries((list ?? []).filter((e) => e?.entity_id).map((e) => [e.entity_id, e]));

  // `known` separates "the cameras exist and none has fired recently" from
  // "there are no cameras here, because HA is not connected". Without it, a
  // dead HA answers "nothing's triggered recently" — which is a statement
  // about the house that we are in no position to make.
  const known = (list ?? []).some((e) => MOTION_RE.test(e?.entity_id ?? ""));
  if (!known) return { known: false, lastEvent: null };

  let events = [];
  for (const e of list ?? []) {
    const m = MOTION_RE.exec(e?.entity_id ?? "");
    if (!m || !e.last_changed) continue;
    const at = new Date(e.last_changed);
    if (!Number.isFinite(at.getTime())) continue;
    if (Date.now() - at.getTime() > EVENT_WINDOW_MS) continue;
    events.push({ slug: m[1], at, live: e.state === "on" });
  }
  events = withoutRestamps(events);
  if (events.length === 0) return { known: true, lastEvent: null };

  // Anything currently detecting wins; otherwise the most recent change.
  events.sort((a, b) => (b.live - a.live) || (b.at - a.at));
  const top = events[0];

  // The camera's own person sensor, when it has a real name on it.
  const person = recognisedName(index[`sensor.${top.slug}_person_name`]?.state);

  return { known: true, lastEvent: { name: top.slug.replace(/_/g, " "), at: top.at.toISOString(), person } };
}

/**
 * Build the snapshot. Synchronous and cheap by design — this runs inside the
 * answer path, so it must never await anything.
 */
export function voiceSnapshot({ lat, lon } = {}) {
  let entities = [];
  try {
    entities = getAllEntities() ?? [];
  } catch {
    entities = [];
  }
  const list = Array.isArray(entities) ? entities : Object.values(entities);
  const byId = Object.fromEntries(list.filter((e) => e?.entity_id).map((e) => [e.entity_id, e]));

  // Sun times come from the vendored suncalc — no network, no cache, exact.
  let sun = null;
  if (typeof lat === "number" && typeof lon === "number") {
    try {
      const t = getTimes(new Date(), lat, lon);
      sun = { sunrise: t.sunrise, sunset: t.sunset };
    } catch { /* leave null */ }
  }

  return {
    sun,
    weather: cache.weather,
    forecast: cache.forecast,
    nowcast: cache.nowcast,
    // BOM's day-0 forecast; read only by weather.outlook, whose row is flag-gated.
    outlook: bomOutlook(byId),
    // Public holidays join here and nowhere upstream (features.v3PublicHolidays).
    calendar: withHolidays(cache.calendar),
    /* Tonight's dish, from the same parse houseSnapshot uses. Derived rather
       than cached because it is a pure function of the calendar we already
       hold, and because it must roll over at midnight without a refetch. */
    menu: menuFrom(cache.calendar, new Date()),
    bins: cache.bins,
    chores: cache.chores,
    commute: cache.commute,
    fuel: cache.fuel,
    people: peopleFrom(list),
    media: mediaFrom(list),
    sleep: sleepFrom(byId),
    vacuum: vacuumFrom(list),
    downloads: downloadsFrom(byId),
    todos: todosFrom(byId),
    camera: pickLastCameraEvent(list, byId),
    lastReply
  };
}

/** The held nowcast (`{ startsInMin, probabilityPct, mm }` or null), without
 *  building the whole snapshot. HOUSE-MIND S4's departure card reads it on the
 *  attention tick, which runs every 30 s. */
export function heldNowcast() {
  return cache.nowcast;
}

export function voiceCacheAge() {
  return cache.fetchedAt ? Date.now() - cache.fetchedAt : null;
}

/* ── Is HA Assist worth a round trip? ───────────────────────────────────────
   Every utterance the fast lane declined used to be posted to Assist and
   waited on, purely to be told "not mine". For a conversational question —
   which is most of what reaches lane 2 — that is a full round trip spent
   learning nothing, and it is paid before the house voice is even asked.

   The test is deliberately CONSERVATIVE, because a false negative here is
   worse than the latency it saves: skipping Assist for something it could
   have handled turns a working device command into a model's opinion about a
   device command. So Assist is skipped only when BOTH are true:

     - the utterance is not a mutation (localIntents' MUTATION_RE, which is
       already the authority on "this is a command"), and
     - it names nothing Home Assistant knows about.

   The second half is what keeps HassGetState questions — "is the kitchen
   light on" — routed correctly. They change nothing, so the first test alone
   would hand them to a model that cannot see a light switch.

   Names are matched on word boundaries. A substring test makes "is anyone
   here" match an entity called "Here Comes The Sun" and quietly re-introduces
   the round trip it was meant to remove.
─────────────────────────────────────────────────────────────────────────── */
function entityWords() {
  let entities = [];
  try {
    entities = getAllEntities() ?? [];
  } catch {
    return null;                      // cannot tell — the caller must not skip
  }
  const list = Array.isArray(entities) ? entities : Object.values(entities);
  if (!list.length) return null;      // HA silent; same conclusion

  const words = new Set();
  for (const e of list) {
    const name = e?.attributes?.friendly_name;
    if (typeof name !== "string") continue;
    for (const word of name.toLowerCase().split(/[^a-z0-9]+/)) {
      // Single letters and two-letter words ("TV" aside) match far too much
      // to be evidence that a sentence is about a device.
      if (word.length >= 3) words.add(word);
    }
  }
  return words;
}

export function couldBeAssist(text) {
  if (looksLikeMutation(text)) return true;

  const words = entityWords();
  // No roster means Home Assistant is not talking, and we cannot rule Assist
  // out on the evidence. Fail toward the round trip: slow and correct beats
  // fast and wrong, which is the same call voiceSnapshot makes everywhere.
  if (!words) return true;

  return String(text ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((word) => word.length >= 3 && words.has(word));
}

/* ═══════════════════════════════════════════════════════════════════════════
   THE DIGEST — the same snapshot, shaped for the house voice.

   The fast lane above answers a question the regex caught. Everything else
   went to a model that knew the date and nothing else: it could not say what
   the weather was doing, who was home, or what was on tonight, because none of
   that was ever in its prompt. It was a voice for this house with no knowledge
   of this house.

   ⚠⚠ ABSENT IS NOT EMPTY, AND FLATTENING IT IS THE WHOLE DANGER HERE.

   Every reader above is careful about this — mediaFrom() returns null for "no
   players exist" and [] for "players exist, none playing"; todosFrom() returns
   null for an entity missing from the cache; pickLastCameraEvent() reports
   `known: false` separately from `lastEvent: null`. That care exists because
   with Home Assistant disconnected the house once said "the shopping list is
   empty" with total confidence, on the morning somebody was relying on it.

   A digest that renders both states as a missing key hands the model exactly
   that failure, dressed as fluent prose. So the shape is two-part:

     known — what the house can see, already worded
     blind — what it CANNOT see right now, named

   `blind` is not defensive plumbing; it is the character (CHARACTER.md, "it
   admits the edge of what it knows"). It is what lets the house answer "I
   can't see the shopping list from here" instead of inventing one.

   Pure and synchronous by design: this runs inside the answer path and must
   never await. It is also the only place the house's private data is shaped
   for an upstream request — see VOICE_HOUSE_CONTEXT in .env.example.
   ═══════════════════════════════════════════════════════════════════════════ */

const TZ = "Australia/Brisbane";
const clock = (d) => {
  const t = d ? new Date(d) : null;
  return t && Number.isFinite(t.getTime())
    ? t.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: TZ })
    : null;
};
const num = (n) => (typeof n === "number" && Number.isFinite(n) ? Math.round(n) : null);

/** Minutes-of-day (routineStore's unit) → the clock the house speaks in. */
function minutesToClock(minutes) {
  const m = Math.max(0, Math.min(24 * 60 - 1, Math.round(minutes)));
  const d = new Date();
  d.setHours(Math.floor(m / 60), m % 60, 0, 0);
  return d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit", hour12: true });
}

/** Today's events, in the house's own window. Kept to three — past that it is
 *  a screen's job, and the digest rides every single turn. */
function eventsToday(calendar) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return calendar
    .filter((e) => {
      const at = new Date(e?.start);
      return Number.isFinite(at.getTime()) && at >= start && at < end;
    })
    .sort((a, b) => new Date(a.start) - new Date(b.start))
    .slice(0, 3)
    .map((e) => `${String(e.title ?? "").trim()}${clock(e.start) ? ` at ${clock(e.start)}` : ""}`)
    .filter((s) => s.trim());
}

/**
 * Shape a voiceSnapshot() into { known, blind } for the house voice.
 *
 * `known` is a keyed object of short worded strings — deliberately NOT an
 * array. Handing an array to a reader that expects keys is precisely what left
 * bomWarning permanently empty and cost the wall its storm warning; the shape
 * is asserted in tests/voice.spec.js so it cannot drift back.
 *
 * @param {object} snap  the output of voiceSnapshot()
 * @returns {{ known: Record<string,string>, blind: string[] }}
 */
export function houseDigest(snap) {
  const known = {};
  const blind = [];
  const s = snap ?? {};

  // ── Weather. The house's favourite subject (CHARACTER.md), so it gets the
  //    most detail — but only the fields that actually resolved.
  const now = s.weather?.now;
  if (now && now.temp_c != null) {
    const bits = [`${num(now.temp_c)}°`];
    if (now.condition?.label) bits.push(String(now.condition.label).toLowerCase());
    if (now.feels_like_c != null && num(now.feels_like_c) !== num(now.temp_c)) {
      bits.push(`feels ${num(now.feels_like_c)}°`);
    }
    if (s.weather?.day?.high_c != null) bits.push(`today ${num(s.weather.day.low_c)}–${num(s.weather.day.high_c)}°`);
    if (now.uv != null) bits.push(`UV ${num(now.uv)}`);
    if (now.wind_kph != null) bits.push(`wind ${num(now.wind_kph)} km/h`);
    if (now.rain_chance_pct != null) bits.push(`rain ${num(now.rain_chance_pct)}%`);
    known.weather = bits.join(", ");
  } else {
    blind.push("the weather");
  }

  /* ── The rest of the week ──────────────────────────────────────────────────
     The forecast has been in this snapshot since it was written and has never
     reached the model: only `now` and today's high/low went into `known`, so
     "what's the weather for the next seven days" got a correct, unhelpful "I
     only have today". The data was one key away the whole time.

     ⚠⚠ THE HOUSE HAS INVENTED WEATHER IT WAS NEVER GIVEN, TWICE (039dfa2,
     cc30c89), and this key is the widest opening for a third time. Three rules,
     all of them structural rather than promises made in a prompt:

     1. ONLY DAYS PRESENT IN THE ARRAY. Built by mapping `days` — there is no
        index arithmetic, no "tomorrow is days[1]", and no padding to seven.
        A four-day feed produces four labels.
     2. NO KEY AT ALL when there is nothing to say. An absent forecast must not
        become an empty string that reads as "no weather coming" — `known` is
        stated as fact to the model, and a fact that is a blank is worse than a
        silence. It is NOT pushed to `blind` either: `known.weather` above
        already speaks for whether the house can see the weather, and two keys
        disagreeing about one upstream is how bomWarning went permanently empty.
     3. NUMBERS AND A DATE, NOTHING ELSE. No prose, no "looks like a wet one" —
        the character supplies the voice and must never be handed a phrasing to
        imitate. A concrete example in the context IS imitated.

     Labelled by weekday rather than by offset because the model is told today's
     date and clock by todayLine(), so "Tue 18" is checkable against something it
     already has, where "day 2" is a thing it would have to compute and could get
     wrong at a midnight boundary. */
  /* Gated with the strip it belongs to. Read off globalThis rather than an
     imported config because this file is deliberately config-free and node-
     testable — with no window the expression is undefined and the key is simply
     absent, which is the correct flag-off behaviour and the correct node
     behaviour by the same line. A spec that wants the key stubs window.CONFIG. */
  const weekEnabled = Boolean(globalThis.window?.CONFIG?.features?.v3ForecastWeek);
  const fdays = weekEnabled && Array.isArray(s.forecast?.days) ? s.forecast.days : [];
  const week = fdays
    .map((d) => {
      const hi = num(d?.high_c);
      const lo = num(d?.low_c);
      if (hi == null || lo == null || !d?.date) return null;
      const [y, m, day] = String(d.date).split("-").map(Number);
      if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(day)) return null;
      // Local-parsed, like every other date in this file: "2026-08-17" through
      // the string constructor is midnight UTC and lands on the wrong day west
      // of Greenwich.
      const label = new Date(y, m - 1, day).toLocaleDateString("en-AU", { weekday: "short", day: "numeric" });
      const rain = num(d?.rain_chance_pct);
      const cond = d?.condition?.label ? String(d.condition.label).toLowerCase() : null;
      return `${label} ${lo}-${hi}°${cond ? ` ${cond}` : ""}${rain != null ? ` rain ${rain}%` : ""}`;
    })
    .filter(Boolean);
  if (week.length) known.forecast = week.join("; ");

  // The nowcast is a ~90 minute radar extrapolation. Present only when it has
  // something to say — its absence is not blindness, it is "no rain coming".
  if (typeof s.nowcast?.startsInMin === "number") {
    known.rainIncoming = `rain starting in about ${s.nowcast.startsInMin} minutes`;
  }

  if (s.sun?.sunrise || s.sun?.sunset) {
    known.sun = [
      clock(s.sun.sunrise) && `sunrise ${clock(s.sun.sunrise)}`,
      clock(s.sun.sunset) && `sunset ${clock(s.sun.sunset)}`
    ].filter(Boolean).join(", ");
  }

  // ── Calendar. Array-or-nothing, exactly as the answerers treat it: an
  //    undefined calendar must never become "nothing on today".
  if (Array.isArray(s.calendar)) {
    const today = eventsToday(s.calendar);
    known.today = today.length ? today.join("; ") : "nothing on the calendar today";
  } else {
    blind.push("the calendar");
  }

  // menu is derived from the calendar, so it is only meaningful alongside one.
  if (Array.isArray(s.calendar)) known.dinner = s.menu ? String(s.menu) : "nothing planned for dinner";

  // ── Bins. `configured: false` means this house never set them up — that is
  //    a settled fact, not a blind spot, so it earns neither key.
  if (s.bins?.configured) {
    known.bins = s.bins.due ? `${s.bins.label}: ${(s.bins.bins ?? []).join(", ")}` : "no bins due tonight";
  }

  /* ── The chore roster. Facts first, RULE last, and that ordering is load-
     bearing: voiceShape truncates each digest value at MAX_DIGEST_VALUE_CHARS,
     so whatever sits at the end is what a long line loses. Tonight's name is
     the thing a truncation must never eat.

     The rule is here at all because the fast lane refuses any night past
     tomorrow — a model asked "who's on Saturday" and given only tonight's name
     has to guess, and given the alternation it can count. The sentences come
     from the route (server/services/choreRoster.js rosterRules), never from a
     phrasing written out here, so there is one roster and not two. */
  if (s.chores?.configured) {
    const parts = [];
    if (s.chores.dogs?.tonight) {
      parts.push(
        `dogs are ${s.chores.dogs.tonight}'s tonight`
        + (s.chores.dogs.tomorrow ? `, ${s.chores.dogs.tomorrow}'s tomorrow` : "")
      );
    }
    const next = s.chores.bins?.next;
    if (next?.person && next.eve) {
      parts.push(`next bins out ${next.eve.weekday} night (${next.colours.join(" + ")}, ${next.person})`);
    }
    if (Array.isArray(s.chores.rules)) parts.push(...s.chores.rules);
    if (parts.length) known.chores = parts.join("; ");
  }

  // ── People. An empty roster means Home Assistant is not talking; it does
  //    NOT mean the house is empty, and saying so would be the worst version
  //    of this whole feature.
  if (Array.isArray(s.people) && s.people.length) {
    const home = s.people.filter((p) => p.home).map((p) => p.name);
    const out = s.people.filter((p) => !p.home).map((p) => p.name);
    known.people = [
      home.length ? `${home.join(" and ")} home` : "nobody home",
      out.length ? `${out.join(" and ")} out` : null
    ].filter(Boolean).join(", ");
  } else {
    blind.push("who is home");
  }

  // ── Media. null = no players known at all (HA down). [] = nothing playing.
  if (Array.isArray(s.media)) {
    const m = s.media[0];
    known.playing = m ? `${m.title}${m.artist ? ` by ${m.artist}` : ""}` : "nothing playing";
  } else {
    blind.push("what's playing");
  }

  /* ── What the house has learned, hedged ───────────────────────────────────
     routineStore has computed a real 0-1 confidence since Phase 8 and nothing
     has ever consumed it. learnedTimes() returns null below CONF_THRESHOLD, so
     anything arriving here has cleared the same bar the house already uses
     internally — no second opinion about what it is sure of.

     ⚠⚠ PULL ONLY. phase-8-learn.md:81 bans announcing learning; this is here
     so "what time do we usually leave?" is answerable, not so the house can
     bring it up. The wording says "usually" rather than stating a fact,
     because that is exactly what a distribution over four-plus observations
     supports and no more.
  ─────────────────────────────────────────────────────────────────────────── */
  const learned = s.learned ?? {};
  const usual = [
    learned.wake != null && `usually up around ${minutesToClock(learned.wake)}`,
    learned.departure != null && `usually out by ${minutesToClock(learned.departure)}`,
    learned.return != null && `usually back around ${minutesToClock(learned.return)}`
  ].filter(Boolean);
  // No `blind` entry when this is empty: not having learned a routine yet is
  // not a blind spot to confess to, it is simply not knowing something. The
  // house says "I haven't worked that out yet" from the absence, not from a
  // claim that a sensor is down.
  if (usual.length) known.usualDay = usual.join(", ");

  if (s.sleep?.score != null) known.sleep = `last night's sleep score ${s.sleep.score}, ${s.sleep.label}`;
  if (s.vacuum?.problem) known.vacuum = `the vacuum has a problem: ${s.vacuum.problem}`;
  if (s.downloads?.active != null && s.downloads.active > 0) known.downloads = `${s.downloads.active} downloading`;

  // ── Lists. Same null-vs-empty rule, and the one this rule was written for.
  if (Array.isArray(s.todos?.shopping)) {
    known.shopping = s.todos.shopping.length
      ? `${s.todos.shopping.length} on the shopping list: ${s.todos.shopping.slice(0, 5).join(", ")}`
      : "the shopping list is empty";
  } else {
    blind.push("the shopping list");
  }
  if (Array.isArray(s.todos?.tasks)) {
    known.tasks = s.todos.tasks.length
      ? `${s.todos.tasks.length} to do: ${s.todos.tasks.slice(0, 5).join(", ")}`
      : "nothing on the to-do list";
  }

  // ── Cameras. `known: false` is "there are no cameras here", which from this
  //    vantage point is indistinguishable from a disconnected Home Assistant.
  if (s.camera?.known) {
    const e = s.camera.lastEvent;
    known.cameras = e
      ? `last movement: ${e.name}${e.person ? ` (${e.person})` : ""} at ${clock(e.at)}`
      : "nothing on the cameras in the last few hours";
  } else {
    blind.push("the cameras");
  }

  return { known, blind };
}
