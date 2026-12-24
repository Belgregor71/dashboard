/* ═══ V3-SHARED-RUNTIME ═════════════════════════════════════════════════════
   Loaded by V3 (the wall). The incumbent that shared it was retired 2026-10-03.
   `src/js/` is not the old dashboard — it is V3's runtime library. A cleanup
   that retires "the legacy tree" takes this file out from under V3 with it.
   docs/design/V3-CUTOVER.md §1 · guarded by tests/v3-closure.spec.js
   ════════════════════════════════════════════════════════════════════════ */

// Pure adapters that turn focusEngine's DOM-derived inputs into scored
// candidates for the attention engine. Same discipline as insightRules.js:
// no imports, no DOM, no storage — the runtime (focusHero) reads state and
// passes it in, so the whole module unit-tests in plain node.
//
// Score bands (docs/vision/phase-2-attention-engine.md):
//   Interrupt 90–100 · High 70–89 · Medium 50–69 · Low 40–49
// These bands reproduce the old computeFocus ladder as plain numbers, so the
// unified queue ranks the same sources without the if/else special-casing.

/* "Heavy showers" (WMO 82) carries the same row as "Heavy rain" (65) in
   weatherService's CODE_LABELS (rain, heavy, no thunder), and Open-Meteo, which is
   the live source, emits it. Until 2026-09-13 it matched nothing here (audit F3).
   Last summer's hourly codes put it at 3 hours on 3 days in Dec–Mar. "Heavy
   drizzle" is also "heavy" in that table and deliberately stays out, at 24 hours
   on 14 days. Keep focusEngine.js's copy identical; insights.spec.js walks every
   label the server can emit against both. */
const SEVERE_WEATHER_PATTERN = /storm|severe|warning|heavy rain|heavy showers|flood/i;

/* ── BOM warning severity ────────────────────────────────────────────────────
   Until 2026-09-06 every BOM warning was score 95 + interrupt, flat: a MINOR
   MARINE WIND WARNING FOR QUEENSLAND and a SEVERE THUNDERSTORM WARNING were the
   same object, because the only field that survived the reader was `title`.

   Measured on the live wall that morning:

     hero  bom:Marine Wind Warning for Queensland   score 95  interrupt true
     mode  ambient   present false   depth 1 held, reason "attention:bom"
     next candidate  44

   An empty room lit for a boating advisory covering the whole state, winning by
   51 points, with BOM itself calling the thing `warning_group_type: "minor"`.

   ⚠⚠ THE SCORE IS THE SMALLER HALF OF THIS, and getting that wrong makes the
   whole change a no-op. `attentionRank.js` filters AMBIENT down to `interrupt`
   candidates ONLY, and `earnsGlance` in v3/core/attention.js is
   `hero.interrupt === true || hero.score >= bar`. Demote 95 → 45 and leave
   `interrupt: true` and NOTHING moves on the glass: it is still the only
   eligible candidate in an empty room, and it still earns the glance at any
   score you like. Both fields move together, or neither does.

   Marine warnings are demoted at EVERY severity, not just minor: this house is
   not a boat, so even a severe marine warning is somebody else's emergency. A
   severe LAND warning keeps the full 95 + interrupt — the wall must still be
   able to say a storm is coming, and that is the failure this repo has already
   had once in the other direction (`bomWarning` empty for weeks).

   An unknown or absent `warning_group_type` keeps the old 95 + interrupt.
   Absence is read as "severity unknown", never as "safe to ignore". */
const MARINE_WARNING = /(^|_)marine(_|$)/;

/* HOUSE-MIND S5a: each adapter copies ITS lane's evidence record off the state
   (houseSnapshot builds the map; services/evidence.js is the vocabulary). Never
   built here, because this module is import-free — and never guessed: a lane
   with no record is `evidence: null`, which the V3 gate reads as "missing".
   tests/candidate-evidence.spec.js goes red on a literal that forgets this. */
function laneEvidence(evidence, lane) {
  return evidence?.[lane] ?? null;
}

/** The un-gated behaviour, and the fallback whenever severity is unreadable. */
const WARNING_DEFAULT = { score: 95, interrupt: true };

const WARNING_TIERS = {
  severe: { score: 95, interrupt: true },
  moderate: { score: 75, interrupt: false },
  minor: { score: 45, interrupt: false }
};

/* The BOM add-on's v2 (2026-12-24) sends no `warning_group_type`, so the kind decides.
   Only kinds named here are quietened: storms, floods, fires, cyclones and any kind
   not listed keep the interrupt. */
const TYPE_TIER = {
  ocean_wind_warning: "minor",
  hazardous_surf_warning: "minor",
  sheep_graziers_warning: "minor",
  bushwalkers_weather_alert: "minor",
  frost_warning: "minor",
  road_weather_alert: "minor",
  heatwave_warning: "moderate",
  flood_watch: "moderate"
};

/**
 * Score + interrupt for one warning, from BOM's own `type` and severity.
 * Exported so a spec can assert the ladder without building a whole candidate.
 */
export function bomWarningTier(detail) {
  if (!detail) return WARNING_DEFAULT;
  if (MARINE_WARNING.test(detail.type || "")) return WARNING_TIERS.minor;
  // Not hidden: BOM can mark a bulletin cancelled while part of its area is still warned.
  if (detail.phase === "cancelled") return WARNING_TIERS.moderate;
  return WARNING_TIERS[detail.groupType || TYPE_TIER[detail.type]] ?? WARNING_DEFAULT;
}

/** The warning the wall names when there are several: the loudest, first on a tie. */
export function loudestWarning(details) {
  return (details ?? []).reduce((best, d) =>
    (!best || bomWarningTier(d).score > bomWarningTier(best).score ? d : best), null);
}

/**
 * Active BOM warning. Interrupt band for a severe land warning; demoted to the
 * Low band with `interrupt` OFF for anything minor or marine.
 *
 * ⚠ Gated on `bomSeverity` from the runtime, not read from CONFIG here — this
 * module stays import-free and unit-testable in plain node, same as `timely`.
 * Absent the flag, `bomWarningTier` is never consulted and the candidate is
 * byte-identical to before.
 */
export function bomCandidate({ bomWarning, bomWarningDetail, bomSeverity, evidence } = {}) {
  if (!bomWarning) return null;
  const tier = Boolean(bomSeverity) ? bomWarningTier(bomWarningDetail) : WARNING_DEFAULT;
  return {
    id: `bom:${bomWarning}`,
    evidence: laneEvidence(evidence, "bom"),
    source: "bom",
    icon: "⚠️",
    text: bomWarning,
    score: tier.score,
    interrupt: tier.interrupt,
    cooldownMs: 0
  };
}

/** Severe live weather condition (storm/flood/heavy rain) — interrupt band. */
export function weatherSevereCandidate({ weatherCondition, weatherTemp, evidence } = {}) {
  if (!weatherCondition || !SEVERE_WEATHER_PATTERN.test(weatherCondition)) return null;
  return {
    id: `weather:${weatherCondition}`,
    evidence: laneEvidence(evidence, "weather"),
    source: "weather",
    icon: "⚠️",
    text: weatherTemp ? `${weatherCondition} · ${weatherTemp}` : weatherCondition,
    score: 91,
    interrupt: true,
    cooldownMs: 0
  };
}

/* BOM's day-0 outlook — a storm / heavy-rain day or a loud fire danger rating
   (features.v3BomOutlook; the text is built in weather/bomOutlook.js).
   ⚠ MEDIUM BAND, ON PURPOSE: Low (40-49) never earns the glass at any
   presence (attention.js MEDIUM_MIN_SCORE), and 48 shipped that way once and
   was queued and never seen. Medium shows only with someone in the room, and
   just above the next-event line (50): a storm or fire day is "a real change
   in the day". Never interrupts. Gone at 6 pm: by then "today" is mostly over. */
export const OUTLOOK_UNTIL_HOUR = 18;
export const OUTLOOK_SCORE = 52;
export function outlookCandidate({ outlookText, now, evidence } = {}) {
  if (!outlookText || new Date(now).getHours() >= OUTLOOK_UNTIL_HOUR) return null;
  return {
    id: `outlook:${outlookText}`,
    evidence: laneEvidence(evidence, "outlook"),
    source: "outlook",
    icon: "🌦",
    text: outlookText,
    score: OUTLOOK_SCORE,
    cooldownMs: 0
  };
}

/** Next calendar event readout — medium band. */
export function nextEventCandidate({ nextEventActive, nextEventText, nextEventTitle, nextEventSub, evidence } = {}) {
  if (!nextEventActive || !nextEventText) return null;
  return {
    id: `next-event:${nextEventText}`,
    evidence: laneEvidence(evidence, "calendar"),
    source: "nextEvent",
    icon: "📅",
    text: nextEventText,
    // Tier-1a rich-card slots (features.stackCards render-gated; inert otherwise):
    // the event name and its relative line, already separate in the panel DOM.
    title: nextEventTitle || null,
    sub: nextEventSub || null,
    score: 50,
    cooldownMs: 0
  };
}

/* ── Timely windows ─────────────────────────────────────────────────────────
   Some facts are permanently true and matter for twenty minutes. The drive to
   work is the clearest case: identical at 07:00 on a Tuesday, when it is the
   most useful thing the wall can say, and at 23:00 on a Sunday, when it is
   noise. A fixed score cannot tell those apart, so the wall never showed it.

   `leaveBy` in insightRules.js already scores this way (84 + proximity), but it
   only fires for a CALENDAR EVENT with a drive — a routine departure that lives
   in nobody's calendar produces no candidate at all. These windows cover that.

   ⚠ Gated on `timely` from the runtime, not read from CONFIG here: this module
   has no imports and no globals by design, so the surface passes the flag in
   with everything else. Absent `timely`, every score below is unchanged.
   ⚠ `now` likewise comes IN — collectSources injects it once at the boundary. */
const IN_WINDOW_SCORE = 72; // clears the High floor (70) — earns the hero

/* 06:30–08:30, owner's call 2026-08-13. The upper bound was 08:00 and is now
   08:30 because that is when the second of the two legs is actually driven. */
const COMMUTE_WINDOW = { fromMin: 6 * 60 + 30, toMin: 8 * 60 + 30, weekdaysOnly: true };
const MENU_WINDOW = { fromMin: 17 * 60, toMin: 18 * 60 + 30, weekdaysOnly: false };

/* The camera's window is measured from the TRIGGER, not the clock — one minute
   is about as long as someone is still at the door or walking away.
   ⚠ This is a BATTERY budget, not a taste call. A hero camera card rebuilds its
   <img> on every 30 s stack tick, and the snapshot route refetches from HA per
   request (no-store), waking a battery camera each time. Three minutes cost ~6
   wakes per trigger; one costs ~2. Don't widen it without accounting for that —
   the battery cams take 15-20 s to wake, and live view is wired-only. */
const CAMERA_TRIGGER_HOT_MS = 1 * 60 * 1000;

/** `now` as epoch ms, accepting a Date, a number, or nothing. */
function nowMs(now) {
  if (now instanceof Date) return now.getTime();
  if (typeof now === "number" && Number.isFinite(now)) return now;
  return Number.NaN; // NaN comparisons are false → never "hot", never a window
}

/** Minutes since local midnight, or null when `now` is unusable. */
function minutesOfDay(now) {
  const d = now instanceof Date ? now : new Date(now ?? NaN);
  return Number.isNaN(d.getTime()) ? null : d.getHours() * 60 + d.getMinutes();
}

/** Is `now` inside the window? Half-open [from, to) so 08:00 is already out. */
function inWindow(now, { fromMin, toMin, weekdaysOnly }) {
  const mins = minutesOfDay(now);
  if (mins === null) return false;
  if (weekdaysOnly) {
    const day = (now instanceof Date ? now : new Date(now)).getDay();
    if (day === 0 || day === 6) return false;
  }
  return mins >= fromMin && mins < toMin;
}

/**
 * The morning drive — a weekday-morning candidate and nothing else.
 *
 * ⚠ SUPPRESSED OUTSIDE THE WINDOW, NOT MERELY DEMOTED. Seen on the glass at
 * 16:28 on 2026-08-13: the drive times were the DOMINANT cell of the spread in
 * the middle of the afternoon. Score 42 is Low, which correctly never earns
 * depth 1 — but depth 2 is opened by DWELL and composes off the ranked stack
 * without any score floor at all (core/attention.js: "Low-band readouts are
 * exactly what belongs there"). So a demotion is not a suppression on the one
 * surface that was showing it, and only returning null keeps the drive to work
 * out of the evening.
 *
 * ⚠ The whole gate is behind `timely`, which is the rollback path: with the
 * flag off this is the flat score-42 readout it always was.
 */
/* ═══ HOUSE-MIND S4 — the drive, at the moment someone usually leaves ═══════
   docs/design/HOUSE-MIND.md §5 S4, and the owner's rule for it (2026-09-24):
   LEARNED TIMING, LIVE WORDS.

   The learned departure (routineRuntime, null below its confidence bar) decides
   only WHEN this card may appear: a window from 45 min before to 5 min after.
   Every word on it is a live observation — each driver's drive time now, the
   traffic delay now, rain the radar can see now. Nothing here says "usually",
   names the learned clock time or says "leave by": a half-learned routine that
   phrases itself is the failure docs/vision/phase-8-learn.md:81 bans, and a
   card whose words are all checkable against the moment cannot commit it.
   tests/house-predict.spec.js asserts the words are IDENTICAL with the learned
   time moved anywhere inside the window.

   No live drive time, no card: timing alone never speaks.

   `interrupt` in the last 30 min, because that is exactly when the intent
   engine reads the house as "rushed" and the ranker admits interrupts only
   (attentionRank.js). Without it the card would vanish at the one moment it is
   for. `departure` is null with features.v3PredictDeparture off, so the flag
   off is no card and the plain commute line exactly as before.
─────────────────────────────────────────────────────────────────────────── */
export const DEPARTURE_WINDOW = Object.freeze({ beforeMin: 45, afterMin: 5, interruptMin: 30 });
const DEPARTURE_SCORE = 74;
const RAIN_MIN_PROBABILITY = 50;
const NOTABLE_DELAY_S = 120;

export function departureCandidate({ departure, commuteLegs, evidence } = {}) {
  if (!departure?.present) return null;
  const toGo = departure.minutesToGo;
  if (!Number.isFinite(toGo)) return null;
  if (toGo > DEPARTURE_WINDOW.beforeMin || toGo < -DEPARTURE_WINDOW.afterMin) return null;

  const legs = (Array.isArray(commuteLegs) ? commuteLegs : [])
    .filter((leg) => Number.isFinite(leg?.seconds) && leg?.label);
  if (!legs.length) return null;

  const text = legs.map((leg) => `${leg.label} ${Math.round(leg.seconds / 60)} min`).join(" · ");

  // The data line: what the drive is standing on right now, most urgent first.
  const facts = [];
  const rain = departure.rain;
  if (rain && Number.isFinite(rain.startsInMin) && (rain.probabilityPct ?? 0) >= RAIN_MIN_PROBABILITY) {
    facts.push(rain.startsInMin <= 0 ? "Raining now" : `Rain in ${Math.round(rain.startsInMin)} min`);
  }
  const delay = Math.max(0, ...legs.map((leg) => leg.delaySeconds ?? 0));
  if (delay >= NOTABLE_DELAY_S) facts.push(`Traffic +${Math.round(delay / 60)} min`);

  return {
    id: "departure",
    evidence: laneEvidence(evidence, "commute"),
    source: "departure",
    icon: "🚗",
    text,
    title: text,
    sub: facts.length ? facts.join(" · ") : "Drive to work",
    score: DEPARTURE_SCORE,
    interrupt: toGo <= DEPARTURE_WINDOW.interruptMin,
    cooldownMs: 0
  };
}

export function commuteCandidate({ commuteActive, commuteText, now, timely, departure, commuteLegs, evidence } = {}) {
  if (!commuteActive || !commuteText) return null;
  // The departure card is carrying these same drive times; two lines saying
  // one thing is the duplication the spread has been caught doing before.
  if (departureCandidate({ departure, commuteLegs })) return null;
  if (Boolean(timely) && !inWindow(now, COMMUTE_WINDOW)) return null;
  return {
    id: `commute:${commuteText}`,
    evidence: laneEvidence(evidence, "commute"),
    source: "commute",
    icon: "🚗",
    text: commuteText,
    /* The context line. Two bare durations joined by a dot answer "how long"
       without ever saying WHAT — which is how "11 min · 18 min" ended up on the
       wall as a hero nobody could read. The legs carry their names now (see
       houseSnapshot.fetchCommute) and this says what the numbers are. */
    title: commuteText,
    sub: "Drive to work",
    /* Flat, not climbing like leaveBy: you want the drive time EARLY enough to
       act on it, so a score that peaks at the end of the window would surface it
       exactly when it is too late to help. Constant through the window. */
    score: Boolean(timely) ? IN_WINDOW_SCORE : 42,
    cooldownMs: 0
  };
}

/**
 * What's playing on a media player — the lowest low-band candidate. Folds the
 * standalone "Now Playing" panel into the one attention queue so it rides the
 * hero/stack like everything else (docs/design/DESIGN_ROLLOUT.md follow-up)
 * instead of a separate glass panel. Only present when the runtime reads it
 * (gated on features.mediaCandidate), so flag-off carries no candidate.
 */
/* ── The clock and the object, carried on the candidate ────────────────────
   V3's spread renders `cell.candidate`, so this is the transport that lets a
   composed cell draw the same record or frame the depth-0 band draws, and read
   the same position — without the renderer having to reach back into the
   snapshot for a second opinion about what is playing.

   Matched by TITLE against houseSnapshot's per-room rows rather than by index:
   the rows are ordered by room and the candidates are ordered by score, so
   position in one list says nothing about position in the other.

   Null when there is no matching row, which is the honest answer on a surface
   where `mediaRooms` is empty — the cell then renders exactly as it did before,
   which is what makes the flag-off build the one that shipped. */
function mediaFor(rows, cell, title) {
  if (!Array.isArray(rows) || !title) return null;
  const row = rows.find((r) => r?.cell === cell && r?.title === title);
  if (!row) return null;
  return {
    kind: row.kind ?? "video",
    contentType: row.contentType ?? null,
    room: row.room ?? null,
    position: row.position ?? null,
    duration: row.duration ?? null,
    readingAt: row.readingAt ?? null
  };
}

export function nowPlayingCandidate({ nowPlayingActive, nowPlayingText, nowPlayingImage, nowPlayingTitle, nowPlayingSub, mediaRooms, evidence } = {}) {
  if (!nowPlayingActive || !nowPlayingText) return null;
  return {
    media: mediaFor(mediaRooms, "nowPlaying", nowPlayingTitle),
    id: `now-playing:${nowPlayingText}`,
    evidence: laneEvidence(evidence, "nowPlaying"),
    source: "nowPlaying",
    icon: "🎬",
    image: nowPlayingImage || null, // the album/movie art, rendered as the thumb when present
    text: nowPlayingText,
    // Tier-1a rich-card slots: the media title and its room/source line.
    title: nowPlayingTitle || null,
    sub: nowPlayingSub || null,
    score: 41,
    stackOnly: true, // ambient "what's on" — rides the lean-in stack, never the centred hero
    cooldownMs: 0
  };
}

/**
 * A Plex stream — the same low band as now-playing, from the separate Plex panel
 * (not HA). Carries the poster thumb so the attention thumb shows the artwork.
 * Present only when the runtime reads it (gated on features.mediaCandidate).
 */
export function plexCandidate({ plexActive, plexText, plexSub, plexImage, mediaRooms, evidence } = {}) {
  if (!plexActive || !plexText) return null;
  return {
    media: mediaFor(mediaRooms, "plex", plexText),
    id: `plex:${plexText}`,
    evidence: laneEvidence(evidence, "plex"),
    source: "plex",
    icon: "🎬",
    image: plexImage || null,
    text: plexText,
    /* Tier-1a rich-card slots: the stream title over WHERE it is playing.
       "Plex" is the fallback, not the answer — the room name comes from the
       session's `<Player>` (houseSnapshot.plexFrom). A bare show title with no
       room is what put "Colin from Accounts" on the wall as three unattached
       words on 2026-08-13. */
    title: plexText,
    sub: plexSub || "Plex",
    score: 41,
    stackOnly: true, // stack card only, never the centred hero (like now-playing)
    cooldownMs: 0
  };
}

/**
 * Tonight's dinner — the quietest low-band candidate, folding the standalone
 * "Tonight's Menu" tile into the attention queue (docs/design/DESIGN_ROLLOUT.md
 * follow-up). Only present when the runtime reads it (gated on
 * features.foldHomeTiles), so flag-off carries no candidate.
 */
export function tonightsMenuCandidate({ menuActive, menuName, now, timely, evidence } = {}) {
  if (!menuActive || !menuName) return null;
  // Dinner is over: from 18:30 the card is gone, not a stack card all night (owner, 2026-11-16).
  if (timely && minutesOfDay(now) >= MENU_WINDOW.toMin) return null;
  const timelyNow = Boolean(timely) && inWindow(now, MENU_WINDOW);
  return {
    id: `tonights-menu:${menuName}`,
    evidence: laneEvidence(evidence, "calendar"),
    source: "tonightsMenu",
    icon: "🍽",
    text: `${menuName} for dinner`,
    // Tier-1a rich-card slots: the dish over its standing eyebrow.
    title: menuName,
    sub: "Tonight's menu",
    score: timelyNow ? IN_WINDOW_SCORE : 40,
    /* ⚠ THE SCORE ALONE WOULD CHANGE NOTHING. attentionRank picks the hero with
       `eligible.find((c) => !c.stackOnly)`, so a stackOnly candidate can never
       be the centred hero at ANY score. The window has to lift both, or the
       menu stays a stack card nobody sees on a surface that renders the hero. */
    stackOnly: !timelyNow,
    cooldownMs: 0
  };
}

/**
 * The most recent camera trigger — folds the always-visible #camera-last-trigger-pill
 * off the home surface into the one attention queue (docs/design/DESIGN_ROLLOUT.md
 * follow-up). Low band, above the media/menu folds (a person at the door edges out
 * "what's for dinner"), but stack-only so it never barges the centred hero. Decays
 * on its own via expiresAt: rankQueue drops it once the trigger is no longer recent,
 * so it "appears when relevant, then fades" rather than lingering like the old pill.
 * Present only when the runtime reads it (gated on features.cameraCandidate).
 */
export const CAMERA_TRIGGER_FRESH_MS = 15 * 60 * 1000;

// The event image does NOT exist at trigger time. Battery cameras upload via the
// Eufy cloud, measured at 1min+ behind the event (the same lag that made the popup
// show stale frames — see cameraPopupOverlay PENDING_TRIGGER_WINDOW_MS = 150s). So
// pinning the URL to the trigger stamp would risk showing the PREVIOUS event's
// frame: re-bust on a coarse bucket while the image is still settling, so the
// thumbnail converges onto the real frame, then pin once it has settled.
//
// The snapshot route is the real freshness guarantee (it refetches from HA per
// request and sends no-store), and renderStack rebuilds the <img> every 30s tick,
// so pinning stops URL churn — not re-fetching. The ?ts= bust matches the pattern
// cameraTiles/cameraPopupOverlay already use, for caches that ignore no-store.
export const CAMERA_IMAGE_SETTLE_MS = 150 * 1000;
export const CAMERA_IMAGE_BUCKET_MS = 15 * 1000;

export function cameraSnapshotUrl({ cameraId, at, now = Date.now() } = {}) {
  if (!cameraId || !at) return null;
  const age = now - at;
  const settling = age >= 0 && age <= CAMERA_IMAGE_SETTLE_MS;
  const ts = settling ? Math.floor(now / CAMERA_IMAGE_BUCKET_MS) * CAMERA_IMAGE_BUCKET_MS : at;
  return `/api/camera/${encodeURIComponent(cameraId)}/snapshot?ts=${ts}`;
}

/* ⚠⚠ THE TWO SURFACES SUPPLY DIFFERENT TYPES HERE, AND V3'S WAS SILENTLY DEAD.
   Found by the feature census 2026-09-06, its first real catch: `attn:cameraTrigger`
   offered ZERO across 8 days while 108 doorbell alerts routed on the same wall.

   The incumbent (focusHero → cameraTiles) passes an epoch NUMBER — `Date.now()`
   at cameraTiles.js:1113 — and has always worked. V3 (houseSnapshot.js:627)
   passes `top.at.toISOString()`, a STRING, and `"…Z" + 900000` CONCATENATES:
   expiresAt became "2026-09-06T04:12:33.000ZZ900000", `Number()` of it is NaN,
   and rankQueue's `expiresAt > t` is false for NaN — so attentionRank.js:36
   dropped the candidate on EVERY tick from the V3 cutover onward. `ageMs` was
   NaN for the same reason, so `hot` could never be true either.

   🔑 Why the suite stayed green: insights.spec.js passes a NUMBER, and
   house-snapshot.spec.js asserted `collectSources(snap)` CONTAINS the candidate
   without ever putting it through rankQueue. The candidate was produced; it just
   never survived. A test proving a path CAN run proved nothing about the wall.

   Normalised once, here, because SOURCES is shared by both surfaces — fixing
   houseSnapshot alone would leave the next caller to rediscover this. */
function epochMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return Number.isFinite(value) ? value : Number.NaN;
  if (typeof value === "string") return Date.parse(value);
  return Number.NaN;
}

export function cameraTriggerCandidate({ cameraTriggerName, cameraTriggerAt, cameraTriggerLabel, cameraTriggerImage, now, timely, evidence } = {}) {
  if (!cameraTriggerName || !cameraTriggerAt) return null;
  const atMs = epochMs(cameraTriggerAt);
  /* An unparseable stamp is "no usable trigger", not a candidate with a NaN
     lifetime — that is the shape this whole block exists to stop shipping. */
  if (!Number.isFinite(atMs)) return null;
  /* Unlike the commute and the menu, this window is relative to the EVENT, not
     to the clock: someone reached the door, and it matters for the couple of
     minutes you might still catch them. After that it decays back to a stack
     card for the rest of its 15-minute life rather than vanishing, because a
     recent trigger is still worth having in the stack when you walk past. */
  const ageMs = nowMs(now) - atMs;
  const hot = Boolean(timely) && ageMs >= 0 && ageMs <= CAMERA_TRIGGER_HOT_MS;
  return {
    /* Keyed on the canonical epoch so the id is one shape across both surfaces.
       Unchanged for the incumbent, which already passed a number. */
    id: `camera-trigger:${atMs}`,
    evidence: laneEvidence(evidence, "cameraTrigger"),
    source: "cameraTrigger",
    icon: "📹",
    text: cameraTriggerLabel ? `${cameraTriggerName} · ${cameraTriggerLabel}` : cameraTriggerName,
    // Tier-1a rich-card slots: the camera name over its trigger time. The snapshot
    // rides the existing c.image thumbnail slot (media/plex artwork uses it too);
    // null falls back to the 📹 glyph, so a camera with no id still renders.
    image: cameraTriggerImage || null,
    title: cameraTriggerName,
    sub: cameraTriggerLabel || null,
    score: hot ? IN_WINDOW_SCORE : 45,
    stackOnly: !hot, // outside the hot window: the lean-in stack, never the hero
    expiresAt: atMs + CAMERA_TRIGGER_FRESH_MS,
    cooldownMs: 0
  };
}

/**
 * The robot vacuum's "needs a human" states — the only thing it knows that nobody
 * is told. Two kinds, deliberately ranked differently:
 *
 *   problems     — the vacuum itself in `error`: it has stopped and wants a hand.
 *   consumables  — its `*_lifespan` sensors (percent left) at zero. Real, but
 *                  never urgent, so they sit at the very bottom of the band.
 *
 * The robot's sensors are found from the vacuum entity's own id, never a brand
 * name: the ids carry the room and the device name (`piano_room_deebot_…`), and
 * a brand match went silent the day the Roborock was replaced.
 */
const ROBOT_STOPPED = "stopped and needs a hand";

/**
 * Pure entity reader — takes the HA state map, returns what needs a human.
 * No DOM, no imports: unit-testable in plain node like the rest of this module.
 */
export function robotAttentionFrom(entities = {}) {
  const all = Object.entries(entities || {});
  const vacuum = all.find(([entityId]) => entityId.startsWith("vacuum."));
  if (!vacuum) return { problems: [], consumables: [] };

  const [vacuumId, robot] = vacuum;
  const prefix = `sensor.${vacuumId.slice("vacuum.".length)}_`;
  const suffix = "_lifespan";
  const consumables = [];

  for (const [entityId, entity] of all) {
    if (!entityId.startsWith(prefix) || !entityId.endsWith(suffix)) continue;
    // parseFloat, not Number: `unknown` and "" must be NaN, and a missing
    // reading is not a spent one.
    if (Number.parseFloat(entity?.state) <= 0) {
      consumables.push(entityId.slice(prefix.length, -suffix.length).replaceAll("_", " "));
    }
  }

  return { problems: robot?.state === "error" ? [ROBOT_STOPPED] : [], consumables: consumables.sort() };
}

/** Join a list the way a person would say it. */
function readableList(items) {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * A chore, so it stays in the low band and never takes the centred hero. Carries
 * NO `expiresAt` — unlike a camera trigger this is a *state*, not an event: it
 * should sit there until somebody actually empties the tank.
 */
export function robotCandidate({ robotProblems, robotConsumables, evidence } = {}) {
  const problems = Array.isArray(robotProblems) ? robotProblems : [];
  const consumables = Array.isArray(robotConsumables) ? robotConsumables : [];

  if (problems.length) {
    return {
      id: `robot-problem:${problems.join("|")}`,
      evidence: laneEvidence(evidence, "robot"),
      source: "robot",
      icon: "🤖",
      text: `The vacuum — ${readableList(problems)}.`,
      title: "The vacuum",
      sub: readableList(problems),
      score: 44,
      stackOnly: true,
      cooldownMs: 6 * 60 * 60 * 1000
    };
  }

  if (consumables.length) {
    return {
      id: `robot-consumable:${consumables.join("|")}`,
      evidence: laneEvidence(evidence, "robot"),
      source: "robot",
      icon: "🤖",
      text: `The vacuum's ${readableList(consumables)} due for a change.`,
      title: "The vacuum",
      sub: `${readableList(consumables)} due`,
      score: 40,
      stackOnly: true,
      // Spent, but not urgent — mention it once a day.
      cooldownMs: 24 * 60 * 60 * 1000
    };
  }

  return null;
}

export const SOURCES = [
  bomCandidate,
  weatherSevereCandidate,
  outlookCandidate,
  nextEventCandidate,
  commuteCandidate,
  departureCandidate,
  cameraTriggerCandidate,
  robotCandidate,
  nowPlayingCandidate,
  plexCandidate,
  tonightsMenuCandidate
];

/* The `source` LITERAL each adapter above emits, in the same order.
   docs/AUGUST-IMPROVEMENTS.md §1 — the feature census needs to name an adapter
   that returned nothing, and an adapter that returned nothing has no candidate
   to read a name off.

   ⚠⚠ THIS EXISTS BECAUSE `SOURCES[i].name` IS A LIE ON THE WALL. The array
   above holds named function references, so `fn.name` looks like free identity
   derived from the code itself. Measured against the shipped bundle:

       $ grep -c "bomCandidate" dist/assets/v3-*.js
       0

   Minification renames every one of them, so a census keyed on `fn.name` would
   be right in dev, right in every spec, and garbage on the glass — the exact
   failure this instrument exists to catch, reproduced inside the instrument.
   String literals survive; function names do not.

   ⚠ Hand-written, and therefore the one part of the roster that can rot.
   `tests/feature-census.spec.js` reads this file and asserts these are exactly
   the `source:` literals it contains, in count and in value — so adding an
   adapter without naming it here is a red test, not a quietly short report. */
export const SOURCE_NAMES = [
  "bom",
  "weather",
  "outlook",
  "nextEvent",
  "commute",
  "departure",
  "cameraTrigger",
  "robot",
  "nowPlaying",
  "plex",
  "tonightsMenu"
];

/** Run every source adapter over the runtime-read state; drop nulls. */
export function collectSources(state = {}) {
  /* `now` is injected ONCE here rather than read inside each adapter: the
     adapters stay pure and unit-testable in plain node (a spec passes any clock
     it likes), and a single tick cannot have two adapters disagreeing about
     what time it is. A caller that supplies its own `now` — every spec, and the
     V3 tick, which already has one — keeps it. */
  const withNow = state.now == null ? { ...state, now: Date.now() } : state;
  return SOURCES.map((fn) => {
    try {
      return fn(withNow);
    } catch {
      return null; // one bad adapter must never take down the hero
    }
  }).filter(Boolean);
}
