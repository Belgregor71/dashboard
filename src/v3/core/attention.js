/* ═══════════════════════════════════════════════════════════════════════════
   ATTENTION — the house's own opinion about what is worth looking at, and
   (since 1.4) its permission to act on it.

   Steps 1.3–1.4 of docs/design/V3-MIGRATION.md. The decision layer runs here
   unchanged: `candidateSources` and `attentionEngine` are the incumbent's own
   modules, imported rather than reimplemented, because the migration audit found
   they are already DOM-free. What was missing was a way to hand them the house
   without a rendered page to scrape it out of — `houseSnapshot()` (1.2), fed by
   the HA stream (1.1).

   ── 1.4, and the correction the plan needed ──────────────────────────────────

   The plan describes 1.4 as mapping the queue's BANDS to depth: `must` → D1
   regardless, `should` → D1 on presence. There is no `band` field. Bands exist
   only as a documented score ladder in candidateSources.js —

       Interrupt 90–100 · High 70–89 · Medium 50–69 · Low 40–49

   — plus a real boolean, `interrupt`, on the candidates that carry it. So the
   rule is expressed against what the engine actually emits: `must` is
   `interrupt`, `should` is the High floor at 70. Everything at Medium and Low is
   the ordinary readout traffic — commute, now playing, tonight's menu, all
   scoring 40–42 on the live wall — and none of it earns the screen. A surface
   that lit up for "Chicken Fajitas" would be a surface nobody trusts.

   ── The inversion ────────────────────────────────────────────────────────────

   In 1.3 the presence mode was borrowed from the current depth, which was
   backwards on purpose and marked for inversion here. It is now taken from
   presence (1.5), and depth follows attention rather than leading it. That is
   the whole of what the plan means by "the house pushes you deeper".

   AMBIENT does useful work for free: `selectForMode` already filters an absent
   room to interrupt-only, so the "regardless of presence" half of the rule is
   the engine's own behaviour rather than a special case here.

   ── Depth 2, opened in Phase 2 ───────────────────────────────────────────────

   1.4 left the plan's "30 s dwell → D2" deliberately unbuilt, because
   `#spread-lattice` rendered EMPTY and `e3e9630` had already had to guard
   against entering SPREAD empty after it blacked the wall out mid-sentence. The
   composer removes that reason, so the dwell rule lands here now — with the
   guard kept as the actual condition rather than as a timer: the surface
   deepens only when `renderSpread()` HAS ALREADY PUT SOMETHING THERE. A null
   composition is not a slower fuse, it is simply no depth change.

   Note what does NOT gate the spread: the High band. Depth 1 is the house
   interrupting you and has to clear score 70, or the wall lights up for
   "Chicken Fajitas". Depth 2 is the opposite transaction — you stayed in the
   room for thirty seconds, so the house lays out the ordinary day. Low-band
   readouts are exactly what belongs there, and the person standing in front of
   it is the cause the room can see.

   ── Not fighting the voice ───────────────────────────────────────────────────

   Voice owns depth 2 and 3, and `deepen()` falls through to `sustain()` when the
   target is shallower than the current depth — which would silently re-arm a
   voice-held SUBJECT every 30 s and make it permanent. So attention only ever
   ACTS while the surface is at FIELD or GLANCE. The one exception is a spread
   this module opened itself: while the room keeps dwelling, that is sustained
   rather than allowed to cycle 2 → 1 → 0 → 2 under someone still standing
   there. `ownsDepth()` is what keeps the exception from becoming the trap —
   without it, `sustain()` at SUBJECT is exactly the forever-hold above.

   Recession is otherwise the depth module's: `setDepth` arms its own hold
   (SPREAD 45 s, GLANCE 90 s) and steps down one level when it expires. Two
   things are worth adding on top. Presence loss, which is faster than waiting
   out the hold. And the fact that a spread must recede INTO something: its
   dominant candidate is written to the glance cell as the spread is mounted, so
   the step down to GLANCE lands on the one line the spread was about instead of
   on two empty paragraphs.
   ═══════════════════════════════════════════════════════════════════════════ */

import { collectSources } from "../../js/services/candidateSources.js";
import { initAttentionEngine, getSelection } from "../../js/services/attentionEngine.js";
import { houseSnapshot } from "../../js/services/houseSnapshot.js";
import { get as getContext } from "../../js/core/contextStore.js";
import { MODE } from "../../js/services/attentionRank.js";
import { attentionWeights, learnedDeparture } from "../../js/core/routineRuntime.js";
import { heldNowcast } from "../../js/services/voiceSnapshot.js";
import { record } from "./feature-census.js";
import { DEPTH, deepen, sustain, setDepth, getDepth, getReason, onDepth } from "./depth.js";
import { dioramaSee } from "./diorama.js";
import { castSee } from "./cast-see.js";
import { stormRadarSee } from "./storm-radar.js";
import { wallLine } from "./cast.js";
import { initPresence, onPresence, isPresent, isDwelling } from "./presence.js";
import { renderSpread, spreadMounted, setSaidText, contextEnabled, quoteNode } from "./spread.js";
import { logGlance, itemName } from "./presentation-log.js";

/* The incumbent's focusHero tick, matched exactly. Not a number worth choosing
   independently: two surfaces asking the same engine at different rates would
   make any comparison between them meaningless while both are running. */
const TICK_MS = 30_000;

/* The High band floor from candidateSources.js. Also QUIET_MIN_SCORE in
   attentionRank.js, which is the same threshold for the same reason: this is the
   line between something worth surfacing and chatter. */
const HIGH_MIN_SCORE = 70;

/* The Medium band floor, also from candidateSources.js. Only ever used while
   someone is IN THE ROOM (see earnsGlance) — an empty room keeps the High bar.

   The 70 line exists so the wall does not light up for nobody. When the room is
   occupied that reason is spent: the house has an audience, and the audience is
   the visible cause the calm law asks for. Medium is "worth a glance if you are
   already here" — bin night, a rubbish collection, a real change in the day.
   ⚠ Low (40-49) STILL never earns the screen at any presence: commute, plex and
   tonight's menu are the day's readouts, permanently true, and a wall that
   surfaced those on every entry would be furniture inside a week. */
const MEDIUM_MIN_SCORE = 50;

const REASON_PREFIX = "attention:";

let last = null;
let timer = null;

/* ── Announced events ───────────────────────────────────────────────────────
   Phase 3. Things that HAPPEN — someone arriving, and whatever joins them —
   rather than things that are merely true. They enter the queue as ordinary
   candidates instead of writing the surface themselves, which is the whole
   point: an event that painted the glance cell directly would be a second
   author of a node the composer and the voice already share, and the ownership
   bug Phase 2 spent a spec on would come straight back in a third shape.

   Going through the queue means an announcement gets the ranking, the
   interrupt/High rule, the personality voice, quiet mode and the cooldowns for
   free — and, the part that matters most here, `expiresAt` decay. There is no
   timer in this list and nothing to tear down: a stale announcement is dropped
   by `rankQueue` the next time anything asks.
─────────────────────────────────────────────────────────────────────────── */
let announced = [];

const el = { cell: null, said: null, measured: null };

function modeForPresence() {
  if (isDwelling()) return MODE.DWELL;
  if (isPresent()) return MODE.GLANCE;
  return MODE.AMBIENT;
}

/* ── Ownership ──────────────────────────────────────────────────────────────
   Is the surface at its current depth because of us?

   ASKED, NEVER REMEMBERED. This was a flag maintained from an `onDepth`
   subscription until Phase 2's spec caught it lying: `sustain()` re-arms a depth
   WITHOUT CHANGING IT, so no listener fires, so a flag cannot see the moment the
   voice takes over a depth attention opened. The vocabulary card hit exactly
   that — it replaced the composer's lattice mid-conversation and the next
   30-second tick took the screen straight back off it, silently, with nothing
   thrown anywhere. The depth module's own reason cannot go stale this way.
─────────────────────────────────────────────────────────────────────────── */
function ownsDepth() {
  return String(getReason() ?? "").startsWith(REASON_PREFIX);
}

/* The bar this candidate has to clear. High (70) by default; Medium (50) while
   someone is in the room, behind `presenceEarnsMedium`.

   ⚠ Read PER CALL, never cached: presence changes between ticks and the whole
   point is that the bar moves with it. `isPresent()` is the same source
   `modeForPresence()` uses, so the bar and the mode can never disagree. */
function glanceBar() {
  const lowered = Boolean(globalThis.window?.CONFIG?.features?.presenceEarnsMedium);
  return lowered && isPresent() ? MEDIUM_MIN_SCORE : HIGH_MIN_SCORE;
}

/** Does this candidate earn the surface, or is it just the day's readouts? */
function earnsGlance(hero) {
  if (!hero) return false;
  return hero.interrupt === true || hero.score >= glanceBar();
}

/* ── The glance cell ────────────────────────────────────────────────────────
   Depth 1 has exactly one cell in index.html, and until 1.4 nothing but voice
   ever filled it — so a depth change would have revealed two empty paragraphs.
   This is not the composer: it writes the winning candidate's own text into the
   cell that already exists. `data-cell` is re-addressed to the candidate's
   source so the voice deixis highlight keeps working on whatever is up.
─────────────────────────────────────────────────────────────────────────── */
function renderGlance(hero) {
  if (!el.cell) return;
  logGlance(hero);   // HOUSE-MIND S6a; a no-op with v3PresentationLog off
  el.cell.dataset.cell = hero.source ?? "house";
  // Same length rule as the spread's dominant cell — css/type.css has carried
  // `.said[data-len="long"]` since V3 shipped and nothing ever set it, so a
  // 60-character line has been trying to hold 132px this whole time.
  setSaidText(el.said, wallLine(hero.text ?? ""));
  /* Depth 1's context line. `#glance-measured` has existed since V3 shipped and
     has only ever been blanked — so the one cell the house interrupts you with
     was a bare string with no label, the same defect the spread had. Same
     source as the spread's eyebrow (`sub`) and the same flag, so the two depths
     cannot disagree about what a thing is called.
     ⚠ `data-labelled`, not CSS alone: the node is the SECOND child of the cell,
     so the stylesheet has to lift it above the line to make it an eyebrow —
     and an unconditional `order: -1` would move the flex gap above the text and
     shift the flag-off wall by 16px. The attribute is what keeps flag-off
     identical rather than merely blank. */
  setLabel(el.cell, el.measured, contextEnabled() ? hero.sub : null);
  setQuote(hero.quote);
}

/* The away recap's quoted caption. Made and removed here rather than kept in
   index.html, so a wall with no quote has exactly the DOM it always had. */
function setQuote(text) {
  el.cell.querySelector(".cell__quote")?.remove();
  const node = quoteNode(text);
  if (node) el.cell.appendChild(node);
}

/** Write (or strip) a cell's eyebrow. Shared by the glance and its teardown so
 *  the class, the attribute and the text can never fall out of step. */
function setLabel(cell, node, text) {
  if (!node) return;
  const label = typeof text === "string" ? text.trim() : "";
  node.textContent = label;
  node.classList.toggle("cell__label", Boolean(label));
  if (cell) cell.toggleAttribute("data-labelled", Boolean(label));
}

function clearGlance() {
  if (!el.cell) return;
  setSaidText(el.said, "");
  setLabel(el.cell, el.measured, null);
  setQuote(null);
  logGlance(null);   // HOUSE-MIND S6a; a no-op with v3PresentationLog off
}

/* ── The incumbent's four candidate lanes, gated here too (audit F1b) ───────
   `commute`, `mediaCandidate`, `foldHomeTiles` and `cameraCandidate` each gate
   a lane on the incumbent — focusHero.js:120-123 hands that lane's inputs to
   collectSources as null when its flag is off — and until 2026-09-11 V3 read
   none of them. The lanes ran here unconditionally, so turning one off was not
   a rollback on the wall (docs/audit/F1-FLAG-CENSUS-2026-09-11.md).

   Same contract as the incumbent: the flag masks the lane's INPUTS on the copy
   handed to collectSources, and nothing else. ⚠ Not in houseSnapshot, where
   `robotCandidate`'s gate lives: the now-playing band, the media subject and the
   dinner panel read that same snapshot for themselves, and none of these four
   flags ever switched those off. The robot's data has no other reader.

   `commute` switches the whole commute module off on the incumbent; on V3 this
   lane IS the commute, so the same flag is the same switch. */
const LANE_GATES = [
  { flag: "commute", off: { commuteActive: false, commuteText: null } },
  { flag: "mediaCandidate", off: { nowPlayingActive: false, nowPlayingText: null, plexActive: false, plexText: null } },
  { flag: "foldHomeTiles", off: { menuActive: false, menuName: null } },
  { flag: "cameraCandidate", off: { cameraTriggerName: null, cameraTriggerAt: null } }
];

/* Read late, per call, never at module load — the same reason as every other V3
   flag helper: a module-level read can run before /js/config.js has set
   window.CONFIG and freeze the flag to off. An unreadable config reads as off. */
function flag(name) {
  return Boolean(globalThis.window?.CONFIG?.features?.[name]);
}

/** The snapshot as collectSources should see it: each lane whose flag is off
 *  carries no inputs. Pure, and never mutates `state`. */
export function laneState(state, isOn = flag) {
  let out = state;
  for (const gate of LANE_GATES) {
    if (!isOn(gate.flag)) out = { ...out, ...gate.off };
  }
  return out;
}

/**
 * One pass: read the house, score it, and act only if something earned it.
 *
 * Synchronous by construction. `houseSnapshot()` is a map lookup against the
 * live entity cache plus a prefetched HTTP cache, and `getSelection()` is the
 * engine's own synchronous read — the async half (the briefing context and the
 * AI phrasing) runs on the engine's internal 5-minute refresh, never here.
 */
/* HOUSE-MIND S4 (features.v3PredictDeparture): WHEN the departure card may
   appear. The learned time is used as a clock and nothing else — it never
   reaches the card's words (candidateSources.departureCandidate). null with
   the flag off, with nobody in the room, or below the routine's confidence
   bar (learnedDeparture returns null there). */
function departureState(now) {
  if (!flag("v3PredictDeparture")) return null;
  const at = learnedDeparture(now);
  if (at == null) return null;
  return {
    minutesToGo: at - (now.getHours() * 60 + now.getMinutes()),
    present: isPresent(),
    rain: heldNowcast()
  };
}

export function tickAttention(now = new Date()) {
  const state = houseSnapshot({ now });
  /* Announcements ride in as sources so the engine treats them exactly like
     anything the house derived for itself — same ranking, same phrasing, same
     gates. Pruned here as well as by rankQueue, or the list would grow for the
     lifetime of the page: dropping a candidate from the QUEUE does not drop it
     from the array it came out of, and this page runs for weeks. */
  announced = announced.filter((c) => c.expiresAt == null || c.expiresAt > now.getTime());
  /* `now` and the timely flag ride in with the rest of the state — see the
     window block in candidateSources.js for why the flag is passed rather than
     read there. The tick already owns a clock, so the windows and the queue's
     own expiry can never disagree about the moment. */
  const sources = [
    ...collectSources({
      ...laneState(state),
      now,
      timely: Boolean(globalThis.window?.CONFIG?.features?.timelyCandidates),
      /* Same reason as `timely`: candidateSources is import-free, so the flag
         rides in with the state rather than being read there. */
      bomSeverity: Boolean(globalThis.window?.CONFIG?.features?.bomWarningSeverity),
      departure: departureState(now)
    }),
    ...announced
  ];
  // The glass (journey.js) draws hail off this. Warned AND storming: a warning alone is only a forecast.
  const sky = getContext().weather;
  if (state?.hailWarned && (sky?.thunder || sky?.category === "storm")) document.documentElement.dataset.hail = "1";
  else if (globalThis.document) delete document.documentElement.dataset.hail;

  const mode = modeForPresence();
  /* The learned per-source nudge (routineRuntime, clamped −15…+10, ORDER only —
     never the displayed score). The incumbent's focusHero has always passed it;
     this tick never did, so the "routines tilt ranking" main.js promised was
     false on V3 (docs/design/HOUSE-MIND.md, S0). Flag-gated because it changes
     which candidate wins: off → null, exactly the call as it shipped. */
  const weights = flag("v3AttentionWeights") ? attentionWeights() : null;
  /* HOUSE-MIND S5a (features.v3EvidenceGate): a candidate that cannot name the
     reading it stands on, or whose reading has gone stale, is not ranked.
     Read per tick, so a flip needs no reload. Off → the call as it shipped. */
  const sel = getSelection({ sources, now, mode, weights, requireEvidence: flag("v3EvidenceGate") });

  const hero = sel.hero;
  const earned = earnsGlance(hero);

  let acted = null;

  /* ── Depth 2 ──────────────────────────────────────────────────────────────
     The dwell rule, and it is tried BEFORE depth 1 so that a tick which is going
     to reach the spread does not first flick the surface through the glance.

     Composed first and deepened only on a real composition: the lattice is
     never empty at the moment the depth flips, and that ordering is the whole
     guard — which is exactly why this is not a dwell timer.

     `sustain` rather than `deepen` when we are already there, because a person
     still in the room is a live cause and letting the 45 s hold expire under
     them would cycle the wall 2 → 1 → 0 → 2 for no reason they can see.

     TWO fences on that, and each one is a bug that was actually reachable.
     `ownsDepth()`, or sustaining a depth the voice opened becomes the forever-
     hold in the header. And `spreadMounted()`, because the vocabulary card takes
     this same lattice without the depth ever changing — the reason alone would
     still say "attention:spread" while the card is what is on the wall.
  ─────────────────────────────────────────────────────────────────────────── */
  let composition = null;
  const atOwnSpread = getDepth() === DEPTH.SPREAD && ownsDepth() && spreadMounted() !== null;
  if (mode === MODE.DWELL && (getDepth() <= DEPTH.GLANCE || atOwnSpread)) {
    composition = renderSpread(sel);
    if (composition) {
      // The spread recedes into its own dominant line rather than into two empty
      // paragraphs. Written before the depth change, same as below.
      renderGlance(composition.cells[0].candidate);
      if (atOwnSpread) sustain(`${REASON_PREFIX}spread`);
      else deepen(DEPTH.SPREAD, `${REASON_PREFIX}spread`);
      acted = composition.cells[0].id;
    } else if (atOwnSpread) {
      /* The house ran out of things to lay out while someone is still standing
         there. renderSpread has already emptied the lattice, so holding depth 2
         for the rest of its 45 s would be the blank-wall bug with a slower fuse.
         Step down onto the glance cell, which still carries the line this spread
         was about. */
      setDepth(DEPTH.GLANCE, `${REASON_PREFIX}spread-spent`);
    }
  }

  /* Act only from the shallow end. At SPREAD or SUBJECT the room is either
     mid-conversation or looking at one thing on purpose, and a 30 s tick has no
     business interrupting either. */
  if (earned && !composition && getDepth() <= DEPTH.GLANCE) {
    renderGlance(hero);
    // The reason is set BEFORE the depth listeners run, since setDepth
    // dispatches synchronously — and the reason is what ownership is read from.
    deepen(DEPTH.GLANCE, `${REASON_PREFIX}${hero.source}`);
    acted = hero.id;
  }

  last = {
    mode,
    present: isPresent(),
    dwelling: isDwelling(),
    depth: getDepth(),
    reason: getReason(),
    earned,
    // The bar the hero had to clear, so a "why didn't it show?" reading is one
    // number rather than an inference from present + flag + score.
    bar: glanceBar(),
    acted,
    owns: ownsDepth(),
    template: composition?.template ?? spreadMounted(),
    hero: hero ? { id: hero.id, source: hero.source, text: hero.text, score: hero.score, interrupt: hero.interrupt === true } : null,
    stack: sel.stack.map((c) => ({ id: c.id, source: c.source, score: c.score })),
    // stackOnly: S5d (arrival.js) tells a hot camera trigger from a stale one by it.
    queue: sel.queue.map((c) => ({ id: c.id, source: c.source, score: c.score, interrupt: c.interrupt === true, stackOnly: c.stackOnly === true })),
    sourceCount: sources.length,
    // S5a: what the evidence gate refused this tick, and why. Always [] with it off.
    dropped: sel.dropped ?? [],
    at: now.toISOString()
  };

  /* ── The feature census ───────────────────────────────────────────────────
     docs/AUGUST-IMPROVEMENTS.md §1. Read off the tick's OWN result rather than
     computed again, so this can change nothing about what the wall does: by the
     time it runs, every decision above is already made and written to `last`.

     A no-op until initFeatureCensus() has run — the flag lives in main.js.

     Three outcomes, and they are three different diagnoses that look identical
     from the floor of the kitchen:

       offered  the adapter produced a candidate at all. ZERO for a fortnight is
                the `bomWarning` case — dead upstream, and the wall could not say
                a storm was coming for weeks without anyone finding out.
       hero     it won the selection.
       shown    it actually reached the glass. `hero` without `shown` means the
                depth gate is eating it, which is a different bug from losing.
  ─────────────────────────────────────────────────────────────────────────── */
  for (const c of last.queue) record("attn", itemName(c), "offered");
  if (last.hero) record("attn", itemName(last.hero), "hero");
  /* ⚠ EVERY CELL OF A SPREAD IS ON THE GLASS, not just the dominant one, and
     reading `shown` off `acted` alone made a visible card look invisible.
     Measured on the live wall 2026-08-29: `tonights-menu` was mounted 996×234
     as the second cell of a `pair-note` — plainly there, in front of the room —
     while the census held `attn:tonightsMenu` at offered 143 / shown 0 and the
     report called it "alive, and pointless". `acted` is ONE id (cells[0], or
     the hero); spread.js mounts `composition.cells` in full, so that is the
     list this has to be read off.

     The census counts by SOURCE, so each id is resolved back to its candidate.
     The two branches are mutually exclusive above — a tick either composes a
     spread or renders the glance, never both — so nothing is double-counted. */
  const onGlass = composition ? composition.cells.map((cell) => cell.id) : acted ? [acted] : [];
  for (const id of onGlass) {
    const shown = sel.queue.find((c) => c.id === id);
    if (shown) record("attn", itemName(shown), "shown");
  }

  dioramaSee(onGlass.map((id) => sel.queue.find((c) => c.id === id)).filter(Boolean));
  castSee(onGlass.map((id) => sel.queue.find((c) => c.id === id)).filter(Boolean));
  stormRadarSee(onGlass.map((id) => sel.queue.find((c) => c.id === id)).filter(Boolean));

  return last;
}

/** The last selection, or null before the first tick. */
export function lastSelection() {
  return last;
}

/**
 * Put an event into the queue, and act on it now rather than up to 30 s from
 * now — the tick's cadence is right for things that are true and far too slow
 * for things that just happened.
 *
 * The candidate is an ordinary one and must carry `expiresAt`: an announcement
 * with no end is a claim about the present that becomes a lie, and there is no
 * timer here to clean it up. Callers that want it on the screen regardless of
 * whether anyone is in the room set `interrupt`.
 *
 * @returns the resulting selection, so the caller can see whether it landed.
 */
export function announce(candidate, now = new Date()) {
  if (!candidate?.id || !candidate.text) return null;
  // Replace rather than append on a repeat id: two arrivals for the same person
  // are one fact, not two, and the queue should not be able to hold both.
  announced = announced.filter((c) => c.id !== candidate.id);
  announced.push({ cooldownMs: 0, ...candidate });
  return tickAttention(now);
}

/** What is currently announced, for __v3(). */
export function announcements() {
  return announced.map((c) => ({ id: c.id, source: c.source, score: c.score, expiresAt: c.expiresAt ?? null }));
}

export function initAttention() {
  el.cell = document.getElementById("glance-cell");
  el.said = document.getElementById("glance-said");
  el.measured = document.getElementById("glance-measured");

  initPresence();

  // The engine's own init: the briefing/insight refresh on its 5-minute cycle,
  // plus __forceCandidate and __refreshAttention, which are how the queue is
  // driven over CDP on the kiosk. Both surfaces get the same debug handles.
  initAttentionEngine();

  /* Nothing is shown at the field, so nothing may be left there. Ownership is
     not tracked here any more — see ownsDepth() — because a flag maintained from
     this callback cannot see a `sustain()`, which is how the voice takes a depth
     over without changing it. */
  onDepth((next) => {
    if (next === DEPTH.FIELD) clearGlance();
  });

  /* The one recession worth adding: an empty room should not wait out a hold.
     Only from a depth this module opened — deeper than that is the voice's, and
     someone who walked out mid-answer will be receded by the hold soon enough.
     Straight to FIELD from either, because the cause for both was the person. */
  onPresence(({ present }) => {
    if (present) return;
    const ours = getDepth() === DEPTH.GLANCE || getDepth() === DEPTH.SPREAD;
    if (ours && ownsDepth()) setDepth(DEPTH.FIELD, "attention:absent");
  });

  tickAttention();

  // Init-once, per CLAUDE.md's kiosk discipline. There is no per-event path in
  // this module and so nothing to tear down symmetrically.
  if (!timer) timer = setInterval(() => tickAttention(), TICK_MS);
}
