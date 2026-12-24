/* ═══ V3-SHARED-RUNTIME ═════════════════════════════════════════════════════
   Loaded by V3 (the wall). docs/design/V3-CUTOVER.md §1 · tests/v3-closure.spec.js
   ════════════════════════════════════════════════════════════════════════ */

/* A Home Assistant restart gives every camera sensor a fresh `last_changed` at once, and the
   wall read it as somebody at the door (2026-12-24 16:59: 19 sensors within 60 ms).
   Three or more cameras stamped together is a restart, not an event. The server's twin is
   motionSeedFrom (server/services/healthService.js). One camera's motion and person
   sensors do flip together, so this counts cameras. */
const WINDOW_MS = 100;
const MIN_CAMERAS = 3;

/** @param {Array<{slug: string, at: Date, live: boolean}>} events */
export function withoutRestamps(events) {
  return events.filter((e) => e.live ||
    new Set(events.filter((o) => Math.abs(o.at - e.at) <= WINDOW_MS).map((o) => o.slug)).size < MIN_CAMERAS);
}
