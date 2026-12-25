/* ═══ V3-SHARED-RUNTIME ═════════════════════════════════════════════════════
   Loaded by V3 (the wall). The incumbent that shared it was retired 2026-10-03.
   `src/js/` is not the old dashboard — it is V3's runtime library. A cleanup
   that retires "the legacy tree" takes this file out from under V3 with it.
   docs/design/V3-CUTOVER.md §1 · guarded by tests/v3-closure.spec.js
   ════════════════════════════════════════════════════════════════════════ */

/* ═══════════════════════════════════════════════════════════════════════════
   LOCAL INTENTS — the fast lane.

   Pure. No DOM, no fetch, no imports. Text in, an intent out. It unit-tests in
   plain node, which is the whole reason it exists as its own module: the lane
   that has to answer in under 300ms is the one you least want to be debugging
   through a browser.

   WHY THIS MATTERS MORE THAN IT LOOKS. The cascaded voice pipeline here is
   whisper -> LLM -> Kokoro, which costs 2-4 seconds end to end. Natural human
   turn-taking sits at 200-500ms. No amount of visual treatment closes that gap;
   the only thing that closes it is NOT MAKING THE ROUND TRIP. Every utterance
   matched here is answered from data already in memory, and the difference
   between 250ms and 3s is the difference between a house that answers and a
   device you wait on.

   The ordering rule: MOST SPECIFIC FIRST. "what's on today" must beat "what's
   on", and "when's sunset" must beat "when". First match wins, so a general
   pattern placed above a specific one silently eats it — which is why the
   tests assert the specific ones resolve, not merely that something matched.
   ═══════════════════════════════════════════════════════════════════════════ */

/** Cameras the house can be asked for by name. Slot values map to camera ids. */
export const CAMERA_ALIASES = {
  doorbell: ["door", "doorbell", "front door", "the door"],
  front_yard: ["front", "front yard", "yard"],
  driveway: ["driveway", "drive"],
  backyard: ["backyard", "back yard", "out the back", "back"],
  patio: ["patio"],
  side_gate: ["side gate", "gate", "side"],
  tilt_pan: ["tilt", "pan", "tilt pan"]
};

/* Each entry: { id, re, slots? }. `re` is tested against the normalised text.
   Kept as one ordered list rather than grouped maps so the precedence is
   readable top to bottom — precedence IS the design here. */
const INTENTS = [
  // ── Meta ────────────────────────────────────────────────────────────────
  // First, deliberately: "what can I say" must never be swallowed by a
  // content pattern, because it is the escape hatch when nothing else worked.
  { id: "meta.vocabulary", re: /\b(what can (i|you) (say|do)|what do you (know|do)|help me|your commands)\b/ },
  { id: "meta.repeat", re: /\b(say (that )?again|repeat( that)?|what did you say|come again)\b/ },

  // ── Actions ─────────────────────────────────────────────────────────────
  { id: "action.goodnight", re: /\b(good\s*night|night\s*night|sleep\s*mode|going to bed|bed\s*time)\b/ },

  // ── Time ────────────────────────────────────────────────────────────────
  { id: "time.sunset", re: /\b(sun\s*set|sundown|when.*(sun|it).*(set|go down)|how long.*(daylight|light left)|dark)\b/ },
  { id: "time.sunrise", re: /\b(sun\s*rise|when.*sun.*(rise|come up)|first light)\b/ },
  { id: "time.date", re: /\b(what.*(date|day is)|what day|today.s date)\b/ },
  { id: "time.now", re: /\b(what.*time|time is it|got the time)\b/ },

  // ── Weather ─────────────────────────────────────────────────────────────
  // Actionable questions come before the general readout: someone asking
  // "do I need a jacket" wants a yes, not a barometric report.
  // ⚠ "will it rain" and "how hot will it be" were added with the day slot
  // (F8). Both phrases previously matched NOTHING and fell through, which was
  // safe only because the lane had no way to be right about Saturday. Now that
  // it has one, the future tense is worth catching — but note "how hot IS it"
  // is deliberately NOT in weather.today: it belongs to weather.now and moving
  // it would answer a question about right now with a daily high.
  /* ⚠ ABOVE THE WHOLE WEATHER BLOCK, because every row below it is greedier
     than it looks: weather.now matches a bare `weather`, so "what's the weather
     for the next seven days" was being answered with the CURRENT temperature —
     which is what the wall did until now, and what made it look like it only
     had today. The regex demands a multi-day phrase, so an unqualified "what's
     the weather" still belongs to weather.now.

     ⚠⚠ NOT IN DAY_INTENTS, and it must not be added there. BEYOND_RE matches
     "next week", so gateDay would resolve DAY_BEYOND and return null — the
     intent would match here and then be thrown away one function later. The
     day gate exists to stop a SINGLE-day answerer speaking about the wrong day;
     this intent is about a span and has no day to be wrong about.

     ⚠ "SEVEN-DAY" IS THE ADJECTIVE, AND IT WAS MISSING. Every phrase here was
     the noun form ("next seven days"), so "show me the seven-day weather
     forecast" — heard word for word on 2026-10-05 — fell to weather.now and was
     answered with the current temperature, and "7 day forecast" matched nothing.
     A day count needs "forecast" or "outlook" after it: "a five day trip" is
     not a weather question. */
  { id: "show.forecast", flag: "v3ForecastWeek", re: /\b(next (7|seven|few) days|the (next|coming) week|rest of the week|week.?s (weather|forecast)|weekly forecast|forecast for the (week|next)|(5|7|five|seven)[\s-]?day (weather )?(forecast|outlook))\b/ },

  { id: "weather.umbrella", re: /\b(umbrella|rain\s*coat|need.*(rain|wet)|is it.*(rain|wet)|going to rain|will it rain|chance of rain|rain.*(today|soon|later))\b/ },
  { id: "weather.jacket", re: /\b(jacket|jumper|coat|cold out|warm out|need.*(warm|layer))\b/ },
  { id: "weather.sunscreen", re: /\b(sunscreen|sun\s*block|uv|burn)\b/ },
  { id: "weather.wind", re: /\b(wind(y|s)?|breeze|gust)\b/ },
  { id: "weather.tomorrow", re: /\b(weather|forecast|hot|cold|rain|temp).*(tomorrow)|tomorrow.*(weather|forecast|like)\b/ },
  /* Future tense about the day — "what's the weather going to be like (today)",
     "today's forecast", "how's today looking". Below weather.tomorrow, so a
     named tomorrow still goes there; a named later day rides the day slot. */
  { id: "weather.outlook", flag: "v3BomOutlook", re: /\b((going to|gonna) be like|(weather|forecast)\b.*\btoday|today.s (weather|forecast)|how.s (today|the day) looking)\b/ },
  { id: "weather.today", re:/\b((high|top|max|low|min).*(today)|how (hot|cold|warm).*(today|get)|how (hot|cold|warm) will it|today.s (high|top|max))\b/ },
  { id: "weather.now", re: /\b(weather|temperature|how.s (it )?outside|outside like|how (hot|cold|warm) is it|what.s it like)\b/ },

  // ── The chore roster ────────────────────────────────────────────────────
  /* ⚠ ABOVE BOTH THE LISTS AND THE BINS, and each placement is load-bearing.
     `list.todo` matches a bare "to do", so "whose turn is it to do the bins"
     was a to-do-list question until this row sat above it. `house.bins`
     matches a bare "bins", so "who's on the bins" was answered with the
     colours and no name in it at all — the question asked and the question
     answered differing by the only word that mattered.

     It does not steal in the other direction because a duty word alone is not
     enough: "who" has to be within a few words of a NAMED CHORE, or the
     utterance has to say "turn" outright. "What's on my to-do list" and "who's
     home" name neither and are untouched. */
  { id: "house.chores", flag: "choreRoster", re: /\b(who|who.s|whose)\b.{0,24}\b(dogs?|feed(s|ing)?|bins?|rubbish|recycling|wheelie|chores?|roster)\b|\b(whose|my|your) turn\b|\bchore (roster|list)\b|\bam i (on|feeding|doing) the (bins?|dogs?)\b/ },

  // ── Lists ───────────────────────────────────────────────────────────────
  // ABOVE the calendar, deliberately. "what's on the shopping list" and
  // "what's on today" both begin "what's on", and the calendar's pattern is the
  // greedier of the two — with the order reversed it silently ate every
  // shopping-list question, which is exactly what the precedence tests caught.
  { id: "list.shopping", re: /\b(shopping list|groceries|grocery list|what.*(buy|shop))\b/ },
  { id: "list.todo", re: /\b(to.?do|task(s)?|jobs|my list|what.*(need|have) to do)\b/ },

  // ── The house ───────────────────────────────────────────────────────────
  { id: "house.media", re: /\b(what.s (playing|on the (tv|telly)|on telly)|now playing|what are we watching|what.s this song)\b/ },
  { id: "house.who", re: /\b(who.s (home|here|in)|is anyone (home|here|in)|anybody (home|here)|is (\w+) home)\b/ },
  { id: "house.bins", re: /\b(bin(s)?|recycling|rubbish|trash|garbage|wheelie)\b/ },
  { id: "house.vacuum", re: /\b(vacuum|roborock|robot|hoover)\b/ },
  { id: "house.downloads", re: /\b(download(s|ing)?|torrent|queue|sonarr|radarr)\b/ },

  // ── Personal ────────────────────────────────────────────────────────────
  // Widened after the fast lane missed "how'd I sleep" and the turn fell all
  // the way through to Claude, which has no CPAP data and said so. The house
  // holds the answer (sensor.cpap_total_myair_score); the only thing between
  // the question and it was this line. Bare "sleep" is still NOT enough — that
  // would swallow "sleep mode" and "I'm going to sleep", which action.goodnight
  // above already owns.
  { id: "self.sleep", re: /\b(how.?(d|did|was).{0,12}(i|my|you).{0,6}sleep|did (i|you) sleep|my sleep|sleep score|slept|night.?s sleep|sleep last night|sleep quality|cpap|myair|ahi)\b/ },
  { id: "self.commute", re: /\b(commute|traffic|how long.*(work|drive)|drive to work|get to work)\b/ },
  { id: "self.fuel", re: /\b(fuel|petrol|gas price|servo|fill up|cheapest.*(fuel|petrol))\b/ },

  // ── Cameras / security ──────────────────────────────────────────────────
  { id: "camera.last", re: /\b(who was at|anyone at|any (motion|movement)|anything happen|who came)\b/ },

  // ── Calendar ────────────────────────────────────────────────────────────
  // LAST of the content intents, because "what's on" is the greediest pattern
  // in the whole table and anything it can swallow must be given its chance
  // first.
  /* ⚠ ABOVE the calendar block for the same reason show.forecast sits above the
     weather one: cal.today matches a bare `what's on`, so "what have I got on
     for the next month" was answered with today's four events. A month phrase
     is required, so every unqualified calendar question still reaches cal.today.

     ⚠⚠ NOT IN DAY_INTENTS — BEYOND_RE matches "next month". See show.forecast. */
  { id: "show.ahead", flag: "v3CalendarAhead", re: /\b(next month|the month ahead|rest of the month|the (next|coming) few weeks|the weeks ahead|next couple of weeks)\b/ },

  /* Past tense only: "how's today looking" is a question about what's left of it.
     No "play ...": a sentence opening with it is a mutation and never reaches here. */
  { id: "show.lapse", flag: "v3DayLapse", re: /\b(how was (today|the day|your day)|how.s (today|the day|your day) been|replay (today|the day)|day in (20|twenty) seconds)\b/ },

  { id: "cal.tomorrow", re: /\b(tomorrow).*(on|happening|calendar|diary|schedule)|what.*(on|doing).*tomorrow\b/ },
  { id: "cal.next", re: /\b(next (event|thing|up)|what.s next|coming up|after this)\b/ },
  { id: "cal.free", re: /\b(am i free|are we free|anything on|much on|busy (today|tomorrow))\b/ },
  { id: "cal.today", re: /\b(what.s on( today)?|on today|today.*(happening|agenda|calendar|diary|schedule)|happening today|what.*going on)\b/ },

  // ── Show me (V3 depth 3 subjects) ───────────────────────────────────────
  // These carry a slot, so they are matched by a resolver below rather than a
  // bare regex — a camera name has to come out of the utterance, not just a
  // yes/no that one was mentioned.
  { id: "show.sky", re: /\b(show|pull up|bring up).*(sky|radar|rain map)|\b(the )?radar\b/ },
  { id: "show.tonight", re: /\b(show|what about).*(tonight)|what.s (on )?tonight\b/ },
  { id: "show.year", re: /\b(show|see).*(the year|this year|our year)\b/ },
  { id: "show.day", re: /\b(show).*(the day|my day|today.s shape)\b/ },

  // Two subjects that have a natural question form with no "show" in it. Both
  // sit at the very bottom because they are the last resort, and both were
  // previously unmatched — "what's for dinner" fell through to Assist, and the
  // briefing is caught one layer earlier on the incumbent by voiceCommands'
  // BRIEFING_RE, which runs before this table is ever consulted.
  { id: "show.recipe", re: /\b(what.s for dinner|what are we (having|cooking|eating)|dinner tonight|the recipe)\b/ },
  { id: "show.briefing", re: /\b(brief me|the briefing|catch me up|what did i miss)\b/ }
];

/* ── The show-me surfaces ───────────────────────────────────────────────────
   Resolved BEFORE the table above, and only when the utterance actually
   carries a show verb. That ordering is the whole design.

   Every noun below already belongs to a spoken intent higher up the table —
   "shopping list" to list.shopping, "what's playing" to house.media — so
   putting these in the table itself would have meant either shadowing those
   (and breaking the incumbent, which has no depth 3 to show them on) or being
   shadowed BY them (and never firing at all). Requiring the verb separates the
   two cleanly: "what's on the shopping list" is still a question to be
   answered, "show me the shopping list" is a request for the screen.

   ⚠ NO BARE TIME WORDS HERE. An earlier draft matched `today` and `what's on`,
   which quietly took "show me what's on today" off cal.today — a phrase people
   really say, answered correctly today. The nouns are all surface nouns.

   ⚠ Each id must also carry an ANSWERER in localAnswers.js. The incumbent has
   no subjects: it reaches these ids and falls straight through to answer(), so
   an id with no answerer would turn a working spoken reply into a trip to
   Assist. The answerers are what make this change invisible on the wall.
─────────────────────────────────────────────────────────────────────────── */
const SHOW_VERB = /\b(show|pull up|bring up|let me see|look at|check)\b/;

const SURFACES = [
  { id: "show.list",     re: /\b(shopping list|grocer(y|ies)|the shopping)\b/, slots: { list: "shopping" } },
  { id: "show.list",     re: /\b(to.?do list|task list|my list|the list)\b/,   slots: { list: "todo" } },
  { id: "show.recipe",   re: /\b(the recipe|dinner|the menu|what we.re (cooking|having))\b/ },
  { id: "show.briefing", re: /\b(the brief(ing)?|the rundown)\b/ },
  { id: "show.media",    re: /\b(what.s playing|now playing|the album|album art|what we.re watching)\b/ },
  { id: "show.year",     re: /\b(the year|this year|our year|memories|(the )?photos)\b/ },
  /* ⚠ BOTH BEFORE show.day, and that ordering is the whole point. show.day
     claims "the calendar", "the diary", "my schedule" — so "show me my calendar
     for next month" would be answered with TODAY if these sat below it. The
     week and the month are qualified readings of the same nouns and have to win
     the match before the unqualified one gets a look. */
  { id: "show.forecast", flag: "v3ForecastWeek", re: /\b(the forecast|the (weather )?week|next (7|seven) days|rest of the week|weekly forecast|(5|7|five|seven)[\s-]?day (weather )?(forecast|outlook))\b/ },
  { id: "show.ahead",    flag: "v3CalendarAhead", re: /\b(the month|next month|the month ahead|the weeks ahead|what.s coming up)\b/ },
  { id: "show.day",      re: /\b(the day|my day|the calendar|the diary|my schedule|the agenda)\b/ },
  /* Phase 6. ⚠ Last on purpose, and note that the noun here was ALREADY spoken
     for — not by this table, which has no status intent, but by voiceCommands'
     NAV_KEYWORD_MAP, which matches a bare "status"/"system" and switches the
     incumbent to its status view. That map runs AFTER matchIntent, so adding
     this row without a matching branch in voiceCommands would have quietly
     taken the incumbent's status view away and replaced it with a sentence.
     `show.camera` and `show.sky` are handled there for exactly this reason. */
  { id: "show.status",   re: /\b(the status|system status|the system|diagnostics)\b/ }
];

/* ── Flag-gated rows ────────────────────────────────────────────────────────
   A row carrying `flag` is skipped entirely while that feature is off, in BOTH
   match paths — so a flag-off build does not merely fail to draw the thing, it
   does not claim the sentence at all, and the utterance falls through to the
   lane it reached before. That is the strongest reading of this project's rule
   that a flag-off build behaves exactly as it did.

   ⚠ THE SPOKEN HALF IS WHY THIS IS AT THE MATCHER AND NOT IN THE SUBJECT
   REGISTRY. `show.ahead` has an answerer that counts events in a 31-day span,
   and until CALENDAR_LOOKAHEAD_DAYS is set server-side that span is truncated —
   recurring events simply are not in the feed past the month's edge. A subject
   that declines to draw would still leave the answerer saying "3 things coming
   up" about a feed that does not reach that far, which is the confident lie the
   whole day-slot machinery exists to prevent. Declining the sentence declines
   both halves together.

   Read off globalThis late, per call, never at module load: this module is pure
   and node-tested, so with no window the expression is undefined, the feature
   reads as off, and the historical behaviour is what the specs see. */
const featureOn = (name) => Boolean(globalThis.window?.CONFIG?.features?.[name]);

function matchSurface(text) {
  for (const { id, re, slots, flag } of SURFACES) {
    if (flag && !featureOn(flag)) continue;
    if (re.test(text)) return { id, slots: { ...(slots ?? {}) } };
  }
  return null;
}

/** Normalise a raw transcript for matching. Lowercase, strip punctuation that
 *  whisper sprinkles in, collapse whitespace, and drop a leading wake-word
 *  echo — the STT sometimes includes it and it derails anchored patterns. */
export function normalise(raw) {
  return String(raw ?? "")
    .toLowerCase()
    .replace(/[?!.,;:"]/g, " ")
    .replace(/\b(hey )?(mycroft|jarvis)\b/g, " ")
    // ── Contraction canonicalisation ──────────────────────────────────────
    // Whisper transcribes the same spoken phrase three ways depending on how
    // it was said and how much context it had: "who's home", "who is home",
    // and "whos home" all reach us for identical audio. Patterns written for
    // one form silently miss the other two, and it is invisible in tests unless
    // the tests deliberately use every form — which is how "who is home"
    // shipped as a dead phrase while "who's home" passed.
    //
    // So everything converges on the apostrophe form before matching.
    .replace(/\b(what|who|when|where|how|that|it|there|he|she) is\b/g, "$1's")
    .replace(/\b(what|who|when|where|how|that|it|there|let)s\b/g, "$1's")
    .replace(/\bdo not\b/g, "don't")
    .replace(/\bi am\b/g, "i'm")
    .replace(/\s+/g, " ")
    .trim();
}

/* ── Which day is the question about? ───────────────────────────────────────
   ⚠ Until 2026-08-15 the answer was always TODAY. `cal.free` matched the bare
   phrase "am i free" and carried no day slot at all, so "am I free next Tuesday
   afternoon?" was answered "You've got 1 thing on today." The microphone and
   the STT were perfect — the agent logged the sentence verbatim — and every
   word after "free" was simply discarded.

   That failure is worse than not answering, which is the part that shapes this
   whole block. A reply that is confident, fast and about a different day
   teaches the room to stop trusting the lane, and the lane's only asset is
   being trusted at 250ms. So this is the repo's own "absent is not empty" rule
   applied to time: resolve the day when it can be resolved EXACTLY, and
   DECLINE when it cannot. A decline costs one 2-4s trip to a lane that can
   reason about Tuesday; a wrong day costs the whole lane.

   ⚠⚠ THE RANGE IS BOUNDED BY THE FEED, NOT BY THE PARSER — this is the reason
   the resolver stops where it does, and it is not obvious from here.
   `/api/calendar/all` expands recurring events only inside
   `getRecurrenceWindow()`, the first of this month minus 7 days to the last of
   this month plus 7 (server/routes/calendar.js:20), while one-off events arrive
   unfiltered. Past that window the feed is SILENTLY INCOMPLETE: a standing
   weekly commitment is simply not in it, so "you're free" would be exactly the
   confident lie this block exists to prevent. Measured on the live feed
   2026-08-15: 383 events, only 8 future days carrying one, and nothing at all
   between 27 Aug and 19 Nov.

   A weekday name can never resolve more than 7 days out, and the window always
   reaches at least 7 days ahead (its floor is the last day of the month, plus
   7) — so every day this resolver CAN name is inside the complete part of the
   feed, by construction. Everything that would reach past it — a month, a date,
   "next week", "the weekend" — is refused rather than parsed.

   ⚠ THE WEATHER FAMILY READS THE SAME SLOT AND IS BOUNDED DIFFERENTLY. This
   resolver stays calendar-shaped: it is the widest range ANY caller may ask
   about, and each family narrows from there. See DAY_INTENTS below — the
   forecast's horizon is a property of the last refresh, not of this parser, so
   it is enforced where the data is, in localAnswers' forecastDay().
─────────────────────────────────────────────────────────────────────────── */

/** A day was named that the lane must not answer for. Deliberately distinct
 *  from `null`, which means no day was named at all and the intent's own
 *  default (today) still stands — that difference is the whole feature. */
export const DAY_BEYOND = Symbol("day-beyond-the-feed");

/* Full names only. Whisper writes spoken weekdays out in full, so the short
   forms buy nothing and cost collisions — a bare `sun` sits inside every
   question about sunset, and `sat` inside half the sentences in English. */
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/* Parts of a day as [from, to) in local hours. `arvo` is here because the house
   is in Brisbane and that is the word people actually say to it. */
const PARTS = [
  { re: /\bmorning\b/, word: "morning", from: 0, to: 12 },
  { re: /\b(afternoon|arvo)\b/, word: "afternoon", from: 12, to: 17 },
  { re: /\b(evening|tonight|night)\b/, word: "evening", from: 17, to: 24 }
];

const MONTHS = "january|february|march|april|may|june|july|august|september|october|november|december";

/* Everything that names a day the feed cannot be trusted about. Refusing here
   is always the safe direction: a false refusal costs one slow answer, a false
   parse costs a wrong one. That is why bare `may` is in the month list despite
   also being an English verb — nobody asks a kiosk "when may I". */
const BEYOND_RE = new RegExp(
  [
    `\\b(${MONTHS})\\b`,
    "\\b\\d{1,2}(st|nd|rd|th)\\b",
    "\\b(next|last|this) (week|fortnight|month|year)\\b",
    "\\bweekend\\b",
    "\\bin \\d+ (day|days|week|weeks|month|months)\\b",
    "\\byesterday\\b",
    `\\blast (night|${WEEKDAYS.join("|")})\\b`
  ].join("|")
);

const ordinal = (n) => {
  const teen = n % 100;
  if (teen >= 11 && teen <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
};

/* How the day gets SAID. Today and tomorrow are named the way people name them;
   a weekday also carries its date, which is what makes the "next Tuesday"
   reading below safe to take.

   TWO forms, because English needs both. `label` heads a sentence ("Tuesday,
   the 18th: Physio"); `when` is the same day as a prepositional phrase and
   carries its own "on", because the preposition is not uniform — "nothing on
   today" and "nothing on tonight" are right, and "nothing on this morning" is
   not. Getting that wrong is small and audible, which on a spoken surface is
   the kind of wrong that gets noticed every time. */
function nameDay(offset, part, now) {
  const w = part?.word ?? null;
  if (offset === 0) {
    if (!w) return { label: "today", when: "on today" };
    if (w === "evening") return { label: "tonight", when: "on tonight" };
    return { label: `this ${w}`, when: `this ${w}` };
  }
  if (offset === 1) {
    if (!w) return { label: "tomorrow", when: "on tomorrow" };
    const night = w === "evening" ? "night" : w;
    return { label: `tomorrow ${night}`, when: `tomorrow ${night}` };
  }
  /* Host-local, deliberately: `onDay()` in localAnswers.js buckets events with
     toDateString(), which is also host-local. Two clocks here would put the
     label and the events it counts on different days at the margins. */
  const d = new Date(now);
  d.setDate(d.getDate() + offset);
  const name = WEEKDAYS[d.getDay()];
  const label = `${name.charAt(0).toUpperCase()}${name.slice(1)}${w ? ` ${w}` : ""}, the ${ordinal(d.getDate())}`;
  return { label, when: `on ${label}` };
}

/**
 * Resolve the day an utterance is asking about.
 * @returns {{offset:number, part:object|null, label:string, when:string,
 *            dayLabel:string}|null|symbol}
 *          an object when a day resolves exactly, `null` when no day was named
 *          (the intent's own default stands), `DAY_BEYOND` when a day was named
 *          that the feed cannot be trusted about.
 *
 * `dayLabel` is `label` WITHOUT the part of day, and it exists because the two
 * data sources have different resolutions. The calendar knows what time an
 * event starts, so it can honour "Tuesday afternoon" and say it back. The
 * forecast is DAILY — one high, one low, one rain chance per day — so a weather
 * answer that echoed "Tuesday afternoon" would be claiming a precision the feed
 * does not have. It says "Tuesday, the 18th" instead, and the listener hears
 * that they were given the day.
 */
export function resolveDay(raw, now = new Date()) {
  const text = normalise(raw);
  if (!text) return null;
  if (BEYOND_RE.test(text)) return DAY_BEYOND;

  const part = PARTS.find((p) => p.re.test(text)) ?? null;

  let offset = null;
  if (/\btomorrow\b/.test(text)) offset = 1;
  else if (/\btoday\b/.test(text)) offset = 0;
  else {
    const idx = WEEKDAYS.findIndex((d) => new RegExp(`\\b${d}\\b`).test(text));
    if (idx >= 0) {
      /* "Next Tuesday" is genuinely ambiguous in English and speakers disagree
         about it. Rather than pick a reading and hide it, the lane takes the
         NEAREST future occurrence and NAMES THE DATE in the reply, so a
         mismatched reading is audible and self-correcting instead of silent.
         The one place "next" changes the answer is when it is said ON that
         weekday, where it cannot mean today. (Owner's call, 2026-08-15.) */
      const delta = (idx - now.getDay() + 7) % 7;
      offset = delta === 0 && new RegExp(`\\bnext ${WEEKDAYS[idx]}\\b`).test(text) ? 7 : delta;
    }
  }

  // A bare part of day with no day attached means the one we are in.
  if (offset === null && !part) return null;
  const resolved = offset ?? 0;
  const named = nameDay(resolved, part, now);
  const bare = part ? nameDay(resolved, null, now) : named;
  return { offset: resolved, part, ...named, dayLabel: bare.label };
}

/* Which days each intent is able to honour. An intent asked about a day it
   cannot answer for DECLINES, and the turn falls through to a lane that can —
   rather than answering confidently about a different day.

   ⚠⚠ TWO FAMILIES, TWO DIFFERENT BOUNDS, and that is the whole reason F8 was
   not folded into F7. The calendar's limit is the RECURRENCE WINDOW described
   above, which is knowable here and enforced here. The weather's limit is
   however many days /api/weather/forecast actually returned this refresh —
   seven on the live box, none at all when the upstream is down and the fallback
   answers with `{ days: [] }`. That is not knowable from a pure matcher, so a
   weather row saying `true` below means "the day may be PASSED ON", not "the
   day can be answered": localAnswers' forecastDay() looks it up BY DATE and
   returns null when the feed does not reach it.

   The two rows that say `offset === 0` are a different refusal, and a permanent
   one: the forecast's per-day record carries a high, a low, a condition and a
   rain chance — and NO uv and NO wind. There is nothing to be right with, so
   those questions decline any day but today rather than quietly answering with
   the current reading. */
const DAY_INTENTS = {
  "cal.today": () => true,
  "cal.free": () => true,
  "cal.tomorrow": (d) => d.offset === 1,
  "cal.next": () => false,            // "what's next" has no day to take
  "show.day": (d) => d.offset === 0,  // the subject draws today, and only today

  /* The dog roster is a NIGHT roster, so "whose turn tomorrow" is a real
     question with a real answer and it must not be answered with tonight's
     name — the F7 defect exactly, one chore over. The route sends tonight and
     tomorrow and no further, so anything beyond declines and falls through to
     the model, which is told the alternation RULE in the digest and can work
     Saturday out from it. */
  "house.chores": (d) => d.offset === 0 || d.offset === 1,

  "weather.now": () => true,
  "weather.today": () => true,
  "weather.outlook": () => true,
  "weather.tomorrow": (d) => d.offset === 1,
  "weather.umbrella": () => true,
  "weather.jacket": () => true,
  "weather.sunscreen": (d) => d.offset === 0,   // no uv in the forecast feed
  "weather.wind": (d) => d.offset === 0         // no wind in the forecast feed
};

/* Applied to BOTH match paths — the show-verb resolver returns before the
   table is ever reached, so a guard in only one of them would leave the other
   answering about the wrong day. */
function gateDay(result, text) {
  if (!result || !(result.id in DAY_INTENTS)) return result;
  const day = resolveDay(text);
  if (day === DAY_BEYOND) return null;
  if (!day) return result;
  if (!DAY_INTENTS[result.id](day)) return null;
  // show.day can only be today, so it needs no slot to say so.
  if (result.id !== "show.day") result.slots = { ...(result.slots ?? {}), day };
  return result;
}

/** Pull a camera id out of an utterance, or null. Longest alias first so
 *  "side gate" is not shadowed by "side" or "gate". */
export function matchCamera(text) {
  const t = normalise(text);
  const pairs = [];
  for (const [id, aliases] of Object.entries(CAMERA_ALIASES)) {
    for (const a of aliases) pairs.push([id, a]);
  }
  pairs.sort((x, y) => y[1].length - x[1].length);
  for (const [id, alias] of pairs) {
    if (new RegExp(`\\b${alias.replace(/\s+/g, "\\s+")}\\b`).test(t)) return id;
  }
  return null;
}

/**
 * Match an utterance to a local intent.
 * @returns {{id: string, slots: object}|null} null means "not ours" — the
 *          caller falls through to HA Assist and then to the model.
 */
/* A leading imperative verb means the utterance is a COMMAND, not a question,
   and commands belong to HA Assist — it owns the devices and the todo lists,
   and it can actually change something. "add oat milk to the shopping list"
   shares almost every word with "what's on the shopping list" and means the
   opposite; without this guard the fast lane cheerfully reads the list back
   instead of adding to it.

   Anchored to the START on purpose. An unanchored \bset\b would swallow "what
   time does the sun set", which is the kind of collision that only shows up
   once someone actually asks. */
const MUTATION_RE =
  /^(please\s+)?(can|could|would)?\s*(you\s+)?(add|put|remove|delete|clear|set|turn|switch|play|pause|stop|open|close|lock|unlock|dim|brighten|remind|create|schedule|start|make|send|call)\b/;

/* ── The photograph veto ────────────────────────────────────────────────────
   "Not this one" is the only quality signal the photo library has; everything
   automatic was measured and rejected (see services/photoVeto.js). Matching it
   here rather than in INTENTS because of the mutation guard below.

   ⚠⚠ THESE MUST BE TESTED BEFORE `MUTATION_RE`, and the exception is principled
   rather than convenient. That guard sends commands to HA Assist because Assist
   owns the things a command can change — but Assist cannot hide a photograph on
   this wall, and neither can the model behind it. "delete this photo" and
   "remove that one" open with banned verbs, so without this they fall through
   to a lane that can only *sound* like it complied. The local lane is the only
   lane that can act, so it is the only lane allowed to match.

   Kept narrow deliberately: every alternative names a photograph, or is one of
   the two bare demonstratives ("not this one"/"not that one") that only ever
   mean this while a photograph is on the wall. The handler falls through when
   the ground has nothing showing, so a stray match costs a beat, not a memory. */
/* ── The dog show (V3, features.v3DogVoice) ────────────────────────────────
   An ACTING id, like the veto and the timers: the lane plays Benji and Teddy
   (src/v3/core/dog-show.js) and there is no answerer to pair it with. V3 is the
   only surface with dogs; the incumbent has no branch for it, so there the
   sentence goes on to Assist exactly as it did before, as a timer does.

   Asked for by a verb that means "let me SEE them" — never a bare "dogs",
   which the chore roster owns ("who's feeding the dogs") and which a question
   about the real dogs would be. "Check on the dogs" is left alone on purpose:
   that is a camera question. One dog named becomes `slots.dog`. */
const DOG_SHOW_RE = /\b(show (me |us )?|bring out |let me see |let's see |where are |where's )(the )?(dogs|dog|doggies|doggos|pups|puppies|benji|teddy)\b|\bdog show\b/;

function matchDogShow(text) {
  if (!featureOn("v3DogVoice") || !DOG_SHOW_RE.test(text)) return null;
  const named = [...new Set(text.match(/\b(benji|teddy)\b/g) ?? [])];
  return { id: "dogs.show", slots: named.length === 1 ? { dog: named[0] } : {} };
}

/* ── The dogs the family has lost (V3, features.v3DogVideos) ───────────────
   "Show me Boof" plays one of their own videos (src/v3/subjects/dog-video.js). Whole
   sentence only, so a name inside some other request never starts one. The second
   column is spellings of the name. The third is ordinary words the recogniser wrote for
   it (the wall's log and a synthetic run, 2026-12-25), so those count only straight after
   "show me". "Show me something" was one too, and is left out: people say it. */
const LOST_DOGS = [
  ["Boof", "boof|boofy|buff|bouf|poof", "both|booth|boo|boo-boo|booze"],
  ["Sooty", "sooty|sootie|suty|suity|sudi|suti", "sweetie|sorting|sorry|study"],
  ["Brodie", "brodie|brody|brodey|bodie|bodhi", "brother"]
];
const LOST_DOG = LOST_DOGS.map(([, heard]) => heard).join("|");
const DOG_VIDEO_RE = new RegExp(
  "^(?:(?:please|can you|could you|can we|can i|could we|i want to|i'd like to|let me|let us|let's) )*" +
  "(?:show(?: me| us)?|play(?: me| us)?|see|hear|watch|put on) " +
  "(?:(?:a|the|some|another|video|videos|clip|clips|of|our|old) )*" +
  `((?:${LOST_DOG})(?:(?: and)? (?:${LOST_DOG}))*)` +
  "(?:'s)?(?: (?:video|videos|clip|clips|again|please|barking|bark))*$"
);
// "Show me" itself has been heard as "shut me" and "shiny".
const DOG_MISHEARD = LOST_DOGS.map(([, heard, words]) => `${heard}|${words}`).join("|");
const DOG_MISHEARD_RE = new RegExp(
  `^(?:show me|shut me|shiny) ((?:${DOG_MISHEARD})(?:(?: and)? (?:${DOG_MISHEARD}))*)(?: please)?$`
);

// "Show me Sooty" on the wall's own microphone, 2026-12-25: no word of it survived.
const SOOTY_HEARD_AS = "shows so the";

function matchDogVideo(text) {
  if (!featureOn("v3DogVideos")) return null;
  if (text === SOOTY_HEARD_AS) return { id: "show.dog", slots: { dogs: ["Sooty"] } };
  const heard = (DOG_VIDEO_RE.exec(text) ?? DOG_MISHEARD_RE.exec(text))?.[1].split(" ");
  if (!heard) return null;
  const dogs = LOST_DOGS.filter(([, names, words]) => `${names}|${words}`.split("|").some((n) => heard.includes(n))).map(([dog]) => dog);
  return { id: "show.dog", slots: { dogs } };
}

const PHOTO_VETO_RE =
  /\b(not (this|that) (one|photo|picture|image)|(hide|delete|remove) (this|that|it)( ?(one|photo|picture|image))?|never show (this|that|it)( one| photo| picture| image)?( again)?|get rid of (this|that|it)( one| photo| picture| image)?|don.t (show|like) (this|that)( one| photo| picture| image)?)\b/;

/* The way back. Speech misfires, and a veto with no undo turns one mishearing
   into a photograph nobody can find again. */
const PHOTO_RESTORE_RE =
  /\b(bring (that|it|the photo|the picture) back|put (that|it) back|undo( that)?|i did ?n.t mean (that|it)|bring back (that|the last) (one|photo|picture))\b/;
/* Whisper's spelling of a spoken "undo that", heard twice running on
   2026-10-25 and answered by the AI lane instead. Anchored to the WHOLE
   utterance: "go to the shop and do that" is not an undo. */
const UNDO_HEARD_AS_RE = /^an(?:d)? do (?:that|it)$/;

/* ── The list write lane ────────────────────────────────────────────────────
   docs/AUGUST-IMPROVEMENTS.md §3. The same principled exception the photograph
   veto above claims, for the same reason and with one difference worth stating.

   Assist genuinely does own the lists, and these phrasings are ones it can
   often handle — so this is not "Assist cannot", it is "Assist cannot be
   CHECKED". It answers from the service call returning, which is how this house
   came to be told a light was on while it was off. The local lane writes and
   then RE-READS, so what the wall says is what the list says.

   ⚠ EVERY PATTERN HERE NAMES A LIST, and that is the bound that makes stealing
   these utterances from Assist safe. "add oat milk" on its own still goes to
   Assist; only "…to the shopping list" comes here. The one exception is the
   cross-off family, which cannot name a list and stay natural — and it is safe
   for a different reason: the server answers `no-such-item` for anything that
   is not actually on the list, and the handler then falls through to the next
   lane exactly as if this had never matched.

   ⚠ ORDER. LIST_UNDO_RE must be tested BEFORE PHOTO_RESTORE_RE, which matches a
   bare "put that back" and would otherwise swallow "put it back on the list".
   The three write verbs are tested AFTER the photograph patterns, because
   "delete this photo" is a photograph and must stay one. */

const LIST_NOUN = "(?:shopping|grocery|groceries|house|household|to ?do|task)";
const LIST_TAIL = `(?:the |my |our )?(?:${LIST_NOUN} )?lists?`;
const POLITE = "(?:please )?(?:can |could |would )?(?:you )?(?:please )?";

/* Which of the two writable lists was meant. Bare "the list" is the shopping
   list: it is the one this house says out loud, and the server refuses anything
   that is not one of the two regardless of what is decided here. */
const HOUSEHOLD_LIST_RE = /\b(?:house|household|both|to ?do|task)s? list\b/;
const listTarget = (text) => (HOUSEHOLD_LIST_RE.test(text) ? "household" : "shopping");

const LIST_UNDO_RE = new RegExp(`\\b(?:put|pop|stick) (?:it|that|them) back on ${LIST_TAIL}\\b`);

const LIST_WRITE_PATTERNS = [
  {
    id: "list.add",
    re: new RegExp(`^${POLITE}(?:add|put|stick|chuck|pop) (.+?) (?:to|on|onto) ${LIST_TAIL}\\b`)
  },
  {
    id: "list.remove",
    re: new RegExp(`^${POLITE}(?:take|remove|delete|get rid of) (.+?) (?:off|from) ${LIST_TAIL}\\b`)
  },
  // "cross off the bread" and "cross the bread off" are the same sentence with
  // the particle moved, and people say both.
  {
    id: "list.complete",
    re: new RegExp(`^${POLITE}(?:cross|tick|check|scratch|knock) off (.+?)(?: (?:off|from) ${LIST_TAIL})?$`)
  },
  {
    id: "list.complete",
    re: new RegExp(`^${POLITE}(?:cross|tick|check|scratch|knock) (.+?) off(?: ${LIST_TAIL})?$`)
  },
  /* ⚠ "the" or "some" is required, and it is the whole bound on this pattern.
     "we got the milk" is a list sentence; "we got a new car" is not, and the
     article is what separates them. Anything that slips through is caught by
     the readback answering `no-such-item`, which falls through rather than
     replying — so the cost of a false match is one local round trip. */
  {
    id: "list.complete",
    re: /^(?:we|i)(?:'ve| have| ve)? (?:got|bought|picked up) (?:the|some) (.+?)$/
  }
];

/* The word the room used, tidied. Trailing "please", a leading article, and the
   filler that survives whisper are all noise around the thing itself. */
function cleanItem(raw) {
  return String(raw ?? "")
    .replace(/\b(?:please|thanks|thank you)\b\s*$/, "")
    .replace(/^(?:a|an|the|some|any) /, "")
    .trim();
}

function matchListWrite(text) {
  if (!featureOn("voiceListWrites")) return null;

  for (const { id, re } of LIST_WRITE_PATTERNS) {
    const m = text.match(re);
    if (!m) continue;
    const item = cleanItem(m[1]);
    // A verb with nothing after it is not a list instruction. "take that off
    // the list" names nothing the server could find, and guessing which item
    // was meant is exactly the move that makes a spoken write untrustworthy.
    if (!item || /^(?:it|that|this|them|those|these|one)$/.test(item)) continue;
    /* Did the room actually say "list"? The caller uses this to decide whether
       a failure is spoken or swallowed: an utterance that named a list deserves
       an honest "there's no bread on it", and one that did not is far more
       likely to have been about something else entirely. */
    return { id, slots: { list: listTarget(text), item, named: /\blists?\b/.test(text) } };
  }
  return null;
}

/* ── Timers and reminders ───────────────────────────────────────────────────
   docs/research/FIELD-SCAN.md, round 1. The third principled exception to the
   mutation guard, and the plainest of the three: "set a timer" and "remind me"
   open with banned verbs, and NO other lane here can keep time. Assist's timers
   live on voice satellites, not on a conversation posted from a browser, and
   the model behind it would only sound like it had started one. The wall is
   the only thing in this house with a clock it can ring.

   ⚠ EVERY PATTERN NAMES A DURATION OR THE WORD TIMER/REMINDER, which is the
   bound that makes taking these from Assist safe. "set the lounge to 22" names
   neither and still goes to Assist.

   ⚠ BARE "stop"/"ok"/"thanks" ARE CLAIMED AS `timer.cancel` WITH `bare: true`,
   and the handler FALLS THROUGH unless a timer is actually ringing — the same
   bargain the photograph veto makes with an empty ground. "stop" said while the
   music plays must still reach Assist, and the matcher is pure, so it cannot
   know which one was meant; the lane that owns the ringing does.

   Relative durations only. "remind me at five" needs a wall clock and a day,
   which is the day-slot machinery's problem — declined here, so it falls
   through to a lane that can reason about it rather than being guessed. */

const NUMBER_WORDS = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90
};

const UNIT_MS = { second: 1_000, minute: 60_000, hour: 3_600_000 };

const NUM = "(?:\\d+|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[ -](?:one|two|three|four|five|six|seven|eight|nine))?|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen)";
const UNIT = "(?:hours?|hrs?|minutes?|mins?|seconds?|secs?)";
/* One or more "<n> <unit>" parts, optionally "and a half", joined by "and".
   "half an hour" and "an hour and a half" are the two forms nobody says with
   a number in them. */
const DURATION = `(?:half an hour|(?:${NUM})(?:[ -]and a half)?[ -]${UNIT}(?: and a half)?(?:(?: and)? (?:${NUM})[ -]${UNIT})*)`;

function wordNumber(raw) {
  if (/^\d+$/.test(raw)) return Number(raw);
  const parts = raw.split(/[ -]/);
  let total = 0;
  for (const p of parts) {
    if (!(p in NUMBER_WORDS)) return null;
    total += NUMBER_WORDS[p];
  }
  return total;
}

function unitMs(raw) {
  if (raw.startsWith("h")) return UNIT_MS.hour;
  if (raw.startsWith("m")) return UNIT_MS.minute;
  return UNIT_MS.second;
}

/**
 * "12 minutes", "an hour and a half", "1 hour 30 minutes" → milliseconds, or
 * null for anything it cannot read exactly. Pure; exported for the tests.
 */
export function parseDuration(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  if (text === "half an hour") return 30 * UNIT_MS.minute;
  const partRe = new RegExp(`(${NUM})([ -]and a half)?[ -](${UNIT})( and a half)?`, "g");
  let total = 0;
  let found = false;
  for (const m of text.matchAll(partRe)) {
    const n = wordNumber(m[1]);
    if (n === null) return null;
    const unit = unitMs(m[3]);
    total += (n + (m[2] || m[4] ? 0.5 : 0)) * unit;
    found = true;
  }
  return found && total > 0 ? Math.round(total) : null;
}

/* A name for the timer, if the room gave one: "a pasta timer", "a timer for
   the pasta". Short on purpose — it is printed in an uppercase pill. */
function timerLabel(raw) {
  const label = cleanItem(raw).replace(/\s+timer$/, "");
  if (!label || /^(?:a|an|the|my|new|another|it|that|this)$/.test(label)) return null;
  if (label.split(" ").length > 3) return null;
  return label;
}

const SET_VERB = `${POLITE}(?:set|start|make|put on)(?: me)?`;

/* Group numbers per pattern, read by name — the four shapes put the duration
   and the name in different places, and guessing from the captured text is how
   "a 10 minute timer" once became a timer named "10 minute". */
const TIMER_SET_PATTERNS = [
  // "set a timer for 10 minutes (for the pasta)" · "start a pasta timer for 10 minutes"
  { re: new RegExp(`^${SET_VERB} (?:a |an |the |another )?(?:(.{1,30}?) )?timer (?:for |of )?(${DURATION})(?: for (?:the )?(.{1,30}))?$`), name: 1, dur: 2, tail: 3 },
  /* "set a timer for pasta for 30 seconds" — the label BEFORE the duration.
     Said at the wall 2026-09-16 and heard correctly by the STT, but no shape
     above can reach it: the first needs the name in front of "timer", and its
     optional tail only comes AFTER the duration. It fell through to Assist,
     which answered "I don't have a timer function".

     The anchored `for (${DURATION})$` means two `for` groups are required, so
     this shape cannot see "set a timer for 30 seconds" at all. Kept BELOW the
     duration-first pattern so "set a timer for 10 minutes for the pasta" is
     still claimed there, exactly as before.

     ⚠ Neither of those is what actually protects "set a timer for 30 seconds"
     from becoming a timer NAMED "30 seconds". MEASURED 2026-09-16 by injection:
     hoisting a one-`for` version of this pattern to the TOP of the array still
     did not produce the misread, because matchTimer does `if (ms === null)
     continue` — a pattern that matches without a READABLE duration is skipped
     and the next shape gets the sentence. That `continue` is the real guard;
     the anchor and the ordering are belt and braces. Don't remove the
     `continue` on the theory that the regexes are strict enough. */
  { re: new RegExp(`^${SET_VERB} (?:a |an |the |another )?timer (?:for |of )(?:the )?(.{1,30}?) for (${DURATION})$`), name: 1, dur: 2 },
  // "set a 10 minute timer (for the pasta)" · "set a 10 minute pasta timer"
  { re: new RegExp(`^${SET_VERB} (?:a |an )?(${DURATION}) (?:(.{1,30}?) )?timer(?: for (?:the )?(.{1,30}))?$`), dur: 1, name: 2, tail: 3 },
  // "timer for 10 minutes" · "10 minute timer"
  { re: new RegExp(`^timer (?:for )?(${DURATION})(?: for (?:the )?(.{1,30}))?$`), dur: 1, tail: 2 },
  { re: new RegExp(`^(${DURATION}) (?:(.{1,30}?) )?timer$`), dur: 1, name: 2 }
];

/* "set a timer" with no duration. Claimed rather than declined: the fall-through
   is a lane that cannot keep time and would only sound like it had, and the
   honest answer teaches the phrasing that works. */
const TIMER_SET_BARE_RE = new RegExp(`^${SET_VERB} (?:a |an |the |another )?(?:(.{1,30}?) )?timer$`);

const REMINDER_PATTERNS = [
  // "remind me in 20 minutes to check the oven"
  { re: new RegExp(`^${POLITE}remind (?:me|us) in (${DURATION}) (?:to |that |about )(.{1,80})$`), dur: 1, what: 2 },
  // "remind me to check the oven in 20 minutes"
  { re: new RegExp(`^${POLITE}remind (?:me|us) (?:to |that |about )(.{1,80}?) in (${DURATION})$`), dur: 2, what: 1 }
];

/* ⚠ NO "what's left on" and NO "how long on the": the first is the shopping
   list's phrasing and the second is the commute's. Every alternative here says
   "left"/"remaining" about time, or says "timer". */
const TIMER_QUERY_RE =
  /^(?:how (?:long|much time)(?:'s| is)?(?: is)? (?:left|remaining)|how long (?:left|to go)|what timers|how's the \w+ timer)\b|\btimers? (?:left|remaining|running|going|on)\b|\b(?:left|remaining) on (?:the |my )?(?:\w+ ){0,2}(?:timer|reminder)\b/;

const TIMER_CANCEL_RE =
  /^(?:please )?(?:cancel|stop|clear|delete|remove|turn off|kill|never mind|forget)(?: all)? (?:the |my |that |all )?(?:(.{1,30}?) )?(timers?|reminders?|alarm)(?: please)?$/;

const TIMER_BARE_STOP_RE =
  /^(?:stop|ok|okay|thanks|thank you|got it|alright|all right|shut up|quiet|enough|dismiss)(?: (?:thanks|thank you|please))?$/;

function matchTimer(text) {
  if (!featureOn("voiceTimers")) return null;

  for (const { re, dur, name, tail } of TIMER_SET_PATTERNS) {
    const m = text.match(re);
    if (!m) continue;
    const ms = parseDuration(m[dur]);
    if (ms === null) continue;
    const label = timerLabel((name && m[name]) || (tail && m[tail]) || "");
    return { id: "timer.set", slots: { ms, label } };
  }
  const bare = text.match(TIMER_SET_BARE_RE);
  if (bare) return { id: "timer.set", slots: { ms: null, label: timerLabel(bare[1] ?? "") } };

  for (const { re, dur, what } of REMINDER_PATTERNS) {
    const m = text.match(re);
    if (!m) continue;
    const ms = parseDuration(m[dur]);
    const task = cleanItem(m[what]);
    if (ms === null || !task) continue;
    return { id: "reminder.set", slots: { ms, text: task } };
  }

  const cancel = text.match(TIMER_CANCEL_RE);
  if (cancel) {
    return {
      id: "timer.cancel",
      slots: {
        all: /\ball\b|timers|reminders/.test(text),
        label: timerLabel(cancel[1] ?? ""),
        kind: /remind/.test(cancel[2]) ? "reminder" : "timer",
        // "turn off the alarm" said with nothing running is not necessarily
        // about this lane; "cancel the timer" is, and deserves an answer.
        named: /timer|remind/.test(cancel[2]),
        bare: false
      }
    };
  }
  if (TIMER_BARE_STOP_RE.test(text)) {
    return { id: "timer.cancel", slots: { all: false, label: null, kind: "timer", named: false, bare: true } };
  }

  if (TIMER_QUERY_RE.test(text)) {
    const named = text.match(/\b(?:the|my) (\w+(?: \w+)?) timer\b/);
    return { id: "timer.query", slots: { label: named ? timerLabel(named[1]) : null } };
  }
  return null;
}

/* ── Adding to the calendar ─────────────────────────────────────────────────
   docs/research/FIELD-SCAN.md round 2, #8 (features.v3VoiceCalendarAdd). The
   event goes to the shared iCloud "Home" calendar the family's phones show,
   through the loopback route in server/routes/calendar.js, which re-reads what
   it wrote. Saved at once and said back with its DATE, so a misheard day is
   audible; "undo that" removes it (owner's call, 2026-10-24).

   ⚠ THE BOUND THAT MAKES TAKING THESE FROM ASSIST SAFE: the sentence names the
   calendar (or the diary), OR it starts "add"/"book" and names a day or a
   clock time with no list, timer or reminder in it (CAL_IMPLICIT_RE, owner's
   call 2026-10-24). "add milk" says neither and still goes elsewhere. Once a
   sentence is claimed, every failure is SPOKEN: a `problem` slot says what
   was missing instead of guessing it.

   ⚠ A DAY IS REQUIRED. "Add dentist to the calendar at 3" does not get today
   quietly assumed — the house asks for the day. A wrong day on two phones is
   the expensive mistake here; a second sentence is the cheap one.

   Bare hours with no am/pm read 1-7 as afternoon and 8-11 as morning, unless
   the room said "morning"/"arvo"/"tonight". The spoken readback names the time,
   so a wrong reading is heard at once and undone. */

const CAL_NOUN = "(?:the |my |our )?(?:home |family |shared |house )?(?:calendar|diary)";
/* Whisper's lead-ins and mishearings, from the owner's own tries (2026-10-25):
   "I'm sorry add test to calendar…" and "I had a test to the calendar…" for
   "add a test". The lead-in is noise before the verb; "i had" is read as a
   verb only here, where the calendar is named after it. */
const CAL_LEAD = "(?:(?:i'm |i am )?sorry |um+ |uh+ |oh |ok(?:ay)? |so )*";
const CAL_ADD_PATTERNS = [
  new RegExp(`^${CAL_LEAD}${POLITE}(?:add|i had|put|pop|stick|chuck|book|schedule|write) (.+?) (?:to|on|in|into|onto) ${CAL_NOUN}(?: (.*))?$`),
  new RegExp(`^${CAL_LEAD}${POLITE}(?:add|put|pop|stick|write) (?:to|on|in|into|onto) ${CAL_NOUN} (.+)$`)
];
/* A write to the calendar in a shape the patterns cannot read. The house
   answers it itself — the AI lane can only say "do it yourself", which is
   wrong when the house can. A question about the calendar is not a write. */
const CAL_WRITE_HINT = new RegExp(`\\b(?:add|added|had|put|pop|stick|book|write)\\b.*\\b(?:to|into|onto) ${CAL_NOUN}\\b`);
const CAL_QUESTION = /^(?:what|when|which|who|whose|did|do|does|have|has|is|are|was|how|can i|could i)\b/;
/* No calendar named: "add dentist appointment at 2pm next Sunday" was the
   owner's own first sentence to this (2026-10-24), and it went to the AI lane,
   which said "Got it" over nothing saved. Claimed only when a day or a clock
   time is said, and never when a list, timer or reminder is named: "add milk"
   says neither and stays someone else's sentence. Whisper writes a spoken "add"
   as "Added" often enough to accept both. */
const CAL_IMPLICIT_RE = new RegExp(`^${CAL_LEAD}${POLITE}(?:add|added|book) (.+)$`);
const CAL_IMPLICIT_VETO = /\b(?:lists?|timers?|reminders?|alarms?)\b/;
const CAL_UNDO_RE = new RegExp(
  `\\b(?:take|get|delete|remove) (?:that|it|that event|the last event) (?:off|from) ${CAL_NOUN}\\b|\\bundo (?:that|the) (?:event|calendar( event)?)\\b`
);

const HOUR_WORDS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, eleven: 11, twelve: 12
};
const HOUR = `(?:\\d{1,2}|${Object.keys(HOUR_WORDS).join("|")})`;
const MERIDIEM = "(?:a ?m|p ?m)";
/* One clock time, non-capturing, so it can sit inside a range. normalise() has
   already turned "3:30" and "3.30" into "3 30", and "p.m." into "p m". */
const MINUTE_WORDS = { fifteen: 15, thirty: 30, "forty five": 45, "forty-five": 45 };
const MINUTES = "(?:\\d{2}|fifteen|thirty|forty[ -]five)";
const CLOCK = `(?:noon|midday|(?:(?:half past|quarter past|quarter to) )?${HOUR}(?: ${MINUTES})?(?: ?${MERIDIEM}| o'?clock)?)`;
const RANGE_RE = new RegExp(`\\b(?:from|between|at) (${CLOCK}) (?:to|until|till|and) (${CLOCK})\\b`);
const AT_RE = new RegExp(`\\bat (${CLOCK})\\b`);
const BARE_TIME_RE = new RegExp(`\\b(${HOUR}(?: ${MINUTES})? ?${MERIDIEM}|noon|midday)\\b`);
const FOR_RE = new RegExp(`\\bfor (${DURATION})\\b`);
const PART_RE = /\b(?:in the |this |tomorrow )?(morning|afternoon|arvo|evening|night)\b/;

const CAL_MONTHS = MONTHS.split("|");
const DAY_NUM = "(\\d{1,2})(?:st|nd|rd|th)?";
const DATE_PATTERNS = [
  { re: new RegExp(`\\b(?:(?:on|for) )?(?:the )?${DAY_NUM} (?:of )?(${MONTHS})\\b`), day: 1, month: 2 },
  { re: new RegExp(`\\b(?:(?:on|for) )?(${MONTHS}) (?:the )?${DAY_NUM}\\b`), day: 2, month: 1 },
  { re: /\b(?:(?:on|for) )?the (\d{1,2})(?:st|nd|rd|th)\b/, day: 1 }
];
const WEEKDAY_RE = new RegExp(`\\b(?:(?:on|for) )?(?:(this coming|this|next) )?(${WEEKDAYS.join("|")})\\b`);
const RELATIVE_RE = /\b(?:(?:on|for) )?(?:the )?(day after tomorrow|today|tonight|tomorrow)\b/;

const pad = (n) => String(n).padStart(2, "0");
const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** "half past 3 p m" → { h, m, meridiem } in 12-hour terms, or null. */
function readClock(raw) {
  const s = raw.trim();
  if (s === "noon" || s === "midday") return { h: 12, m: 0, meridiem: "pm" };
  const m = s.match(new RegExp(`^(?:(half past|quarter past|quarter to) )?(${HOUR})(?: (${MINUTES}))?(?: ?(${MERIDIEM})| o'?clock)?$`));
  if (!m) return null;
  let h = /^\d+$/.test(m[2]) ? Number(m[2]) : HOUR_WORDS[m[2]];
  let min = m[3] ? MINUTE_WORDS[m[3]] ?? Number(m[3]) : 0;
  if (m[1] === "half past") min = 30;
  if (m[1] === "quarter past") min = 15;
  if (m[1] === "quarter to") { min = 45; h = h === 1 ? 12 : h - 1; }
  if (h > 23 || min > 59) return null;
  const meridiem = m[4] ? (m[4].startsWith("p") ? "pm" : "am") : null;
  if (meridiem && (h < 1 || h > 12)) return null;
  return { h, m: min, meridiem };
}

/** A 12-hour reading to minutes after midnight, using the part of day said. */
function toMinutes({ h, m, meridiem }, part) {
  let hour = h;
  if (meridiem === "pm" && h < 12) hour += 12;
  else if (meridiem === "am" && h === 12) hour = 0;
  else if (!meridiem && h <= 12) {
    if (part === "morning") hour = h === 12 ? 0 : h;
    else if (part) hour = h < 12 ? h + 12 : 12;
    else if (h >= 1 && h <= 7) hour = h + 12;
  }
  return hour * 60 + m;
}

function resolveCalendarDay(text, now) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  for (const { re, day, month } of DATE_PATTERNS) {
    const m = text.match(re);
    if (!m) continue;
    const dom = Number(m[day]);
    let d;
    if (month) {
      const mon = CAL_MONTHS.indexOf(m[month]);
      d = new Date(today.getFullYear(), mon, dom);
      if (d.getMonth() !== mon) return { problem: "day" };
      if (d < today) d = new Date(today.getFullYear() + 1, mon, dom);
    } else {
      d = new Date(today.getFullYear(), today.getMonth(), dom);
      if (d.getDate() !== dom) return { problem: "day" };
      if (d < today) d = new Date(today.getFullYear(), today.getMonth() + 1, dom);
      if (d.getDate() !== dom) return { problem: "day" };
    }
    // "Tuesday the 28th" — the number is the authority; the weekday goes too.
    return { date: d, spans: [m[0], text.match(WEEKDAY_RE)?.[0]].filter(Boolean) };
  }
  const wd = text.match(WEEKDAY_RE);
  if (wd) {
    const idx = WEEKDAYS.indexOf(wd[2]);
    const delta = (idx - today.getDay() + 7) % 7;
    // The same reading resolveDay() takes (owner's call, 2026-08-15): nearest
    // future occurrence, and "next" only moves it when said ON that weekday.
    const offset = delta === 0 && wd[1] === "next" ? 7 : delta;
    return { date: new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset), spans: [wd[0]] };
  }
  const rel = text.match(RELATIVE_RE);
  if (rel) {
    const offset = { today: 0, tonight: 0, tomorrow: 1, "day after tomorrow": 2 }[rel[1]];
    return {
      date: new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset),
      spans: [rel[0]],
      part: rel[1] === "tonight" ? "evening" : null
    };
  }
  return { problem: "day" };
}

/* The title as the room said it. normalise() lowercased it, and "Brett's
   haircut" should reach the phones capitalised the way whisper wrote it. */
function titleCase(title, raw) {
  const words = title.split(" ").map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const m = String(raw ?? "").match(new RegExp(words.join("[^a-z0-9']+"), "i"));
  const shown = m ? m[0] : title;
  return shown.charAt(0).toUpperCase() + shown.slice(1);
}

const DANGLING = /^(?:on|at|for|from|to|in|this|next|and|please)\b\s*|\s*\b(?:on|at|for|from|to|in|this|next|and|please)$/;

/**
 * "add dentist to the calendar on tuesday at 3 p m" → the event to write.
 * Pure; `now` is injectable for the tests.
 *
 * @returns {null | {id:"cal.add", slots:{problem:"day"|"title"|"time"}} |
 *          {id:"cal.add", slots:{title:string, date:string, time:string|null, minutes:number}}}
 */
export function parseCalendarAdd(raw, now = new Date()) {
  const text = normalise(raw);
  let rest = null;
  for (const re of CAL_ADD_PATTERNS) {
    const m = text.match(re);
    if (m) { rest = [m[1], m[2]].filter(Boolean).join(" "); break; }
  }
  if (rest === null) {
    const m = CAL_IMPLICIT_VETO.test(text) ? null : text.match(CAL_IMPLICIT_RE);
    const timed = m && (RANGE_RE.test(m[1]) || AT_RE.test(m[1]) || BARE_TIME_RE.test(m[1]));
    if (m && (timed || !resolveCalendarDay(m[1], now).problem)) rest = m[1];
    else if (CAL_WRITE_HINT.test(text) && !CAL_QUESTION.test(text)) return { id: "cal.add", slots: { problem: "heard" } };
    else return null;
  }
  const problem = (p) => ({ id: "cal.add", slots: { problem: p } });

  const cut = (span) => { rest = rest.replace(span, " ").replace(/\s+/g, " ").trim(); };

  let start = null;
  let end = null;
  const range = rest.match(RANGE_RE);
  const at = range ? null : rest.match(AT_RE) ?? rest.match(BARE_TIME_RE);
  if (range) {
    start = readClock(range[1]);
    end = readClock(range[2]);
    if (!start || !end) return problem("time");
    cut(range[0]);
  } else if (at) {
    start = readClock(at[1]);
    if (!start) return problem("time");
    cut(at[0]);
  }

  let minutes = 60;
  const dur = rest.match(FOR_RE);
  if (dur) {
    const ms = parseDuration(dur[1]);
    if (ms) minutes = Math.round(ms / 60_000);
    cut(dur[0]);
  }

  const day = resolveCalendarDay(rest, now);
  if (day.problem) return problem(day.problem);
  for (const span of day.spans) cut(span);

  const partMatch = rest.match(PART_RE);
  const part = day.part ?? (partMatch ? { arvo: "afternoon", night: "evening" }[partMatch[1]] ?? partMatch[1] : null);
  if (partMatch) cut(partMatch[0]);

  let title = cleanItem(rest);
  for (let prev = ""; prev !== title; ) { prev = title; title = cleanItem(title.replace(DANGLING, "")); }
  if (!title || /^(?:it|that|this|something|an? (?:event|appointment))$/.test(title)) return problem("title");

  let time = null;
  if (start) {
    const from = toMinutes(start, part);
    if (end) {
      let to = toMinutes(end, part);
      if (to <= from && to + 720 < 1440) to += 720;    // "from 11 to 1"
      if (to <= from) return problem("time");
      minutes = to - from;
    }
    time = `${pad(Math.floor(from / 60))}:${pad(from % 60)}`;
  }

  return { id: "cal.add", slots: { title: titleCase(title, raw), date: isoDay(day.date), time, minutes } };
}

function matchCalendar(text, raw) {
  if (!featureOn("v3VoiceCalendarAdd")) return null;
  if (CAL_UNDO_RE.test(text)) return { id: "cal.undo", slots: {} };
  return parseCalendarAdd(raw);
}

/* Which undo was meant. "bring back that photo" names a photograph; a bare
   "undo that" names whichever local change happened last, and the caller is the
   only thing that knows what that was. */
const restoreScope = (text) => (/\b(photo|picture|image)\b/.test(text) ? "photo" : "last");

/* Which chore was asked about, or null for "both / didn't say". Bins first:
   "who takes the bins out and feeds the dogs" is not a sentence anyone says,
   but "whose turn is it to put the bins out" IS, and it must not be read as a
   dog question because of the word "out". */
const CHORE_SLOTS = [
  { chore: "bins", re: /\b(bins?|rubbish|recycling|garbage|trash|wheelie)\b/ },
  { chore: "dogs", re: /\b(dogs?|feed(s|ing)?|pups?|puppy)\b/ }
];

function matchChore(text) {
  return CHORE_SLOTS.find((c) => c.re.test(text))?.chore ?? null;
}

export function matchIntent(raw) {
  const text = normalise(raw);
  if (!text) return null;
  // Before PHOTO_RESTORE_RE, which matches a bare "put that back".
  if (featureOn("voiceListWrites") && LIST_UNDO_RE.test(text)) {
    return { id: "list.undo", slots: { list: listTarget(text), named: true } };
  }
  // Before PHOTO_RESTORE_RE ("undo that event" is not a photograph) and before
  // the list writes and timers ("put dentist on the calendar for half an hour").
  const calendar = matchCalendar(text, raw);
  if (calendar) return calendar;
  if (PHOTO_RESTORE_RE.test(text) || UNDO_HEARD_AS_RE.test(text)) return { id: "photo.restore", slots: { scope: restoreScope(text) } };
  if (PHOTO_VETO_RE.test(text)) return { id: "photo.veto" };
  // After the photograph patterns: "delete this photo" is a photograph.
  const listWrite = matchListWrite(text);
  if (listWrite) return listWrite;
  // After the list writes ("put on" is not a timer when a list is named) and
  // before the guard, which would otherwise decline "set" and "remind".
  const timer = matchTimer(text);
  if (timer) return timer;
  // Before the guard: "bring out the dogs" is a show, not a command for Assist.
  const dogs = matchDogShow(text);
  if (dogs) return dogs;
  const dogVideo = matchDogVideo(text);
  if (dogVideo) return dogVideo;
  if (MUTATION_RE.test(text)) return null;

  // "show me the driveway" and friends resolve first when a camera is named,
  // because a camera name is a much stronger signal than any keyword below.
  // Then the other surfaces, for the same reason: with a show verb present the
  // person is asking for the screen, not for a sentence.
  if (SHOW_VERB.test(text)) {
    const cam = matchCamera(text);
    if (cam) return { id: "show.camera", slots: { camera: cam } };
    const surface = matchSurface(text);
    if (surface) return gateDay(surface, text);
  }
  // A bare "who was at the door" also names a camera worth surfacing.
  const bareCam = /\b(who was at|anyone at|any (motion|movement))\b/.test(text) ? matchCamera(text) : null;

  for (const { id, re, flag } of INTENTS) {
    if (flag && !featureOn(flag)) continue;
    if (re.test(text)) {
      const slots = {};
      if (id === "camera.last" && bareCam) slots.camera = bareCam;
      if (id === "house.chores") {
        const chore = matchChore(text);
        if (chore) slots.chore = chore;
      }
      if (id === "house.who") {
        const m = text.match(/\bis (\w+) home\b/);
        if (m && !["anyone", "anybody", "everyone"].includes(m[1])) slots.person = m[1];
      }
      return gateDay({ id, slots }, text);
    }
  }
  return null;
}

/**
 * Does this utterance open with a verb that asks the house to CHANGE
 * something? The same test `matchIntent` uses to decline, exported so the
 * caller can route on it without a second, drifting copy of the rule.
 *
 * Used by V3 to decide whether HA Assist is worth a round trip at all. Assist
 * owns the things a command can change; a question that changes nothing and
 * names nothing in the house is not its business, and asking it anyway costs
 * the room a full round trip to be told so.
 */
export function looksLikeMutation(raw) {
  return MUTATION_RE.test(normalise(raw));
}

/** Every intent id the lane can produce — used by the vocabulary card and by
 *  the tests, so a new intent cannot be added without both noticing. */
export const INTENT_IDS = Object.freeze([
  ...new Set([
    ...INTENTS.map((i) => i.id),
    ...SURFACES.map((s) => s.id),
    "show.camera"
  ])
]);

/**
 * The ids that ACT rather than answer — deliberately absent from INTENT_IDS,
 * which is the answerable set that local-voice.spec.js pairs with an answerer
 * in localAnswers.js. These have no answerer and never will; they change
 * something and report what they found afterwards.
 *
 * Exported because three places need the same list — V3's feature-census roster
 * and two assertions in feature-census.spec.js — and the census spec's own
 * warning applies to itself: a roster maintained by hand in several files is
 * one that goes quietly short.
 */
export const ACTING_INTENT_IDS = Object.freeze([
  "photo.veto",
  "photo.restore",
  ...new Set(LIST_WRITE_PATTERNS.map((p) => p.id)),
  "list.undo",
  "timer.set",
  "timer.cancel",
  "timer.query",
  "reminder.set",
  "dogs.show",
  "show.dog",
  "cal.add",
  "cal.undo"
]);
