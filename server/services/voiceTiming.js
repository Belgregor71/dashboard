import { performance } from "node:perf_hooks";

/* ═══ HOW LONG THE VOICE TAKES ═══════════════════════════════════════════════
   Two times per spoken request, kept as durations only: no words, no speaker, no
   time of day. docs/VOICE-TIMING.md has the method and its limits.

   stopToText   ESTIMATED. Nothing tells the server when someone stopped talking.
                It knows the last loudness frame, which is when recording ended,
                and adds the usual wait before that. A single one can be over a
                second short: this is for a day's pattern, not for one request.
   textToSound  MEASURED. Text arriving, to the page saying its own answer has
                started to play.
   ══════════════════════════════════════════════════════════════════════════ */

/** What the microphone usually waits after the last word before it stops recording. */
export const END_WAIT_MS = 480;
/** A loudness frame older than this belongs to some other recording (the agent gives speech-to-text 30 s). */
const LEVEL_MAX_AGE_MS = 35_000;
/** A page that has said nothing by now is not going to: reloaded, or its voice is off. */
export const ANSWER_WAIT_MS = 90_000;
const RECENT = 20;

export function makeVoiceTiming({ now = () => performance.now() } = {}) {
  let lastLevel = null, turn = 0, open = null;
  let tally = fresh();
  const recent = [];

  function fresh() {
    return { text: [], sound: [], silent: 0, unknown: 0 };
  }

  /** `answer`: spoken | none | replaced | unknown. Only the first has a time; a replaced one counts for nothing. */
  function settle(answer, textToSound = null) {
    const { stopToText } = open;
    open = null;
    if (stopToText !== null && answer !== "replaced") tally.text.push(stopToText);
    if (answer === "spoken") tally.sound.push(textToSound);
    if (answer === "none") tally.silent += 1;
    if (answer === "unknown") tally.unknown += 1;
    recent.push({ stopToTextEstimatedMs: stopToText, textToSoundMs: textToSound, answer });
    if (recent.length > RECENT) recent.shift();
  }

  const expire = () => {
    if (open && now() - open.at > ANSWER_WAIT_MS) settle("unknown");
  };

  return {
    /** A loudness frame: the microphone is recording someone. */
    level() {
      lastLevel = now();
    },

    /** Text has arrived. Returns the number the page answers with. */
    text() {
      expire();
      if (open) settle("replaced");
      const at = now();
      const since = lastLevel === null ? Infinity : at - lastLevel;
      lastLevel = null; // one recording, one request
      open = { turn: ++turn, at, stopToText: since <= LEVEL_MAX_AGE_MS ? Math.round(since + END_WAIT_MS) : null };
      return turn;
    },

    /** The page, about one request: its answer is now playing, or it ended without one. */
    answer({ turn: which, spoken, test = false }) {
      expire();
      if (!open || open.turn !== which) return; // replaced, already settled, or never ours
      if (test) open = null;
      else if (spoken) settle("spoken", Math.round(now() - open.at));
      else settle("none");
    },

    /** Everything since the last call, for the daily record. */
    take() {
      expire();
      const out = tally;
      tally = fresh();
      return out;
    },

    /** The last few, in memory only and gone on a restart: for checking against a recording. */
    recent: () => recent.map((r) => ({ ...r }))
  };
}

export const voiceTiming = makeVoiceTiming();
