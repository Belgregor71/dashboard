/* ═══════════════════════════════════════════════════════════════════════════
   V3 BOOT.

   Phase 1 scope: the substrate, the tokens, the type, and depths 0 and 1.
   The composer (depth 2), the subjects (depth 3) and the voice lanes land in
   later phases — the mounts for them exist in index.html and are empty.
   ═══════════════════════════════════════════════════════════════════════════ */

import lottie from "lottie-web/build/player/lottie_light.js";
import { getPosition, getMoonPosition, getMoonIllumination } from "../js/vendor/suncalc.js";
import { stage, guard, bootReport } from "./core/boot.js";
import { initSubstrate, toCauses } from "./substrate/index.js";
import { gradeOf, coldGlassOf } from "./core/journey-grade.js";
import { initDepth, setDepth, getDepth, onDepth, DEPTH } from "./core/depth.js";
import { initCensus } from "./core/census.js";
import { initFeatureCensus } from "./core/feature-census.js";
import { markProbe, probeWindow } from "./core/probe.js";
import { initPresentationLog, presentationLogState } from "./core/presentation-log.js";
import { peopleCountersState } from "./core/people-counters.js";
import { SOURCE_NAMES } from "../js/services/candidateSources.js";
import { INTENT_IDS, ACTING_INTENT_IDS } from "../js/services/localIntents.js";
import { LOCATIONS } from "../js/services/alertRouter.js";
import { initPresenceLight } from "./core/presence-light.js";
import { initVoice } from "./core/voice.js";
import { initCast } from "./core/cast.js";
import { initGround } from "./core/ground.js";
import { initScrim, applyScrim, resampleScrim } from "./core/scrim.js";
import {
  initArchive,
  archivePhoto,
  archiveFocusId,
  archiveDay,
  archiveSky,
  stopArchiveMotion
} from "./core/archive.js";
import { clearSubject, activeSubject, showSubject, subjectRoster } from "./subjects/index.js";
import { warmCameraPlan } from "./subjects/camera-plan.js";
import { initDiorama, dioramaState, dioramaShow } from "./core/diorama.js";
import { initRobotWatch, robotWatchState } from "./core/robot-watch.js";
import { clearVocabularyCard, vocabularyCardMounted } from "./core/vocabulary-card.js";
import { clearSpread, spreadMounted } from "./core/spread.js";
import { railPhrase } from "../js/services/vocabulary.js";
import { voiceSnapshot, refreshVoiceCache } from "../js/services/voiceSnapshot.js";
import { connectHA, isHAConnected } from "../js/services/homeAssistant/client.js";
import { registerEntityFeed } from "../js/services/homeAssistant/entityFeed.js";
import { getAllEntities, updateEntity } from "../js/services/homeAssistant/state.js";
import { emit as emitBus, on as onBus } from "../js/core/eventBus.js";
import { refreshHouseCache, houseCacheAge, houseSnapshot } from "../js/services/houseSnapshot.js";
import { connectHouseStream, storeFresh, houseStreamState } from "../js/services/houseStream.js";
import { arbiterState } from "../js/core/arbiter.js";
import { initAttention, lastSelection, tickAttention, announcements } from "./core/attention.js";
import { initAlerts, lastAlert } from "./core/alerts.js";
import { initParcels } from "./core/parcels.js";
import { initParcelVoice } from "./core/parcel-voice.js";
import { initArrival, lastArrival } from "./core/arrival.js";
import { initBriefingWindow, lastBriefing } from "./core/briefing-window.js";
import { initHealth, lastHealth } from "./core/health.js";
import { initTimers } from "./core/timers.js";
import { initResolutions, lastResolution } from "./core/resolutions.js";
import { initDisplay, onPanelDark, displayState } from "./core/display.js";
import { initNowPlaying, nowPlayingState } from "./core/now-playing.js";
import { initMediaRooms, mediaRoomsState } from "./core/media-rooms.js";
import { initDinner, lastDinner } from "./core/dinner.js";
import { initMemoryRuntime } from "../js/core/memoryRuntime.js";
import { initRoutineRuntime } from "../js/core/routineRuntime.js";
import { initPersonalityRuntime } from "../js/core/personalityRuntime.js";
import { initIntent } from "../js/core/intentEngine.js";
import { holdHouseObservations, briefingStoreState, gatherBriefingContext } from "../js/modules/briefingData.js";
import { initContextFeed, pushContext, feedWeather } from "./core/context-feed.js";
import { initCommands } from "./core/commands.js";
import { clockDim } from "./core/sun-clock.js";
import { initAtmosphereFx, atmosphereSun, onStrike } from "./core/atmosphere-fx.js";
import { dogOccasion } from "./core/dog-occasion.js";
import { dogFx } from "./core/dog-fx.js";
import { yieldTo } from "./core/overlay-priority.js";
import { initDogSchedule } from "./core/dog-schedule.js";
import { isPresent } from "./core/presence.js";
import { holidayToday } from "../js/services/publicHolidays.js";

/* ⚠ `/js/config.js` is a separate <script> in index.html, so window.CONFIG is
   populated before this module runs — but read it LATE anyway (per call, not at
   module load). The incumbent's isEnabled() default is `false`, and matching it
   matters: an unreadable config must mean "off", never "on by accident". */
const flag = (name) => Boolean(globalThis.window?.CONFIG?.features?.[name]);

/* Sun position only. City-level Brisbane, deliberately coarse: this repo is
   PUBLIC and its bundle is tracked, so no house-precise coordinate may appear
   in it. Solar altitude and azimuth differ by well under a thousandth of a
   degree across the whole metro area, so precision costs nothing here and
   would cost privacy. Weather comes from the server, which has the real ones. */
const CITY = { lat: -27.47, lon: 153.02 };

const el = {
  substrate: document.getElementById("substrate"),
  hour: document.getElementById("hour"),
  ground: document.getElementById("ground"),
  rail: document.getElementById("rail")
};

let railTick = 0;

let substrate = null;
let weather = null;
let wasNight = null;

/* Why the substrate is paused. Two independent reasons share the ONE setPaused
   the substrate has, so neither may write it directly: the panel coming back on
   at 05:00 must not restart a field the archive is still covering, and leaving
   depth 0 must not wake a field on a panel that is dark. */
const substratePause = { dark: false, covered: false };
function applySubstratePause() {
  substrate?.setPaused(substratePause.dark || substratePause.covered);
}

/* ── The covered field (features.v3SubstrateCoveredPause) ──────────────────
   At depth 0 with the archive on, `.archive` is inset:0 over an opaque
   `--surface` (css/archive.css), so the substrate beneath it cannot be seen. It
   drew at 15 fps there anyway: ~1.4 gpu-process and ~7.5 renderer points on the
   live wall, for pixels nobody sees (HOST-BASELINES.md, 2026-09-12, A/B/A).

   Covered = the archive's root marker AND depth 0. Asked of the root rather
   than tracked, because that marker is the attribute every archive rule hangs
   off — if the rules can see it, the archive is on the glass. Anything else
   uncovers it at once, and setPaused(false) draws a frame on the way out, so
   leaving depth 0 never shows a stale field. Flag off: `covered` never leaves
   false, and the pause is exactly the panel's, as it was. */
/* ── The field as the matting (features.v3FieldMat) ───────────────────────
   The archive stops counting as a cover, because with this on its mat is
   transparent and the field IS what the room sees around the card. The flag's
   own comment in config.js predicted this direction and said what it must do:
   "must narrow covered, or this hides it".

   Narrowed, not removed. The DARK-PANEL reason is untouched — a transparent mat
   in front of a powered-down panel is still nothing anyone can see, and the
   05:00 wake must not start a field for it. Flag off, `covered` is computed
   exactly as it was and the behaviour is identical. */
const archiveCovers = () =>
  document.documentElement.dataset.archive === "1" &&
  // The Memory Journey is opaque whatever the mat says, so the field pauses —
  // unless it has no photograph yet (v3FieldSky): then it is transparent.
  (!flag("v3FieldMat") || (document.documentElement.dataset.journey === "1" && !fieldSky()));

/* How hard the field darkens itself under the words. The geometry is in gl.js.

   SET BY MEASUREMENT, NOT BY EYE, and the ladder is worth keeping because the
   first two rungs would both have shipped a defect:

     none  the 168px hour at 1.61:1 over a lit midday field (AA-large floor 3.0)
     0.55  the archive plate's date at 2.34:1 — better, still failing
     0.70  worst 4.05 day / 4.14 night, and the worst NODE is `3-camera #heard`
           — the same node, at the same number, as the flat-mat control. The
           field has stopped being the limiting factor anywhere on the wall.

   0.70 is chosen because it is where the mat's numbers CONVERGE ON THE
   CONTROL'S, not because it clears the bar: a guard tuned to just clear AA
   would leave the field as the worst thing on the wall and put the margin at
   the mercy of the next photograph. Going lower makes the field the limit
   again; going higher only darkens the room for nothing. */
const INK_GUARD = 0.70;

/* How much brighter the field draws while it IS a spread's backdrop
   (features.v3SubjectField hides the photograph at depths 2 and 3). Its
   envelope was set as a dim mat around a photo card, and a daytime overcast
   spread read on the wall as black: 47/255 mid-panel at 09:00 on 2026-11-14.
   A gain, so night stays night. Applied before the ink guard (gl.js), and the
   contrast sweep's `2-spread` surface measures it. Flag off: always 1. */
const SPREAD_EXPOSURE = 2.2;
/* features.v3FieldSky: depth 0 with no photograph yet (Immich unreachable at
   boot) showed the journey's opaque --surface over a PAUSED field — a flat
   near-black wall that read as "off". With the flag the journey goes
   transparent, the field is uncovered and drawn at the spread's exposure. A
   photo never leaves once one has landed (a failed rotation keeps the old one),
   so a latch. */
let hasPhoto = false;
const fieldSky = () => flag("v3FieldSky") && !hasPhoto;
const fieldExposure = () =>
  (flag("v3SubjectField") && getDepth() >= DEPTH.SPREAD) ||
  (fieldSky() && getDepth() === DEPTH.FIELD) ? SPREAD_EXPOSURE : 1;
let sentExposure = 1; // the gl backend's own default
function syncExposure() {
  const exposure = fieldExposure();
  if (substrate && exposure !== sentExposure) { sentExposure = exposure; substrate.update({ exposure }); }
}

function syncSubstrateCover() {
  const covered = flag("v3SubstrateCoveredPause")
    && archiveCovers()
    && getDepth() === DEPTH.FIELD;
  if (covered === substratePause.covered) return;
  substratePause.covered = covered;
  applySubstratePause();
}

/* The root marker the mat's CSS hangs off. Stamped beside the cover sync so the
   attribute and the pause can never disagree about whether the mat is live —
   they are two halves of one state, and a flip must move both or the wall shows
   a transparent mat over a paused field (a flat black rectangle). */
function syncFieldMat() {
  const on = flag("v3FieldMat");
  if (on) document.documentElement.dataset.fieldMat = "1";
  else delete document.documentElement.dataset.fieldMat;
  /* And whether the FIELD now draws the night sky (v3FieldWeather, on the
     lifted program). css/atmosphere.css stands the mat's painted starfield and
     its twinkle down on this — together with data-field-mat, because only a
     transparent mat lets the field's own stars be seen. Two star patterns on
     one wall is the failure this prevents; no stars at all is the one the
     data-field-mat half prevents. */
  if (fieldWeather()) document.documentElement.dataset.fieldWeather = "1";
  else delete document.documentElement.dataset.fieldWeather;
  // css/journey.css makes the journey transparent on this (v3FieldSky).
  if (fieldSky()) document.documentElement.dataset.fieldSky = "1";
  else delete document.documentElement.dataset.fieldSky;
  /* The three look flags from the 2026-11-12 visual audit (phase 4). Each is
     pure CSS hanging off its own root marker; off, the marker never exists. */
  // Spelled out, not looped: tests/flag-surface.spec.js finds a flag's reader by its literal.
  mark("subjectField", flag("v3SubjectField"));   // depths 2-3 sit on the field, not the dimmed photograph
  mark("hourHeavy", flag("v3HourWeight"));        // the hour at weight 300 over the journey's photograph
  mark("forecastTint", flag("v3ForecastTint"));   // the week's icons pulled toward the palette
  mark("cornerClock", flag("v3CornerClock"));     // the time bottom-right at depths 2-3 (css/compose.css)
}
function mark(attr, on) {
  if (on) document.documentElement.dataset[attr] = "1";
  else delete document.documentElement.dataset[attr];
}
const fieldWeather = () => flag("v3FieldRender") && flag("v3FieldWeather");

/* ── The hour ───────────────────────────────────────────────────────────────
   Depth 0's only text. Ticks on the minute rather than the second: a seconds
   display on an always-on wall is a 1Hz repaint forever, and nobody in a
   kitchen has ever needed it.
─────────────────────────────────────────────────────────────────────────── */
function paintHour() {
  const d = new Date();
  const h = d.getHours() % 12 || 12;
  el.hour.textContent = `${h}:${String(d.getMinutes()).padStart(2, "0")}`;
  /* features.v3CornerClock: the same reading at depths 2-3, where `.cell--wide`
     owns the hour's corner. A second node rather than moving this one, because
     moving it would carry the time across the glass mid-exchange. Created only
     with the flag on, so the flag-off DOM is the one that shipped before. */
  if (flag("v3CornerClock")) {
    if (!el.cornerClock) {
      el.cornerClock = document.createElement("div");
      el.cornerClock.className = "corner-clock";
      el.cornerClock.setAttribute("aria-hidden", "true");   // #hour already says it
      el.hour.after(el.cornerClock);
    }
    el.cornerClock.textContent = el.hour.textContent;
  }
  /* The one-plane archive puts the DAY on the glass beside the hour, and it
     rides this tick rather than owning one: two timers for the same clock is
     two things that can disagree, and the date is wrong for at most twenty
     seconds either way. A no-op with `v3ArchivePlane` off — there is no node —
     so this costs one call every twenty seconds and changes nothing. */
  archiveDay(d);
}

/* ── Night ──────────────────────────────────────────────────────────────────
   Driven by sun altitude, never by clock time. A cloudy 5pm in June and a
   clear 5pm in December are different rooms, and the screen should agree with
   whichever one you are standing in.
─────────────────────────────────────────────────────────────────────────── */
function sun() {
  const p = getPosition(new Date(), CITY.lat, CITY.lon);
  return { altitudeDeg: (p.altitude * 180) / Math.PI, azimuthRad: p.azimuth };
}

/* The moon, for the field (v3FieldCauses). Same city-level coordinates as the
   sun — the moon's place differs by far less than its own width across the
   metro area, and this repo is public. Null if suncalc throws, never a guess. */
function moonNow() {
  try {
    const d = new Date();
    const p = getMoonPosition(d, CITY.lat, CITY.lon);
    const i = getMoonIllumination(d);
    return { altitudeDeg: (p.altitude * 180) / Math.PI, azimuthRad: p.azimuth, fraction: i.fraction };
  } catch {
    return null;
  }
}

function syncSun() {
  const s = sun();
  const root = document.documentElement;

  // Night begins as the sun goes down. It is a SWITCH, not a ramp: one
  // threshold on altitude, stamped as an attribute, and every token under
  // `:root[data-night="1"]` (tokens.css) changes in a single frame. Nothing
  // transitions them and nothing should — a transition on an inherited :root
  // custom property is a whole-document restyle per frame, measured at gpu
  // 51 / renderer 68 on the G11 (docs/audit/HOST-BASELINES.md, the
  // `v3AtmoAccent` row). What keeps it from snapping in the corner of your
  // eye is when it fires, not how: dusk, with the room already changing.
  const night = s.altitudeDeg < -2;
  if (night) root.dataset.night = "1";
  else delete root.dataset.night;

  // Night changes the ink, and the scrim was solved against the day ink — so
  // the answer it reached is no longer the answer. Re-measure the photograph
  // already on the glass rather than carrying a stale opacity across dusk.
  // Twice a day, on a state change the room can see: a cause, not a timer.
  if (wasNight !== null && night !== wasNight) resampleScrim();
  wasNight = night;

  // Sun-agreed light: shadows on the surface point where the real sun is.
  root.style.setProperty("--sun-az", `${s.azimuthRad}rad`);
  root.style.setProperty("--sun-alt", s.altitudeDeg.toFixed(2));
  root.style.setProperty("--sun-warmth", Math.max(0, Math.min(1, (s.altitudeDeg + 6) / 18)).toFixed(3));
  // The Living Window reads the same sun. A no-op until a direction is on.
  atmosphereSun(s.altitudeDeg);

  /* The sun-dimmed hour (features.v3SunClock) — the incumbent's ambientClock,
     which V3 never had. Flag off writes nothing and removes nothing that was
     not there: the attribute and the property simply never exist. */
  if (flag("v3SunClock")) {
    root.dataset.sunClock = "1";
    root.style.setProperty("--clock-dim", clockDim(s.altitudeDeg).toFixed(3));
  } else if (root.dataset.sunClock) {
    delete root.dataset.sunClock;
    root.style.removeProperty("--clock-dim");
  }

  /* AFTER the stamp, never before: the context feed reads `data-night` off this
     root rather than doing its own suncalc, so pushing first would publish
     yesterday's answer for a minute. This is also what bounds `lastMotionAt`'s
     staleness — presence pushes on a mode CHANGE, and the minute tick covers
     the motion that happens between two of them. */
  pushContext();

  return s;
}

/* The grade (features.v3GoldenHour): which light the journey photograph wears. Stamped
   on the root; journey.js reads it as each photograph arrives, so a change lands under
   the next dissolve. Cloud through toCauses, the same reading the field uses. Flag off
   removes the stamp and nothing else exists to remove. */
function syncGrade(s) {
  const root = document.documentElement;
  if (!flag("v3GoldenHour")) {
    if (root.dataset.grade !== undefined) delete root.dataset.grade;
    return;
  }
  const category = weather?.now?.condition?.icon ?? null;
  const c = toCauses({
    sunAltitudeDeg: s.altitudeDeg,
    cloudPct: weather?.now?.cloud_pct ?? null,
    category,
    intensity: weather?.now?.condition?.intensity ?? null
  });
  const look = gradeOf({ sunAltDeg: s.altitudeDeg, cloud: c.cloud, raining: c.rain > 0 || category === "rain" || category === "storm" });
  if (look) root.dataset.grade = look;
  else delete root.dataset.grade;
}

/* Cold glass (features.v3ColdGlass): mist or frost on a cold or humid morning. Stamped on
   the root for journey.js, only on a change (it re-solves the shades on every write).
   `__coldGlass(look, k)` forces a look for the owner's eye and the contrast sweep; the
   flag still gates it, and `__coldGlass()` hands it back to the weather. */
let glassForce = null;
function syncColdGlass(s) {
  const root = document.documentElement;
  // Never after dark, forced or not: the night ink is dimmed and white glass under it fails.
  const g = !flag("v3ColdGlass") || root.dataset.night === "1" ? null : glassForce ?? coldGlassOf({
    tempC: weather?.now?.temp_c ?? null,
    humidityPct: weather?.now?.humidity_pct ?? null,
    sunAltDeg: s.altitudeDeg,
    morning: s.azimuthRad < 0 // suncalc: negative azimuth is east of south
  });
  const k = g ? g.k.toFixed(1) : undefined;
  if (root.dataset.coldGlassK !== k) {
    if (k) root.dataset.coldGlassK = k;
    else delete root.dataset.coldGlassK;
  }
  if (root.dataset.coldGlass !== g?.look) {
    if (g) root.dataset.coldGlass = g.look;
    else delete root.dataset.coldGlass;
  }
}
window.__coldGlass = (look = null, k = 1) => {
  glassForce = look === "mist" || look === "frost" ? { look, k: Math.max(0.1, Math.min(1, Number(k) || 1)) } : null;
  syncColdGlass(syncSun());
  return document.documentElement.dataset.coldGlass ?? null;
};

function pushCauses() {
  const s = syncSun();
  syncGrade(s);
  syncColdGlass(s);
  if (!substrate) return;
  // Before the update, so a covered field takes its causes without drawing
  // them. Also what makes a live flag flip land within a minute either way.
  syncFieldMat();
  syncSubstrateCover();
  substrate.update({ ...toCauses({
    sunAltitudeDeg: s.altitudeDeg,
    sunAzimuthRad: s.azimuthRad,
    windKph: weather?.now?.wind_kph ?? 0,
    // Both are on /api/weather/now (weatherService.js, and the BOM fallback
    // too; asserted in tests/api.spec.js). Null still falls back, and the
    // fallback is stated rather than hidden: a fixed bearing would make the
    // drift LOOK caused while being decorative, which is the one thing the
    // substrate must not do.
    windBearingDeg: weather?.now?.wind_bearing ?? null,
    cloudPct: weather?.now?.cloud_pct ?? null,
    // condition.icon, not condition.code: the WMO tuple is
    // [label, category, intensity, thunder] and weatherService destructures
    // position 1 into a field it calls `icon`, but the value is the CATEGORY
    // string ("clear", "cloudy", "rain"...). `code` is the raw numeric code.
    category: weather?.now?.condition?.icon ?? null,
    intensity: weather?.now?.condition?.intensity ?? null,
    /* Stage 3 causes (features.v3FieldCauses) — computed whether or not the
       flag is on, because they are readings, not effects: the substrate draws
       none of them unless its causes tier is on. Null stays null all the way
       down, and null is no effect. */
    windGustKph: weather?.now?.wind_gust_kph ?? null,
    humidityPct: weather?.now?.humidity_pct ?? null,
    moon: moonNow()
  }),
  /* Not a weather cause, so it rides beside them rather than through
     toCauses: the field darkens itself under the words only while it IS the
     matting. Flag off sends 0, and 0 is a real off inside the shader. */
  inkGuard: flag("v3FieldMat") ? INK_GUARD : 0,
  exposure: (sentExposure = fieldExposure()),
  /* The render tier (features.v3FieldRender): the lifted sky on the full-panel
     store at a real 15 fps. Rides here for the same reason as the guard — it is
     how the field is drawn, not a reading — and for the same payoff: this runs
     every minute, so a live flag flip lands within one either way. */
  lift: flag("v3FieldRender") ? 1 : 0,
  /* The weather in the field (features.v3FieldWeather): rain, stars and
     lightning drawn by the lifted program, each on its own cause's frame cap.
     Needs the lift — the substrate draws none of it on the v2 program. */
  weather: flag("v3FieldWeather") ? 1 : 0,
  // Droplets are the only rain (features.v3RainDropsOnly): grey the sky, draw no falling lines.
  streaks: flag("v3RainDropsOnly") ? 0 : 1,
  /* Stage 3 (features.v3FieldCauses): gusts, the moon, humidity — owner-scoped
     to exactly those three. Needs the lift, like the weather tier. */
  causes: flag("v3FieldCauses") ? 1 : 0 });
}

/* HOUSE-MIND S2: one flag per consumer of the observation store. Any one on
   opens the stream; all off is no stream and no server polling. Literal
   flag("…") calls, not a list: tests/flag-surface.spec.js finds a V3 read by
   its read form, and a name in an array is invisible to it. */
const anyHouseStoreFlag = () =>
  flag("v3HouseStoreGlance") ||
  flag("v3HouseStoreVoice") ||
  flag("v3HouseStoreField") ||
  flag("v3HouseStoreBriefing") ||
  flag("v3HouseStoreIntent") ||
  flag("v3HouseStorePersonality");

/* HOUSE-MIND S2 (features.v3HouseStoreField): the field reads its weather from
   the observation store, so the sky and the glance's weather line are the SAME
   reading rather than two fetches minutes apart. The poll below skips its fetch
   while the store is fresh and resumes on its own when it is not
   (services/houseStream.js). Flag off: never attached, the poll always fetches. */
function onFieldObservation({ key, value, at } = {}) {
  if (key !== "weather" || !value || !flag("v3HouseStoreField")) return;
  applyWeather(value, at);
}

async function loadWeather() {
  const viaStore = flag("v3HouseStoreField");
  if (viaStore && storeFresh("weather")) return;
  try {
    const res = await fetch("/api/weather/now");
    if (!res.ok) return;
    const reading = await res.json();
    // The store delivered while this was in flight: its reading stands.
    if (viaStore && storeFresh("weather")) return;
    applyWeather(reading);
  } catch {
    // Upstreams are allowed to be down. The substrate keeps its last causes;
    // an atmosphere that freezes is far better than one that lies.
  }
}

function applyWeather(reading, at) {
  try {
    weather = reading;
    pushCauses();
    /* The code, not the icon — see feedWeatherCode. The substrate above wants
       the server's finer category; contextStore wants the collapsed one, and
       the Living Window's `weather` slice rides the same call. */
    feedWeather(weather?.now ?? null);
    /* And the archive says it in words. ⚠ THIS RUNS BEFORE initArchive — the
       weather stage is earlier in boot than the ground stage — so the line is
       HELD by the module and painted when the surface is built. Without that it
       would stay blank until the ten-minute poll came round. */
    archiveSky(weather, at);
  } catch {
    // Same swallow the fetch path always had around these three: a painter
    // that throws must not take the reading's other consumers down with it.
  }
}

/* A public holiday warms the edge of the wall (features.v3PublicHolidays, the
   incumbent's `is-holiday` tint, ported). The attribute is the whole contract;
   compose.css draws it. Flag off, holidayToday() is null and nothing is set. */
function paintHoliday() {
  const title = holidayToday();
  if (title) document.body.dataset.holiday = title;
  else delete document.body.dataset.holiday;
}

/* The vocabulary rail. Everything offered is filtered through the lane against
   live data first, so it can only ever suggest something that would actually
   work right now — a suggestion that then falls through teaches the room that
   the rail is decorative. */
function paintRail() {
  if (!el.rail) return;
  /* Marks that a paint has happened at all. The rail starts `hidden` in the HTML,
     so "hidden" alone cannot tell a gated rail from one not painted yet — a spec
     asserting the gate read it before the first paint and passed without it. */
  el.rail.toggleAttribute("data-painted", true);
  /* The rail offers things to SAY. With the voice switched off it would be
     inviting the room to talk to a house that is not listening. */
  if (!flag("voiceSession")) {
    el.rail.hidden = true;
    return;
  }
  const phrase = railPhrase(voiceSnapshot({ lat: CITY.lat, lon: CITY.lon }), { tick: railTick });
  if (!phrase) {
    el.rail.hidden = true;
    return;
  }
  el.rail.textContent = phrase;
  el.rail.hidden = false;
}

/* Leaving a depth must dismantle whatever it mounted. This is the one per-event
   path in V3, and a subject left mounted keeps its MJPEG connection open
   forever. Depth 2 has two possible tenants — the composed spread and the
   vocabulary card — and leaving clears whichever one was there. */
function onDepthChange(next, prev) {
  if (prev === DEPTH.SUBJECT && next !== DEPTH.SUBJECT) clearSubject();
  if (next === DEPTH.SUBJECT && prev !== DEPTH.SUBJECT) yieldTo("subject");
  if (prev === DEPTH.SPREAD && next !== DEPTH.SPREAD) {
    clearSpread();
    clearVocabularyCard();
  }
  /* ⚠⚠ LEAVING DEPTH 0 MUST STOP A BURST, and nothing did this before
     2026-09-18. `.archive` is only `visibility: hidden` above depth 0
     (archive.css) and a hidden <video> KEEPS DECODING — so a depth change
     inside a burst's hold left a clip playing behind the composed surface,
     paying for a decode nobody could see. Unconditional and idempotent:
     flag-off there is no element and this is an early return inside the
     module. */
  if (next !== DEPTH.FIELD) stopArchiveMotion();
}

/* ── Occupancy ──────────────────────────────────────────────────────────────
   Which depths currently have something in them, so recession can fall past the
   ones that do not. Asked of the DOM rather than tracked, for the same reason
   the composer's render signature is: three modules can mount and unmount these
   two nodes, and a tally kept in a variable is wrong the moment one of them
   acts without telling the others.

   Depth 0 and depth 3 are absent from the switch on purpose. The field always
   has the hour and the photograph — it is the floor precisely because it can
   never be empty — and nothing ever recedes INTO a subject.
─────────────────────────────────────────────────────────────────────────── */
function depthInhabited(depth) {
  if (depth === DEPTH.SPREAD) {
    return (document.getElementById("spread-lattice")?.childElementCount ?? 0) > 0;
  }
  if (depth === DEPTH.GLANCE) {
    return (document.getElementById("glance-said")?.textContent ?? "").trim().length > 0;
  }
  return true;
}

/* ── Boot ───────────────────────────────────────────────────────────────────
   Every step runs inside stage(). Cutover §4: this used to be a flat sequence,
   so a throw at line nine cost the substrate, the timers, the depth machinery
   and every debug handle below it — and while V3 was secondary that degraded a
   page nobody was looking at. Once `/` serves V3 there is nothing behind it.
   See core/boot.js for the rules; the short version is that stages continue,
   the FIRST failure is the cause, and the failure reaches the room through
   health.js rather than only the console.
─────────────────────────────────────────────────────────────────────────── */
function boot() {
  /* ⚠ The handles come FIRST, before anything that could break. They are the
     only way to ask a wall that came up wrong what happened to it, and at the
     bottom of the sequence — where they used to live — they are registered
     precisely when nothing has gone wrong. Nothing here touches a subsystem;
     every reader below returns module state that is null before its init runs.

     Safe for the specs that wait on `typeof window.__v3 === "function"` as
     their readiness signal: boot() is synchronous, so no polled predicate can
     observe the page between this line and the end of the function. */
  stage("handles", registerHandles);

  /* ── The lottie player ────────────────────────────────────────────────────
     `window.lottie` was set in exactly one place in this repo — js/core/app.js,
     line 3 — which V3 does not import. So helpers/lottie.js has been present in
     V3's dependency graph and inert on this surface since the cutover: it
     returns immediately when the global is missing. The week strip is the first
     thing here that wants an animated icon, and this is the whole of what it
     needed.

     A global rather than an import into the subject because helpers/lottie.js
     reads `window.lottie` itself, and 236 icon JSONs and two surfaces are not
     worth a second convention.

     ⚠ Costs ~50 kB gzipped on a surface that had none, and the payment is at
     BOOT, not per-animation. Nothing here creates a player: with v3ForecastWeek
     off, `loadAnimation` is never called on this wall and the runtime cost is a
     parsed script and one property. The strip's teardown destroys every instance
     it made — see subjects/forecast.js. */
  stage("lottie", () => { window.lottie = lottie; });

  stage("depth", () => initDepth({ inhabited: depthInhabited }));
  stage("presence-light", () => initPresenceLight());
  /* `voiceSession` is V3's voice off switch (audit F1b, 2026-09-11). Until then
     this was a hardcoded `enabled: true`, so the flag the incumbent reads was no
     lever on the wall and a voice misbehaving had no rollback short of a revert.
     Off → voice.js opens no stream of its own (initVoice returns before the
     EventSource), transcripts are refused, the rail stops offering phrases and
     the listening rim stays down. ⚠ presence-light.js KEEPS its stream: it also
     carries sound presence, which is a room sensor (soundPresence), not voice. */
  // Its own stage, before anything can speak: if the router is not in, every line
  // falls to the old voice with nothing to say so.
  stage("cast", () => initCast());
  stage("voice", () => initVoice({ enabled: flag("voiceSession"), lat: CITY.lat, lon: CITY.lon }));
  stage("depth-teardown", () => onDepth(onDepthChange));

  /* HOUSE-MIND S6a: the wall's log (core/presentation-log.js). Registered after
     depth-teardown, so a row closes after the layer it describes has gone, and
     before attention, so the boot tick's glance is a row too. Off: nothing is
     subscribed and /api/presentations is never called. */
  stage("presentation-log", () => { if (flag("v3PresentationLog")) initPresentationLog(); });

  /* The depth census (core/census.js). Flag-gated and default-off: with
     v3DepthCensus unset nothing subscribes, no interval is armed and
     /api/census/depth is never called, so the wall behaves exactly as it did.
     Registered AFTER depth-teardown so the ledger never counts a depth the
     surface has not finished leaving. */
  stage("census", () => { if (flag("v3DepthCensus")) initCensus(); });

  /* ── The feature census (core/feature-census.js) ──────────────────────────
     docs/AUGUST-IMPROVEMENTS.md §1. The depth census above answers "where does
     this house live"; this one answers "what has been silently dead for a
     month" — the question that has now cost eight shipped features, every one
     of them with a green suite and a healthy watchdog beside it.

     ⚠ THE ROSTER IS ASSEMBLED HERE, NOT IN THE CENSUS MODULE. Four V3 modules
     import feature-census.js to call record(); if it imported them back for
     their key spaces that is a cycle at boot in the one file four others
     depend on. So the census is a leaf and this is where the four key spaces
     meet.

     ⚠ THREE OF THE FOUR ARE DERIVED FROM THE CODE ITSELF — `subjectRoster()`
     is the registry's own keys, INTENT_IDS the intent table's own ids,
     LOCATIONS the alert table's own prefixes — so adding a subject, an intent
     or a camera puts it in the roster the same moment, with nothing to keep in
     step by hand. Only SOURCE_NAMES is written out, because an adapter that
     returned nothing has no candidate to read a name off and `fn.name` is
     renamed by the minifier. feature-census.spec.js pins all four against the
     source files so a short roster is a red test rather than a quiet omission.

     ⚠ ACTING_INTENT_IDS is a SECOND roster from the same module, not an
     oversight. INTENT_IDS is the ANSWERABLE set — local-voice.spec.js asserts
     every id in it has an answerer in localAnswers.js — and the veto and the
     list writes ACT instead of answering, so adding them there would go red for
     the right reason. They are still intents the lane produces, so the census
     wants them, and taking both from localIntents.js is what stops this roster
     going quietly short the way the warning above describes.

     Default OFF. ⚠ Flag-off is BEHAVIOURALLY identical, not byte-identical:
     the four record() calls are in the bundle either way and return on a null
     ledger. Nothing subscribes, no interval is armed, no handle is registered
     and /api/census/features is never called. */
  stage("feature-census", () => {
    if (!flag("v3FeatureCensus")) return;
    initFeatureCensus({
      roster: [
        ...SOURCE_NAMES.map((s) => `attn:${s}`),
        /* The announce() lane — candidates the house injects rather than
           collects. Their `source` literals live in the V3 modules that raise
           them, so they are named here beside the collected ones.

           ⚠ "health" LEFT THIS LIST ON 2026-09-01 AND MUST NOT BE PUT BACK.
           core/health.js no longer announces — a degraded feed is a pill now,
           not a score-72 candidate for the glance — so `attn:health` would be a
           roster key nothing can ever observe, i.e. a permanent DEAD finding in
           the one instrument built to find dead features. Nor does the pill get
           a key of its own: a fault that has never fired is the house being
           healthy, and a census that reads nine silent fault ids as nine dead
           features is worse than not counting them. Its reachability is a spec's
           job (tests/v3-health.spec.js), not a census's. */
        /* ⚠ "resolution" IS IN THIS LIST WHILE ITS FLAG IS OFF, and that is
           the opposite of the "health" mistake three lines up rather than a
           repeat of it. `attn:health` was a key nothing could EVER observe —
           the code stopped announcing. This one is announced by
           core/resolutions.js and merely not armed yet, so the census reading
           it as dead for as long as the flag is off is the census being
           correct. The day it flips, the roster is already right; a key added
           at flip time would start its seven-day window then and report dead
           through the exact week the feature most wants watching. */
        ...["arrival", "memory", "delight", "predictive", "holidays", "resolution"].map((s) => `attn:${s}`),
        ...subjectRoster().map((id) => `subject:${id}`),
        ...INTENT_IDS.map((id) => `intent:${id}`),
        ...ACTING_INTENT_IDS.map((id) => `intent:${id}`),
        ...LOCATIONS.map((l) => `alert:${l.prefix}`),
        /* What the house SAID OUT LOUD — AUGUST-IMPROVEMENTS §4.6's "what
           fired", and the one of its four signals nothing was counting.
           tts.js's speak() is the single chokepoint every spoken line goes
           through, and these are its four V3 callers. Literals, not the module
           names, for the reason this whole roster is assembled from literals:
           `grep -c bomCandidate dist/assets/v3-*.js` is 0. */
        ...["alert", "arrival", "briefing", "voice", "timer"].map((lane) => `spoke:${lane}`),
        // Also how the daily record knows from which day these were counted at all.
        "voice:mic"
      ]
    });
  });

  /* ── The sun, early ───────────────────────────────────────────────────────
     Nothing but suncalc and the root element, so it can run this high up — and
     it has to. `data-night` is what presence reads for its linger and what the
     context feed publishes as `isNight`, and it used to be stamped for the
     first time inside stage("causes"), twenty lines from the bottom of this
     function. Every runtime that boots above that line saw a house where it was
     never night. pushCauses() still calls syncSun(); the substrate wants the
     same reading and calling it twice is idempotent. */
  stage("sun", () => syncSun());

  /* Moved up from the bottom for the head start, not for ordering: this is a
     fire-and-forget fetch that feeds contextStore.condition whenever it lands.
     personalityRuntime's dry-streak takes its first reading a second or two
     into boot, and a null condition reads there as "it did not rain today" —
     which is a wrong day in a counter that only moves once per day. */
  stage("weather", () => {
    if (flag("v3HouseStoreField")) onBus("house:observation", onFieldObservation);
    loadWeather();
  });

  /* ── contextStore gets a writer at last ───────────────────────────────────
     See core/context-feed.js. Before every runtime below, because the store is
     the house those runtimes reason about: until 2026-08-17 it was a frozen
     literal on this surface — nobody home reading as `presence:"glance"`,
     `isNight:false` at midnight — and arming intent over that would have been
     worse than leaving it dead. */
  stage("context", () => initContextFeed());

  /* ── The house's feed ─────────────────────────────────────────────────────
     Both halves of the state the decision layer reads. The entity cache is
     filled by the SSE stream (live, push); the HTTP-backed half — weather,
     calendar, commute, Plex — is prefetched on a timer because those are
     request/response and must never be awaited on a tick.

     The feed comes BEFORE connectHA() or the first snapshot arrives with
     nobody subscribed, and that snapshot is the only bulk fill there is: after
     it, only entities that actually change are sent. Miss it and the cache
     stays near-empty until something in the house moves.

     Nothing consumes this yet — the attention engine is wired in 1.3. It is
     first because until it exists, houseSnapshot() reads an empty cache and
     honestly answers null to every question, which looks like a broken engine
     and is a missing feed. It also fixes the voice rail, which has been asking
     the same empty cache since V3 booted.

     One stage, not three: the feed, the socket and the first prefetch are one
     fact about the house being reachable, and three names for it would be
     three symptoms of one cause. */
  /* ── HA's command channel gets a listener ─────────────────────────────────
     See core/commands.js. `client.js` has been emitting these onto the bus on
     this surface since the cutover with nobody subscribed: the only handler
     ever written is registered by `registerHAEvents()`, and V3 calls
     `registerEntityFeed()` instead — deliberately, since that is the DOM-free
     half. Fifth init* the cutover disarmed.

     ⚠ ABOVE stage("ha-feed") ON PURPOSE, and it is the same rule the feed
     itself is placed by: a command that arrives between the socket opening and
     this subscription existing is not late, it is lost. */
  stage("commands", () => initCommands({ lat: CITY.lat, lon: CITY.lon }));

  stage("ha-feed", () => {
    registerEntityFeed();
    connectHA();
    refreshHouseCache();
  });

  /* The field's second fact. Before the first snapshot lands, for the same
     reason the feed itself is: it subscribes to `ha:state-updated`, and the
     opening bulk fill is the one event that says what is ALREADY playing.
     After it, only entities that change are sent — so a subscriber that arrives
     late learns nothing until the next track. Flag-off returns false having
     registered nothing. */
  stage("now-playing", () => initNowPlaying());

  /* The same corner, one row per room — and the reason both lines are here is
     that they are MUTUALLY EXCLUSIVE, not sequential. `v3MediaRooms` off means
     this returns false and the band above owns depth 0 exactly as it shipped;
     on means the band stood down and this owns it. Ordered after, so that on a
     misconfigured pair the newer surface is the one that mounts.

     Same placement rule as the band for the same reason: it subscribes to
     `ha:state-updated`, and the feed's opening bulk fill is the one event that
     says what is ALREADY playing. */
  stage("media-rooms", () => initMediaRooms());

  /* ── Stage 3 · the house's own writing ────────────────────────────────────
     73 authored memories, every one photo-anchored through Memory Studio, and
     `window.__memoryState` was **undefined** on the live wall. Not broken —
     never armed: `initMemoryRuntime()` had exactly one caller, `js/core/app.js`,
     which V3 does not import. `collectMemory()` therefore returned [] forever
     while `attentionEngine.js:19` imported it, so the candidate path existed,
     passed the closure test, and could not fire.

     BEFORE initAttention(), which is the only ordering constraint: the engine
     concats collectMemory() into its queue on the first pass, and initAttention
     ticks immediately. Armed late, the first tick would silently run without it.

     ⚠ A TENDER MEMORY HAS NOWHERE TO LAND HERE, and it is worth knowing which
     silence that is. pickMemory chooses at most one memory per day; if the day's
     best fit is `sensitivity: "tender"`, collectMemory correctly refuses to put
     grief in a passing text line and hands it to collectAmbientMemory instead —
     whose only consumer is modules/screensaver.js, which V3 has no equivalent
     of. So on a tender day V3 shows no memory at all rather than a clumsy one.
     That is the right failure, not the right feature; the ambient tender frame
     is a design pass this file does not get to make. */
  stage("memory", () => initMemoryRuntime({ enabled: flag("memoryEngine") }));

  /* ── Phase 8, and the SAME DEFECT the memory stage above records ───────────
     `initRoutineRuntime()` also had exactly one caller — `js/core/app.js`,
     which V3 does not import — so since the cutover the house has learned
     nothing. `routineLearning` reads true, `data/routines/aggregates.json` is
     frozen at whatever the incumbent last wrote, and every read of a learned
     time has quietly returned null on the surface that actually ships.

     Found 2026-08-16 while wiring learned times into the voice: the feature
     depended on a module that was never armed, which is the second time this
     file has caught that shape. Arming it restores intended behaviour rather
     than adding any.

     ⚠ Two things switch on together here, by design. The obvious one is the
     wake/departure/return distributions. The quieter one is
     `attentionWeights()` — a per-source ranking nudge, clamped to −15…+10,
     which tilts sort ORDER only and never the displayed score. It needs four
     appearances of a source before it moves at all, so nothing changes on the
     wall today; it drifts in over a week.

     ⚠⚠ CORRECTED 2026-09-22: the second half was NOT true on V3. The weights
     were computed here and never handed to the ranker — core/attention.js
     called getSelection() without them. It is now behind its own flag,
     `v3AttentionWeights` (docs/design/HOUSE-MIND.md, S0), because it changes
     which candidate wins. Arming routines alone still tilts nothing.

     AFTER initMemoryRuntime and BEFORE initAttention, for the same reason the
     memory stage is: the engine reads the weights on its first tick, and armed
     late it would run that tick without them. */
  stage("routines", () => initRoutineRuntime({ enabled: flag("routineLearning") }));

  /* ── Phase 10, and the FOURTH init* the cutover disarmed ──────────────────
     `initPersonalityRuntime()` had exactly one caller — js/core/app.js — so
     since the cutover `collectDelight()` has returned [] forever while
     attentionEngine.js:20 imported it. No birthday, no occasion, no
     home-after-away, no first-rain-after-a-dry-spell has been possible on this
     wall. The live aggregates agreed: `delight {shown:1, dwell:0}`.

     ⚠ WHAT WAS NOT LOST, so the fix is not mistaken for more than it is:
     `personality.js` itself is PURE and has been working the whole time —
     phrase(), shouldSpeak() and timing() are called directly by the surfacing
     paths and never needed a runtime. Only the delight REGISTRY and its
     persisted budget were orphaned.

     ⚠ A celebration scores 47 (CELEBRATION_SCORE) — Low band, deliberately "a
     warmth, never an interrupt". On V3 that means it can never earn the glance
     at either bar, so it surfaces in the dwell spread: the house mentions your
     birthday when you stand there, rather than announcing it to an empty room.

     BEFORE initAttention() for the same reason memory and routines are: the
     engine concats collectDelight() on its first tick and initAttention ticks
     immediately. */
  stage("personality", () => initPersonalityRuntime({ enabled: flag("personality") }));

  /* ── Phase 6, the other dead lever — and the one that is NOT free ─────────
     Same shape as every stage above it (only caller js/core/app.js), so
     `window.__intent` read `undefined` on the wall while `config.js:76`
     houseIntent read `true`, and `attentionEngine.js:192` has been handing
     `attentionRank` the neutral literal since the cutover — `rushed` and
     `unhurried` could never be true.

     ⚠ BUT ARMING IT CHANGES THE WALL, which is why it has its own flag and
     ships default-OFF while the four above ship armed. The posture is not
     decoration: `rushed` (a hard calendar event inside 30 min, someone present)
     drops the surface to interrupt-only, and `winding-down` (present, night,
     9pm+) drops every non-interrupt candidate under score 45 — which on this
     surface is the ENTIRE ordinary queue (commute 42, nowPlaying 41, plex 41,
     tonight's menu 40). An evening kitchen is exactly when this wall is used,
     so "the house goes quiet after nine" is a design decision for the room to
     make on the glass, not one to discover from a config default.

     `houseIntent` stays the engine-side READ gate and is untouched; this flag
     is the arming switch, so flipping it off is a genuine return to today's
     behaviour. Flag-off still registers `window.__intent`, which is how the
     posture gets verified before the flip.

     AFTER routines: `intentEngine.js:89` reads `learnedDeparture()` to sharpen
     the budget when the calendar is silent. BEFORE attention, so the first tick
     ranks against a real posture rather than the literal. */
  stage("intent", () => initIntent({ enabled: flag("v3HouseIntent") }));

  /* The house's opinion, and its permission to act on it. See core/attention.js:
     an interrupt reaches the glance whether or not anyone is there, the High
     band reaches it when someone is, and nothing below that earns the screen.
     initAttention() brings presence up with it. */
  stage("attention", () => initAttention());

  /* Phase 3 — the two things that happen rather than being true. Both subscribe
     to the same entity feed and neither writes the surface directly: the door
     forces depth 3 with a camera because it has to be seen, and an arrival
     announces a candidate and lets the queue decide, because it does not.

     Registered AFTER initAttention() so `announce()` has an engine to reach.
     Separate stages: the door and an arrival are genuinely two subsystems, and
     the door is the one that must not be lost to the other's bad day. */
  stage("alerts", () => initAlerts());
  stage("camera plan", () => { warmCameraPlan(); });
  stage("diorama", initDiorama);
  stage("robot watch", () => initRobotWatch());
  stage("arrival", () => initArrival());
  stage("parcels", () => initParcels());
  stage("parcel voice", () => initParcelVoice());

  /* The second unasked-for subject, and the one that also fills the recipe book.
     See core/dinner.js: the incumbent's dinner panel had exactly one caller in
     js/core/app.js, so the cutover took it off the wall AND stopped anything
     writing data/recipe-cache — one cause, both halves of the complaint.

     ⚠ THIS IS THE THIRD TIME AN init* HAS BEEN FOUND MISSING FROM V3's BOOT
     (memoryRuntime and routineRuntime were the first two, both above). The
     pattern is always the same: a module wired only into js/core/app.js, which
     V3 does not import, so the feature is not broken — it is never armed. When
     adding anything to this file, the question worth asking is which OTHER
     app.js line has no counterpart here.

     After initAttention() like alerts and arrival, though for a weaker reason:
     dinner announces nothing to the queue. It is here because it deepens, and
     deepening is only meaningful once presence is up. */
  stage("dinner", () => initDinner({ enabled: flag("v3DinnerPanel") }));

  /* Phase 4's one unasked-for subject. The window is a PERMISSION, not a
     trigger — a clock is not an external cause, so the briefing opens only
     while someone is actually in the room to receive it. It subscribes to
     presence, so it must come up after initAttention() has brought presence
     with it. */
  stage("briefing-window", () => initBriefingWindow());

  /* Phase 6 — the box saying it is broken. The watchdog and the self-heal are
     server-side and already running; what V3 lacked was any way to tell the
     ROOM, which matters most for the one feed that is display-only by design
     (the internet — a push about it would travel over it).

     ⚠ IT NO LONGER ANNOUNCES. This said "announces a candidate like arrival
     does, so the queue decides whether anyone sees it" until 2026-09-01, when
     the owner's verdict at the panel — "the big text error messages take away
     from the dashboard itself" — turned a fault from a score-72 candidate into
     a pill core/health.js paints itself. It still runs here rather than earlier
     because it subscribes to nothing and wants the surface up.

     ⚠ This is also the stage that carries every OTHER stage's failure to the
     room — health.js polls bootFault() alongside the server's feeds. So a boot
     where this one is the casualty is the boot with no voice to say so, which
     is why the console line in stage() is not redundant with it. */
  stage("health", () => initHealth());

  /* Timers (features.voiceTimers). Its own pill, its own clock, no announce() —
     so it needs nothing above it but the DOM. Initialised flag-off too, so the
     `__v3Timers` seam exists for the contrast sweep; with the flag off it arms
     nothing, restores nothing and the lane's handler declines every intent. */
  stage("timers", () => initTimers({ enabled: flag("voiceTimers"), chime: flag("voiceTimerChime") }));

  /* The other half of the same story, and the opposite register. health.js says
     a thing is broken NOW, in a corner, as a state. This says a thing the house
     could not explain has come good — and because that is news rather than a
     state, it goes through `announce()` like arrival does, at score 41 with no
     interrupt, so the queue can decline to show it to an empty room and can
     never give it the glance.

     ⚠⚠ THE FLAG GATES ONE HALF OF `server/services/unresolved.js`, NOT THE
     FILE. Everything OPEN in that store stays answered-only forever — a house
     that volunteers "the kitchen camera has gone quiet" at 11pm is a horror
     film, and no flag turns that on. Read that file's header before widening
     this to anything but resolutions.

     After initAttention() for the reason arrival is: `announce()` needs an
     engine to reach. */
  stage("resolutions", () => initResolutions({ enabled: flag("v3ResolutionVoice") }));

  /* `?__backend=canvas2d` forces the fallback — see substrate/index.js. The
     backend is chosen by capability and every machine in this house has WebGL2,
     so this is the only way the 2D field is ever looked at, here or on the
     wall. Any other value is ignored rather than validated: the seam can only
     ever ask for the weaker backend, so a typo is a normal boot. */
  stage("substrate", () => {
    const forceBackend = new URLSearchParams(location.search).get("__backend");
    substrate = initSubstrate(el.substrate, { forceBackend });
    // Stamped once at boot as well as per minute, or the mat is flat until the
    // first causes tick — up to 60s of the wall showing the old opaque surface.
    syncFieldMat();
    onDepth(() => {
      syncFieldMat();
      syncSubstrateCover();
      // The spread's backdrop brightens on the way in, not up to a minute later.
      syncExposure();
    });
    /* The house's lightning lane lights the field too (v3FieldWeather). Always
       registered; the substrate refuses a strike unless its weather tier is
       on, so the flag is read in ONE place — the causes below. */
    onStrike((peak) => substrate?.strike(peak));
  });

  /* ── Step 5.1 · the panel ─────────────────────────────────────────────────
     The crontab powers the backlight down at 21:00 and DPMS says nothing to the
     page about it, so without this the substrate animates at 15fps until 05:00
     on any windy night, for a dark screen in an empty room.

     Registered after the substrate exists because the pause is the only thing
     it does here, and before nothing in particular — display.js holds no state
     the rest of the boot depends on. Flag-off means it never runs, which is why
     the wiring is a single subscription rather than a condition in the loop. */
  stage("display", () => {
    if (initDisplay()) {
      onPanelDark((isDark) => {
        substratePause.dark = isDark;
        applySubstratePause();
        /* The panel going dark mid-burst is the second path that has to free
           the decoder — `armBurst` refuses to START while dark, but a burst
           already in flight would otherwise keep decoding to a screen that is
           physically off. Same reasoning as the depth exit in onDepthChange. */
        if (isDark) stopArchiveMotion();
      });
    }
  });

  // The photograph and its scrim are one thing in two files: the ground knows
  // nothing about legibility and the scrim knows nothing about where photos
  // come from, and this line is the whole of the coupling between them.
  //
  // One stage for the same reason: the scrim without the ground has nothing to
  // measure, and the ground without the scrim is unreadable text over a photo.
  // Half of this pair working is not a partial success.
  //
  // The archive is the third subscriber to the same seam, and it is composed
  // HERE rather than inside ground.js on purpose: the ground still knows
  // nothing about who is looking at its photographs. Flag-off, initArchive
  // returns before building anything and archivePhoto is an early return, so
  // this composition costs one function call per exchange and changes nothing.
  //
  // `focusId` is the same coupling in the other direction, and it is here for
  // the same reason. "Not this one" has to hide what the room can SEE, and only
  // the surface that is on the glass knows whether that is one photograph on a
  // card or both halves of a full-bleed diptych. Flag-off it answers null and
  // the ground hides the frame whole, exactly as it always did.
  stage("ground", () => {
    initScrim();
    initArchive(document.getElementById("archive"));
    initGround(el.ground, {
      onPhoto: (img, meta) => {
        applyScrim(img, meta);
        archivePhoto(img, meta);
        if (!hasPhoto) { hasPhoto = true; syncFieldMat(); syncSubstrateCover(); syncExposure(); }
      },
      focusId: archiveFocusId
    });
  });

  /* The Living Window (features.v3AtmoOverlay) — the direction the owner chose
     on the wall, 2026-09-12. After the ground, because the layer it mounts sits
     above the archive; flag-off it returns false having touched nothing. */
  stage("atmosphere", () => initAtmosphereFx());

  stage("hour", () => paintHour());
  stage("causes", () => pushCauses());
  // Two handlers rather than .finally(): a rejection handled on a fresh chain
  // re-throws, and an uncaught page error on the kiosk is the bug class the
  // suite exists to catch. The rail is best-effort either way.
  stage("rail", () => refreshVoiceCache().then(guard("rail", paintRail), guard("rail", paintRail))
    .then(guard("holiday", paintHoliday)));

  /* Init-once intervals only. Per-event timers are where this house has leaked
     before; these are registered exactly once at startup and never re-created.

     ⚠ Each callback is guarded. setInterval keeps firing after its callback
     throws, so a broken pushCauses is not a stopped clock — it is an uncaught
     error every sixty seconds for as long as the page is up, which on this
     wall is weeks. guard() logs the first and counts the rest. */
  stage("timers", () => {
    setInterval(guard("hour", paintHour), 20_000);   // cheap, keeps the minute honest
    setInterval(guard("causes", pushCauses), 60_000); // sun moves; the field follows it
    setInterval(guard("weather", loadWeather), 600_000);
    setInterval(guard("voice-cache", () => { refreshVoiceCache(); }), 300_000);
    setInterval(guard("house-cache", () => { refreshHouseCache(); }), 300_000);
    setInterval(guard("holiday", paintHoliday), 300_000); // midnight rolls it over
    setInterval(guard("rail", () => { railTick += 1; paintRail(); }), 90_000);
  });

  /* HOUSE-MIND S2: the observation store's stream. AFTER every consumer has
     attached (the weather, ha-feed and rail stages above), so the held
     snapshot it opens with lands on listeners that exist. Opened only when a
     consumer is flagged on: all three off is no stream and no server polling,
     the build that shipped before S2. Init-once; see services/houseStream.js. */
  stage("house-stream", () => {
    if (anyHouseStoreFlag()) {
      // briefingData is pulled, not polled, so it has no refresh to attach
      // from: its listener goes on here, before the stream's first snapshot.
      holdHouseObservations();
      connectHouseStream();
    }
  });

  /* Benji and Teddy on their own (features.v3DogSchedule). After presence and
     depth are up (initAttention, above): the schedule reads both on every
     tick. Busy = anything at SUBJECT depth — a doorbell, a voice reply — so a
     dog never lands on top of something the house is saying. Off: never
     armed, and dogOccasion stays the console-only API it was. */
  stage("dogs", () => {
    if (!flag("v3DogSchedule")) return;
    const schedule = initDogSchedule({
      show: dogOccasion.show,
      isPresent,
      isBusy: () => getDepth() >= DEPTH.SUBJECT
    });
    window.__dogSchedule = schedule;
  });

  // Last, and outside everything that could have failed: whatever else did or
  // did not come up, the field is the floor and the wall shows it.
  stage("field", () => setDepth(DEPTH.FIELD, "boot"));

  console.info("V3 ready —", substrate?.backend ?? "no substrate");
}

/* ── The handles ────────────────────────────────────────────────────────────
   Lifted out of boot() so they can be registered before it. Every reader below
   is a state accessor that answers null until its subsystem has come up, so
   calling this first is safe — and it means a half-booted wall can still be
   interrogated over CDP, which is exactly when you need to.
─────────────────────────────────────────────────────────────────────────── */
function registerHandles() {
  window.__v3 = () => ({
    depth: window.__depth?.(),
    substrate: window.__substrate?.(),
    // The REASONS behind substrate.paused, which alone cannot say whether the
    // panel is dark or the archive is covering the field.
    substratePause: { ...substratePause },
    // `light` and not `presence`: both of these used to be called presence, so
    // the second key silently ate the first and the presence LIGHT's state was
    // unreachable from this handle. They are different things — one is whether
    // anyone is in the room, the other is what the screen's own glow is doing.
    light: window.__presenceLight?.(),
    voice: window.__v3Voice?.(),
    subject: activeSubject(),
    spread: spreadMounted(),
    vocabCard: vocabularyCardMounted(),
    ground: window.__ground?.(),
    scrim: window.__scrim?.(),
    rail: el.rail?.hidden === false ? el.rail.textContent : null,
    weather: weather?.now?.condition?.label ?? null,
    // The feed, in the two numbers that tell you whether it is alive. An entity
    // count of 0 with connected:true means the snapshot has not landed yet; 0
    // with connected:false means the stream is down and every reader is right
    // to be answering null.
    ha: {
      connected: isHAConnected(),
      entities: Object.keys(getAllEntities()).length,
      houseCacheAgeMs: houseCacheAge()
    },
    // HOUSE-MIND S2: is the observation store feeding this page, and when did
    // each key last arrive. `started: false` is every store flag off.
    houseStream: houseStreamState(),
    // HOUSE-MIND S3: who holds the air and the stage, and the last decisions.
    arbiter: arbiterState(),
    // HOUSE-MIND S6a: the wall's log. `armed: false` is the flag off.
    presentations: presentationLogState(),
    // HOUSE-MIND S6b: the people's counters. Ages only, no times.
    people: peopleCountersState(),
    // The shared store and the posture derived from it, in the same read as the
    // selection they shaped. Kept together on purpose: "why did the wall stay
    // quiet?" is a question about all three at one instant, and three separate
    // CDP round-trips answer it about three different instants.
    context: window.__v3Context?.() ?? null,
    intent: window.__intent?.() ?? null,
    attention: lastSelection(),
    announced: announcements(),
    alert: lastAlert(),
    arrival: lastArrival(),
    diorama: dioramaState(),
    robot: robotWatchState(),
    dinner: lastDinner(),
    briefing: lastBriefing(),
    health: lastHealth(),
    // Null with the flag off, and `{ announced: [] }` on a wall with nothing to
    // report — which is almost every poll. The two readings are worth being
    // able to tell apart: one is a feature that is not armed, the other is a
    // house with no open questions, and only one of them is a bug.
    resolutions: lastResolution(),
    display: displayState(),
    nowPlaying: nowPlayingState(),
    mediaRooms: mediaRoomsState(),
    presence: window.__v3Presence?.(),
    // What HA last asked this screen to do, and whether it was honoured. A
    // REFUSAL leaves nothing on the wall to look at by definition, so without
    // this row the channel is only observable when it succeeds.
    command: window.__v3Commands?.() ?? null,
    dogs: dogOccasion.state(),
    // features.v3DogFx: the three.js stage. `memory` must read 0/0 between moments.
    stage: dogFx.state(),
    dogSchedule: window.__dogSchedule?.state() ?? null,
    // Cutover §4. `failed: []` is the assertion worth making on a healthy
    // wall — a stage that started throwing in production is otherwise silent
    // by construction, because isolation is the thing hiding it.
    boot: bootReport()
  });

  // Force a tick rather than waiting out the 30s cycle — the companion to
  // __forceCandidate, and the only way to drive the queue over CDP on the wall
  // without sitting through a full interval per probe.
  //
  // The optional clock is not decoration: `expiresAt` decay is the entire
  // lifetime of an announced event (Phase 3), and without a way to ask "what
  // does the queue look like in ten minutes" the only way to see a candidate
  // expire is to wait ten minutes. This handle silently ignored its argument
  // until a spec noticed, which is the same class of no-op as a font axis the
  // API rejects.
  window.__v3Tick = (now) => tickAttention(now == null ? new Date() : new Date(now));

  /* Benji and Teddy, by hand: `dogOccasion.show("christmas", { dogs: ["benji"] })`,
     or `{ mode: "run", dogs: ["benji", "teddy"] }` for the run across,
     from the console or a CDP eval. Each dog's outfit is drawn at random per
     call; `{ looks: { benji: 1 } }` pins one. The only automatic caller is
     the "dogs" stage (features.v3DogSchedule); between popups it costs
     nothing — no DOM, no timers, no decoded sheets. Named without the `__`
     because it is the module's real API, not a readout. */
  window.dogOccasion = dogOccasion;
  // features.v3DogFx by hand: `dogFx.begin("christmas")` / `dogFx.end()`.
  window.dogFx = dogFx;
  // A diorama moment by hand, no candidate: `__dioramaShow({ bins: ["red"] })`.
  window.__dioramaShow = dioramaShow;

  /* Push one entity onto the bus exactly as the SSE would deliver it. The way
     to drive motion, or any other cause, without walking into the kitchen —
     and the companion to __forceCandidate for the half of the rule that is
     about presence rather than about score.

     ⚠⚠ IT DID NOT WRITE THE CACHE UNTIL 2026-08-15, and "exactly as the SSE
     would deliver it" was therefore false in the one way that matters.
     `entityFeed.js`'s own header calls the order load-bearing — each entity is
     written to the cache immediately BEFORE its event fires, because the
     readers all read the cache from inside that event. This hook emitted only.
     So every listener saw the change and every READER — houseSnapshot,
     voiceSnapshot, the attention queue — still saw the house as it was before
     it, with nothing thrown and no symptom. That is why `subjects/media.js` sat
     at 0% coverage: a playing media_player could be announced to the page but
     never actually arrive in the house, so the subject was undrivable and
     declined every time it was asked (HOST-BASELINES, 2026-08-15 06:44).

     Same disarmed-instrument shape as the seams M1 repaired, and the same
     lesson: a probe that cannot produce the state cannot test for it. */
  window.__emitHaState = (entity) => {
    updateEntity(entity);                 // no-ops on a malformed entity, as the feed does
    emitBus("ha:state-updated", entity);
    return entity?.entity_id ?? null;
  };

  /* The same favour for the room's other presence source. A spec cannot reach
     `eventBus` by path — the build bundles it into a hashed asset, so a dynamic
     `import("/js/core/eventBus.js")` 404s against dist and fails for a reason
     that has nothing to do with the feature. This is the seam presence.js
     actually subscribes to; presence-light's SSE listener is only what feeds it
     in production. */
  window.__emitSoundPresence = (frame) => {
    const payload = { at: Date.now(), db: -32, floorDb: -48, excursionDb: 16, ...frame };
    emitBus("sound:presence", payload);
    return payload;
  };

  /* Both halves of the prefetched cache, awaited. The boot tick reads a COLD
     HTTP cache — refreshHouseCache() has not resolved yet — so the first read
     of anything calendar-shaped is empty and looks broken when it is merely
     early. This is the handle that says "now", rather than sleeping and hoping.
     Six of Phase 4's subjects read that cache. */
  window.__v3Refresh = async () => {
    await Promise.all([refreshVoiceCache(), refreshHouseCache()]);
    return { houseCacheAgeMs: houseCacheAge() };
  };

  /* HOUSE-MIND S2: what each of the store's three consumers is holding for the
     weather, read at the consumer and not at the wire — a push that arrived and
     was never applied must read as the old value here. Read-only. */
  window.__v3HouseReadings = () => ({
    glance: houseSnapshot().weatherCondition,
    voice: voiceSnapshot({ lat: CITY.lat, lon: CITY.lon }).weather?.now?.condition?.label ?? null,
    field: weather?.now?.condition?.label ?? null
  });
  /* The calendar consumers (HOUSE-MIND S2's second half): where each one's
     last calendar reading came from, and what it made of it. Async because
     the briefing is pulled — this gathers once (a 5-min cache, as the glance's
     own gather). `from` is the live witness for personality, whose 6-hour
     cadence rules out counting its requests. */
  window.__v3HouseCalendar = async () => {
    // "evening": the same store keys as morning, without the weekday commute legs.
    const ctx = await gatherBriefingContext("evening").catch(() => null);
    const intent = window.__intent?.() ?? {};
    const personality = window.__personality?.() ?? {};
    return {
      briefing: { from: briefingStoreState().calendarFrom, today: (ctx?.calendar?.today ?? []).map((e) => e.title ?? e.summary ?? null) },
      intent: { from: intent.calendarFrom ?? null, events: intent.events ?? null },
      personality: { from: personality.calendarFrom ?? null, birthday: personality.birthdayName ?? null }
    };
  };

  /* Our testing, kept out of the household's numbers (core/probe.js). Call it
     before touching the live page; it lapses by itself after ten minutes. */
  window.__v3Probe = () => markProbe();
  window.__v3ProbeWindow = () => probeWindow();

  /* Mount any subject directly, optionally against an INJECTED snapshot.

     Two things this buys that the voice path cannot. It shows a subject on the
     kiosk without saying anything out loud at 11pm; and it makes a subject's
     rendering testable against a state the house does not currently have —
     a five-item shopping list, an empty day — without stubbing the entity cache
     and leaking that stub into every later assertion.

     It deliberately does NOT change depth. What mounted and what the surface
     decided to do about it are separate questions, and Phase 3 was the phase
     that proved conflating them hides real bugs. */
  window.__v3Subject = (id, slots = {}, snapshot = undefined) =>
    showSubject(
      { id, slots },
      snapshot === undefined ? voiceSnapshot({ lat: CITY.lat, lon: CITY.lon }) : snapshot
    );

  /* What the boot actually did, stage by stage. Separate from __v3() on
     purpose: __v3() reads twenty subsystems and any one of them could be the
     thing that is broken, so the question "what broke?" must not be asked
     through a handle that a broken subsystem can take down with it. */
  window.__v3Boot = () => bootReport();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot, { once: true });
} else {
  boot();
}
