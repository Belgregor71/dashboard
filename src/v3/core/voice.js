/* ═══════════════════════════════════════════════════════════════════════════
   V3 VOICE — the turn, and the two-way link between what is said and what is
   shown.

   The lanes themselves are not re-implemented here. Matching, answering and
   the snapshot are pure shared modules (services/localIntents, localAnswers,
   voiceSnapshot) already carrying the live surface. This file is only the V3
   half: which depth a turn lands on, which cells light, and what the light
   does while the house listens, thinks and speaks.

   ORDER OF LANES, and why the first one matters most:
     1. local  — pure, in-memory, ~0.015ms. No network.
     2. assist — HA's conversation agent, for anything that changes the house.
     3. converse — the Claude house-voice, for everything else.

   Lane 1 exists because the cascaded pipeline costs 2-4s and natural turn
   taking sits at 200-500ms. Every utterance answered locally is the difference
   between a house that answers and a device you wait on.
   ═══════════════════════════════════════════════════════════════════════════ */

import { matchIntent } from "../../js/services/localIntents.js";
import { record } from "./feature-census.js";
import { noteQuestion, noteCutOff } from "./people-counters.js";
import { arbiterState } from "../../js/core/arbiter.js";
import { answer } from "../../js/services/localAnswers.js";
import { prepareGoodnight } from "../../js/services/goodnight.js";
import { voiceSnapshot, houseDigest, couldBeAssist, rememberReply } from "../../js/services/voiceSnapshot.js";
import { learnedTimes } from "../../js/core/routineRuntime.js";
import { speak, silence, createSpeech, setSpeakingObserver } from "../../js/core/tts.js";
import { liveVoice } from "./cast.js";
import { castAsk } from "../../js/services/castAsk.js";
import { setPhase, setFailure, trackSpeech } from "./presence-light.js";
import { probing } from "./probe.js";
import { deepen, sustain, setDepth, getDepth, DEPTH } from "./depth.js";
import { activeSubject, clearSubject, showSubject } from "../subjects/index.js";
import { clipsAreOff } from "../subjects/dog-video.js";
import { renderVocabularyCard } from "./vocabulary-card.js";
import { setSaidText } from "./spread.js";
import { vetoCurrent, restoreLastVeto } from "./ground.js";
import { handleTimerIntent } from "./timers.js";
import { playMissTone, missTonesPlayed } from "./chime.js";
import { dogOccasion, OCCASIONS } from "./dog-occasion.js";
import { planFor } from "./dog-schedule.js";
import { programmeFor, playDogShow, stopDogShow } from "./dog-show.js";

const LINGER_MS = 8_000;
const DEIXIS_MS = 4_200;
/* ⚠ THE READOUT AND THE REPLY ARE TWO DIFFERENT LIFETIMES, and until now only
   the first of them had a timer. clearLinger's callback calls hideHeard(),
   which hides `el.heard` — the recogniser's readout — and nothing else. The
   house's own answer goes into `el.glanceSaid` through setSaidText(), which
   nothing here ever cleared, so the reply survived until the DEPTH receded to
   FIELD and attention.js's clearGlance() fired: HOLD_MS[GLANCE], 90 seconds,
   for a sentence that took four to say.

   That also fed back into recession. depthInhabited(GLANCE) in v3/main.js is
   literally "does #glance-said have text in it", so a stale reply kept depth 1
   looking occupied and stopped SPREAD and SUBJECT receding past it to the
   field.

   Twenty seconds is the owner's call and roughly a re-read: long enough to
   look up from the bench and take the sentence in a second time, short enough
   that the wall is a photograph again before you have wondered why it isn't. */
const REPLY_MS = 20_000;
/* ⚠ THE THREAD IS NOT THE READOUT, AND CONFLATING THEM COST THE HOUSE ITS
   MEMORY. LINGER_MS is a decision about the GLASS — how long "what I heard"
   stays legible after a reply, which is a couple of breaths. It was also, until
   now, the lifetime of the conversation itself: at eight seconds `history` was
   set to [] and the Assist conversation id dropped.

   Eight seconds of quiet is a pause, not the end of a conversation. Walking to
   the fridge, reading the reply, or thinking before the follow-up all erased
   the thread, so "and what about tomorrow?" arrived as a cold start against a
   server built to receive context.

   Five minutes is the boundary a person would recognise as the conversation
   being over. The wire is bounded independently by MAX_TURNS and again by the
   server's buildConverseMessages(), so a longer window costs no more tokens
   per turn — only the chance that the next thing said still belongs to the
   last thing said. */
const THREAD_MS = 5 * 60_000;
/* Matches voiceSession.js — 3 exchanges. The server bounds it again in
   buildConverseMessages(), so this is a courtesy to the wire, not the guard. */
const MAX_TURNS = 6;

let enabled = false;
let busy = false;
/* ── Latest wins (features.v3LatestWins) ────────────────────────────────────
   A request made while an older one is still being answered replaces it. The older
   turn sees the number has moved on at its next await and stops there.

   A change already sent to the house still happens. It just goes unannounced, and
   the new turn waits for it, so "undo that" cannot overtake the write it undoes. */
let turnGen = 0;
let turnAbort = null;     // drops the house-voice request, and with it any action not yet taken
let acting = null;        // settles when the change in flight has been answered
let saidLine = null;      // the line the turn in flight put on the glass
const ACT_WAIT_MS = 3_000;
let stream = null;
let lingerTimer = null;
let replyTimer = null;
let threadTimer = null;
let deixisTimer = null;
let consecutiveFailures = 0;
let coords = { lat: null, lon: null };
/* ── What was already said ──────────────────────────────────────────────────
   A turn is not the unit of conversation; the linger window is. "What's the
   weather" → "and tomorrow?" only works if the second utterance arrives with
   the first still attached, and BOTH upstreams take context — the converse
   lane as a rolling transcript, HA Assist as a conversation id it minted.
   V3 sent neither until now, so every follow-up was a cold start against a
   server that was already built to receive one.

   Both are cleared when the THREAD expires (THREAD_MS), not when the readout
   fades. Those were the same eight-second timer until 2026-08-15, which made
   the house's whole memory shorter than the pause before a follow-up.
─────────────────────────────────────────────────────────────────────────── */
let history = [];
let assistConversationId = null;

const el = {
  heard: null,
  glanceSaid: null,
  glanceMeasured: null
};

/* ── Deixis ─────────────────────────────────────────────────────────────────
   When the voice names something on screen, that thing answers. This is the
   cheapest idea in V3 and the one that most changes how it feels: it is the
   difference between a screen and a speaker in the same room, and one system.

   refs arrive from the answerers (or, later, from the model constrained to a
   closed vocabulary) and are matched against cells actually present. Unknown
   refs are dropped silently — a wrong highlight is worse than none.
─────────────────────────────────────────────────────────────────────────── */
function clearDeixis() {
  if (deixisTimer) {
    clearTimeout(deixisTimer);
    deixisTimer = null;
  }
  for (const cell of document.querySelectorAll('[data-ref="lit"]')) {
    delete cell.dataset.ref;
  }
}

function lightRefs(refs) {
  clearDeixis();
  if (!Array.isArray(refs) || refs.length === 0) return;
  let lit = 0;
  for (const ref of refs) {
    for (const cell of document.querySelectorAll(`[data-cell="${CSS.escape(String(ref))}"]`)) {
      cell.dataset.ref = "lit";
      lit++;
    }
  }
  if (lit === 0) return;
  // Always a timeout, never transitionend — those never fire while an ancestor
  // is display:none, which most of this surface is most of the time.
  deixisTimer = setTimeout(clearDeixis, DEIXIS_MS);
}

/* ── What the house heard ───────────────────────────────────────────────────
   Shown as MEASURED, not said: it is a readout of the recogniser, and
   attributing it to the house's own voice would misrepresent who is speaking.
─────────────────────────────────────────────────────────────────────────── */
function showHeard(text, failed = null) {
  if (!el.heard) return;
  el.heard.textContent = text;
  el.heard.hidden = false;
  if (failed) el.heard.dataset.failed = failed;
  else delete el.heard.dataset.failed;
}

function hideHeard() {
  if (!el.heard) return;
  el.heard.hidden = true;
  delete el.heard.dataset.failed;
}

/* ⚠ THIS WROTE `textContent` DIRECTLY UNTIL 2026-08-10, which meant the one
   line on the wall that matters most — what the house just SAID to someone
   standing in front of it — was the only said line in V3 exempt from the said
   rules. No `data-len`, so a 60-character answer tried to hold 132px; and no
   `data-wrapped`, so the veil that the wrapped-line contrast finding was fixed
   with did not come up under it. The contrast sweep caught the second half:
   after the veil landed, the glance measured 13.59:1 and the voice's own line
   on the very next surface still measured 1.97:1.

   🔑 A rule enforced by a helper is only enforced on the callers that use it.
   `renderGlance()` in attention.js is the other writer of this node and it goes
   through setSaidText; these two must not disagree about the same element. */
/* The request being answered, as `{ id, told }`; null for one that did not come
   from the microphone. The server times it: this only says when, and only once. */
let asked = null;

function tellAnswer(ask, spoken) {
  if (!ask || ask.told) return;
  ask.told = true;
  fetch("/api/voice/answer", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ turn: ask.id, spoken, ...(probing() && { test: true }) }),
    keepalive: true
  }).catch(() => {});
}

/** For the two places an answer is spoken from, and nothing else: a doorbell, a
 *  timer, the briefing or a video's own sound never comes through here. */
function answerAudio() {
  const ask = asked;
  return (audio) => {
    trackSpeech(audio);
    if (ask && !audio.excuse) audio.addEventListener("playing", () => tellAnswer(ask, true), { once: true });
  };
}

function say(text, refs, opts = {}) {
  const turn = turnGen;
  const settle = () => { if (turn === turnGen) setPhase("idle"); };
  saidLine = text;
  setSaidText(el.glanceSaid, text);
  lightRefs(refs);
  record("spoke", "voice", "said");
  // The sweep is driven by real playback position, so it arrives at the last
  // word rather than at a guess about it.
  return speak(text, { author: "voice", ...opts, onAudio: answerAudio() })
    .then(settle, settle);
}

function clearLinger() {
  if (lingerTimer) {
    clearTimeout(lingerTimer);
    lingerTimer = null;
  }
}

/** Put a FINISHED turn's lingering readout away now (core/overlay-priority.js:
 *  the door arrived). A live turn has no linger timer and keeps its transcript. */
export function clearHeard() {
  if (!lingerTimer) return false;
  clearLinger();
  hideHeard();
  clearDeixis();
  return true;
}

function clearReplyTimer() {
  if (replyTimer) {
    clearTimeout(replyTimer);
    replyTimer = null;
  }
}

/* Blank the house's own line, but ONLY if it is still the one we wrote.
   attention.js's renderGlance() writes this same node on its 30s tick, so a
   fire-and-forget clear would wipe an attention line that had already replaced
   the reply — the wall going blank for no reason the room can see. Comparing
   the text is what keeps the two writers of #glance-said from disagreeing. */
function clearReply(expected) {
  clearReplyTimer();
  if (!el.glanceSaid) return;
  if (typeof expected === "string" && el.glanceSaid.textContent !== expected) return;
  setSaidText(el.glanceSaid, "");
}

function clearThread() {
  if (threadTimer) {
    clearTimeout(threadTimer);
    threadTimer = null;
  }
}

function pushTurn(role, text) {
  if (typeof text !== "string" || !text.trim()) return;
  history.push({ role, text: text.trim() });
  if (history.length > MAX_TURNS) history = history.slice(-MAX_TURNS);
}

/* Called at EVERY exit from submit(), including the ones that answered
   nothing — an utterance the house could not act on is still something the
   person said, and dropping it makes the repair turn read as the first.

   The turns are recorded HERE rather than at the top of submit() for one
   load-bearing reason: the converse lane passes the current utterance as
   `text` alongside `history`, so pushing it early would send it twice. */
function endTurn(said, replied) {
  pushTurn("user", said);
  pushTurn("assistant", replied);

  // The glass settles on its own short timer: the readout and the highlight
  // are finished with once they have been read.
  clearLinger();
  lingerTimer = setTimeout(() => {
    lingerTimer = null;
    hideHeard();
    clearDeixis();
  }, LINGER_MS);

  /* The reply outlives the readout — you stop needing to see what you SAID
     well before you stop needing what you were TOLD — so it gets its own,
     longer timer rather than riding on the one above. Armed only when there
     was actually a reply: a turn that answered nothing left no line to clear,
     and blanking the node would take away whatever attention.js had put there.

     `replied` is captured so the clear can confirm the line is still ours. */
  clearReplyTimer();
  if (typeof replied === "string" && replied.trim()) {
    replyTimer = setTimeout(() => clearReply(replied), REPLY_MS);
  }

  // The conversation ends on its own, much later. Separate timer, separate
  // question — see THREAD_MS.
  clearThread();
  threadTimer = setTimeout(() => {
    threadTimer = null;
    history = [];
    assistConversationId = null;
  }, THREAD_MS);
}

/* ── The streamed reply ─────────────────────────────────────────────────────
   POSTs the turn and reads back sentences as the model writes them, handing
   each to the speech queue so the first is synthesised while the rest is
   still being generated.

   Not EventSource: that is GET-only and this turn carries a body. A POST plus
   a manual SSE parse is the whole difference.

   Returns the full reply, or null — and null means "fall back to the ordinary
   JSON route". A stream that dies
   halfway has already spoken part of an answer, so the caller must not simply
   retry it; see the guard at the call site.
─────────────────────────────────────────────────────────────────────────── */
async function converseStreamed(body, speech, signal) {
  let res;
  try {
    res = await fetch("/api/voice/converse", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, stream: true }),
      signal
    });
  } catch {
    return { reply: null, spoke: false };
  }
  if (!res.ok || !res.body) return { reply: null, spoke: false };

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let reply = null;
  let spoke = false;
  let toolFailed = false;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      // SSE frames are separated by a blank line. A partial frame stays in the
      // buffer until the rest of it arrives.
      let split;
      while ((split = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);

        const event = frame.match(/^event: (.+)$/m)?.[1];
        const data = frame.match(/^data: (.+)$/m)?.[1];
        if (!event || !data) continue;              // a heartbeat comment

        let payload;
        try { payload = JSON.parse(data); } catch { continue; }

        if (event === "chunk" && payload.text) {
          speech.push(payload.speaker ? { text: payload.text, voice: payload.speaker } : payload.text);
          spoke = true;
        } else if (event === "done") {
          reply = payload.reply ?? null;
          toolFailed = payload.toolFailed === true;
        } else if (event === "failed") {
          return { reply: null, spoke };
        }
      }
    }
  } catch {
    // The socket died mid-reply. Whatever was already spoken has been spoken.
    return { reply: null, spoke };
  }

  return { reply, spoke, toolFailed };
}

async function postJson(url, body, signal) {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal
    });
    return await res.json();      // 502 bodies carry the same shape
  } catch {
    return null;
  }
}

const vetoEnabled = () => Boolean(globalThis.window?.CONFIG?.features?.photoVeto);

/**
 * The one local intent that changes something, and the copy that reports it.
 *
 * Returns the line to speak, or null to fall through to the next lane — which
 * is the honest answer when the flag is off, when no photograph is on the
 * ground, or when there is nothing left to undo. A veto that hid nothing must
 * never SOUND like it hid something.
 *
 * ⚠ Register: this is memory-adjacent, so it keeps one light beat and no more.
 * The room is throwing away a photograph of its own life; a joke about it would
 * be the house being pleased with itself at the wrong moment (VOICE.md §8).
 *
 * @param {"photo.veto"|"photo.restore"} id
 * @returns {Promise<string|null>}
 */
async function handlePhotoVeto(id) {
  if (!vetoEnabled()) return null;

  if (id === "photo.restore") {
    const { restored } = await restoreLastVeto();
    if (!restored.length) return null;
    return restored.length > 1
      ? "Both of those are back — you'll see them again."
      : "Back it comes.";
  }

  const { hidden, pair } = await vetoCurrent();
  if (!hidden.length) return null;
  calendarUndoArmed = false;   // here too: a replaced turn never gets back to submit()
  return pair
    ? "Righto — both of those, gone for good."
    : "Righto — you won't see that one again.";
}

/* ── The list write lane ────────────────────────────────────────────────────
   docs/AUGUST-IMPROVEMENTS.md §3. The first thing this wall can change that is
   not its own state, and the first write in the repo that checks.

   ⚠⚠ EVERY LINE BELOW IS BUILT FROM THE SERVER'S RE-READ, never from the
   request having succeeded. `state` is what the list said after the write, and
   the word "added" is reachable from `confirmed` alone. That distinction is the
   whole feature: the house has already told this room that a light was on while
   it was off, because `runToolCall` treats a service call that did not throw as
   a thing that happened (docs/BACKLOG.md:722-729).

   ⚠ SILENCE IS A LEGITIMATE ANSWER, and which failures are silent is decided by
   whether the room NAMED a list. "Take bread off the shopping list" is
   unmistakably about the list, so every outcome including the failures is said
   out loud. "We got the milk" might be about anything, so when the list has no
   milk on it this returns null and the turn falls through to the next lane
   exactly as if nothing had matched — the same courtesy `handlePhotoVeto` pays
   a wall with no photograph on it. */

const listWritesEnabled = () => Boolean(globalThis.window?.CONFIG?.features?.voiceListWrites);

/* The two writable lists, and the depth-3 subject that renders each. Kept in
   step with WRITABLE_LISTS in server/services/listWrites.js — the server is the
   authority and refuses anything else, so a drift here costs a 400, not a write
   to the wrong list. */
const LIST_SUBJECT = { shopping: "shopping", household: "todo" };

async function sendJson(url, method, body) {
  try {
    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return await res.json();
  } catch {
    return null;
  }
}

const LIST_REQUEST = {
  "list.add": (list) => [`/api/lists/${list}/items`, "POST"],
  "list.complete": (list) => [`/api/lists/${list}/items/complete`, "POST"],
  "list.remove": (list) => [`/api/lists/${list}/items`, "DELETE"],
  "list.undo": () => ["/api/lists/undo", "POST"]
};

const countPhrase = (n, noun) => (n === 1 ? `1 ${noun}` : `${n} ${noun}s`);

/**
 * Speak what the list says, not what the write claimed.
 *
 * @param {{id: string, slots: object}} intent
 * @param {object} snap  the voice snapshot, used only to render the subject
 * @returns {Promise<string|null>} the line to speak, or null to fall through
 */
async function handleListWrite(intent, snap) {
  if (!listWritesEnabled()) return null;

  const { list = "shopping", item = "", named = false } = intent.slots ?? {};
  const [url, method] = LIST_REQUEST[intent.id](list);
  const turn = turnGen;
  const res = await sendJson(url, method, intent.id === "list.undo" ? undefined : { item });
  if (res?.state === "confirmed") calendarUndoArmed = false;
  if (turn !== turnGen) return null;   // written, but the glass belongs to a newer request

  // No response at all, or the lane is not armed on this box (403). Both mean
  // the house cannot act, and neither is a reason to invent a sentence.
  if (!res || !res.state) return null;

  const label = res.label ?? "list";
  const count = typeof res.count === "number" ? res.count : null;

  if (res.state === "confirmed") {
    /* The strongest confirmation this surface can give is the list itself, and
       the items it shows are the ones the server just read back — not the
       browser's entity cache, which has not heard about the change yet and
       would put a stale list on the glass under a sentence saying otherwise. */
    const which = LIST_SUBJECT[list] ?? "shopping";
    const key = which === "todo" ? "tasks" : "shopping";
    const shown = await showSubject(
      { id: "show.list", slots: { list: which } },
      { ...snap, todos: { ...(snap?.todos ?? {}), [key]: res.items ?? [] } },
      { author: "voice" }
    );
    if (shown) deepen(DEPTH.SUBJECT, `voice-${intent.id}`);

    if (intent.id === "list.undo") return `Back it goes — ${countPhrase(count ?? 0, "thing")} on the ${label}.`;
    if (intent.id === "list.add") return `${res.item} is on the ${label} — ${countPhrase(count ?? 0, "thing")} now.`;
    return count === 0
      ? `${res.item} is off the ${label} — nothing left on it.`
      : `${res.item} is off the ${label} — ${countPhrase(count, "thing")} left.`;
  }

  // Everything below is a failure, and an unnamed list means it may not have
  // been a list sentence at all.
  if (!named) return null;

  if (res.state === "no-such-item") return `There's no ${item} on the ${label}.`;
  if (res.state === "ambiguous") return `More than one thing matches ${item}.`;
  if (res.state === "nothing-to-undo") return null;
  if (res.state === "not-on-list") {
    return count === 0
      ? `That didn't take — the ${label} is still empty.`
      : `That didn't take — the ${label} still has ${countPhrase(count ?? 0, "thing")}.`;
  }
  return `I can't reach the ${label} right now.`;
}

/* ── The calendar write lane ────────────────────────────────────────────────
   docs/research/FIELD-SCAN.md round 2, #8 (features.v3VoiceCalendarAdd).
   "Add dentist to the calendar on Tuesday at 3" goes onto the shared iCloud
   Home calendar the family's phones show — saved at once, then said back with
   the DATE, because a misheard day is the mistake that matters and naming it
   is what makes it audible. "Undo that" takes it off again (owner's call,
   2026-10-24: the agent cannot hear a "yes" without the wake word).

   ⚠ THE SAME RULE AS THE LIST LANE ABOVE: every line is built from what the
   server READ BACK from iCloud, and "is on the calendar" is reachable from
   `confirmed` alone. The calendar was always named, so failures are spoken. */

/* A bare "undo that" means whichever change happened last. Armed by a saved
   event and disarmed by any other write, so it never reaches past a list change
   to delete an event the room has moved on from. */
let calendarUndoArmed = false;

const CAL_WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const CAL_MONTHS = ["January", "February", "March", "April", "May", "June", "July",
  "August", "September", "October", "November", "December"];
const CAL_HELP = "Try: add the dentist to the calendar on Tuesday at 3.";

const nth = (n) => {
  if (n % 100 >= 11 && n % 100 <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
};

/** "today", "tomorrow", "Tuesday the 27th", or "Saturday 14 November". */
export function calendarDayPhrase(day, now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const offset = Math.round((new Date(day.getFullYear(), day.getMonth(), day.getDate()) - today) / 86_400_000);
  if (offset === 0) return "today";
  if (offset === 1) return "tomorrow";
  const name = CAL_WEEKDAYS[day.getDay()];
  if (offset > 1 && offset < 7) return `${name} the ${nth(day.getDate())}`;
  const year = day.getFullYear() === now.getFullYear() ? "" : ` ${day.getFullYear()}`;
  return `${name} ${day.getDate()} ${CAL_MONTHS[day.getMonth()]}${year}`;
}

/** "3 pm", "10:30 am", "midday". */
export function calendarTimePhrase(d) {
  const h = d.getHours();
  const m = d.getMinutes();
  if (h === 12 && m === 0) return "midday";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "am" : "pm"}`;
}

/** What the calendar now holds, as a sentence. Read off the server's re-read. */
function savedLine(res, now = new Date()) {
  const where = `the ${res.calendar ?? "Home"} calendar`;
  if (res.allDay) {
    const [y, mo, d] = String(res.date).split("-").map(Number);
    return `${res.title} is on ${where} for ${calendarDayPhrase(new Date(y, mo - 1, d), now)}.`;
  }
  const start = new Date(res.start);
  return `${res.title} is on ${where} for ${calendarDayPhrase(start, now)} at ${calendarTimePhrase(start)}.`;
}

/**
 * @param {{id: string, slots: object}} intent  cal.add
 * @returns {Promise<string|null>} the line to speak, or null with the flag off
 */
async function handleCalendarAdd(intent) {
  if (!flag("v3VoiceCalendarAdd")) return null;
  const s = intent.slots ?? {};
  if (s.problem === "day") return `What day is that for? ${CAL_HELP}`;
  if (s.problem === "title") return `What should I call it? ${CAL_HELP}`;
  if (s.problem === "time") return "I didn't catch the time. Say it again with the time, like at 3 pm.";
  if (s.problem === "heard") return `I didn't catch all of that. ${CAL_HELP}`;

  const [y, mo, d] = s.date.split("-").map(Number);
  let body = { title: s.title, date: s.date };
  if (s.time) {
    const [hh, mm] = s.time.split(":").map(Number);
    const start = new Date(y, mo - 1, d, hh, mm);
    body = { title: s.title, start: start.toISOString(), end: new Date(start.getTime() + s.minutes * 60_000).toISOString() };
  }

  const res = await sendJson("/api/calendar/events", "POST", body);
  if (res?.state === "confirmed") {
    calendarUndoArmed = true;
    return savedLine(res);
  }
  if (res?.state === "not-saved") return `That didn't save. Nothing's gone on the ${res.calendar ?? "Home"} calendar.`;
  return "I can't reach the calendar right now.";
}

/**
 * @param {boolean} named  the room said "calendar"/"event"; a bare "undo that"
 *                         with nothing to undo falls through instead
 * @returns {Promise<string|null>}
 */
async function handleCalendarUndo(named) {
  if (!flag("v3VoiceCalendarAdd")) return null;
  const res = await sendJson("/api/calendar/events/undo", "POST", {});
  if (res?.state === "removed") {
    calendarUndoArmed = false;
    return `${res.title} is off the ${res.calendar ?? "Home"} calendar.`;
  }
  if (res?.state === "nothing-to-undo") {
    calendarUndoArmed = false;
    return named ? "There's nothing I added to take off the calendar." : null;
  }
  if (res?.state === "still-there") return `${res.title} is still on the calendar. I couldn't take it off.`;
  return named || calendarUndoArmed ? "I can't reach the calendar right now." : null;
}

/* ── Goodnight ──────────────────────────────────────────────────────────────
   The second `action.*` the house can be told to DO, and the one the cutover
   dropped. `localIntents.js` has matched "goodnight" since long before V3, and
   services/vocabulary.js lists it in ALWAYS_TRUE — so the wall's own "what can
   I say" card has been advertising it all along. What it reached was `answer()`,
   which has no `action.*` case by design (the coverage test in local-voice.spec
   exempts them precisely because they are the SURFACE's job), so every "night
   night" fell through to Assist and then to the model, and the house had a
   pleasant chat about bedtime instead of turning the lights off.

   Third instance of the same cutover defect as initMemoryRuntime /
   initRoutineRuntime / initRecipePanel: the behaviour was never broken, it was
   never wired. Here the only caller was voiceCommands.js's dispatch table.

   ⚠ SLOWER THAN AN ORDINARY REPLY, on purpose. 0.88 is the incumbent's rate and
   it is the whole register of the moment — a goodnight delivered at the pace of
   a commute readout is the house failing to notice what time it is. Note it
   changes the TTS cache key (sha256(text::rate)), which is correct: this line
   is a different utterance from the same words said briskly.
─────────────────────────────────────────────────────────────────────────── */
const GOODNIGHT_RATE = 0.88;

/**
 * Returns the line to speak, or null to fall through to the next lane — which
 * is only the flag being off. Everything downstream of that is non-fatal by
 * construction: the scene swallows its own failure, and a calendar that could
 * not be read produces a goodnight that says nothing about tomorrow rather than
 * one that claims tomorrow is empty.
 *
 * @returns {Promise<string|null>}
 */
async function handleGoodnight() {
  if (!flag("v3Goodnight")) return null;
  return prepareGoodnight();
}

/* "Show me the dogs" (features.v3DogVoice — the matcher already declined the
   sentence when it is off). Today's occasion comes from the live schedule when
   it is armed, since only it knows the birthdays; else the calendar alone. The
   show is STARTED, never awaited: it runs ~40 s and the turn must end with the
   line. A second ask replaces a running show rather than queueing behind it. */
const DOG_LINES = {
  pair: "Cue the talent — here come Benji and Teddy!",
  benji: "Benji, you're on!",
  teddy: "Teddy, you're on!"
};

function handleDogShow(intent) {
  const dog = intent.slots?.dog;
  const today = globalThis.window?.__dogSchedule?.state?.().today?.occasion ?? planFor(new Date()).occasion;
  stopDogShow();
  dogOccasion.hide();
  const programme = programmeFor(OCCASIONS, today, dog ? [dog] : undefined);
  playDogShow({ ...programme, show: dogOccasion.show });
  return DOG_LINES[dog ?? "pair"];
}

/**
 * One turn. Returns { handled, lane }.
 */
export async function submit(text, { source = "unknown", speaker = null, id = null } = {}) {
  const clean = String(text ?? "").trim();
  if (!enabled || !clean) return { handled: false };
  const replacing = busy;
  if (replacing && !flag("v3LatestWins")) return { handled: false, reason: "busy" };

  /* Speaker ID. Read only with the flag on, and only as a string the server
     already vetted against the household (routes/voice.js knownSpeaker). Off,
     or absent, `who` is null and nothing below this line sees a speaker. */
  const who = flag("v3SpeakerId") && typeof speaker === "string" && speaker ? speaker : null;

  busy = true;
  const turn = ++turnGen;
  const ask = asked = Number.isInteger(id) ? { id, told: false } : null;
  turnAbort?.abort();
  const { signal } = turnAbort = new AbortController();
  /** Every await below goes through this, so a replaced turn does nothing more. */
  const live = async (promise) => {
    const value = await promise;
    if (turn !== turnGen) throw new Error("replaced");
    return value;
  };
  /** The same, for one that changes something. */
  const act = (promise) => {
    const settled = promise.then(() => {}, () => {}).then(() => { if (acting === settled) acting = null; });
    acting = settled;
    return live(promise);
  };
  clearLinger();
  /* The previous turn's reply clear, too. clearReply() would refuse to blank a
     line it did not write, so this is belt-and-braces rather than the guard —
     but leaving a stale timer armed across a turn is how the linger bugs above
     started, and this one is cheap to disarm. */
  clearReplyTimer();
  // Both timers, or a thread reset armed by the PREVIOUS turn fires partway
  // through this one and empties `history` while the follow-up is in flight —
  // which is the exact failure this separation exists to fix, arriving by a
  // different door. endTurn() re-arms both.
  clearThread();
  silence();                       // barge-in: a new turn cancels the old reply
  showHeard(clean);
  sustain("voice");
  if (replacing) {
    setPhase("thinking");
    if (saidLine) clearReply(saidLine);
    // Nothing mounted may mean something still being built: this cancels it.
    if (!activeSubject()) {
      clearSubject();
      if (getDepth() === DEPTH.SUBJECT) setDepth(DEPTH.GLANCE, "voice-replaced");
    }
  }
  saidLine = null;

  try {
    if (acting) {
      await live(Promise.race([acting, new Promise((resolve) => setTimeout(resolve, ACT_WAIT_MS))]));
    }
    // ── Lane 1: local ───────────────────────────────────────────────────────
    const intent = matchIntent(clean);
    if (intent) {
      /* Feature census (docs/AUGUST-IMPROVEMENTS.md §1). A no-op until
         initFeatureCensus() has run. Recorded on the MATCH rather than on the
         reply, because the two failures are different: an id that never matches
         is a regex nobody's phrasing reaches, and an id that matches but never
         answers is a lane that goes quiet — and only the first one is invisible
         from every other instrument in the repo. */
      record("intent", intent.id, "matched");
      // S6b: a question on the topic of something the wall just showed.
      noteQuestion(intent.id);
      const snap = who ? { ...voiceSnapshot(coords), speaker: who } : voiceSnapshot(coords);

      /* The photograph veto. Handled before the answerers because it ACTS: the
         other local intents all read state and describe it, and this one is the
         only place a spoken sentence changes what the wall will show tomorrow.

         ⚠ Falls through rather than replying when there is nothing to hide —
         the flag is off, or no photograph is on the ground. "Not this one" said
         to a wall with no picture on it is far more likely to be about
         something else, and pretending otherwise would answer the wrong
         question with a confident sentence. */
      if (intent.id.startsWith("timer.") || intent.id === "reminder.set") {
        /* Timers (features.voiceTimers). The same fall-through bargain the
           veto makes: null means "not ours after all" — a bare "stop" with
           nothing ringing is about the music — and the turn goes on to Assist.
           An EMPTY string is the opposite: handled, and the right reply is
           silence, because the thing that was asked for was quiet. */
        const spoken = handleTimerIntent(intent);
        if (spoken !== null) {
          if (spoken) {
            setPhase("speaking");
            await live(say(spoken));
            rememberReply(spoken);
          } else {
            setPhase("idle");
          }
          consecutiveFailures = 0;
          endTurn(clean, spoken || undefined);
          return { handled: true, lane: "local" };
        }
      } else if (intent.id === "cal.add" || intent.id === "cal.undo") {
        const spoken = intent.id === "cal.add"
          ? await act(handleCalendarAdd(intent))
          : await act(handleCalendarUndo(true));
        if (spoken) {
          setPhase("speaking");
          // Visible while it is said: the line names a day and a time, and
          // hearing a time without seeing it written is what this surface is for.
          deepen(DEPTH.GLANCE, `voice-${intent.id}`);
          await live(say(spoken));
          rememberReply(spoken);
          consecutiveFailures = 0;
          endTurn(clean, spoken);
          return { handled: true, lane: "local" };
        }
      } else if (intent.id.startsWith("list.")) {
        const spoken = await act(handleListWrite(intent, snap));
        if (spoken) {
          calendarUndoArmed = false;
          setPhase("speaking");
          await live(say(spoken));
          rememberReply(spoken);
          consecutiveFailures = 0;
          endTurn(clean, spoken);
          return { handled: true, lane: "local" };
        }
      } else if (intent.id === "photo.veto" || intent.id === "photo.restore") {
        /* ⚠ A bare "undo that" names no object, and the thing it means is
           whichever local change happened last — which may be a list write and
           may be a vetoed photograph. The matcher cannot know; only this lane
           has seen both. So an unscoped restore tries the list first and falls
           back to the photographs, and "bring back that photo" (scope "photo")
           skips the list entirely. */
        let spoken = null;
        // A saved calendar event is the newest change only while nothing has
        // been written since; calendarUndoArmed says which.
        if (intent.id === "photo.restore" && intent.slots?.scope !== "photo" && calendarUndoArmed) {
          spoken = await act(handleCalendarUndo(false));
        }
        if (!spoken && intent.id === "photo.restore" && intent.slots?.scope !== "photo") {
          spoken = await act(handleListWrite({ id: "list.undo", slots: { list: "shopping" } }, snap));
        }
        if (!spoken) spoken = await act(handlePhotoVeto(intent.id));
        if (spoken && intent.id === "photo.veto") calendarUndoArmed = false;
        if (spoken) {
          setPhase("speaking");
          await live(say(spoken));
          rememberReply(spoken);
          consecutiveFailures = 0;
          endTurn(clean, spoken);
          return { handled: true, lane: "local" };
        }
      } else if (intent.id === "dogs.show") {
        const spoken = handleDogShow(intent);
        setPhase("speaking");
        await live(say(spoken));
        rememberReply(spoken);
        consecutiveFailures = 0;
        endTurn(clean, spoken);
        return { handled: true, lane: "local" };
      } else if (intent.id === "action.goodnight") {
        const spoken = await act(handleGoodnight());
        if (spoken) {
          setPhase("speaking");
          // Visible while it is said. The line names tomorrow, and hearing a
          // time without seeing it written is the one thing this surface is
          // for.
          deepen(DEPTH.GLANCE, "voice-action.goodnight");
          await live(say(spoken, [], { rate: GOODNIGHT_RATE }));
          rememberReply(spoken);
          consecutiveFailures = 0;
          endTurn(clean, spoken);

          /* ⚠ THE ONE PLACE THE VOICE PULLS THE SURFACE SHALLOWER, and it has
             to be `setDepth`, not `deepen` — deepen() falls through to
             sustain() for a shallower target, which would RE-ARM the hold on
             whatever was up instead of letting it go. (Phase 1 recorded that
             trap; the "depth 3, held, with nothing in it" finding above is the
             same one arriving by another door.)

             This is V3's whole answer to the incumbent's
             `engageScreensaver({startMode:"minimal"})`. There is no screensaver
             to engage: depth 0 IS the resting wall, the hour and the
             photograph. Recession is normally automatic and downhill — this
             just says the downhill part is due now rather than in 90 seconds,
             because someone announced they were leaving the room. */
          setDepth(DEPTH.FIELD, "voice-goodnight");
          return { handled: true, lane: "local" };
        }
      } else if (intent.id.startsWith("show.")) {
        setPhase("idle");
        const shown = await live(showSubject(intent, snap, { author: "voice" }));
        if (shown) {
          // A subject that runs longer than the usual hold says so.
          setDepth(DEPTH.SUBJECT, `voice-${intent.id}`, { holdMs: shown.holdMs });

          /* The screen has the answer; the voice points at it. Two sources,
             in this order: a subject that generated its own words (only the
             briefing, whose text does not exist until it is fetched), then the
             ordinary answerer — which the INCUMBENT also reaches for these
             ids, since it has no depth 3 to show them on.

             Silence is a legitimate result. "Show me the year" is answered by
             the photographs, and a sentence introducing them would be the
             house talking over its own reply. */
          const reply = shown.speech
            ? { speech: shown.speech, refs: shown.refs }
            : answer(intent, snap);

          if (reply?.speech) {
            setPhase("speaking");
            await live(say(reply.speech, reply.refs));
            rememberReply(reply.speech);
          }

          consecutiveFailures = 0;
          endTurn(clean, reply?.speech);
          return { handled: true, lane: "local" };
        }

        /* ⚠⚠ SEEN ON THE WALL, 2026-08-15: DEPTH 3, HELD, WITH NOTHING IN IT.
           `showSubject()` tears the previous subject down BEFORE it looks the
           new one up, so a decline while the surface was already at SUBJECT
           leaves the stage empty — and `deepen()` falls through to `sustain()`
           for a shallower target, which is the trap Phase 1 recorded and did
           not close. So every lane below this point, local or Assist or the
           model, would re-arm a 30-second hold on a blank screen; asking again
           re-arms it again. Measured: `{depth: 3, held: true, subject: null,
           mount: 0}` after "show me the radar" then "show me what's playing"
           with nothing playing.

           Stepped DOWN explicitly, and only from deeper than a glance. The
           reason is left to whichever lane answers — `sustain()` rewrites it —
           so this changes where the surface is, never what it says it is. */
        if (getDepth() > DEPTH.GLANCE) setDepth(DEPTH.GLANCE, `voice-${intent.id}`);

        /* ── The subject declined ────────────────────────────────────────────
           Nothing to SHOW is not nothing to SAY, and until 2026-08-15 this
           path treated them as the same thing: `showSubject` returned false and
           the turn fell all the way to Assist, throwing away an answer the fast
           lane already held. Measured on the wall (HOST-BASELINES, 06:44):
           `show.media` declined because nothing was playing — and the local
           answerer's reply to exactly that state is "Nothing's playing.", in
           0.015 ms. Instead the room got a 2-4 s round trip to an agent that
           does not own this question.

           ⚠ The answerers are ALREADY the absent-is-not-empty authority — each
           one returns null for a cache that has never resolved and a sentence
           only for a state it can vouch for. So this cannot resurrect the
           "nothing on today" claim a cold cache must never make: with no
           answer, the fall-through below is unchanged. */
        // Never handed on for a dog they have lost: the model would make something up about it.
        const spoken = intent.id === "show.dog"
          ? { speech: clipsAreOff() ? "The dog videos are off until five in the morning." : "I can't find that video.", refs: [] }
          : answer(intent, snap);
        if (spoken?.speech) {
          setPhase("speaking");
          deepen(DEPTH.GLANCE, `voice-${intent.id}`);
          await live(say(spoken.speech, spoken.refs));
          rememberReply(spoken.speech);
          consecutiveFailures = 0;
          endTurn(clean, spoken.speech);
          return { handled: true, lane: "local" };
        }
        // Nothing to show and nothing to say — fall through rather than pretend.
      } else {
        const reply = answer(intent, snap);
        if (reply) {
          setPhase("speaking");
          deepen(DEPTH.GLANCE, `voice-${intent.id}`);
          // Only deepen once the card has something to show. Depth 2 has no
          // composer yet, so an unpopulated SPREAD is a black screen — and this
          // path fires while the house is mid-sentence.
          if (reply.showVocabulary && renderVocabularyCard(snap)) {
            deepen(DEPTH.SPREAD, "voice-vocabulary");
          }
          /* "Where's the vacuum" also puts it on the house plan (features.v3RobotPlan).
             A decline has already emptied the stage, so step down as the show.* path does. */
          if (intent.id === "house.vacuum" && window.CONFIG?.features?.v3RobotPlan) {
            if (await live(showSubject({ id: "show.robot" }, snap, { author: "voice" }))) deepen(DEPTH.SUBJECT, "voice-show.robot");
            else if (getDepth() > DEPTH.GLANCE) setDepth(DEPTH.GLANCE, "voice-house.vacuum");
          }
          await live(say(reply.speech, reply.refs));
          rememberReply(reply.speech);
          consecutiveFailures = 0;
          endTurn(clean, reply.speech);
          return { handled: true, lane: "local" };
        }
      }
    }

    // ── Lane 2: HA Assist ───────────────────────────────────────────────────
    setPhase("thinking");
    /* Skipped when the utterance cannot be Assist's business — see
       couldBeAssist(). Conversational turns used to pay a full round trip
       here purely to be declined, and they paid it BEFORE the house voice was
       asked, so the slowest lane was gated behind a hop that could never
       answer it. The predicate fails toward the round trip whenever it cannot
       tell, so this only ever removes a hop that was certain to decline. */
    const assist = couldBeAssist(clean)
      ? await act(postJson("/api/voice/assist", { text: clean, conversationId: assistConversationId }))
      : null;
    // Kept even when the lane declines, because HA mints the id on the FIRST
    // exchange of a clarification ("turn on the lamp" → "which one?") and that
    // first exchange is exactly the one it reports as unhandled.
    if (assist?.conversationId) assistConversationId = assist.conversationId;

    /* `handled` alone, not `handled && speech`. HA answers a completed action
       with response_type "action_done" and sometimes no plain speech at all —
       the lights are already on. Requiring speech sent that turn down to the
       house voice, which would then answer a question about something that had
       already happened. Silence after acting is a legitimate reply; asking
       Claude about it is not. */
    if (assist?.handled) {
      deepen(DEPTH.GLANCE, "voice-assist");
      if (assist.speech) {
        setPhase("speaking");
        await live(say(assist.speech, []));
        rememberReply(assist.speech);
      } else {
        setPhase("idle");
      }
      consecutiveFailures = 0;
      endTurn(clean, assist.speech);
      return { handled: true, lane: "assist" };
    }

    /* ── Lane 3: the house voice ────────────────────────────────────────────
       The digest rides along. Until now this lane knew the date and nothing
       else — it was the voice of a house with no knowledge of the house, so
       every question the regexes above did not catch was answered blind.

       voiceSnapshot() is synchronous and reads caches already in memory
       (~0.015 ms), so building it here costs no network and no wait. It is
       built fresh rather than reusing the `snap` from lane 1, because lane 1
       only builds one when an intent matched — and the turns that reach here
       are mostly the ones where none did. */
    /* `learned` is passed IN rather than read inside voiceSnapshot, so that
       module keeps importing nothing from core/ — it is imported directly by
       node-side specs, and pulling routineRuntime's dependency chain in behind
       it would make those specs depend on a browser environment. */
    const body = {
      text: clean,
      history,
      house: houseDigest({ ...voiceSnapshot(coords), learned: learnedTimes() })
    };
    // Absent unless identified, so an unidentified turn posts the same body.
    if (who) body.speaker = who;
    const cast = castAsk();
    if (cast) body.cast = cast;

    /* The streamed path speaks each sentence as it is written, so the room
       hears the first one while the model is still on the second. */
    if (flag("voiceStreaming")) {
      setPhase("speaking");
      deepen(DEPTH.GLANCE, "voice-converse");
      const speech = createSpeech({ author: "voice", onAudio: answerAudio(), ...liveVoice() });
      const { reply, spoke, toolFailed } = await live(converseStreamed(body, speech, signal));
      speech.close();
      await live(speech.done);             // let the queue finish what it is saying
      setPhase("idle");

      if (reply) {
        setSaidText(el.glanceSaid, reply);
        rememberReply(reply);
        consecutiveFailures = 0;
        reportCannot(toolFailed);
        endTurn(clean, reply);
        return { handled: true, lane: "converse" };
      }
      /* ⚠ ONLY FALL BACK IF NOTHING WAS SAID. A stream that died after
         speaking two sentences has already put half an answer in the room;
         retrying the JSON route would speak a second, differently-worded
         answer straight over the top of it. Half an answer is bad, two
         overlapping answers is worse — so a partial failure ends the turn and
         lets the repair path below handle it. */
      if (spoke) {
        endTurn(clean);
        return { handled: false, reason: "stream-cut" };
      }
      // Nothing was spoken, so the JSON route is free to try the whole turn again.
    }

    const converse = await live(postJson("/api/voice/converse", body, signal));
    if (converse?.reply) {
      setPhase("speaking");
      deepen(DEPTH.GLANCE, "voice-converse");
      // refs may arrive from the model; they are matched against cells that
      // actually exist and dropped otherwise, so a hallucinated one is inert.
      await live(say(converse.reply, converse.refs));
      rememberReply(converse.reply);
      consecutiveFailures = 0;
      reportCannot(converse.toolFailed);
      endTurn(clean, converse.reply);
      return { handled: true, lane: "converse" };
    }

    // ── Repair ──────────────────────────────────────────────────────────────
    // Heard, understood as words, and nothing could act on it.
    consecutiveFailures += 1;
    showHeard(clean, "misheard");
    setFailure("misheard");
    if (source === "mic") record("voice", "mic", "misheard");

    // Third strike escalates to the vocabulary instead of a third apology.
    // Never a third "sorry, I didn't catch that" — that is where a person
    // stops talking to the wall for good.
    if (consecutiveFailures >= 3) {
      consecutiveFailures = 0;
      const snap = voiceSnapshot(coords);
      // Same guard, and it matters more here: the person has already not been
      // understood three times. A screen that goes black at that exact moment
      // is where someone stops talking to the wall for good.
      if (renderVocabularyCard(snap)) deepen(DEPTH.SPREAD, "voice-repair-escalation");
      const vocab = answer({ id: "meta.vocabulary", slots: {} }, snap);
      if (vocab) await live(say(vocab.speech, []));
    }
    endTurn(clean);
    return { handled: false };
  } catch (err) {
    if (turn !== turnGen) return { handled: false, reason: "replaced" };
    throw err;
  } finally {
    if (turn === turnGen) {
      busy = false;
      asked = null;
      tellAnswer(ask, false); // unless it already spoke; a replaced request says nothing
    }
  }
}

/** The house heard nothing usable — distinct from misheard, and silent by
 *  design: if it did not hear you, saying "sorry?" out loud is just noise. */
export function reportUnheard() {
  setFailure("unheard");
}

/* Understood, and the house genuinely cannot — the third cue, and until now the
   one with no raiser anywhere in the repo.

   It is NOT a repair prompt and must not touch consecutiveFailures: the turn
   SUCCEEDED. Someone asked for a light that is not on the roster, or asked for
   one that is and the house did not answer; the model was handed that error and
   has already said so in its own words. This is the light that agrees with the
   sentence, which is why it is the only one of the three that both speaks and
   shows.

   ⚠ Called AFTER the reply has finished, on both legs — the JSON one awaits
   say(), the streamed one awaits speech.done. setFailure() opens by dropping
   the phase to idle, and calling it any earlier would cut the sweep off a
   reply the room is still listening to. */
function reportCannot(failed) {
  if (failed !== true || !flag("voiceFailureCues")) return;
  setFailure("cannot");
}

/* Read per-call, never at module load: ES imports hoist above the point where
   /js/config.js has set window.CONFIG, so a module-level read is frozen to
   `undefined` and the flag silently reads false forever. */
function flag(name) {
  return Boolean(globalThis.window?.CONFIG?.features?.[name]);
}

/* ── Half duplex ────────────────────────────────────────────────────────────
   THIS is the surface on the wall — /v3/, not the incumbent — so the mic's
   half of the conversation has to be wired here or it is wired nowhere.

   The kiosk's microphone hears its own speakers. On 2026-08-08 the wake agent
   transcribed V3's replies back into this very EventSource and the house
   answered itself. Two facts cross the wire: we say when we are talking, and
   the agent says when someone wants us to stop.

   Note submit() already opens with silence() — a NEW TURN cancelling the old
   reply. That path cannot fire while we are speaking any more, because the
   agent no longer captures over us. Barge-in replaces it for that case, and it
   arrives while `busy` is still held, which is why tts.silence() has to settle
   the pending speak() promise rather than leave say() awaiting forever.
─────────────────────────────────────────────────────────────────────────── */
function reportSpeaking(on) {
  // Fire and forget: the reply is already playing and nothing here may await,
  // retry or throw. The agent fails open, so a dropped report costs one turn
  // of echo, never a deaf microphone.
  fetch("/api/voice/speaking", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ speaking: on === true }),
    keepalive: true
  }).catch(() => {});
}

function initHalfDuplex() {
  setSpeakingObserver(reportSpeaking);
  stream.addEventListener("voice_barge_in", () => {
    // S6b: who was cut off, read BEFORE silence() releases the claim.
    noteCutOff(arbiterState().speech?.author ?? null);
    silence();
    // Someone took the floor mid-sentence. The turn is over, but they are
    // still here — hold the readout for the follow-up rather than snapping
    // the screen back, and drop the light out of "speaking" now rather than
    // when a promise that was cut short gets round to it.
    setPhase("idle");
    endTurn();
  });
}

export function initVoice({ enabled: on = false, lat = null, lon = null } = {}) {
  enabled = on === true;
  coords = { lat, lon };

  el.heard = document.getElementById("heard");
  el.glanceSaid = document.getElementById("glance-said");
  el.glanceMeasured = document.getElementById("glance-measured");

  // Debug hooks, matching the house convention so CDP can drive a turn with no
  // microphone and no person in the room.
  window.__v3Voice = () => ({
    enabled,
    busy,
    failures: consecutiveFailures,
    streamOpen: stream?.readyState === 1,
    // null = this module never opened a stream at all (voiceSession off), which
    // `streamOpen: false` cannot tell apart from one that opened and dropped.
    streamState: stream ? stream.readyState : null,
    halfDuplex: flag("voiceHalfDuplex"),
    // The thread, readable from outside — the incumbent's __voiceSession has
    // reported exactly these two since Phase 4, and the only reason V3's
    // follow-ups could go missing unnoticed is that nothing could see them.
    turns: history.length,
    conversationId: assistConversationId,
    missTones: missTonesPlayed()
  });
  window.__v3Transcript = (t) => submit(t, { source: "debug" });

  if (!enabled) return;

  try {
    stream = new EventSource("/api/voice/stream");
  } catch {
    return;
  }
  stream.addEventListener("voice_transcript", (event) => {
    try {
      const { text, speaker, turn } = JSON.parse(event.data);
      if (text) {
        record("voice", "mic", "heard"); // a count: the words and the speaker are not kept
        submit(String(text).toLowerCase(), { source: "mic", speaker, id: turn });
      }
    } catch { /* malformed frame — never throw into the stream */ }
  });

  /* The wake fired and nothing followed. This is the ONLY caller `unheard` can
     have: every path that ends a turn in nothing — no speech after the wake, an
     empty transcript, an unreachable STT, a barge-in the agent could not win —
     happens inside the agent, and the page never sees a request on any of them.
     Without this the rim simply lifted and decayed, which is what a broken wall
     looks like too.

     ⚠ NEVER WHILE A TURN IS IN FLIGHT. The agent reports the barge-in timeout
     as unheard — truthfully, from the room's point of view — but that one
     arrives while a reply is still PLAYING, and setFailure() opens by dropping
     the phase to idle. Raising it there would take the sweep off a voice the
     room can still hear and call the reply a failure while it is speaking. */
  stream.addEventListener("voice_unheard", () => {
    if (!busy) record("voice", "mic", "unheard");
    if (!flag("voiceFailureCues") || busy) return;
    reportUnheard();
    /* The light alone reached nobody who was not looking (owner, 2026-10-24:
       "there was no confirmation that it worked or not"). Behind the same
       `busy` guard as the light, so it can never sound over a reply. */
    if (flag("v3VoiceMissTone")) playMissTone();
  });

  // After the stream exists — it is what the barge-in listener attaches to.
  if (flag("voiceHalfDuplex")) initHalfDuplex();
}
