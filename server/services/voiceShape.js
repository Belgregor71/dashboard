// Pure shaping helpers for the Phase 4 voice lanes (docs/vision/phase-4-voice.md).
// No imports, no I/O — unit-tested directly in tests/voice.spec.js.

// Home Assistant's /api/conversation/process reply → the dashboard's contract.
// handled=false means Assist couldn't act on it (the client falls through to
// the Claude converse lane); a malformed payload is treated the same way.
export function shapeAssistResponse(payload) {
  const response = payload?.response;
  const speech = response?.speech?.plain?.speech;
  const handled =
    typeof response?.response_type === "string" &&
    response.response_type !== "error";
  return {
    handled,
    speech: typeof speech === "string" && speech.trim() ? speech.trim() : null,
    conversationId:
      typeof payload?.conversation_id === "string" ? payload.conversation_id : null
  };
}

// The converse lane keeps a short rolling transcript for follow-up questions.
// History is bounded HERE (not trusted from the client): last MAX_TURNS turns,
// each clamped, roles forced to the two the Messages API accepts.
export const MAX_TURNS = 6;
export const MAX_TURN_CHARS = 500;

export function buildConverseMessages(text, history) {
  const turns = Array.isArray(history) ? history.slice(-MAX_TURNS) : [];
  const messages = [];
  for (const turn of turns) {
    const content = typeof turn?.text === "string" ? turn.text.trim().slice(0, MAX_TURN_CHARS) : "";
    if (!content) continue;
    const role = turn.role === "assistant" ? "assistant" : "user";
    // The Messages API requires alternating roles starting with "user".
    if (messages.length === 0 && role === "assistant") continue;
    if (messages.length > 0 && messages[messages.length - 1].role === role) {
      messages[messages.length - 1].content += `\n${content}`;
      continue;
    }
    messages.push({ role, content });
  }
  const current = String(text).trim().slice(0, MAX_TURN_CHARS);
  if (messages.length > 0 && messages[messages.length - 1].role === "user") {
    messages[messages.length - 1].content += `\n${current}`;
  } else {
    messages.push({ role: "user", content: current });
  }
  return messages;
}

// The converse system prompt, with or without house-knowledge context
// (docs/design/VAULT.md). Lives here rather than in the route so the property
// that matters is directly testable: with no context this is BYTE-IDENTICAL to
// the pre-vault prompt, which is what makes the vault lane genuinely inert when
// it is switched off rather than merely quiet.
export const NO_KNOWLEDGE_LINE =
  "If you don't know something about this specific house (device states, schedules), say so plainly rather than guessing.";

// The house voice is deliberately loud (VOICE_REGISTER: "Kath & Kim energy"),
// and the knowledge base now holds real deaths — including two children. The
// register already bars sarcasm about the family but says nothing about death,
// and the memory engine's tender-gating does not reach this lane.
//
// Scoped to "that part of the answer" on purpose: a question like "who are
// Greg's brothers" lists four people of whom one has died. Quieting the whole
// reply would be its own kind of wrong.
export const GRIEF_LINE =
  "If anyone you mention has died, drop the comedy for that part of the answer: state it plainly and kindly, with no joke, no aside and no brightness about it. The rest of the reply can keep the usual voice.";

/* Added 2026-12-30: asked about smoke in the kitchen, the characters joked, and one
   said it would alert the fire service. Nothing in the house can call anyone. */
export const EMERGENCY_LINE =
  "If anyone may be in danger (fire, smoke, gas, a collapse, trouble breathing, a serious injury), there is no character and no joke, not one word of either. In one or two short sentences, tell them to get safe and to call triple zero now, in those words. If someone talks about wanting to die or hurt themselves, be plain and kind, say that triple zero and Lifeline on 13 11 14 are there right now, and suggest being with someone they trust. You cannot call, alert or message anybody: never say you will.";

// Two men live here and the mic carries no speaker identity, so "your sister"
// is always a coin flip. It was landing wrong: Libby came back as "your
// sister-in-law" (assuming Brett), Cameron as "your husband's nephew"
// (assuming Greg), and Victoria as the outright nonsense "your brother's
// sister". Naming people costs a little intimacy and buys correctness.
//
// Deliberately scoped to RELATIONSHIPS — a flat ban on "you" would wreck the
// practical half of the voice ("you'll want to ring them before five").
export const SPEAKER_UNKNOWN_LINE =
  "Two people live in this house, Greg and Brett, and you cannot tell which of them is speaking. Never guess. When describing how people are related, name them and anchor the relationship to Greg or to Brett — say \"Victoria is Brett's sister\", not \"your sister\" or \"your husband\". Plain \"you\" is still fine for anything practical.";

// This lane can change nothing the household keeps: the calendar, list and
// timer writes all live in the wall's own local lanes, each of which reads its
// write back before it says so. Asked "added dentist appointment at 2pm next
// Sunday" (2026-10-24), the model answered "Got it, dentist, at 2pm on Sunday
// 3 November" — a wrong date, and nothing saved anywhere. The owner believed it.
export const NO_WRITES_LINE =
  "You cannot add, move or remove anything on the household's calendar, shopping list, reminders or timers: nothing you have can do it. If asked to, say plainly that you couldn't do it from here. Never say it is done, added, booked, noted or got.";

// The only names a voice may be identified as. Anything else arriving as a
// `speaker` — a typo in an enrolment, a stale store — is treated as unknown,
// because the failure this whole lane exists to avoid is the house confidently
// addressing one of them as the other (docs/design/HANDOVER-SPEAKER-ID.md §5).
export const HOUSEHOLD = Object.freeze(["Greg", "Brett"]);

/** The name if it is a household member, else null. Fails toward unknown. */
export function knownSpeaker(name) {
  return typeof name === "string" && HOUSEHOLD.includes(name) ? name : null;
}

// Swapped in for SPEAKER_UNKNOWN_LINE only when the voice was identified.
//
// ⚠ NEUTRAL BY THE OWNER'S CHOICE (2026-10-16): identity serves "am I free" and
// relationships, nothing else. The tease licence in VOICE.md §3 stays OFF — so
// the line forbids remarking on who is speaking, and forbids using the name as
// a hook for a joke. Reopen only on the owner's word.
export function speakerKnownLine(name) {
  const other = HOUSEHOLD.find((n) => n !== name);
  return `Two people live in this house, Greg and Brett. The person speaking now is ${name}, identified by voice, so "I", "me" and "my" mean ${name}, and "your sister" means ${name}'s sister. Do not remark on who is speaking or greet them by name, and never make ${name} or ${other} the subject of a joke. If the question is about ${other}, name ${other} rather than saying "your".`;
}

// The concierge had no idea what day it was: nothing in the prompt carried a
// date, so any question needing arithmetic on one was a guess. Live proof — a
// dog born 20 May 2022, asked in July 2026, came back "two years old".
//
// The vault sharpens this rather than softening it: rego months, service
// intervals, last-replaced dates and birthdays are precisely what a household
// writes down, and every one of them invites a "how long ago" the model
// otherwise cannot do.
//
// Brisbane explicitly, not the server's locale: the house is in QLD (which
// never shifts for DST), and a UTC evening is already tomorrow here.
export const HOUSE_TIME_ZONE = "Australia/Brisbane";

export function todayLine(now = new Date()) {
  const today = now.toLocaleDateString("en-AU", {
    timeZone: HOUSE_TIME_ZONE,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric"
  });
  // The clock, not just the calendar. Asked "how did I sleep" on the morning of
  // 2026-08-09 the concierge answered that it had access to neither the sleep
  // data nor the time — and the second half of that was true of this prompt.
  // A house that cannot say whether it is morning cannot judge "later today",
  // "tonight" or "have I got time", which is most of what gets asked of it.
  const time = now.toLocaleTimeString("en-AU", {
    timeZone: HOUSE_TIME_ZONE,
    hour: "numeric",
    minute: "2-digit"
  });
  return `Today is ${today}. It is ${time} right now. Work out any age, duration or "how long ago" from that date rather than estimating.`;
}

/* ── What the house can see right now ───────────────────────────────────────
   The client's houseDigest() (services/voiceSnapshot.js) crossing the wire and
   becoming prompt lines.

   ⚠ VOLATILE BY DEFINITION. This changes on nearly every turn, so it must be
   appended AFTER the cache breakpoint, never folded into the character block.

   ⚠ SHAPE-CHECKED, NOT TRUSTED. `known` must be a keyed OBJECT: handing an
   array to a reader keyed by name is exactly what left bomWarning permanently
   empty, and it arrives here over HTTP where anything is possible. An array,
   a string, or null all degrade to "no house context" rather than throwing —
   a malformed digest costs the model some grounding, never the turn.

   `blind` is rendered as prominently as `known`, and that asymmetry is
   deliberate. Being told what it cannot see is what stops the house filling
   the gap with a fluent invention; it is the difference between "the shopping
   list is empty" and "I can't see the shopping list from here". */
/* 17 = every key houseDigest() can produce at full visibility, counted rather
   than guessed: a cap BELOW that number does not shorten the prompt, it
   silently drops whichever key sorts last (cameras) on exactly the turns where
   the house can see the most. Recount it when a key is added — the chore
   roster is the one that made this 16. */
export const MAX_DIGEST_ENTRIES = 17;
export const MAX_DIGEST_VALUE_CHARS = 240;

export function houseContext(digest) {
  const known = digest?.known;
  const isPlainObject = known !== null && typeof known === "object" && !Array.isArray(known);

  const lines = [];
  if (isPlainObject) {
    for (const [key, value] of Object.entries(known).slice(0, MAX_DIGEST_ENTRIES)) {
      if (typeof value !== "string") continue;
      const text = value.trim().slice(0, MAX_DIGEST_VALUE_CHARS);
      if (text) lines.push(`- ${text}`);
    }
  }

  const blind = Array.isArray(digest?.blind)
    ? digest.blind.filter((b) => typeof b === "string" && b.trim()).slice(0, MAX_DIGEST_ENTRIES)
    : [];

  if (lines.length === 0 && blind.length === 0) return "";

  const out = [];
  if (lines.length) out.push("What you can see in the house right now:", ...lines);
  if (blind.length) {
    out.push(
      `You currently CANNOT see ${blind.join(", ")}. If asked about any of those, say so plainly — do not guess or infer it from anything else.`
    );
  }
  return out.join("\n");
}

/* ── What the house is wondering about ──────────────────────────────────────
   Open observations from services/unresolved.js becoming prompt lines.

   ⚠ ANSWERED, NEVER ANNOUNCED. This reaches the model only so that a question
   — "anything odd lately?", "is everything alright?" — has a truthful answer.
   Nothing here becomes an attention candidate or a glance line, and the
   instruction below says so explicitly, because a model handed a list of
   unexplained events will otherwise volunteer them at the first opportunity.

   ⚠ TONE IS LOAD-BEARING HERE and it is the one thing that could make this
   feature unpleasant to live with. "The kitchen camera has gone quiet" said
   ominously, unprompted, at 11pm, is a horror film. The instruction pins it
   to curious-and-unbothered — which is also simply accurate, since every one
   of these is a flat sensor observation, not a prowler.

   Volatile: goes AFTER the cache breakpoint with the rest of the live state.
─────────────────────────────────────────────────────────────────────────── */
export function unresolvedContext(open, recentlyResolved = []) {
  const lines = [];
  for (const item of (Array.isArray(open) ? open : []).slice(0, 3)) {
    if (!item || typeof item.what !== "string" || !item.what.trim()) continue;
    lines.push(`- ${item.what.trim()}${item.evidence ? ` (${item.evidence})` : ""}`);
  }

  const cleared = (Array.isArray(recentlyResolved) ? recentlyResolved : [])
    .slice(0, 2)
    .filter((i) => i && typeof i.what === "string" && i.what.trim())
    .map((i) => `- ${i.what.trim()} — ${i.resolution ?? "resolved"}`);

  if (!lines.length && !cleared.length) return "";

  const out = [];
  if (lines.length) {
    out.push("Things you have noticed and cannot account for:");
    out.push(...lines);
  }
  if (cleared.length) {
    out.push("Recently explained:");
    out.push(...cleared);
  }
  out.push(
    "Mention these only if asked something they answer. Do not volunteer them, " +
    "and do not treat them as alarming — they are sensor observations, not intruders. " +
    "You are curious about them, not worried, and you say plainly that you cannot explain them."
  );
  return out.join("\n");
}

/* ── What the house has on record about the sky ─────────────────────────────
   docs/AUGUST-IMPROVEMENTS.md §4. buildClaims() output (services/lately.js)
   becoming prompt lines, the sibling of unresolvedContext above.

   ⚠ ANSWERED, NEVER ANNOUNCED — and here that is a rule about SUBJECT, not
   just about tone. services/unresolved.js:36-45 draws the line this follows:

     ✅ observations about the HOUSE and the sky — the house witnessed these
     ⛔ inferences about the RESIDENTS' habits — banned by
        docs/vision/phase-8-learn.md:81, enforced by personality.js:39-48
        stripping "I noticed…", and answered only when asked.

   Weather is the one thing the house experiences directly (CHARACTER.md:54),
   so a superlative about it is a witnessed fact rather than a conclusion about
   a person. It still does not get volunteered: a house that opens with a
   temperature record every morning is a weather station, and the counting
   habit is only bearable because it is offered "as an observation, never as a
   scoreboard" (CHARACTER.md:64).

   ⚠ THE NUMBERS ARE HANDED OVER, NEVER THE COMPARISON TO MAKE. The model is
   given what the record says and told the window it covers, because a model
   asked to work out a superlative from a list will produce one whether or not
   the list supports it. buildClaims has already refused everything the data
   cannot carry; this only phrases what survived.

   Volatile: goes AFTER the cache breakpoint with the rest of the live state.
─────────────────────────────────────────────────────────────────────────── */
export function latelyContext(claims) {
  if (!claims?.ready) return "";

  const out = [];
  const today = claims.today;
  if (today && (typeof today.obsLow === "number" || typeof today.obsHigh === "number")) {
    const bits = [];
    if (typeof today.obsLow === "number") bits.push(`low ${today.obsLow}°`);
    if (typeof today.obsHigh === "number") bits.push(`high ${today.obsHigh}° so far`);
    out.push(`Today, measured: ${bits.join(", ")}.`);
  }

  const held = (claims.todayHolds ?? [])
    .map((key) => claims.records?.[key])
    .filter(Boolean);
  if (held.length) {
    out.push(`Today is on record as the ${held.map((r) => r.noun).join(" and the ")} ${held[0].scope}.`);
  }

  /* ⚠ A TIED VALUE KEEPS ITS NUMBER AND LOSES ITS SUPERLATIVE. Dropping the
     row entirely would make the house answer "I can't see that" to a question
     it holds the answer to; printing it unqualified would let the model call a
     0.1° rounding difference a record. Both halves are stated instead. */
  const others = Object.values(claims.records ?? {})
    .filter((r) => r.day !== claims.today?.day)
    .slice(0, 4)
    .map((r) => `- ${r.noun} ${r.scope}: ${r.value}° on ${r.day}` +
      (r.clear ? "" : " — matched by another day, so do not call this a record"));
  if (others.length) {
    out.push("What the record holds:", ...others);
  }

  if (!out.length) return "";

  /* The window is stated so the model cannot borrow a longer one. "Coldest
     morning in eleven days" is a much smaller claim than "coldest all winter",
     and the difference between them is the only thing that makes this
     truthful. */
  out.push(
    `This record covers ${claims.observedDays} day(s), ${claims.since} to ${claims.until}` +
    `${claims.continuous ? "" : `, with ${claims.gapDays} day(s) missing`}. ` +
    "Never claim a longer stretch than that, and never compare against a day that is not listed. " +
    "Mention any of it only if asked something it answers — do not volunteer it, and offer a count " +
    "as an observation, not as a scoreboard."
  );
  return out.join("\n");
}

/* ── What the house has been like lately ────────────────────────────────────
   docs/AUGUST-IMPROVEMENTS.md §4.6, the sibling of latelyContext above. That
   one phrases the weather record; this one phrases the counting the wall has
   been doing about ITSELF — what came to the door, what was asked of it, what
   reached the glass, what it said out loud, and who was home.

   ⛔⛔ THE SPLIT IS SHARPER HERE, NOT SOFTER. latelyContext gets to speak about
   the sky, which CHARACTER.md:54 calls the one thing the house experiences
   directly. Half of what is below is an inference about the RESIDENTS — what
   they asked, when they were home — and docs/vision/phase-8-learn.md:81 bans
   that from ever being volunteered. So every line here is ANSWER-ONLY, and the
   instruction at the bottom says so IN THE PROMPT rather than trusting the
   model to infer it from tone.

   ⚠ THE NUMBERS ARE HANDED OVER, NEVER THE COMPARISON TO MAKE — the same rule
   latelyContext states, for the same reason: a model asked to work out a
   superlative from a list will produce one whether or not the list supports it.
   buildHouseClaims has already refused everything the record cannot carry —
   days the wall was asleep, counters that have never fired, leads too thin to
   be records. This only phrases what survived.

   Volatile: goes AFTER the cache breakpoint with the rest of the live state.
─────────────────────────────────────────────────────────────────────────── */
/* ⚠⚠ NAME THE DAY; DO NOT MAKE THE MODEL DERIVE IT. Measured live 2026-09-08:
   asked to convert a bare ISO date, it got the weekday wrong every time it tried
   — "Saturday" for 2026-08-30 (a Sunday), "Friday" twice for 2026-09-05 (a
   Saturday), and once "the eighth" for a record set on the thirtieth. The door
   block holds exactly two dates, so the loose weekday of one landed on the
   other's value. Noon UTC so no zone can shift the day, and the weekday and the
   date ship together so a wrong pairing is not expressible.
   See project-house-lately-manufactured-particulars. */
function namedDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? ""));
  if (!m) return String(iso ?? "");
  const at = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12));
  if (Number.isNaN(at.getTime())) return String(iso);
  return `${at.toLocaleDateString("en-AU", { timeZone: "UTC", weekday: "long" })} ${iso}`;
}

/* ── What the house noticed about the sky TODAY ─────────────────────────────
   HOUSE-MIND S7 (services/houseToday.js). The day's timed WORLD events, and the
   only place the prompt holds a clock time for anything that happened.

   ⚠ houseLatelyContext below tells the model it has NO clock time for any of
   its events. Both are true, and this block says which times it does hold so
   the two instructions cannot be read against each other.

   An entry is phrased from two known kinds; anything else is not rendered. The
   watching-since time is stated because the fold lives in memory: after a
   restart the house saw only part of the day, and an absence the prompt does
   not name is an absence the model fills.

   Volatile: goes AFTER the cache breakpoint with the rest of the live state.
─────────────────────────────────────────────────────────────────────────── */
export function houseTodayContext(today) {
  if (!today || !Number.isFinite(today.since)) return "";
  const clock = (ms) => new Date(ms).toLocaleTimeString("en-AU", {
    timeZone: HOUSE_TIME_ZONE, hour: "2-digit", minute: "2-digit", hour12: false
  });
  const lines = [];
  for (const e of today.entries ?? []) {
    if (!Number.isFinite(e?.at)) continue;
    if (e.kind === "condition" && typeof e.from === "string" && typeof e.to === "string") {
      lines.push(`- about ${clock(e.at)}: the sky changed from ${e.from} to ${e.to}`);
    } else if (e.kind === "rain-chance" && Number.isFinite(e.pct) && (e.direction === "up" || e.direction === "down")) {
      lines.push(`- about ${clock(e.at)}: today's rain chance went ${e.direction === "up" ? "above" : "back below"} 50% (${e.pct}%)`);
    }
  }
  return [
    `What the house has noticed about the weather today, watching since about ${clock(today.since)}:`,
    ...(lines.length ? lines : ["- nothing has changed since then"]),
    "Each time is when the house noticed, within about five minutes, so say \"about\". " +
      "These are the ONLY clock times you hold for anything that happened today: never give a time " +
      "that is not in this list, and say nothing about the weather before the house started watching. " +
      "This is about the sky, not the people — nothing here says who was home or what anyone did. " +
      "Mention it only if asked what the day has been like; never volunteer it."
  ].join("\n");
}

export function houseLatelyContext(claims) {
  if (!claims?.ready) return "";

  const out = [];

  for (const group of Object.values(claims.groups ?? {})) {
    if (!group || (!group.total && !group.today)) continue;
    const bits = [`- ${group.label}: ${group.total} ${group.scope}, ${group.today} today`];

    /* ⚠ A TIED OR THIN RECORD KEEPS ITS NUMBER AND LOSES ITS SUPERLATIVE — the
       same halving latelyContext does for a 0.1° lead. Dropping the row would
       make the house answer "I cannot see that" to something it holds. */
    if (group.busiest) {
      bits.push(
        `  busiest day ${namedDay(group.busiest.day)} with ${group.busiest.value}` +
        (group.busiest.clear ? "" : " — too close to call a record, do not use the word")
      );
    }
    for (const q of group.quiet ?? []) {
      bits.push(`  nothing from ${q.name} for ${q.daysSince} day(s); last was ${namedDay(q.lastDay)}`);
    }
    out.push(bits.join("\n"));
  }

  if (out.length) out.unshift("What the house has counted about itself:");

  const people = claims.occupancy?.ready ? (claims.occupancy.people ?? []) : [];
  if (people.length) {
    out.push(
      `Who was home, over ${claims.occupancy.observedDays} day(s) ` +
      `(${claims.occupancy.since} to ${claims.occupancy.until}):`,
      ...people.map((p) => `- ${p.name}: home on ${p.homeDays}, out all day on ${p.awayDays}`)
    );
  }

  if (!out.length) return "";

  /* The window, stated, for the reason latelyContext states it: "the quietest
     week since we started counting" is a much smaller claim than "the quietest
     week ever", and the difference between them is the whole of the honesty. */
  out.push(
    `This covers ${claims.observedDays} day(s) the wall was actually awake, ${claims.since} to ` +
    `${claims.until}${claims.continuous ? "" : `, with ${claims.gapDays} day(s) missing`}. ` +
    "Days the screen was off are not counted at all, so never say nothing happened on one. " +
    /* ⚠⚠⚠ THE TWO ABSENCES, STATED. Everything above is a day TOTAL. Measured
       live 2026-09-08: asked the same question minutes apart on identical bytes,
       the house called today's count "the most since Saturday" and then "the
       lowest we've had since counting started" — opposite superlatives, neither
       derivable, because no per-day series is in here at all. A third run put a
       clock on it ("about twenty minutes ago") when no event time is in here
       either. An absence the prompt does not name is an absence the model fills.
       See project-house-lately-manufactured-particulars. */
    "⛔ These are day totals and nothing else. You have no day-by-day series here, so never " +
    "call today's count a most, a least, a record or a first — the busiest day named above is " +
    "the only comparison you hold. And you have no clock time for any single one of these " +
    "events, so never say when the last one was, not even vaguely. Give the number and the " +
    "day, and say you cannot see the rest. " +
    "⛔ NEVER VOLUNTEER ANY OF THIS. What the household asked, and when they were home, is " +
    "answered only when they ask for it — never offered, and never as a scoreboard."
  );
  return out.join("\n");
}

/* ── Sentence chunking, for speaking before the model has finished ──────────
   A reply cannot be synthesised until it exists, so the old turn was
   strictly serial: the whole answer, then the whole WAV, then audio. Kokoro is
   ~1 s on the PC, the model 1-2 s, and the room heard nothing for either.

   Cut the stream at sentence boundaries and the first sentence can be
   synthesised while the second is still being written. Time-to-first-audio,
   not total completion, is what makes a reply feel immediate.

   ⚠ A BOUNDARY IS PUNCTUATION FOLLOWED BY WHITESPACE — NEVER BY END-OF-BUFFER.
   That is not a stylistic choice. Deltas arrive mid-token, so "19.5 degrees"
   reaches this function as "19." and then "5 degrees"; a rule that treats a
   full stop at the end of the buffer as a sentence end would cut there and
   speak "nineteen point". The trailing fragment is flushed by the caller when
   the stream closes, which is the only moment end-of-text is really the end.

   MIN_CHUNK_CHARS keeps "Yes." from becoming its own synthesis round trip —
   the per-request overhead would cost more than the sentence saves.
─────────────────────────────────────────────────────────────────────────── */
export const MIN_CHUNK_CHARS = 12;

const BOUNDARY = /[.!?]["'’”)\]]?\s/g;

/**
 * Split a streaming buffer into complete sentences plus the remainder.
 *
 * @param {string} buffer
 * @returns {{ chunks: string[], rest: string }}
 */
export function takeSentences(buffer) {
  const text = String(buffer ?? "");
  const chunks = [];
  let start = 0;
  BOUNDARY.lastIndex = 0;

  let m;
  while ((m = BOUNDARY.exec(text)) !== null) {
    const end = m.index + m[0].length;
    const candidate = text.slice(start, end).trim();
    // Too short to be worth its own synthesis — let it accrete onto the next
    // sentence rather than emitting a two-word request.
    if (candidate.length < MIN_CHUNK_CHARS) continue;
    chunks.push(candidate);
    start = end;
  }

  return { chunks, rest: text.slice(start) };
}

export function buildConverseSystem(baseLines, context) {
  const base = (Array.isArray(baseLines) ? baseLines : []).join(" ");
  if (!context) return `${base} ${NO_KNOWLEDGE_LINE}`;

  return [
    base,
    "",
    "Here is what the household has written down that may be relevant:",
    context,
    "",
    `Answer from these notes when they cover the question. ${NO_KNOWLEDGE_LINE}`
  ].join("\n");
}
