import { haPost } from "../ha/haRest.js";
import { getHealth, getMotionCoverage, sendPush, inQuietHours } from "./healthService.js";
import { isAcknowledged } from "./unresolved.js";
import { getEufyStatus, reconnectEufyDriver } from "./eufyWs.js";

// Self-healing for the motion→wake→popup pipeline. The watchdog
// (healthService) detects degradation; this service repairs the two failure
// modes that have actually happened and that we can act on:
//
//   1. A camera's motion-detection switch turned off at the Eufy device
//      level (2026-07-04 root cause #1) — re-arm it via HA.
//   2. The eufy-security-ws driver losing its cloud push subscription
//      (2026-06-24..07-04 blackout) — disconnect/connect the driver over
//      the eufy-ws API to re-register push.
//
// The third historical failure (zombie HA websocket) already self-heals via
// the 30s heartbeat in server/ha/haWs.js.

const EVAL_INTERVAL_MS = 60_000;
const SWITCH_OFF_EVALS = 5;             // off for ~5 min before re-arming
const SWITCH_REARM_COOLDOWN_MS = 60 * 60 * 1000;
const EUFY_CHECK_EVERY_EVALS = 10;      // probe push lane every ~10 min
const EUFY_RECONNECT_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const EUFY_UNREACHABLE_NOTIFY_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const RECOVERY_LOG_MAX = 50;
const MAX_FUTILE_RECONNECTS = 3;        // per camera, then it is a job for a person

// Only cameras whose motion feeds the dashboard's wake/popup features.
// Indoor cams (piano room, tilt-pan) are deliberately off — do NOT add them.
//
// The type sub-switches are watched alongside the parent, and that is the whole
// point: found 2026-07-30 with switch.kitchen_motion_detection ON while every
// type beneath it except pet was OFF, so the kitchen sensors had been silent
// for 5 days and this service reported healthy the entire time. Re-arming the
// parent alone cannot restore human detection.
const DEFAULT_DETECTION_SWITCHES = [
  "switch.kitchen_motion_detection",
  "switch.kitchen_motion_detection_type_human",
  "switch.kitchen_motion_detection_type_human_recognition"
];

function watchedSwitches() {
  const raw = process.env.RECOVERY_DETECTION_SWITCHES;
  if (!raw) return DEFAULT_DETECTION_SWITCHES;
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

const recoveryLog = [];
let haManager = null;
let evalTimer = null;
let evalCount = 0;
const switchState = new Map(); // entityId → { offEvals, lastRearmAt }
let lastEufyReconnectAt = 0;
let lastEufyUnreachableNotifyAt = 0;
let eufyCheckInFlight = false;
// shortcut: in memory, so a dashboard restart grants three more tries; persist it if restarts make that noisy.
const futile = new Map(); // cameraId → { count, at } of reconnects made while it was silent

export function getRecoveryLog() {
  return recoveryLog;
}

function record(kind, action, ok, detail) {
  const entry = { at: Date.now(), kind, action, ok, detail };
  recoveryLog.unshift(entry);
  if (recoveryLog.length > RECOVERY_LOG_MAX) recoveryLog.pop();
  console.log(`[recovery] ${kind}: ${action} — ${ok ? "ok" : "FAILED"}${detail ? ` (${detail})` : ""}`);
  return entry;
}

async function notify(title, message) {
  // Recovery actions always happen; only the phone push respects quiet hours
  // (the action is also visible in /api/system/health and the server log).
  if (inQuietHours()) return;
  await sendPush(title, message);
}

// ── Guard 1: detection switches ────────────────────────────────

async function evaluateDetectionSwitches() {
  for (const entityId of watchedSwitches()) {
    const entity = haManager.getState(entityId);
    let state = switchState.get(entityId);
    if (!state) {
      state = { offEvals: 0, lastRearmAt: 0 };
      switchState.set(entityId, state);
    }

    if (!entity || entity.state !== "off") {
      state.offEvals = 0;
      continue;
    }

    state.offEvals += 1;
    if (state.offEvals < SWITCH_OFF_EVALS) continue;
    if (Date.now() - state.lastRearmAt < SWITCH_REARM_COOLDOWN_MS) continue;

    try {
      await haPost("/api/services/switch/turn_on", { entity_id: entityId });
      state.lastRearmAt = Date.now();
      state.offEvals = 0;
      record("detection-switch", `re-armed ${entityId}`, true);
      await notify(
        "Dashboard self-heal",
        `${entityId} was off for ${SWITCH_OFF_EVALS}+ minutes — turned it back on so motion wake keeps working.`
      );
    } catch (error) {
      record("detection-switch", `re-arm ${entityId}`, false, error?.message);
    }
  }
}

// ── Guard 2: eufy push lane ────────────────────────────────────

function feedLevel(id) {
  const feed = getHealth().feeds.find((f) => f.id === id);
  return feed?.level ?? "ok";
}

/**
 * Why this acts on `warn` while the house-wide canary needs `error`.
 *
 * The canary's error bar is 48h of TOTAL silence, which is right for a signal
 * that a quiet night legitimately trips. Divergence is a far stronger claim
 * before it says anything at all — the rest of the house busy, this camera
 * silent for 90+ minutes, and (for the kitchen) someone actually home. Waiting
 * for it to escalate would rebuild the delay that made the 2026-08-08 outage
 * a 22-hour one. The reconnect is seconds long and cooled down 6h either way.
 */
function silentCameras() {
  return getMotionCoverage().cameras.filter((c) => c.level !== "ok" && !isAcknowledged(`camera-silent:${c.id}`));
}

/**
 * Which silent cameras a reconnect has not already failed to bring back.
 *
 * "driver=true push=true" says the driver came back, not the camera: a reconnect can
 * read ok while the camera stays silent. So the camera is the judge. One that has
 * moved since its last reconnect is forgiven; one that has not after MAX_FUTILE_RECONNECTS is
 * left for a person. Mutates `tries` only to forgive. Exported for the spec.
 */
export function worthReconnecting(cameras, tries, now = Date.now()) {
  return cameras.filter((camera) => {
    const tried = tries.get(camera.id);
    if (tried && camera.silentMs < now - tried.at) tries.delete(camera.id);
    return (tries.get(camera.id)?.count ?? 0) < MAX_FUTILE_RECONNECTS;
  });
}

/** Count a reconnect against every camera that was silent for it. Exported for the spec. */
export function noteReconnect(cameras, tries, now = Date.now()) {
  for (const { id } of cameras) tries.set(id, { ...tries.get(id), count: (tries.get(id)?.count ?? 0) + 1, at: now });
}

/** Cameras to report as beyond a reconnect: out of tries, the last one had its full wait, not yet said. Exported for the spec. */
export function newlyGivenUp(cameras, tries, now = Date.now()) {
  return cameras.filter(({ id }) => {
    const tried = tries.get(id);
    if (!(tried?.count >= MAX_FUTILE_RECONNECTS) || tried.said || now - tried.at < EUFY_RECONNECT_COOLDOWN_MS) return false;
    tried.said = true;
    return true;
  });
}

async function evaluateEufyPushLane() {
  if (eufyCheckInFlight) return;
  eufyCheckInFlight = true;
  try {
    let status;
    try {
      status = await getEufyStatus();
    } catch (error) {
      // eufy-ws itself unreachable — the container is down or the Synology
      // is offline. Nothing to repair from here; make sure a human knows.
      if (Date.now() - lastEufyUnreachableNotifyAt > EUFY_UNREACHABLE_NOTIFY_COOLDOWN_MS) {
        lastEufyUnreachableNotifyAt = Date.now();
        record("eufy-push", "status probe", false, error?.message);
        await notify(
          "Dashboard watchdog",
          "eufy-ws is unreachable — motion events are down and this needs the Synology container restarted."
        );
      }
      return;
    }

    const canaryError = feedLevel("motion") === "error";
    const silent = silentCameras();
    const repairable = worthReconnecting(silent, futile);
    const coverageFault = repairable.length > 0;
    const givenUp = newlyGivenUp(silent, futile);
    if (givenUp.length) {
      const names = givenUp.map((c) => c.label).join(", ");
      record("eufy-push", `reconnecting did not bring back ${names}`, false, "no more tries; check the camera's own motion settings");
      await notify("Dashboard self-heal", `${names}: still no motion after ${MAX_FUTILE_RECONNECTS} reconnects, so I've stopped trying. Check the camera's own motion settings.`);
    }
    const pushDown = !status.pushConnected || !status.driverConnected;
    if (!pushDown && !canaryError && !coverageFault) return;
    if (Date.now() - lastEufyReconnectAt < EUFY_RECONNECT_COOLDOWN_MS) return;

    lastEufyReconnectAt = Date.now();
    // Named most-specific first: a driver reporting itself down explains
    // everything below it, and "some cameras stopped" is a sharper diagnosis
    // than "nothing has fired in two days".
    let reason = "motion canary stale";
    if (pushDown) reason = `driver=${status.driverConnected} push=${status.pushConnected}`;
    else if (coverageFault) reason = `${repairable.map((c) => c.label).join(", ")} silent`;
    record("eufy-push", "driver reconnect attempt", true, reason);

    try {
      const after = await reconnectEufyDriver();
      const ok = after.driverConnected && after.pushConnected;
      record("eufy-push", "driver reconnect result", ok, `driver=${after.driverConnected} push=${after.pushConnected}`);
      // A reconnect that did not connect says nothing about the cameras, so it is not held against them.
      if (ok) noteReconnect(silent, futile);
      await notify(
        "Dashboard self-heal",
        ok
          ? `Eufy push lane looked dead (${reason}) — the driver is reconnected. Whether the cameras are back shows at their next motion.`
          : `Eufy push lane looked dead (${reason}) — driver reconnect did NOT restore it; the eufy-ws container may need a restart or image update.`
      );
    } catch (error) {
      record("eufy-push", "driver reconnect", false, error?.message);
      await notify(
        "Dashboard self-heal",
        `Eufy push reconnect failed (${error?.message}) — the eufy-ws container likely needs attention.`
      );
    }
  } finally {
    eufyCheckInFlight = false;
  }
}

// ── Wiring ─────────────────────────────────────────────────────

export function startRecoveryService({ manager = null } = {}) {
  if (evalTimer || !manager) return;
  haManager = manager;

  evalTimer = setInterval(() => {
    evalCount += 1;
    evaluateDetectionSwitches().catch((e) => console.error("[recovery] switch eval failed:", e?.message));
    if (evalCount % EUFY_CHECK_EVERY_EVALS === 0) {
      evaluateEufyPushLane().catch((e) => console.error("[recovery] eufy eval failed:", e?.message));
    }
  }, EVAL_INTERVAL_MS);
  evalTimer.unref?.();
  console.log(`[recovery] self-heal started (switches: ${watchedSwitches().join(", ")})`);
}
