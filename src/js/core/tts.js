/* ═══ V3-SHARED-RUNTIME ═════════════════════════════════════════════════════
   Loaded by V3 (the wall). The incumbent that shared it was retired 2026-10-03.
   `src/js/` is not the old dashboard — it is V3's runtime library. A cleanup
   that retires "the legacy tree" takes this file out from under V3 with it.
   docs/design/V3-CUTOVER.md §1 · guarded by tests/v3-closure.spec.js
   ════════════════════════════════════════════════════════════════════════ */

import { arbiterOn, maySpeak, claimSpeech, releaseSpeech, quiet } from "./arbiter.js";

let currentAudio = null;
let currentAudioUrl = null;
/* HOUSE-MIND S3 (core/arbiter.js). Advanced by every new utterance AND by every
   silence(), so an utterance can tell, after its synthesis round trip, whether
   anything superseded or silenced it while it waited. Without that check a
   barge-in during Kokoro's fetch stopped nothing — there was no audio yet to
   pause — and the reply played anyway, over the person who had just cut in.
   Checked only with features.v3Arbiter on; counting is harmless either way. */
let speechGen = 0;
/* Settles the in-flight speak() promise. Load-bearing for barge-in: silence()
   PAUSES the element, and pause fires no 'ended', so without this the awaiting
   caller waits forever. V3 awaits say() with its `busy` latch held — one
   interrupted reply would have made the house permanently deaf, which is a
   worse failure than the echo this whole change is fixing. */
let currentFinish = null;

/* ── Half duplex ────────────────────────────────────────────────────────────
   The kiosk's microphone can hear its own speakers, and the wake agent spent
   2026-08-08 transcribing the house's replies back into the voice pipeline. It
   cannot tell our voice from a person's, so it has to be TOLD when we are
   talking — and this module is the one chokepoint every surface speaks
   through, incumbent and V3 alike.

   An observer rather than a fetch: with the flag off nothing is installed, and
   this file makes no request it did not make before. Installed by
   voiceSession, which owns the flag and the endpoint. */
let onSpeakingChange = null;
let announced = false;

/* One place for every speaker's plain line to be claimed by something else: V3's
   cast swaps a known sentence for a preloaded exchange here, so no surface needs
   to know the cast exists. `fn(text, { author, onAudio })` returns null, or a
   promise of whether it spoke; false falls through to the ordinary voice. */
let speechRouter = null;

export function setSpeechRouter(fn) {
  speechRouter = typeof fn === "function" ? fn : null;
}

export function setSpeakingObserver(fn) {
  onSpeakingChange = typeof fn === "function" ? fn : null;
  announced = false;
}

/* Transitions only. speak() opens with silence(), and silence() reports too, so
   an unguarded version posts a redundant "not speaking" before every single
   utterance — a wasted request on each turn, and a state change the agent has
   to process for nothing.

   Reporting must never cost the room its reply, so a throwing observer is
   swallowed here rather than allowed to abort playback. */
function announce(on) {
  const next = on === true;
  if (!onSpeakingChange || next === announced) return;
  announced = next;
  try {
    onSpeakingChange(next);
  } catch {
    /* the answer matters more than the microphone's opinion of it */
  }
}

// Blob object URLs pin the full audio buffer for the lifetime of the page
// unless revoked — on a kiosk that never reloads, every utterance would
// leak its WAV otherwise.
const VOICE_WAIT_MS = 3000;

function releaseAudioUrl(url) {
  if (!url) return;
  URL.revokeObjectURL(url);
  if (currentAudioUrl === url) currentAudioUrl = null;
}

/* Bounded: the kiosk has no voices at all, so `voiceschanged` never fires, and V3
   holds its `busy` latch across this wait. Unbounded, one failed Kokoro call left
   the house deaf until a reload (found 2026-11-01). */
function ensureVoices() {
  return new Promise((resolve) => {
    const synth = window.speechSynthesis;
    const voices = synth.getVoices();
    if (voices.length > 0) return resolve(voices);
    const settle = () => {
      clearTimeout(timer);
      synth.removeEventListener("voiceschanged", settle);
      resolve(synth.getVoices());
    };
    const timer = setTimeout(settle, VOICE_WAIT_MS);
    synth.addEventListener("voiceschanged", settle, { once: true });
  });
}

function pickVoice(voices) {
  const preferred = [
    "Karen",           // macOS/iOS en-AU
    "en-AU",           // any en-AU
    "en-GB",           // fallback British
    "en-US",           // last resort
  ];
  for (const hint of preferred) {
    const match = voices.find(v => v.name.includes(hint) || v.lang.startsWith(hint));
    if (match) return match;
  }
  return voices[0] ?? null;
}

// Fallback path — used only if the self-hosted Kokoro TTS endpoint is
// unreachable, so voice features never go fully silent.
async function speakWithBrowserTts(text, { rate, pitch, volume }) {
  if (!window.speechSynthesis || !text) return;

  const voices = await ensureVoices();
  if (voices.length === 0) {
    console.warn("[TTS] no browser voices, line dropped");
    return;
  }

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = pickVoice(voices);
  utterance.lang = "en-AU";
  utterance.rate = rate;
  utterance.pitch = pitch;
  utterance.volume = volume;

  return new Promise((resolve) => {
    // The fallback voice comes out of the same speakers, so the mic has to be
    // told about it too — a degraded TTS path is still a talking house.
    const done = () => {
      if (currentFinish === done) currentFinish = null;
      announce(false);
      resolve();
    };
    currentFinish = done;
    utterance.onstart = () => announce(true);
    utterance.onend   = done;
    utterance.onerror = done; // don't block callers on TTS error
    window.speechSynthesis.speak(utterance);
  });
}

/**
 * `onAudio` (optional) hands the caller the <audio> element the moment it is
 * created, so a surface can couple a visual to real playback position rather
 * than to an estimate of it — V3's speaking sweep reads currentTime/duration
 * from it. Additive: callers that omit it are unaffected, and it is never
 * invoked on the browser-TTS fallback path, which has no element to give.
 */
export async function speak(text, { rate = 0.92, pitch = 1.0, volume = 1.0, onAudio = null, author = null } = {}) {
  if (!text) return;

  // Returns null synchronously when it wants nothing to do with this line.
  const routed = speechRouter?.(text, { author, onAudio });
  if (routed && await routed) return;

  /* HOUSE-MIND S3: a lower-priority speaker does not cut the one in the air.
     It resolves when the air is free, so its caller's setPhase("idle") cannot
     drop the rim under the higher voice. Unauthored: always allowed. */
  if (!maySpeak(author)) return quiet();

  silence();
  const mine = ++speechGen;
  claimSpeech(author, mine);
  const superseded = () => arbiterOn() && mine !== speechGen;

  try {
    const res = await fetch("/api/tts/speak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, rate }),
      signal: AbortSignal.timeout(30_000)
    });
    if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);

    const blob = await res.blob();
    /* Something newer spoke, or the room barged in, while Kokoro was working.
       The blob never becomes a URL, so there is nothing to revoke. */
    if (superseded()) {
      releaseSpeech(mine);
      return;
    }
    const audioUrl = URL.createObjectURL(blob);
    const audio = new Audio(audioUrl);
    audio.volume = volume;
    currentAudio = audio;
    currentAudioUrl = audioUrl;
    // Isolated: a throwing observer must not cost the room its reply.
    if (typeof onAudio === "function") {
      try { onAudio(audio); } catch (err) { setTimeout(() => { throw err; }); }
    }

    return new Promise((resolve) => {
      const finish = (value) => {
        if (currentFinish === finish) currentFinish = null;
        announce(false);
        releaseAudioUrl(audioUrl);
        releaseSpeech(mine);
        resolve(value);
      };
      currentFinish = finish;
      audio.onended = () => finish();
      audio.onerror = (e) => finish(e);
      // announce(true) on the play() PROMISE, not on the fetch: the round trip
      // to Kokoro can take seconds, and a mic muted for the wait would be deaf
      // through the pause where someone is most likely to speak again.
      // Two-handler .then, never .catch-after: the rejection is handled here,
      // and a trailing .finally() would re-throw it onto a fresh chain.
      audio.play().then(() => announce(true), () => finish());
    });
  } catch (err) {
    // Non-fatal — fall back to robotic browser TTS rather than going silent.
    // Kept at warn level so a primary-TTS (Kokoro) outage is still visible.
    // Superseded while the request failed: the newer speaker has the air, and
    // a robotic fallback of the old line over it is the collision S3 retires.
    if (superseded()) {
      releaseSpeech(mine);
      return;
    }
    console.warn("[TTS] Kokoro unavailable, using browser fallback:", err?.message);
    /* `finally`, not after the await: a fallback that THROWS (no usable speech
       synthesis) used to reject past this line with the air still claimed, and
       every lower-priority speaker after it waited in quiet() for good: a
       timer's ring left the surface at phase "speaking" (found 2026-10-23). */
    try {
      return await speakWithBrowserTts(text, { rate, pitch, volume });
    } finally {
      releaseSpeech(mine);
    }
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   QUEUED SPEECH — speaking sentence one while sentence two is still arriving.

   speak() above is one-shot: it needs the whole reply before it can ask Kokoro
   for anything, so the room waits for the model AND the synthesis in series.
   For a conversational turn that is two to four seconds of nothing.

   A queue lets the streamed lane hand over each sentence as it lands. First
   audio then costs one sentence plus one synthesis, and the rest arrives
   underneath it.

   Three things this must get right, all of them previously-paid-for lessons:

     1. BLOB REVOCATION ON EVERY TERMINAL PATH. Object URLs pin the whole WAV
        outside the JS heap, and this page runs for weeks. Loaded, errored,
        cancelled mid-flight, or never played at all — every one revokes.
     2. THE MIC GATE SPANS THE WHOLE UTTERANCE. announce(true) fires once at
        the first chunk and announce(false) once at the drain. Announcing per
        chunk would ungate the microphone in the gaps between sentences, which
        is precisely when the house would transcribe its own voice — the
        2026-08-08 failure, rebuilt with extra steps.
     3. CANCELLATION ALWAYS SETTLES. V3 awaits this with its `busy` latch held,
        so a queue that never resolves is a house that is permanently deaf.
        Every exit resolves `done`.
   ═══════════════════════════════════════════════════════════════════════════ */

let activeQueue = null;

/**
 * Begin a queued utterance. Replaces any speech already in progress.
 *
 * @returns {{ push(text: string): void, close(): void, cancel(): void, done: Promise<void> }}
 */
export function createSpeech({ rate = 0.92, volume = 1.0, onAudio = null, author = null, voice = null } = {}) {
  /* HOUSE-MIND S3: dropped under a higher speaker. An inert queue whose `done`
     settles when the air is free — the caller's await must always settle, for
     the busy-latch reason in (3) above. */
  if (!maySpeak(author)) {
    return { push() {}, close() {}, cancel() {}, done: quiet() };
  }

  silence();                       // a new utterance supersedes the old one
  const mine = ++speechGen;
  claimSpeech(author, mine);

  const pending = [];
  let closed = false;
  let cancelled = false;
  let started = false;
  let excused = false;             // one reply gets one excuse, not one per sentence
  let wake = null;                 // resolves the pump's wait when a chunk lands
  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });

  const self = {
    /** A sentence to synthesise, `{ text, voice }` for one in a named voice, or
     *  `{ clip }`: the URL of one already rendered. */
    push(item) {
      const chunk = typeof item === "string" ? item.trim()
        : item?.clip ? { clip: item.clip }
        : item?.text?.trim() ? { text: item.text.trim(), voice: item.voice }
        : null;
      if (cancelled || closed || excused || !chunk) return;
      pending.push(chunk);
      if (wake) { wake(); wake = null; }
    },
    close() {
      closed = true;
      if (wake) { wake(); wake = null; }
    },
    cancel() {
      cancelled = true;
      pending.length = 0;
      if (wake) { wake(); wake = null; }
    },
    done
  };

  /** Synthesise and play one chunk. Resolves when it finishes or is cut off. */
  async function playChunk(chunk) {
    let audioUrl = null;
    const text = chunk.text ?? chunk;
    const who = chunk.voice ?? voice;
    try {
      const res = await (chunk.clip
        ? fetch(chunk.clip, { signal: AbortSignal.timeout(30_000) })
        : fetch("/api/tts/speak", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(who ? { text, rate, voice: who, excuse: author } : { text, rate }),
            signal: AbortSignal.timeout(30_000)
          }));
      if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);

      // The voice is unavailable: what is queued goes, and this plays instead.
      if (res.headers?.get("content-type")?.includes("json")) {
        const { excuse = [] } = await res.json();
        excused = true;
        pending.length = 0;
        pending.push(...excuse.map((clip) => ({ clip })));
        return;
      }

      const blob = await res.blob();

      // Cancelled while Kokoro was working. The URL is created and revoked in
      // the same breath rather than skipped, because a blob that is never
      // turned into a URL is collectable but one created and abandoned is not.
      if (cancelled) return;

      audioUrl = URL.createObjectURL(blob);
      const audio = new Audio(audioUrl);
      audio.volume = volume;
      if (excused) audio.excuse = true; // not the reply: the voice could not say it
      currentAudio = audio;
      currentAudioUrl = audioUrl;
      if (typeof onAudio === "function") {
        try { onAudio(audio); } catch (err) { setTimeout(() => { throw err; }); }
      }

      await new Promise((resolve) => {
        const finish = () => {
          if (currentFinish === finish) currentFinish = null;
          releaseAudioUrl(audioUrl);
          audioUrl = null;
          resolve();
        };
        currentFinish = finish;      // silence() settles this chunk
        audio.onended = finish;
        audio.onerror = finish;
        // announce(true) on the play() promise, not the fetch: the round trip
        // to Kokoro can take a second, and a mic muted for the wait is deaf
        // through the pause where someone is most likely to speak again.
        audio.play().then(() => { if (!started) { started = true; announce(true); } }, finish);
      });
    } catch (err) {
      // One chunk failing must not silence the rest of the reply.
      console.warn("[TTS] chunk failed:", err?.message);
    } finally {
      releaseAudioUrl(audioUrl);     // no-op when the handler already did it
    }
  }

  (async () => {
    try {
      while (!cancelled) {
        if (pending.length === 0) {
          if (closed) break;
          await new Promise((resolve) => { wake = resolve; });
          continue;
        }
        await playChunk(pending.shift());
      }
    } finally {
      // Only while still ours: whoever silenced this queue has already told the mic.
      if (activeQueue === self) {
        activeQueue = null;
        announce(false);
      }
      releaseSpeech(mine);
      resolveDone();
    }
  })();

  activeQueue = self;
  return self;
}

/**
 * Play a recording that carries its own sound as if the house were speaking: it holds
 * the air, the microphone treats it as our voice, and barge-in or a new utterance stops it.
 *
 * @returns {{ done: Promise<void>, stop: () => void }} `done` settles however it ends.
 */
export function playClip(media, { author = null } = {}) {
  silence();
  const mine = ++speechGen;
  claimSpeech(author, mine);

  let stop;
  const done = new Promise((resolve) => {
    let ended = false;
    stop = () => {
      if (ended) return;
      ended = true;
      media.pause();
      // Only while still ours: a newer speaker has its own finish and its own mic state.
      if (currentFinish === stop) {
        currentFinish = null;
        announce(false);
      }
      releaseSpeech(mine);
      resolve();
    };
    currentFinish = stop;
    media.onended = stop;
    media.onerror = stop;
    media.play().then(() => { if (!ended) announce(true); }, stop);
  });
  return { done, stop };
}

export function silence() {
  /* Anything still synthesising is now stale (see speechGen), and the air is
     free. Before the teardown below, so a speaker whose finish() runs during it
     releases nothing that belongs to someone else. */
  speechGen += 1;
  releaseSpeech();

  /* Cancel the queue FIRST. Its pump loops until told to stop, so pausing the
     audio without cancelling would settle the current chunk and then serenely
     start the next one — a barge-in that interrupts a sentence and continues
     with the following one is worse than no barge-in at all.

     Read and cleared before cancelling, because cancel() can synchronously
     drain the pump and re-enter here. */
  const queue = activeQueue;
  activeQueue = null;
  if (queue) queue.cancel();

  // Taken before the teardown below, because finish() clears it.
  const finish = currentFinish;
  currentFinish = null;
  if (currentAudio) {
    currentAudio.pause();
    currentAudio.currentTime = 0;
    currentAudio = null;
    releaseAudioUrl(currentAudioUrl);
  }
  if (window.speechSynthesis?.speaking || window.speechSynthesis?.pending) {
    window.speechSynthesis.cancel();
  }
  // Settle whoever is awaiting the reply. pause() fires no 'ended' and
  // cancel() fires no 'end' for an utterance that never started, so without
  // this an interrupted reply leaves its caller awaiting forever — and V3
  // holds its `busy` latch across that await.
  if (finish) finish();
  // Unconditional, and last, for the same reason: neither handler can be
  // relied on to have run. A mic that stays gated after we stop talking is a
  // mic that has stopped listening, which is worse than the echo.
  announce(false);
}
