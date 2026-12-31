/* ═══════════════════════════════════════════════════════════════════════════
   SPREAD — depth 2, rendered.

   The DOM half of Phase 2, kept out of grammar.js and composer.js so both of
   those stay pure and node-testable. This file knows about elements; it makes no
   decisions. Every question of "what" and "where" was already answered before it
   is called.

   ── Two tenants, one lattice ─────────────────────────────────────────────────

   `#spread-lattice` is also written by vocabulary-card.js, which was depth 2's
   only tenant until now. They do not fight, and the reason is upstream: the
   attention tick only ever composes while the surface is at FIELD or GLANCE, so
   a voice-opened depth 2 is never overwritten mid-sentence. The card hands the
   node over explicitly by calling clearSpread() before it mounts.

   ── Why the signature, and why it is read out of the DOM ─────────────────────

   The tick runs every 30 s and re-composes while the room keeps dwelling. Naive
   re-rendering would replace every cell node each time, which re-triggers
   `@starting-style` and makes the whole spread fade in again — every 30 seconds,
   forever, for no reason the room can see. That is precisely what the calm law
   forbids. So a composition that resolves to the same template and the same
   candidates in the same order does not touch the DOM at all.

   The signature is derived from the mounted nodes rather than remembered in a
   module variable, because a remembered one can be right about a screen that is
   no longer there: the other tenant replaces these children without this file
   hearing about it, and a stale "nothing changed" would then leave the wrong
   thing on the wall with no error anywhere. Asking the DOM cannot be wrong.
   ═══════════════════════════════════════════════════════════════════════════ */

import { compose } from "./composer.js";
import { formatClock, progressOf } from "./media-rooms.js";
import { logSpread } from "./presentation-log.js";
import { stormRadarUp } from "./storm-radar.js";

/* modules/focusHero.js HERO_TIER_B_MAX. Inherited rather than chosen: the
   incumbent has been stepping the hero line down at 41 characters since Study
   02, and css/type.css already carries the matching `.said[data-len="long"]`
   rule — which, until now, nothing in V3 ever set. */
const SAID_LONG_MAX = 40;
const SEP = " · ";

function lattice() {
  return document.getElementById("spread-lattice");
}

/**
 * Set a said line, stepping the size down when it is too long to hold 132px,
 * and recording whether it ended up wrapping.
 * Exported because the glance cell needs exactly the same rule and there is no
 * reason for the two depths to disagree about when a line is long.
 *
 * ⚠ `data-wrapped` IS A LEGIBILITY FLAG, NOT A TYPOGRAPHIC ONE, and it is the
 * character count's admission that it cannot answer this. core/scrim.js solves
 * the scrim for the band where text lives and its comment assumes the dominant
 * line "bottom-aligns near y=0.32" — true of ONE line. A second line pushes the
 * top of the block to y=0.59, where the gradient has thinned to ~0.42 of the
 * solved opacity and is transparent outright by 0.88 BY DESIGN. No opacity
 * reaches it, so the scrim cannot be the answer and compose.css veils the layer
 * instead (`:has(.said[data-wrapped])`).
 *
 * Measured, not assumed: 132px holds 20 characters on one line and 96px holds
 * 28, so SAID_LONG_MAX at 40 lets a 35-character line wrap at BOTH sizes. That
 * is the case the sweep has been reporting at 1.59:1 — a count of characters
 * cannot know the width of the ones it counted.
 *
 * A Range's client rects are one per line box, which asks the renderer the
 * question directly rather than dividing heights and hoping. It costs a forced
 * layout, once per glance render, and the depths are hidden with `visibility`
 * rather than `display` — so the box is laid out and the answer is real even
 * when the depth is not the one on screen.
 */
export function setSaidText(node, text) {
  if (!node) return;
  /* Each " · " rides in its own span so markWrapped can turn the first one into
     the line break. textContent is unchanged, which voice.js compares against. */
  node.replaceChildren(...(fitEnabled() ? fitParts(String(text ?? "")) : String(text ?? "").split(SEP).flatMap((part, i) => {
    if (!i) return [part];
    const sep = document.createElement("span");
    sep.className = "said__sep";
    sep.textContent = SEP;
    return [sep, part];
  })));
  // With v3SaidFit on this is only the guess for a node not laid out yet (the
  // spread's fragment); markWrapped() replaces it with a measurement.
  if ((text ?? "").trim().length > SAID_LONG_MAX) node.dataset.len = "long";
  else delete node.dataset.len;
  markWrapped(node);
}

/**
 * Ask the renderer whether this line ended up on more than one line box, and
 * flag it if so. Split out of setSaidText because the two callers cannot both
 * measure at the moment they write.
 *
 * ⚠⚠ A DETACHED NODE CANNOT ANSWER THIS, AND THAT IS HOW THE SPREAD SHIPPED
 * WITH THE VEIL DEAD FOR A MONTH. `renderSpread()` builds every cell into a
 * DocumentFragment and mounts the lot with one `replaceChildren`, so at the
 * moment it called setSaidText the <p> had no parent at all — 0 client rects,
 * which this function correctly reads as "not laid out" and therefore never as
 * wrapped. `compose.css` has carried `.depth--spread:has(.said[data-wrapped])`
 * since the finding was first paid for; nothing has ever set the attribute
 * there, so a two-line 132px line in the spread has been sitting on bare
 * photograph the whole time.
 *
 * ⚠ AND THE SWEEP COULD NOT SEE IT. Until 2026-09-01 core/health.js announced
 * faults at score 72, which outranked the sweep' own three fixture candidates
 * and made "The internet' down." — twenty characters, one line — the dominant
 * cell of the 2-spread surface. The instrument was measuring a line that could
 * not wrap. Removing the announce is what put the fixture back and turned this
 * red. Ninth time a defect on this wall has been invisible to a textContent
 * read and obvious to a measurement.
 *
 * 0 rects still means "not laid out" (detached, or a spec' fragment), which is
 * not a wrapped line: guessing that it is would veil the photograph for a
 * screen that does not exist.
 */
export function markWrapped(node) {
  if (!node) return;
  delete node.dataset.sepBreak;   // measure the line as written, not as last broken
  if (fitEnabled() && lineCount(node)) {
    if (fitSaid(node) > 1) node.dataset.wrapped = "1";
    else delete node.dataset.wrapped;
    /* ⚠ MEASURED 2026-11-25: a glyph from a font subset not loaded yet (the em
       dash was the first) is laid out in the FALLBACK face, the real face lands a
       frame later, and "Bins tonight — recycling week." went from two lines at
       fit time to three on screen. `fonts.ready` awaited earlier does not cover
       a subset this line is the first to need. So fit once more when it lands,
       if the node still holds the same words. */
    if (globalThis.document?.fonts?.status === "loading") {
      const text = node.textContent;
      document.fonts.ready.then(() => {
        if (node.isConnected && node.textContent === text) markWrapped(node);
      });
    }
    return;
  }
  const lines = lineCount(node);
  if (lines > 1) node.dataset.wrapped = "1";
  else delete node.dataset.wrapped;
  /* A line that wraps anyway breaks AT its separator and drops the dot, rather
     than leaving "Shower or two ·" hanging on line one (type.css). Not if the
     break would cost another line: an early separator before a long tail. */
  if (lines > 1 && node.querySelector(".said__sep")) {
    node.dataset.sepBreak = "1";
    if (lineCount(node) > lines) delete node.dataset.sepBreak;
  }
}

/* ── Fit by measurement (features.v3SaidFit) ────────────────────────────────
   "Never a third line" was a 40-character count, and a count cannot know the
   width of the characters it counted: "Rain in about 75 min — 83% chance." (34)
   stayed at 132px and took THREE lines on the wall, 2026-11-25. So the renderer
   is asked, a rung at a time, and the first rung that holds two lines wins:
     132px → 132px broken at the dot → 96px → 96px broken at the dot.
   A line that still needs a third line at 96px is a copy (or cell-width)
   problem this file cannot solve without changing the words. It is marked
   `data-overfit` so a probe can find it, and left as written. A last rung that
   handed the tail after the dot to the 72px measured voice was built and
   MEASURED: head two lines + tail one or two came out as tall as the three
   lines it replaced, so it was a fix in name only and was taken out.
   textContent never changes (voice.js compares it): only spans and attributes.

   A number is glued to the word after it, so a break can never split a reading
   from its unit ("Rain in about 75" / "min — 83% chance." on the 96px rung).
   Dashes are NOT glued: that was built first, and the stills showed it forcing
   "Bins tonight — recycling week." down from 132px to 96px to avoid a dash at
   a line end, which is a conventional break. Owner's call, 2026-11-25. */
const MAX_LINES = 2;
const NUMBER = /(\d\S*) (\p{L}\S*)/u;

export function fitEnabled() {
  return Boolean(globalThis.window?.CONFIG?.features?.v3SaidFit);
}

/** Text nodes with each "number word" glued into one unbreakable span. */
function glued(part) {
  const out = [];
  let rest = part;
  let m;
  while ((m = NUMBER.exec(rest))) {
    if (m.index) out.push(rest.slice(0, m.index));
    const glue = document.createElement("span");
    glue.className = "said__glue";
    glue.textContent = m[0];
    out.push(glue);
    rest = rest.slice(m.index + m[0].length);
  }
  if (rest) out.push(rest);
  return out;
}

/** The flag-off parts, plus glued numbers; the first dot is marked because a
 *  glue span before it would take `:first-of-type` from it (type.css). */
function fitParts(text) {
  return text.split(SEP).flatMap((part, i) => {
    if (!i) return glued(part);
    const sep = document.createElement("span");
    sep.className = i === 1 ? "said__sep said__sep--first" : "said__sep";
    sep.textContent = SEP;
    return [sep, ...glued(part)];
  });
}

/* Visible line boxes only. A broken dot is a 0-height block, but a Range still
   reports a full-height line box for its text, so lineCount() would count it as
   a line of its own whenever the head before it wraps. A dot never sits alone on
   a line it did not share with text, so skipping dots loses no real line.
   Rows, not rounded tops: the cell enters on a transform, so two rects on ONE
   line can read 575.49 and 575.51 and round apart into two "lines". */
function fitLines(node) {
  const rects = [];
  for (const child of node.childNodes) {
    if (child.classList?.contains("said__sep")) continue;
    const range = document.createRange();
    range.selectNodeContents(child);
    for (const r of range.getClientRects()) if (r.width && r.height) rects.push(r);
    range.detach();
  }
  rects.sort((a, b) => a.top - b.top);
  let rows = 0;
  let last = -Infinity;
  for (const r of rects) if (r.top - last > r.height / 2) { rows++; last = r.top; }
  return rows;
}

/** Break at the first dot if that does not cost a line; returns the line count. */
function trySepBreak(node, lines) {
  if (!node.querySelector(".said__sep")) return lines;
  node.dataset.sepBreak = "1";
  const broken = fitLines(node);
  if (broken > lines) { delete node.dataset.sepBreak; return lines; }
  return broken;
}

function fitSaid(node) {
  delete node.dataset.overfit;
  let lines = 0;
  for (const long of [false, true]) {
    if (long) node.dataset.len = "long";
    else delete node.dataset.len;
    delete node.dataset.sepBreak;
    lines = fitLines(node);
    if (lines <= MAX_LINES) {
      if (lines > 1) trySepBreak(node, lines);
      return lines;
    }
    lines = trySepBreak(node, lines);
    if (lines <= MAX_LINES) return lines;
  }
  node.dataset.overfit = "1";
  return lines;
}

/* Line boxes, counted as distinct tops: a separator span adds rects of its own
   on the same line, so the rect count alone would call one line three. */
function lineCount(node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  const tops = new Set();
  for (const r of range.getClientRects()) if (r.width && r.height) tops.add(Math.round(r.top));
  range.detach();
  return tops.size;
}

/* ── The context line ───────────────────────────────────────────────────────
   The eyebrow above a cell's line: "Drive to work", "Lounge Room TV",
   "Tonight's menu". Owner's verdict on the glass, 2026-08-13 — "no context on
   most of the information". V3 rendered one bare string per cell, so a spread
   of readouts came out as "11 min · 18 min", "Colin from Accounts" and a
   floating quoted phrase: values with their labels removed, which reads as
   random words rather than as a screen.

   Flag-gated and default-off. Off is not "the label is blank", it is NO NODE —
   the flag-off DOM is the one that shipped before this, which is what makes the
   flag the rollback rather than a switch that leaves a gap in the layout.
─────────────────────────────────────────────────────────────────────────── */
export function contextEnabled() {
  // Per-call, never at module load: ES imports hoist above the point where
  // /js/config.js sets window.CONFIG, and this repo has paid for that read
  // being frozen to `undefined` three times.
  return Boolean(globalThis.window?.CONFIG?.features?.v3CellContext);
}

/* ── The cell's artwork ─────────────────────────────────────────────────────
   ⚠ THE GRADIENT RAN BACKWARDS, and this is the half that made it do so. Owner's
   report, 2026-08-23: "when moving into depth you actually get less information
   with only the title being displayed — although bigger text". Exactly right,
   and not a config accident: every cell here was an eyebrow and a single <p>,
   BY CONSTRUCTION, so the artwork the candidate has carried since the Tier-1a
   rich cards was discarded on the way in. Depth 0 had a picture and depth 2
   threw it away.

   It pays for itself twice. `cameraTriggerCandidate` has been carrying a
   snapshot in the same `image` slot for just as long, and the spread has been
   dropping that on the floor too — one fix, two surfaces.

   Flag-gated on `v3MediaRooms` alongside the depth-0 band, deliberately as ONE
   switch rather than two: they are one change to what depth means, and a
   rollback that restored the band but left the cells is a state nobody
   designed. Flag-off is NO NODE, not an empty one.
─────────────────────────────────────────────────────────────────────────── */
function artEnabled() {
  return Boolean(globalThis.window?.CONFIG?.features?.v3MediaRooms);
}

/** What the clock says for a cell, or null. Elapsed and remaining both, because
 *  depth 2 is where somebody is close enough to want the numbers — depth 0
 *  deliberately has none. */
export function clockLine(media) {
  const p = progressOf(media);
  if (!p) return null;
  const type = media?.contentType;
  const elapsed = formatClock(p.elapsed, type);
  const remaining = formatClock(p.duration - p.elapsed, type);
  if (!elapsed || !remaining) return null;
  return { elapsed, remaining };
}

/**
 * The artwork block for a cell, or null when the candidate has no picture.
 *
 * A record for music and a frame for everything else — the same two objects the
 * depth-0 band draws, for the same reason: a 16:9 still centre-cropped into a
 * circle reads as a rendering fault, and this repo has already shipped and
 * reverted that once.
 */
export function artNode(candidate) {
  if (!artEnabled()) return null;
  const src = candidate?.image;
  if (!src) return null;

  const media = candidate.media ?? null;
  const music = media?.kind === "music";
  const wrap = document.createElement("div");
  wrap.className = music ? "cell__disc" : "cell__frame";

  const img = document.createElement("img");
  img.alt = "";
  img.addEventListener("error", () => { img.dataset.blank = "1"; }, { once: true });
  img.src = src;

  if (music) {
    const plate = document.createElement("div");
    plate.className = "cell__plate";
    plate.appendChild(img);
    wrap.appendChild(plate);
    const spindle = document.createElement("div");
    spindle.className = "cell__spindle";
    wrap.appendChild(spindle);
  } else {
    const still = document.createElement("div");
    still.className = "cell__still";
    still.appendChild(img);
    wrap.appendChild(still);
  }

  /* The record turns at every depth — owner's call. Same negative-delay
     animation as the band, so the two can never disagree about how far through
     the track is, and same absence of a timer. */
  const p = progressOf(media);
  if (p) {
    wrap.dataset.timed = "1";
    wrap.style.setProperty("--dur", `${p.duration}s`);
    wrap.style.setProperty("--delay", `-${p.elapsed}s`);
    wrap.style.setProperty("--prog", String(p.fraction));
  }
  return wrap;
}

/** A quoted line (a camera's own words), or null. Shared with the glance. */
export function quoteNode(text) {
  const quote = typeof text === "string" ? text.trim() : "";
  if (!quote) return null;
  const node = document.createElement("p");
  node.className = "cell__quote measured";
  node.textContent = `“${quote}”`;   // textContent: a language model wrote it
  return node;
}

/** The eyebrow node for a cell, or null when there is nothing to label with. */
export function labelNode(text) {
  const label = typeof text === "string" ? text.trim() : "";
  if (!label || !contextEnabled()) return null;
  const node = document.createElement("p");
  node.className = "cell__label measured";
  node.textContent = label;   // textContent, never innerHTML — this is data
  return node;
}

/* ⚠ THE LABEL IS PART OF THE SIGNATURE. The tick re-composes every 30 s and
   skips the DOM write when the signature matches — so with the label outside
   it, flipping the flag on a live wall (or a candidate changing only its room)
   would leave the old label-less cells mounted until the candidate id itself
   changed. That is the shape of bug this repo calls "the flag looked shipped
   and changed nothing". */
function signatureOf(composition) {
  const cells = composition.cells.map(
    (c) => `${c.id}~${contextEnabled() ? (c.label ?? "") : ""}~${artEnabled() ? (c.candidate?.image ?? "") : ""}~${c.candidate?.quote ?? ""}`
  );
  return `${composition.template}|${cells.join("|")}`;
}

/** What is actually on the wall right now, in the same form. Null when this file
 *  is not the current tenant of the lattice. */
function mountedSignature(host) {
  const template = host.dataset.template;
  if (!template) return null;
  const cells = Array.from(host.children).map(
    // ⚠ The same fields, in the same order, as signatureOf() — a field on one
    // side only makes every tick a repaint (the quote did, 2026-11-20).
    (n) => `${n.dataset.cellId ?? ""}~${n.dataset.cellLabel ?? ""}~${n.dataset.cellArt ?? ""}~${n.dataset.cellQuote ?? ""}`
  );
  return `${template}|${cells.join("|")}`;
}

/**
 * Compose and mount depth 2.
 *
 * @returns the composition, or null when there is nothing legal to show — in
 *          which case the caller must NOT deepen. It is the same contract
 *          renderVocabularyCard() carries, and for the same reason.
 */
export function renderSpread(selection) {
  const host = lattice();
  if (!host) return null;

  const composition = compose(selection, {
    choreFirst: Boolean(globalThis.window?.CONFIG?.features?.v3ChoreFirst),
    tallTaken: stormRadarUp()
  });
  if (!composition) {
    clearSpread();
    return null;
  }

  const next = signatureOf(composition);
  if (next === mountedSignature(host)) {
    return composition;               // identical — leave the DOM alone
  }

  const frag = document.createDocumentFragment();
  for (const cell of composition.cells) {
    const node = document.createElement("div");
    node.className = `cell ${cell.className}`;
    // The deixis address, so a spoken reference lights the right rectangle.
    node.dataset.cell = cell.ref;
    node.dataset.cellId = cell.id;

    /* The eyebrow goes in FIRST — above the line it labels, which is what makes
       it read as a label rather than as a caption or a second fact. The cell is
       a column that justifies its content to the bottom, so both stay anchored
       in the band the scrim was solved for. */
    const eyebrow = labelNode(cell.label);
    if (eyebrow) {
      node.appendChild(eyebrow);
      node.dataset.cellLabel = cell.label;
    }

    const line = document.createElement("p");
    if (cell.voice === "said") {
      line.className = `said said--${cell.size}`;
      setSaidText(line, cell.text);
    } else {
      line.className = `measured measured--${cell.size}`;
      // textContent, never innerHTML — candidate text is data, and some of it
      // comes from a language model.
      line.textContent = cell.text;
    }

    node.appendChild(line);

    // The away recap's quoted caption, under its tally (away-recap.js). Only
    // that candidate carries `quote`, so every other cell is untouched.
    const quote = quoteNode(cell.candidate?.quote);
    if (quote) node.appendChild(quote);
    // Recorded as the candidate carries it, so signatureOf() always matches.
    if (cell.candidate?.quote) node.dataset.cellQuote = cell.candidate.quote;

    /* The clock, at the depth that earns it. Depth 0 shows no numbers at all —
       the ring and the rule carry the proportion there — so this is the first
       surface where the house says how far through it is. */
    const clock = clockLine(cell.candidate?.media);
    if (clock && artEnabled()) {
      const sub = document.createElement("p");
      sub.className = "cell__clock measured";
      sub.textContent = `${clock.elapsed} −${clock.remaining}`;
      node.appendChild(sub);
    }

    /* AFTER the text, so the DOM order is eyebrow → line → clock → picture and
       a screen reader gets the answer before the illustration. CSS places it. */
    const art = artNode(cell.candidate);
    if (art) {
      node.appendChild(art);
      node.dataset.cellArt = cell.candidate.image;
      node.dataset.hasArt = "1";
    }

    frag.appendChild(node);
  }

  stripCellImages(host);
  host.replaceChildren(frag);

  /* ⚠ MEASURED HERE, AFTER THE MOUNT, AND IT CANNOT BE DONE ANY EARLIER. Every
     cell above is built into a fragment, so the said line has no parent while
     it is being written and a Range over it reports zero line boxes — see
     markWrapped(). This is one forced layout per spread render, which happens
     only when the composition signature actually changes, and it is what the
     wrapped-line veil in compose.css has been waiting on.

     Re-measured rather than re-written: nothing here touches textContent, so
     this adds no second writer of a line the composer owns. */
  for (const line of host.querySelectorAll(".said")) markWrapped(line);

  host.dataset.template = composition.template;
  logSpread(composition.cells.map((cell) => cell.candidate));   // HOUSE-MIND S6a
  return composition;
}

/** Symmetric teardown. Called when depth 2 is left, and by the vocabulary card
 *  when it takes the lattice over. */
function stripCellImages(host) {
  for (const img of host.querySelectorAll("img")) img.removeAttribute("src");
}

export function clearSpread() {
  const host = lattice();
  if (!host) return;
  stripCellImages(host);
  host.replaceChildren();
  delete host.dataset.template;
  logSpread([]);   // HOUSE-MIND S6a; a no-op with v3PresentationLog off
}

/** The mounted template's name, or null. For __v3(). */
export function spreadMounted() {
  return lattice()?.dataset.template ?? null;
}
