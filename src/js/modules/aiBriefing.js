/* ═══ V3-SHARED-RUNTIME ═════════════════════════════════════════════════════
   Loaded by V3 (the wall). The incumbent that shared it was retired 2026-10-03.
   `src/js/` is not the old dashboard — it is V3's runtime library. A cleanup
   that retires "the legacy tree" takes this file out from under V3 with it.
   docs/design/V3-CUTOVER.md §1 · guarded by tests/v3-closure.spec.js
   ════════════════════════════════════════════════════════════════════════ */

import { gatherBriefingContext } from "./briefingData.js";
import { isFuelCycleLow } from "../services/insightRules.js";
import { MEAL_PREFIX } from "../services/mealEvent.js";
import { castAsk } from "../services/castAsk.js";

// Same rolling price map the insight engine records (attentionEngine /
// insightEngine keep it fresh); read-only here.
const FUEL_HISTORY_KEY = "dashboard:fuel-history";

function readFuelHistory() {
  try { return JSON.parse(localStorage.getItem(FUEL_HISTORY_KEY)) || {}; }
  catch { return {}; }
}

// Builds the AI prompt payload from the shared briefing context and calls
// /api/ai/brief. Summaries are cached so the scheduled speech, the view's
// headline, and voice commands all say the same thing — and the model is
// only called once per window, not on every view refresh.

const SUMMARY_TTL_MS = 30 * 60 * 1000;
let summaryCache = null; // { type, summary, at }
let inFlight = null;     // { type, promise }

export function currentBriefingType() {
  return new Date().getHours() < 12 ? "morning" : "evening";
}

// ── Context → prompt strings ───────────────────────────────────

// Whole numbers only. The feed gives 17.6 and the model repeats it; Kokoro
// reads the point as a full stop, and the 2026-10-18 morning briefing said
// "17. 6 degrees now", which the room heard as six degrees.
const r = Math.round;

export function weatherText(ctx) {
  const w = ctx.weather;
  const parts = [];
  if (w) {
    if (w.tempC != null && w.condition) parts.push(`${r(w.tempC)}°, ${w.condition}`);
    if (w.lowC != null && w.highC != null) parts.push(`${r(w.lowC)}° to ${r(w.highC)}°`);
    if (w.feelsLikeC != null) parts.push(`feels like ${r(w.feelsLikeC)}°`);
    if (w.rainChancePct != null) parts.push(`${w.rainChancePct}% chance of rain`);
    if (w.uv != null) parts.push(`UV ${r(w.uv)}`);
  }
  if (ctx.type === "evening" && ctx.tomorrowWeather) {
    const t = ctx.tomorrowWeather;
    const bits = [];
    if (t.lowC != null && t.highC != null) bits.push(`${r(t.lowC)}° to ${r(t.highC)}°`);
    if (t.condition) bits.push(t.condition);
    if (t.rainChancePct != null) bits.push(`${t.rainChancePct}% rain chance`);
    if (bits.length) parts.push(`Tomorrow: ${bits.join(", ")}`);
  }
  return parts.length ? parts.join(". ") : null;
}

function fmtEvent(ev) {
  return ev.allDay ? ev.title : `${ev.title} at ${ev.time}`;
}

function eventsText(ctx) {
  const now = new Date();
  if (ctx.type === "evening") {
    /* Dinner is typed as a timed event at 18:00 and this briefing is generated at
       or after 18:00, so "still ahead" dropped tonight's meal every night and left
       tomorrow's as the only dinner the model was told about (12 Nov: soup night,
       the wall said pizza). Tonight's meal is passed whatever its start time, and
       outside the cap of two so all-day events cannot push it out. */
    const isMeal = ev => MEAL_PREFIX.test(ev.title);
    const tonight = [
      ...ctx.calendar.today.filter(ev => !isMeal(ev) && (ev.allDay || ev.start > now)).slice(0, 2),
      ...ctx.calendar.today.filter(isMeal).slice(0, 1),
    ].map(fmtEvent);
    const tomorrow = ctx.calendar.tomorrow.slice(0, 3).map(fmtEvent);
    const parts = [];
    if (tonight.length)  parts.push(`Tonight: ${tonight.join("; ")}`);
    if (tomorrow.length) parts.push(`Tomorrow: ${tomorrow.join("; ")}`);
    return parts.length ? parts.join(". ") : "Nothing on tonight or tomorrow";
  }
  const today = ctx.calendar.today.slice(0, 4).map(fmtEvent);
  return today.length ? today.join("; ") : "Nothing scheduled today";
}

// "today" would be a lie in the only non-eve window that still exists: the model
// would tell you to put the bins out on a morning the truck is already coming.
function binsText(ctx) {
  if (!ctx.bins?.due) return null;
  const when = ctx.bins.lastChance ? "out now, truck's due this morning" : "tonight";
  return `${when}: ${ctx.bins.colours.join(" + ")}`;
}

/* WHO, not WHAT. The Bins line above already states which bins and when, so
   restating the colours here would hand the model two ways to say one thing —
   and it takes both. This line adds names to tonight and nothing else.

   The bins clause exists only when the bins do, for the same reason binsText
   goes quiet after the truck: a name attached to a chore that is no longer
   possible this morning is a nag, not a roster. The dogs have no such window —
   tonight is always still ahead of the house. */
function choresText(ctx) {
  const c = ctx.chores;
  if (!c?.configured) return null;
  const parts = [];
  if (c.dogs?.tonight) parts.push(`${c.dogs.tonight} feeds the dogs tonight`);
  if (ctx.bins?.due && c.bins?.next?.person) parts.push(`the bins are ${c.bins.next.person}'s turn`);
  return parts.length ? parts.join(", ") : null;
}

function commuteText(ctx) {
  if (!ctx.commute) return null;
  const parts = [];
  if (ctx.commute.greg)  parts.push(`Greg's drive ${ctx.commute.greg.mins} min`);
  if (ctx.commute.brett) parts.push(`Brett's drive ${ctx.commute.brett.mins} min`);
  const delay = Math.max(ctx.commute.greg?.delayMin ?? 0, ctx.commute.brett?.delayMin ?? 0);
  // The drive time already includes the delay (TomTom travelTimeInSeconds). "Traffic
  // adding ~8 min" after "drive 34 min" was summed to 42 on 6 of 6 live runs.
  if (delay >= 5) parts.push(`that already includes ~${delay} min of traffic`);
  return parts.length ? parts.join(", ") : null;
}

function fuelText(ctx) {
  if (!ctx.fuel) return null;
  // Only worth a mention at the bottom of the cycle — otherwise the price is
  // just noise the briefing would repeat every day.
  if (!isFuelCycleLow(ctx.fuel.price, readFuelHistory())) return null;
  return `cheapest unleaded ${ctx.fuel.price}c/L at ${ctx.fuel.name} (${ctx.fuel.distanceKm} km away), near the bottom of the cycle`;
}

function homeText(ctx) {
  const people = ctx.people.map(p => `${p.name} is ${p.home ? "home" : "away"}`);
  return people.length ? people.join(", ") : null;
}

// Southern-hemisphere season by month (0 = Jan) for Brisbane. Without this the
// model gets no month at all — only a weekday + clock — so any seasonal aside it
// makes is a guess, and it guesses northern ("spring" in the middle of a
// Brisbane winter). Grounding the season lets it reference the right one.
const SOUTHERN_SEASONS = [
  "summer", "summer", "autumn", "autumn", "autumn", "winter",
  "winter", "winter", "spring", "spring", "spring", "summer",
];
export function southernSeason(date = new Date()) {
  return SOUTHERN_SEASONS[date.getMonth()];
}

// The same grounding, one axis over. A bare "7:30 am" leaves the model to infer
// the daypart, and it mostly does — but the register names "arvo" as a house
// word, so the primed token occasionally lands on the clause describing NOW
// ("a quiet one — perfect arvo for getting things done", at half past seven).
// Naming the part of the day outright is what the season fix did for the month.
// Boundaries deliberately match briefingView.js's greeting, so the headline and
// the narrative can never call the same moment two different things.
export function dayPart(date = new Date()) {
  const hour = date.getHours();
  if (hour >= 5  && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "afternoon";
  if (hour >= 17 && hour < 21) return "evening";
  return "night";
}

/* THE Time line — the single definition of the four axes TIME_GROUNDING
   (server/routes/ai.js) swears the model is being told as fact: weekday, part
   of the day, clock, season.

   It is exported because it has two callers. The concierge in focusHero.js
   used to build its own, and built it short — weekday + clock only, "Thursday
   4:26 pm" — so a prompt promising four facts delivered two, and the concierge
   prompt's "riff on the time of day and the given season alone" pointed at a
   season that was never sent. Both grounding commits (61aeaf8 season, b02def1
   daypart) updated this payload and neither touched that caller. One function
   is the fix: the two lines can no longer drift apart. */
export function timeLine(when = new Date()) {
  const weekday = when.toLocaleDateString("en-AU", { weekday: "long" });
  const clock   = when.toLocaleTimeString("en-AU", {
    hour: "numeric", minute: "2-digit", hour12: true,
  });
  return `${weekday} ${dayPart(when)}, ${clock}, ${southernSeason(when)} in Brisbane`;
}

export function buildBriefPayload(ctx) {
  const cast = castAsk();
  return {
    type:    ctx.type,
    time:    timeLine(ctx.generatedAt),
    weather: weatherText(ctx),
    events:  eventsText(ctx),
    bins:    binsText(ctx),
    chores:  choresText(ctx),
    commute: commuteText(ctx),
    fuel:    fuelText(ctx),
    news:    ctx.news.length ? ctx.news.join(" | ") : null,
    home:    homeText(ctx),
    ...(cast ? { cast } : {}),
    ...(globalThis.window?.CONFIG?.features?.v3TruthGate ? { gate: true } : {}),
  };
}

// ── Generate (cached) ──────────────────────────────────────────

export async function generateBriefing({ type = currentBriefingType(), force = false } = {}) {
  if (
    !force &&
    summaryCache &&
    summaryCache.type === type &&
    Date.now() - summaryCache.at < SUMMARY_TTL_MS
  ) {
    return summaryCache.summary;
  }

  if (!force && inFlight?.type === type) return inFlight.promise;

  const promise = (async () => {
    const ctx = await gatherBriefingContext(type);

    const res = await fetch("/api/ai/brief", {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify(buildBriefPayload(ctx)),
      signal:  AbortSignal.timeout(28_000),
    });

    if (!res.ok) throw new Error(`AI brief HTTP ${res.status}`);
    const data    = await res.json();
    const summary = data.summary?.trim() || null;

    if (summary) summaryCache = { type, summary, at: Date.now() };
    return summary;
  })();

  inFlight = { type, promise };
  // Not .finally(): that chains a new promise which re-throws the rejection
  // with no handler attached — an unhandled rejection on every failed brief
  // even though callers catch the promise returned below.
  const clear = () => { if (inFlight?.promise === promise) inFlight = null; };
  promise.then(clear, clear);
  return promise;
}
