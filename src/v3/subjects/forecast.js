/* ═══════════════════════════════════════════════════════════════════════════
   THE WEEK — depth 3. "show me the next seven days."

   ── The data was already here ───────────────────────────────────────────────

   /api/weather/forecast has served a week of {date, high_c, low_c, condition,
   rain_chance_pct} since it was written; weatherService requests no
   `forecast_days` param, so Open-Meteo's default of seven applies and the
   normalizer maps every day it is given. voiceSnapshot has been caching it on a
   five-minute timer the whole time. What was missing was anything that DREW it —
   and, separately, anything that told the model it existed (houseDigest wrote
   only today's numbers, so "the next seven days" earned an honest refusal).

   The pre-V3 wall had this: a `#weekly-list` strip, removed in bdce91c when the
   seven views collapsed into four. This is that strip, as a subject.

   ── SEVEN IS NOT A PROMISE ──────────────────────────────────────────────────

   The same warning localAnswers carries, for the same reason. The Open-Meteo
   path and the BOM-via-HA fallback build the array differently, and
   weatherFallbackForecast() returns `{ days: [] }` when there are no
   coordinates at all. So this iterates whatever arrived and caps — it never
   indexes, never slices to a fixed seven, and never assumes days[1] is
   tomorrow.

   ⚠ ABSENT IS NOT EMPTY. No forecast at all returns null and the turn falls
   through to a lane that might know something. An empty array is a different
   fact and earns a sentence on the glass, because the person ASKED.
   ═══════════════════════════════════════════════════════════════════════════ */

import { frame, title, getJson } from "./dom.js";
import { getWeatherAnimationFilename } from "../../js/config/weather-animations.js";
import { loadLottieAnimation } from "../../js/helpers/lottie.js";
import { WEEK_ICONS } from "./week-icons.js";

const TZ = "Australia/Brisbane";

/* Seven cells across a 1920px wall is ~245px each after the gutters, which is
   where the day name, the icon, the two temperatures and the rain figure all
   still clear the 32px floor. An eighth would not, so a longer feed is trimmed
   rather than squeezed — same rule as the calendar's MAX_ROWS. */
const MAX_DAYS = 7;

/* Rain worth mentioning. Below this the figure is noise on a fixed panel — a
   4% chance is a dry day, and printing it on all seven cells buries the 71%
   that is the actual reason someone asked. */
const RAIN_FLOOR_PCT = 20;

/* "Likely" is a word the headline only spends at or above this. Below it and
   above RAIN_FLOOR_PCT the honest word is "a chance". */
const WET_PCT = 60;

function flag(name) {
  return Boolean(globalThis.window?.CONFIG?.features?.[name]);
}

/** "today", "tomorrow" or the full weekday — the word a sentence wants, where
 *  dayLabel() gives the short form a 245px column wants. */
function dayWord(dateStr, now) {
  const label = dayLabel(dateStr, now);
  if (label === "Today" || label === "Tomorrow") return label.toLowerCase();
  const [y, m, d] = String(dateStr ?? "").split("-").map(Number);
  if (!label) return null;
  return new Date(y, m - 1, d).toLocaleDateString("en-AU", { weekday: "long", timeZone: TZ });
}

/**
 * features.v3WeekQuiet — the house's one-line answer to "show me the week",
 * built ONLY from the rain figures drawn underneath it. No temperature
 * judgement, no "nice", nothing the row does not also show: truth over charm,
 * and a headline that disagreed with its own row would be the 8:41 again.
 *
 * @returns {string|null} null when no day carries a rain figure — say nothing
 *          rather than call an unknown week dry.
 */
export function weekLine(days, now = new Date()) {
  const week = (Array.isArray(days) ? days : []).slice(0, MAX_DAYS)
    .map((d) => ({ date: d?.date, pct: Number(d?.rain_chance_pct) }));
  const known = week.filter((d) => Number.isFinite(d.pct) && d.date);
  if (known.length === 0) return null;

  const first = week.findIndex((d) => d.pct >= WET_PCT);
  if (first >= 0) {
    const word = dayWord(week[first].date, now);
    if (!word) return null;
    const run = week[first + 1]?.pct >= WET_PCT;
    return run ? `Wet from ${word}.` : `Rain likely ${word}.`;
  }
  const peak = known.reduce((a, b) => (b.pct > a.pct ? b : a));
  if (peak.pct >= RAIN_FLOOR_PCT) {
    const word = dayWord(peak.date, now);
    return word ? `A chance of rain ${word}.` : null;
  }
  // Dry is a claim about every day shown, so every day must have a figure.
  if (known.length < week.length) return null;
  if (week.length >= MAX_DAYS) return "Dry all week.";
  return week.length === 1 ? "Dry today." : `Dry for the next ${week.length} days.`;
}

/**
 * features.v3WeekIcons: which still drawing a day gets, or null for none.
 *
 * The rain figure outranks the code at both ends, so picture, figure and
 * headline agree: Open-Meteo codes a day by its worst hour, and on 2026-12-29
 * it sent "light drizzle" for a day with an 8% chance of rain. A missing or
 * unknown code draws nothing (the lottie map falls back to a full sun).
 */
export function weekIcon(day) {
  const code = day?.condition?.code;
  const pct = day?.rain_chance_pct;
  if (code == null) return null;
  if (code >= 95) return "storm";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  if (code >= 51) return pct != null && pct < RAIN_FLOOR_PCT ? "cloud" : "rain";
  if (pct >= WET_PCT) return "rain";
  return { 0: "sun", 1: "partly", 2: "partly", 3: "cloud", 45: "fog", 48: "fog" }[code] ?? null;
}

function round(n) {
  return Number.isFinite(Number(n)) ? String(Math.round(Number(n))) : null;
}

/**
 * The weekday label for a bare YYYY-MM-DD, relative to `now`.
 *
 * ⚠ PARSED AS LOCAL, NOT AS UTC. `new Date("2026-08-17")` is midnight UTC,
 * which in Brisbane (UTC+10) is 10am on the 17th — that happens to be safe, but
 * the same string west of Greenwich lands on the PREVIOUS day and every label
 * on the strip is then off by one. The parts are split and handed to the
 * three-argument constructor, which is local by definition. This is the same
 * host-local rule localAnswers' forecastDay() follows, and for the same reason:
 * the day's LABEL and the day's NUMBERS must not come off different clocks.
 */
export function dayLabel(dateStr, now = new Date()) {
  const [y, m, d] = String(dateStr ?? "").split("-").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return null;
  const date = new Date(y, m - 1, d);

  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const offset = Math.round((date - midnight) / 86_400_000);
  if (offset === 0) return "Today";
  if (offset === 1) return "Tomorrow";
  return date.toLocaleDateString("en-AU", { weekday: "short", timeZone: TZ });
}

/**
 * @param {object} [opts]
 * @param {boolean} [opts.animate]  false renders the icons as static frames —
 *        used by the specs, where a rAF-driven player is a source of flake and
 *        the thing under test is the strip, not lottie-web.
 * @returns {Promise<{node, teardown}|null>}
 */
export async function showForecast({ now = new Date(), animate = true } = {}) {
  const forecast = await getJson("/api/weather/forecast");
  const days = forecast?.days;
  if (!Array.isArray(days)) return null;          // never loaded — fall through

  const { node, teardown } = frame("forecast");
  node.dataset.cell = "weather";
  node.appendChild(title("The week ahead"));

  if (days.length === 0) {
    const p = document.createElement("p");
    p.className = "subject__prose said said--2";
    p.textContent = "I can't see the forecast right now.";
    node.appendChild(p);
    return { node, teardown };
  }

  /* features.v3WeekQuiet: the house answers in one said line, and the row
     underneath drops its animated icons (DESIGN.md: no idle loops).
     features.v3WeekIcons gives each day a still drawing instead. */
  const quiet = flag("v3WeekQuiet");
  const stills = quiet && flag("v3WeekIcons");
  let parent = node;
  if (quiet) {
    node.dataset.quiet = "1";
    parent = document.createElement("div");
    parent.className = "subject__weekbody";
    const text = weekLine(days, now);
    if (text) {
      const line = document.createElement("p");
      line.className = "subject__weekline said said--2";
      line.textContent = text;
      parent.appendChild(line);
    }
    node.appendChild(parent);
  }

  const strip = document.createElement("div");
  strip.className = "subject__week";

  /* Every animation this mounts, so teardown can destroy them. A lottie
     instance left alive keeps a rAF and its decoded SVG on a detached node, and
     depth 3 is the one per-event path in V3 — this is precisely the shape that
     produced 709 zombie wrappers. frame()'s teardown clears image srcs and knows
     nothing about lottie. */
  const anims = [];

  days.slice(0, MAX_DAYS).forEach((day, i) => {
    const cell = document.createElement("div");
    cell.className = "subject__day";

    const name = document.createElement("p");
    name.className = "subject__dayname measured measured--2";
    name.textContent = dayLabel(day?.date, now) ?? "";
    cell.appendChild(name);

    /* ⚠ condition.CODE, not condition.icon. `icon` is the normalizer's category
       string ("clear", "rain") and is not an icon name — the same trap flagged
       in main.js's cause mapping. getWeatherAnimationFilename wants the raw WMO
       number and falls back to clear-day for anything unmapped.

       isDay: true for every cell. These are DAILY highs and lows — a day has no
       time of day — and the old #weekly-list strip made the same call. */
    if (!quiet) {
      const icon = document.createElement("div");
      icon.className = "subject__dayicon";
      icon.id = `v3-week-icon-${i}`;
      cell.appendChild(icon);
    } else if (stills) {
      // The box is always there, so a day with no drawing keeps the row level.
      const icon = document.createElement("div");
      icon.className = "subject__daystill";
      const kind = weekIcon(day);
      if (kind) {
        icon.dataset.icon = kind;
        icon.innerHTML = WEEK_ICONS[kind];   // our own constant markup, never feed text
      }
      cell.appendChild(icon);
    }

    const temps = document.createElement("p");
    temps.className = "subject__daytemps";
    const high = round(day?.high_c);
    const low = round(day?.low_c);
    if (high != null) {
      const hi = document.createElement("span");
      hi.className = "subject__high measured measured--1";
      hi.textContent = `${high}°`;
      temps.appendChild(hi);
    }
    if (low != null) {
      const lo = document.createElement("span");
      lo.className = "subject__low measured measured--2";
      lo.textContent = `${low}°`;
      temps.appendChild(lo);
    }
    cell.appendChild(temps);

    const rain = document.createElement("p");
    rain.className = "subject__dayrain measured measured--2";
    const pct = Number(day?.rain_chance_pct);
    /* Empty rather than absent: an element that only exists on wet days makes
       the seven cells different heights, and the strip stops reading as a row. */
    rain.textContent = Number.isFinite(pct) && pct >= RAIN_FLOOR_PCT ? `${Math.round(pct)}% rain` : "";
    // The days the headline calls likely, in full ink, so line and row agree.
    if (quiet && pct >= WET_PCT) rain.dataset.wet = "1";
    cell.appendChild(rain);

    strip.appendChild(cell);
  });

  parent.appendChild(strip);

  /* Mounted by subjects/index.js AFTER this returns, and loadLottieAnimation is
     getElementById-based — so the players are started on the next frame, once
     the ids are actually in the document. A subject that never mounts leaves
     one cancelled rAF and no players, which is why the handle is captured.

     loadLottieAnimation no-ops without `window.lottie`, which v3/main.js sets at
     boot. That guard is why this import is safe on any surface and in node. */
  let startRaf = null;
  if (animate && !quiet) {
    startRaf = requestAnimationFrame(() => {
      startRaf = null;
      if (!node.isConnected) return;
      days.slice(0, MAX_DAYS).forEach((day, i) => {
        const file = getWeatherAnimationFilename(Number(day?.condition?.code), true);
        const anim = loadLottieAnimation(`v3-week-icon-${i}`, file);
        if (anim) anims.push(anim);
      });
    });
  }

  return {
    node,
    teardown: () => {
      if (startRaf != null) { cancelAnimationFrame(startRaf); startRaf = null; }
      for (const anim of anims) {
        try { anim.destroy?.(); } catch { /* a broken player must not wedge depth */ }
      }
      anims.length = 0;
      teardown();
    }
  };
}
