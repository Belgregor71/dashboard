import { haPost } from "../ha/haRest.js";
import { createCoverageTracker, verdictFor } from "./motionCoverage.js";
import { noteCoverage, isAcknowledged } from "./unresolved.js";

// Watchdog: tracks per-feed freshness/failures, evaluates every minute, and
// pushes a phone notification (via HA notify) when a feed degrades or recovers.
// Two feed kinds:
//   heartbeat  — expected to succeed continuously while the kiosk runs;
//                flagged when the last success is older than staleMs.
//   on-demand  — only runs when used (snapshots, TTS, AI); staleness means
//                nothing, so flagged on consecutive failures instead.

const EVAL_INTERVAL_MS = 60_000;
const NOTIFY_AFTER_EVALS = 3; // problem must persist ~3 min before pushing
const RENOTIFY_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const QUIET_START_HOUR = 22; // no pushes 22:00–07:00; held until morning
const QUIET_END_HOUR = 7;

// A feed is "warn" past staleMs and escalates to "error" past 2× staleMs.
const FEEDS = {
  ha: { label: "Home Assistant", kind: "heartbeat", staleMs: 10 * 60 * 1000 },
  // Not a feed we call — a fact we read. Its value is diagnostic: when the
  // internet is down, weather + AI + news all fail SEPARATELY and the chip reads
  // like three unrelated faults. This names the one cause.
  wan: { label: "Internet", kind: "state", entity: "binary_sensor.archer_ax11000_wan_status", notify: false },
  motion: { label: "Motion events", kind: "heartbeat", staleMs: 24 * 60 * 60 * 1000 },
  // The house-wide canary above is satisfied by ANY camera firing, which is the
  // right question for a total outage and blind to a partial one. This feed
  // asks the per-camera question instead — see motionCoverage.js.
  motionCoverage: { label: "Motion coverage", kind: "coverage" },
  weather: { label: "Weather", kind: "heartbeat", staleMs: 45 * 60 * 1000 },
  /* The Bureau's warnings, read from Home Assistant. Dead 9-24 Dec 2026 while the sensor held
     "0 warnings", which reads as all clear. */
  bom: {
    label: "Weather warnings",
    kind: "bom",
    entity: process.env.BOM_WARNINGS_ENTITY_ID || "sensor.nudgee_warnings",
    staleMs: 60 * 60 * 1000
  },
  calendar: { label: "Calendar", kind: "heartbeat", staleMs: 2 * 60 * 60 * 1000 },
  cameras: { label: "Camera snapshots", kind: "on-demand", failThreshold: 3 },
  ai: { label: "AI briefings", kind: "on-demand", failThreshold: 2 },
  tts: { label: "Text-to-speech", kind: "on-demand", failThreshold: 2 },
  vision: { label: "Photo check", kind: "on-demand", failThreshold: 3 },
  commute: { label: "Commute times", kind: "on-demand", failThreshold: 3 },

  /* Watched since 2027-01, and NOT on the wall: getHealth() leaves them out, so what the wall
     shows did not change. The first three push to the phone; the rest are history only.
     `burstMs`: one page asks for many photos at once, and one blip must not read as many. */
  photos: { label: "Photo library", kind: "on-demand", failThreshold: 3, burstMs: 60_000, wall: false },
  // The agent posts the room's loudness every second, so its silence is the fault.
  mic: { label: "Microphone", kind: "heartbeat", staleMs: 5 * 60 * 1000, wall: false },
  stt: { label: "Speech-to-text", kind: "on-demand", failThreshold: 3, wall: false },
  plex: { label: "Plex", kind: "on-demand", failThreshold: 3, wall: false, notify: false },
  radar: { label: "Radar", kind: "on-demand", failThreshold: 3, wall: false, notify: false },
  fuel: { label: "Fuel prices", kind: "on-demand", failThreshold: 3, wall: false, notify: false },
  news: { label: "News", kind: "on-demand", failThreshold: 3, wall: false, notify: false },
  recipes: { label: "Recipes", kind: "on-demand", failThreshold: 3, wall: false, notify: false }
};
export const FEED_IDS = Object.freeze(Object.keys(FEEDS));
// An on-demand answer older than this says nothing about now.
const EVIDENCE_MS = 60 * 60 * 1000;

// Matches the eufy binary sensors the frontend popups key off — any one of
// these firing proves the whole eufy-ws → HA → dashboard pipeline is alive.
const MOTION_ENTITY_RE = /^binary_sensor\.\w+_(motion|person)_detected$/;
const DOORBELL_RING_ENTITY = "binary_sensor.doorbell_ringing";

const startedAt = Date.now();
const feedState = new Map(); // id → mutable state
const coverage = createCoverageTracker({ startedAt });

let haManager = null;
let haConnected = false;
let haLastEventAt = null;
let evalTimer = null;

function getFeedState(id) {
  let state = feedState.get(id);
  if (!state) {
    state = {
      lastSuccessAt: null,
      lastFailureAt: null,
      lastCountedAt: null,
      worked: 0,
      failed: 0,
      lastError: null,
      consecutiveFailures: 0,
      level: "ok",
      problemEvals: 0,
      notifiedAt: null,
      lastNotifyAt: null,
      pendingRecovery: false
    };
    feedState.set(id, state);
  }
  return state;
}

export function reportSuccess(feedId) {
  if (!FEEDS[feedId]) return;
  const state = getFeedState(feedId);
  state.lastSuccessAt = Date.now();
  state.worked += 1;
  state.consecutiveFailures = 0;
  state.lastError = null;
}

export function reportFailure(feedId, message) {
  if (!FEEDS[feedId]) return;
  const state = getFeedState(feedId);
  const now = Date.now();
  state.lastFailureAt = now;
  state.failed += 1;
  const sameBurst = state.consecutiveFailures > 0 && now - state.lastCountedAt < (FEEDS[feedId].burstMs ?? 0);
  if (!sameBurst) {
    state.consecutiveFailures += 1;
    state.lastCountedAt = now;
  }
  state.lastError = message || "unknown error";
}

function formatAge(ms) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

/**
 * Pure mapper for a `kind: "state"` feed — an HA binary_sensor read straight
 * across. Exported so the mapping is unit-testable without a live socket.
 *
 * The warn/error split is a real distinction, not hedging: `off` is the router
 * telling us the WAN is down, while unknown/unavailable means the router
 * integration itself is unreachable. Reporting the second as "internet is down"
 * would be a claim we cannot support — and it is the more likely state when HA
 * is the thing having a bad day.
 */
export function stateFeedLevel(entity, entityId = "sensor") {
  if (!entity) return { level: "warn", detail: `${entityId} not found` };
  if (entity.state === "on") return { level: "ok", detail: null };
  if (entity.state === "off") return { level: "error", detail: "internet is down" };
  return { level: "warn", detail: `router reports ${entity.state}` };
}

/**
 * How old the Bureau's answer is. The warnings sensor's own `response_timestamp` moves only when
 * the warning list changes (29 of 29 moves, 24 Dec 2026 - 2 Jan 2027), so a quiet list looked dead.
 * The newest stamp on ANY Bureau sensor says whether the integration is still answering. An
 * unavailable warnings sensor is aged from when it went, whatever the others say. A house without
 * the integration has nothing to report. Pure; exported for the spec.
 */
export function bomFeedLevel(entity, staleMs, now = Date.now(), states = []) {
  if (!entity) return { level: "ok", detail: null };
  const own = entity.attributes?.response_timestamp;
  const stamps = own
    ? [own, ...states.filter((s) => /Bureau of Meteorology/.test(s?.attributes?.attribution ?? "")).map((s) => s.attributes.response_timestamp)]
    : [entity.last_changed];
  const at = Math.max(...stamps.map((s) => Date.parse(s ?? "")).filter(Number.isFinite));
  if (!Number.isFinite(at)) return { level: "warn", detail: "no time on the last update" };
  const age = now - at;
  if (age <= staleMs) return { level: "ok", detail: null };
  return { level: age > staleMs * 2 ? "error" : "warn", detail: `no update for ${formatAge(age)}` };
}

/**
 * Is anyone home, according to a signal INDEPENDENT of the eufy lane?
 *
 * `person.*` is fed by HA's own device trackers, so it stays truthful when the
 * camera pipeline is the thing that is broken — which is the only case this is
 * consulted in. Tri-state on purpose: no person entities at all is "unknown",
 * not "away". See the warning on evaluate() in motionCoverage.js.
 */
export function occupancyFrom(states) {
  const people = (states || []).filter((entity) => entity?.entity_id?.startsWith("person."));
  if (!people.length) return "unknown";
  if (people.some((entity) => entity.state === "home")) return "home";
  // Every tracker reporting unknown/unavailable is not an empty house.
  if (people.every((entity) => entity.state === "not_home")) return "away";
  return "unknown";
}

function currentOccupancy() {
  if (!haManager?.getStates) return "unknown";
  try {
    return occupancyFrom(haManager.getStates());
  } catch {
    return "unknown";
  }
}

export function getMotionCoverage() {
  return coverage.evaluate({ occupancy: currentOccupancy() });
}

/** The coverage verdict over the cameras nobody has acknowledged; `full` if none are. */
export function unackedVerdict(cameras, full) {
  const unacked = cameras.filter((c) => !isAcknowledged(`camera-silent:${c.id}`));
  return unacked.length === cameras.length ? full : verdictFor(unacked);
}

function evaluateFeed(id) {
  const config = FEEDS[id];
  const state = getFeedState(id);
  const now = Date.now();

  if (id === "ha") {
    if (!haManager) return { level: "ok", detail: "HA disabled" };
    if (!haConnected) return { level: "error", detail: state.lastError || "disconnected" };
    // Connected but silent: HA emits state_changed constantly, so a quiet
    // socket past the threshold means a zombie connection.
    const sinceEvent = now - (haLastEventAt ?? startedAt);
    if (sinceEvent > config.staleMs) {
      return { level: "error", detail: `connected but no events for ${formatAge(sinceEvent)}` };
    }
    return { level: "ok", detail: null };
  }

  if (config.kind === "coverage") {
    if (!haManager) return { level: "ok", detail: "HA disabled" };
    const { level, detail, cameras } = coverage.evaluate({ now, occupancy: currentOccupancy() });
    /* The house remembers what it could not account for.
       Reconciled here rather than in motionCoverage.js because this is the one
       place evaluate() runs on a timer — the detector stays pure and the
       lifecycle stays in one place. Never throws into a health evaluation:
       a mystery that cannot be written down must not cost the health sweep. */
    try {
      noteCoverage(cameras, now);
    } catch (err) {
      console.warn("[health] recording unresolved coverage failed:", err.message);
    }
    /* An acknowledged camera is a known fault: off the glass, out of the
       self-heal loop, still in the per-camera table and still open in the
       store. Read AFTER noteCoverage so the store is current. A store that
       cannot be read acknowledges nothing — the fault shows. */
    try {
      return unackedVerdict(cameras, { level, detail });
    } catch (err) {
      console.warn("[health] reading acknowledgements failed:", err.message);
    }
    return { level, detail };
  }

  // A state feed mirrors an HA binary_sensor rather than tracking our own calls.
  if (config.kind === "state") {
    if (!haManager) return { level: "ok", detail: "HA disabled" };
    return stateFeedLevel(haManager.getState(config.entity), config.entity);
  }

  if (config.kind === "bom") {
    if (!haManager) return { level: "ok", detail: "HA disabled" };
    return bomFeedLevel(haManager.getState(config.entity), config.staleMs, now, haManager.getStates());
  }

  if (config.kind === "heartbeat") {
    if (id === "motion" && !haManager) return { level: "ok", detail: "HA disabled" };
    const reference = state.lastSuccessAt ?? startedAt;
    const age = now - reference;
    if (age > config.staleMs * 2) {
      return { level: "error", detail: `no success for ${formatAge(age)}` };
    }
    if (age > config.staleMs) {
      return { level: "warn", detail: `no success for ${formatAge(age)}` };
    }
    return { level: "ok", detail: null };
  }

  // on-demand
  if (state.consecutiveFailures >= config.failThreshold) {
    return {
      level: "error",
      detail: `${state.consecutiveFailures} consecutive failures — ${state.lastError || "unknown"}`
    };
  }
  return { level: "ok", detail: null };
}

/**
 * What can be SAID about a feed right now, for the record: healthy, warning, failing or unknown.
 * Not the same question as its level. A level starts at "ok" and stays there when nothing was ever
 * asked, when HA is off, or when a sensor does not exist; the wall is right to keep quiet then, and
 * a record that called it healthy would be inventing evidence. Pure; exported for the spec.
 */
export function historyState({ kind, level, state = {}, connected = true, present = true, upMs = 0, staleMs = 0, now = Date.now() }) {
  const said = { ok: "healthy", warn: "warning", error: "failing" }[level] ?? "unknown";
  if (kind === "link") return !connected && upMs < staleMs && !state.everConnected ? "unknown" : said;
  if (!connected || !present) return "unknown"; // it was HA's to tell, and HA is not telling
  if (kind === "on-demand") {
    const last = Math.max(state.lastSuccessAt ?? 0, state.lastFailureAt ?? 0);
    if (!last || now - last > EVIDENCE_MS) return "unknown";
  }
  // Nothing heard since this process started, and too soon to call that a fault.
  if (kind === "heartbeat" && !state.lastSuccessAt && !state.consecutiveFailures && said === "healthy") return "unknown";
  return said === "healthy" && state.consecutiveFailures > 0 ? "warning" : said;
}

/** Every feed's state for the record, and the calls made since the last look. Never throws: a feed
 *  that cannot be judged is unknown, and costs no other feed its answer. */
export function sampleFeeds(now = Date.now()) {
  const out = {};
  for (const [id, config] of Object.entries(FEEDS)) {
    const state = getFeedState(id);
    let said = "unknown";
    try {
      const viaHa = ["state", "bom", "coverage"].includes(config.kind) || id === "motion";
      const entity = config.entity ? haManager?.getState(config.entity) : null;
      // The whole verdict, not the wall's: a camera somebody acknowledged is still silent.
      const coverageNow = config.kind === "coverage" && haManager ? getMotionCoverage() : null;
      said = historyState({
        kind: id === "ha" ? "link" : config.kind,
        level: (coverageNow ?? evaluateFeed(id)).level,
        state: id === "ha" ? { everConnected: haLastEventAt !== null } : state,
        connected: id === "ha" || viaHa ? Boolean(haManager) && haConnected : true,
        present: coverageNow ? coverageNow.cameras.length > 0
          : config.entity ? Boolean(entity) && !(config.kind === "state" && !["on", "off"].includes(entity.state)) : true,
        upMs: now - startedAt,
        staleMs: config.staleMs,
        now
      });
      if (id === "ha" && !haManager) said = "unknown";
    } catch (error) {
      console.warn(`[health] ${id} could not be judged for the record:`, error?.message || error);
    }
    out[id] = { said };
    if (config.kind === "on-demand") {
      out[id].worked = state.worked;
      out[id].failed = state.failed;
      state.worked = state.failed = 0;
    }
  }
  return out;
}

export function inQuietHours(date = new Date()) {
  const hour = date.getHours();
  return hour >= QUIET_START_HOUR || hour < QUIET_END_HOUR;
}

export async function sendPush(title, message) {
  const service = process.env.HEALTH_NOTIFY_SERVICE;
  if (!service || !haManager) {
    // Not configured is a choice, not a failure — log it and treat as handled
    // so the evaluator doesn't retry (and re-log) every minute.
    console.warn(`[health] push skipped (no notify service): ${title} — ${message}`);
    return true;
  }
  try {
    await haPost(`/api/services/notify/${service}`, { title, message });
    return true;
  } catch (error) {
    console.error("[health] push failed:", error?.message || error);
    return false;
  }
}

async function handleTransitions(id, level, detail) {
  const state = getFeedState(id);
  const config = FEEDS[id];
  const now = Date.now();
  state.level = level;
  state.detail = detail;

  if (level === "ok") {
    state.problemEvals = 0;
    if (state.notifiedAt) state.pendingRecovery = true;
    state.notifiedAt = null;
    if (state.pendingRecovery && !inQuietHours()) {
      const sent = await sendPush("Dashboard recovered", `${config.label} is healthy again.`);
      if (sent) state.pendingRecovery = false;
    }
    return;
  }

  state.pendingRecovery = false;
  state.problemEvals += 1;
  const cooledDown = !state.lastNotifyAt || now - state.lastNotifyAt > RENOTIFY_COOLDOWN_MS;
  // `notify: false` feeds are shown, never pushed. The internet feed is the
  // reason this exists: a push travels HA → the companion app → the internet
  // that is, by hypothesis, down. Pretending to notify is worse than not.
  if (config.notify === false) return;
  if (state.problemEvals >= NOTIFY_AFTER_EVALS && !state.notifiedAt && cooledDown && !inQuietHours()) {
    const sent = await sendPush("Dashboard watchdog", `${config.label}: ${detail}`);
    if (sent) {
      state.notifiedAt = now;
      state.lastNotifyAt = now;
    }
  }
}

async function evaluateAll() {
  for (const id of Object.keys(FEEDS)) {
    try {
      const { level, detail } = evaluateFeed(id);
      await handleTransitions(id, level, detail);
    } catch (error) {
      // One feed that cannot be judged must not blind the watchdog to the feeds after it.
      console.error(`[health] ${id} could not be evaluated:`, error?.message || error);
    }
  }
}

export function getHealth() {
  const levels = { ok: 0, warn: 1, error: 2 };
  let overall = "ok";
  const feeds = Object.entries(FEEDS).filter(([, config]) => config.wall !== false).map(([id, config]) => {
    const state = getFeedState(id);
    // A state or coverage feed accumulates no history, so read it LIVE.
    // Otherwise a fresh boot — or a look between the one-minute eval ticks —
    // reports the "ok" default at exactly the moment someone is asking why
    // nothing is loading.
    const derived = config.kind === "state" || config.kind === "coverage" || config.kind === "bom";
    const view = derived ? evaluateFeed(id) : state;
    if (levels[view.level] > levels[overall]) overall = view.level;
    return {
      id,
      label: config.label,
      level: view.level,
      detail: view.detail || null,
      lastSuccessAt: state.lastSuccessAt,
      lastError: state.lastError
    };
  });
  return { overall, updatedAt: Date.now(), feeds };
}

const RESTAMP_WINDOW_MS = 100;
const RESTAMP_MIN_CAMERAS = 3;

/**
 * The motion heartbeat's seed from an HA states snapshot: the LATEST motion
 * `last_changed` that is not part of a re-stamp, or null. Pure; exported for
 * the spec.
 *
 * The heartbeat asks "is ANY camera delivering", so the newest timestamp is
 * the answer. It used to take whichever motion entity HA listed first. After
 * the 2026-10-22 restart that was the dead kitchen (silent 4 days) while the
 * driveway had fired 7 minutes earlier, and the feed read `error` until the
 * next live edge.
 *
 * A timestamp shared (within 100 ms) by 3+ distinct cameras is a reconnect
 * re-stamp, not an event (2026-09-04: five cameras inside 35 ms), and is
 * skipped. One camera's motion + person sensors flip together in ~20 ms, so
 * this counts CAMERAS, not entities.
 */
export function motionSeedFrom(states) {
  const stamps = [];
  for (const entity of states || []) {
    const id = entity?.entity_id;
    if (!id) continue;
    const m = /^binary_sensor\.(\w+)_(?:motion|person)_detected$/.exec(id);
    const camera = m ? m[1] : id === DOORBELL_RING_ENTITY ? "doorbell" : null;
    if (!camera) continue;
    const at = Date.parse(entity.last_changed || "");
    if (Number.isFinite(at)) stamps.push({ camera, at });
  }
  let best = null;
  for (const { at } of stamps) {
    const near = new Set(stamps.filter((s) => Math.abs(s.at - at) <= RESTAMP_WINDOW_MS).map((s) => s.camera));
    if (near.size >= RESTAMP_MIN_CAMERAS) continue;
    if (best === null || at > best) best = at;
  }
  return best;
}

function noteMotionEntity(entityId, stateValue, changedAt) {
  const isMotion = MOTION_ENTITY_RE.test(entityId) || entityId === DOORBELL_RING_ENTITY;
  if (!isMotion || stateValue !== "on") return;
  const state = getFeedState("motion");
  const ts = changedAt ?? Date.now();
  if (!state.lastSuccessAt || ts > state.lastSuccessAt) state.lastSuccessAt = ts;
  // The ring entity carries no camera name and is deliberately not counted: if
  // the doorbell's motion lane died while rings still worked, motion IS broken
  // and the divergence check should say so.
  coverage.noteEvent(entityId, ts);
}

export function startHealthService({ manager = null } = {}) {
  if (evalTimer) return;
  haManager = manager;

  if (haManager) {
    haConnected = haManager.getStatus().connected;

    haManager.on("status", (status) => {
      haConnected = Boolean(status.connected);
      if (haConnected) haLastEventAt = Date.now();
    });

    haManager.on("event", ({ eventType, data }) => {
      haLastEventAt = Date.now();
      if (eventType !== "state_changed") return;
      const newState = data?.new_state;
      if (newState?.entity_id) noteMotionEntity(newState.entity_id, newState.state, Date.now());
    });

    /* Seed the motion clocks from HA's snapshot so a server restart doesn't
       reset them — but ONLY where we have nothing of our own.
       ⚠ A snapshot arrives on every HA RECONNECT, not just at boot, and
       `last_changed` on a re-registered entity is an `unavailable` → `off`
       registry event. It proves the integration restarted; it is NOT evidence
       the pipeline delivered anything. Treating it as an on/off edge (which
       the comment here used to claim) let an HA restart reset the silence
       clock on cameras that had been dead for weeks — see seed()'s note in
       motionCoverage.js for the 2026-09-04 measurement.
       Note the asymmetry this restores: noteMotionEntity() below refuses
       anything that is not an `on` edge. The seed path now refuses to
       overwrite, which is the same rule for a source that cannot tell the
       difference. */
    haManager.on("snapshot", (states) => {
      for (const entity of states) {
        if (!entity?.entity_id) continue;
        const isMotion =
          MOTION_ENTITY_RE.test(entity.entity_id) || entity.entity_id === DOORBELL_RING_ENTITY;
        if (!isMotion) continue;
        const changed = Date.parse(entity.last_changed || "");
        if (!Number.isFinite(changed)) continue;
        // Seeds last-seen only, never the house event log — see seed()'s note.
        coverage.seed(entity.entity_id, changed);
      }
      const state = getFeedState("motion");
      if (!state.lastSuccessAt) {
        const seeded = motionSeedFrom(states);
        if (seeded !== null) state.lastSuccessAt = seeded;
      }
    });
  }

  evalTimer = setInterval(() => {
    evaluateAll().catch((error) => console.error("[health] evaluate failed:", error));
  }, EVAL_INTERVAL_MS);
  evalTimer.unref?.();
  console.log("[health] watchdog started");
}
