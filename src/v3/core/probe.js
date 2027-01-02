/* THE TEST MARKER. While it is set, what the wall does is our testing and not
   the house using it: counts stop, dwell goes to its own total, and the wall's
   log labels its rows. The probe tools set it before they touch the page
   (scripts/kiosk/, `window.__v3Probe()` by hand).

   It clears itself, so a forgotten one cannot hide real use. It lives in
   sessionStorage because a probe often reloads the page half way through. */

const KEY = "v3Probe";
export const PROBE_MS = 10 * 60_000;

/** `{from, until}` in epoch ms; `{0, 0}` when nothing is being tested. */
export function probeWindow() {
  try {
    const [from, until] = String(globalThis.sessionStorage?.getItem(KEY) ?? "").split("-").map(Number);
    if (from > 0 && until > from && until - from <= 24 * 60 * 60_000) return { from, until };
  } catch { /* storage refused: nothing is marked */ }
  return { from: 0, until: 0 };
}

export function probing(now = Date.now()) {
  const { from, until } = probeWindow();
  return now >= from && now < until;
}

export function markProbe(now = Date.now()) {
  const from = probing(now) ? probeWindow().from : now;
  try { globalThis.sessionStorage?.setItem(KEY, `${from}-${now + PROBE_MS}`); } catch { /* as above */ }
  return probeWindow();
}
