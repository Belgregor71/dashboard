/* ═══ V3-SHARED-RUNTIME ═════════════════════════════════════════════════════
   Loaded by V3 (the wall). The incumbent that shared it was retired 2026-10-03.
   `src/js/` is not the old dashboard — it is V3's runtime library. A cleanup
   that retires "the legacy tree" takes this file out from under V3 with it.
   docs/design/V3-CUTOVER.md §1 · guarded by tests/v3-closure.spec.js
   ════════════════════════════════════════════════════════════════════════ */

/* Which cast the page asks the server for, read per call so a flag flip holds
   from the next line. Here rather than in src/v3 because the briefing asks too. */

/* Anzac Day and Remembrance Day: the whole cast stands down and the plain house
   voice speaks, whatever the lane. The owner's rule, not a flag. */
export function memorialDay(now = new Date()) {
  const [month, date] = [now.getMonth(), now.getDate()];
  return (month === 3 && date === 25) || (month === 10 && date === 11);
}

/** `true` for Kath and Kim, "house" for the house AI, null for the plain voice. */
export function castAsk(now = new Date()) {
  if (!globalThis.window?.CONFIG?.features?.v3CastVoice || memorialDay(now)) return null;
  return globalThis.window.CONFIG.features?.v3HouseAiVoice ? "house" : true;
}
