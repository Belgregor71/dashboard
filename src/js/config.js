/* ═══ V3-SHARED-RUNTIME ═════════════════════════════════════════════════════
   Loaded by BOTH surfaces as a plain `<script src="/js/config.js">`, not an
   import — so no dependency graph shows this edge. It sets `window.CONFIG`,
   and every V3 flag read is optional-chained: lose this file and V3 boots
   with all features silently OFF rather than failing. Do not let it go.
   docs/design/V3-CUTOVER.md §1 · guarded by tests/v3-closure.spec.js
   ════════════════════════════════════════════════════════════════════════ */

// static/js/config.js

/* ------------------------------------------------------------------
   ENV DETECTION
-------------------------------------------------------------------*/

const isLocalhost =
  location.hostname === "localhost" ||
  location.hostname === "127.0.0.1";

/* ------------------------------------------------------------------
   GLOBAL CONFIG
-------------------------------------------------------------------*/

window.CONFIG = {
  isLocalhost,

  /* --------------------------------------------------------------
     FEATURE FLAGS
     Toggle modules on/off without touching code

     Every flag here is read by at least one module the wall loads.
     tests/flag-surface.spec.js walks V3's import closure and goes red on a
     flag nothing reads — a dead lever is deleted, not kept.

     History: until 2026-10-03 a second surface (the incumbent, src/index.html)
     shared this file, and 37 flags read only by it carried an "INERT-ON-V3"
     mark. They were deleted with the incumbent
     (docs/audit/INCUMBENT-RETIREMENT-2026-10-03.md). Comments below that name
     one of them (ambientArchiveMotion, recipePanel, …) are describing history.
  --------------------------------------------------------------*/
  features: {
    commute: true, // V3: gates the commute candidate lane (v3/core/attention.js LANE_GATES)

    // Phase 3 predictive candidates (docs/vision/phase-3-anticipate.md).
    // Grounded anticipatory rules (rain-incoming, bin-night, on-this-day) merged
    // into the attention queue. Verified live on the Pi 2026-07-11 (rain hero
    // fires at the confidence-scaled score, renders, and decays past its
    // window) — now enabled.
    predictiveCandidates: true,

    // Phase 6 House Model (docs/vision/phase-6-intent.md). A pure reducer fuses
    // presence + calendar + people-home into an `intent` posture the attention
    // gate reads (rushed → interrupt-only; unhurried → DWELL depth sooner).
    // Shipped flag-off in 155f451, then flipped on & live-verified on the Pi
    // 2026-07-11 (__intent tracks the real evening; __forceIntent raises the
    // gate floor; kiosk-metrics flat) — now enabled.
    houseIntent: true,

    // Arms Phase 6's intentEngine on V3 (src/v3/main.js, stage "intent").
    // `houseIntent` above is the engine-side READ gate and has been true since
    // 2026-07-11; this is the switch that makes there be a posture to read. The
    // cutover left `initIntent()` with only js/core/app.js calling it, so
    // `window.__intent` has been undefined on the wall and attentionRank's
    // rushed/unhurried could never fire — measured over CDP 2026-08-16.
    //
    // Shipped OFF in 1e4b445 because arming it is NOT byte-identical, unlike
    // the memory / routines / personality stages beside it. Two postures act:
    // `rushed` takes the surface to interrupt-only, and `winding-down`
    // (present, night, 9pm+) drops every non-interrupt candidate below score 45
    // — the whole ordinary V3 queue (commute 42, nowPlaying 41, plex 41,
    // tonight's menu 40). So the evening kitchen wall goes quieter after nine.
    //
    // FLIPPED ON 2026-08-17 on the owner's call, after the context feed was
    // proven live on the G11: __v3Context() read isNight:true / presence
    // "ambient" with an empty room / condition "clear", and the driven arc
    // ambient→glance→dwell→ambient tracked. That feed is the precondition —
    // armed over the old frozen literals this would have asserted a
    // confidently WRONG posture (permanently "someone is here", never night),
    // which is worse than the dead lever it replaces.
    //
    // ⚠ `houseIntent` above is a DIFFERENT flag and stays true: it is the
    // engine-side READ gate (attentionEngine.js:192). This one is the arming
    // switch. Verify at the kiosk with __intent() (enabled + inputs) and
    // __forceIntent({tempo:"rushed"}) → the glance stops being earned.
    // One-line revert (-> false); tests/v3-context-feed.spec.js pins the off
    // state so the rollback path stays covered.
    v3HouseIntent: true,

    // Phase 8 "Learn Without Asking" (docs/vision/phase-8-learn.md). A passive
    // observer on the signals already emitted (presence, person.* transitions,
    // attention hero) that folds household rhythms into bounded on-device
    // aggregates (data/routines/) and, only ABOVE a confidence threshold,
    // sharpens the House Model's timeBudget (learned departure) and nudges
    // attention ranking per source. Never announced, never sent upstream.
    // Shipped flag-off in f051f7b; enabled here to START the multi-day
    // observation window. Inert-until-confident: the runtime observes + persists
    // bounded aggregates, but the advisory feeds return null/{} until routines
    // cross the confidence threshold (several days of samples), so there is no
    // immediate behaviour change. Watch: aggregates stabilise + stay bounded +
    // /kiosk-metrics flat. One-line revert (→ false) if anything drifts.
    routineLearning: true,

    // Phase 9 "Remember on Purpose" (docs/vision/phase-9-remember.md). Replaces
    // the keyword-matched on-this-day footer with STRUCTURED memory the house
    // holds (people/pets/places/first-times, authored into data/memories/), and a
    // rarity-budgeted, context-matched selector: at most one memory a day, a
    // per-entry cooldown in months, and a context-fit floor so an ordinary
    // afternoon stays silent. It rides the Phase 2 queue as a Low-band,
    // non-interrupt candidate — no new render path. Tender entries (a lost pet)
    // get the gentlest surface (ambient-only, no caption), enforced in code.
    // Default OFF -> byte-identical to Phase 3's on-this-day regex path. Flipped
    // ON here (2026-07-12) to enable the structured memory engine on the Pi with
    // authored data/memories/ entries. Verify __forceMemory surfaces gently, the
    // rarity budget holds, and /kiosk-metrics stays flat. One-line revert (-> false).
    // OFF 2026-11-12, owner's call: the thumbnail + "On this day" line in the
    // spread is covered by the ambient archive and the memory journey. This also
    // silences calendar-anniversary lines, which rode the same candidate.
    memoryEngine: false,

    // Phase 9.5 "The Photo Source" (docs/vision/photo-source-immich.md). Points the
    // memory engine + screensaver at the household's Immich library on the Synology
    // (read-only, server-proxied, API key server-side only). The ambient frame draws
    // from the whole library and boosts on-this-day photos; the memory engine gains a
    // photo-backed "N years ago today" entry. Immich serves pre-downscaled renditions,
    // so the Pi never decodes a full-res original. Default OFF -> byte-identical
    // (static/photos/ screensaver, text-only memory). Needs IMMICH_URL + IMMICH_API_KEY
    // in the Pi's .env; degrades to the static path when unset/unreachable. Enabled
    // 2026-07-12 (key added to the Pi's .env). Revert (-> false).
    immichPhotos: true,

    // Phase 10 "One Character" (docs/vision/phase-10-temperament.md). One
    // temperament authority (personality.js) every surfacing path routes through,
    // so the house speaks/moves/celebrates the same way every time: attention +
    // memory phrasing pass through one voice, centralised silence thresholds
    // decide when to say nothing, the atmosphere settle timing is sourced from the
    // authority, and arrival copy speaks in the same register. Plus a tightly
    // rationed delight registry — rare moments (first rain after a dry spell, home
    // after being away, a birthday morning, Christmas Eve, power restored) on
    // signals the house already has, each with a hard budget persisted to
    // data/delight/ so it can't fire twice. Default OFF -> every module keeps its
    // current tone and no delight candidate is added (byte-identical). Shipped
    // flag-off in 4ecb213 (deployed + Pi-verified byte-identical: hooks live,
    // --atmo-settle unset, runtime inert). Flipped ON here to enable the one voice
    // + delight registry on the Pi. Verify at the kiosk: __forceDelight each moment
    // fires once then the budget blocks a re-fire, __voice preview matches the
    // consistency snapshot, /kiosk-metrics stays flat. One-line revert (-> false).
    personality: true,

    // Design-system follow-up (docs/design/DESIGN_ROLLOUT.md) — fold the standalone
    // "Now Playing" media panel into the one attention queue. With this on, what's
    // playing rides the hero/stack as the lowest low-band candidate (🎬 source —
    // title) like commute/next-event, and the standalone glass media panel is
    // hidden on the presence surface (it stays in the DOM so the candidate + the
    // screensaver info line can still read it). Rides features.attentionEngine
    // (shipped) for the queue. Pi-verified 2026-07-14 (378805a flag-off →
    // default-on here): a simulated player surfaced "🎬 Lounge Room — The Parent
    // Trap" (score 41) in the attention queue and, as the only candidate, rendered
    // through the bare hero line; the standalone #media-stack was display:none but
    // stayed in the DOM. Now default-on; flag-off byte-identical (panel shows, no
    // candidate). One-line revert (-> false).
    mediaCandidate: true, // V3: gates the now-playing + Plex candidate lanes (v3/core/attention.js LANE_GATES)

    // Design-system follow-up (docs/design/DESIGN_ROLLOUT.md) — fold the remaining
    // home tiles (Tonight's Menu + Bins) off the presence surface. Tonight's
    // dinner rides the attention queue as the quietest low-band candidate (🍽
    // name), and the #home-stack tiles are hidden. Bins are already represented in
    // attention by the shipped bin-night predictive candidate (predictiveCandidates
    // fetches /api/bins), so the bins tile just hides. Tiles stay in the DOM.
    // Pi-verified 2026-07-14 (a1d64b7 flag-off → default-on here): a simulated
    // dinner surfaced "🍽 Stuffed Capsicums for dinner" (score 40) in the attention
    // queue and #home-stack was display:none (tiles stayed in the DOM). Now
    // default-on; flag-off byte-identical (the tiles show, no menu candidate).
    // One-line revert (-> false).
    foldHomeTiles: true, // V3: gates the tonight's-menu candidate lane (v3/core/attention.js LANE_GATES)

    // Old-chrome audit (memory: project-next-session) — fold the near-always-visible
    // #camera-last-trigger-pill ("Driveway · Last triggered 3:42pm") off the home
    // surface into the one attention queue. With this on, a recent camera trigger
    // rides the lean-in stack as a low-band stack-only candidate (📹 name · last
    // triggered) that DECAYS on its own (expiresAt = trigger + 15 min) instead of
    // lingering as fixed chrome, and the standalone pill is hidden (stays in the DOM;
    // the candidate reads the same module state the pill did). Rides
    // features.attentionEngine for the queue. Default OFF → the pill shows, no
    // candidate (byte-identical). Flipped ON here 2026-07-16 (shipped flag-off in
    // be69ebe → default-on) to fold the pill on the Pi; verify at the kiosk that a
    // recent trigger rides the stack (📹 name · last triggered) and decays, and the
    // standalone pill is display:none. One-line revert (-> false).
    cameraCandidate: true, // V3: gates the camera-trigger candidate lane (v3/core/attention.js LANE_GATES)

    // The robot vacuum's "needs a human" states — the only thing it knows that
    // nobody is ever told: the vacuum stopped in `error`, or a consumable whose
    // lifespan has reached zero. Its sensors are found from the vacuum entity's
    // own id, never a brand name (the Roborock became an Ecovacs on 2026-11-11).
    // A chore, so it is low-band and stackOnly — a spent filter must never take the
    // centred hero — and it carries NO expiresAt, because unlike a camera trigger
    // this is a state, not an event: it should sit there until someone empties it.
    // Default OFF → no candidate at all (readState reads nothing). Flip only after
    // the flag-off no-op is proven on the panel.
    robotCandidate: false,

    // "Someone is gaming" (binary_sensor.gaming_hub_someone_is_gaming) is far more
    // useful as BEHAVIOUR than as a displayed fact, so it surfaces nothing: it
    // holds back the chatty end of the attention queue (anything below the High
    // band) and holds rationed delight. Interrupt and High still come through — a
    // storm warning is not chatter.
    // ⚠ It cannot silence the front door, and that is structural rather than a
    // threshold choice: the doorbell and security cameras drive their popup, TTS
    // and screen wake straight from doorbellAlert.js and never enter the queue.
    // Default OFF → isGamingQuiet() returns false and the gate is byte-identical.
    gamingQuiet: false,

    // Phase 4 "Give it a voice" (docs/vision/phase-4-voice.md) — the Mode 3
    // conversation infrastructure, built AHEAD of the hardware (no mic on the
    // Pi yet). An explicit wake (the wake-word pipeline once the mic lands;
    // until then __voiceTranscript over CDP, or Space-bar Web Speech on a DEV
    // MACHINE only — the kiosk has no keyboard/mic) opens a voice session: presence enters MODE.VOICE (the attention gate stands down),
    // the transcript walks three lanes — local commands → HA Assist device
    // control (/api/voice/assist) → Claude house-voice (/api/voice/converse,
    // Haiku, no fallback) — the reply is spoken, the session
    // lingers ~8s for a follow-up, then recedes to GLANCE. GUARDRAIL: text
    // goes upstream only on explicit wake — there is no passive audio path.
    // Flipped ON 2026-07-21 (USB mic acquired) to run the live software-loop
    // verification on the Pi — the mic's own bridge into submitTranscripts is
    // not built yet, so with the flag on the lanes sit ARMED and are driven via
    // __voiceTranscript("...") over CDP for proof. (That was the incumbent's
    // state in 2026-07; the wake path has long since landed.) On V3 this is THE
    // voice switch — off, the wall stops listening and the rail goes dark.
    // One-line revert (-> false) is the rollback path.
    voiceSession: true, // V3: switches V3's voice (v3/main.js stage "voice")

    // HALF DUPLEX — the house stops talking when someone says the wake word,
    // and never answers its own voice.
    //
    // The kiosk's microphone and its HDMI speakers share a room. The wake agent
    // cannot tell our voice from a person's, so on 2026-08-08/09 it transcribed
    // the dashboard's own replies back into the pipeline and the house answered
    // itself: "It's 18 degrees and clear." came back as a question. (Two agent
    // bugs made it far worse and are fixed unflagged in tools/voice-agent —
    // Model.reset() never cleared the feature buffer, and arecord's backlog was
    // replayed as live audio. This flag is the third leg: the agent knowing.)
    //
    // On: tts.speak() reports playback to /api/voice/speaking, the agent gates
    // capture while it is set, and a wake word held over a reply POSTs
    // /api/voice/barge-in, which silences the page mid-sentence and hands the
    // floor back. Off: no observer is installed, no request is made, and the
    // agent's speaking flag stays clear — which is exactly today's behaviour.
    // Flipped ON 2026-08-09 after the two agent bugs were measured fixed on the
    // G11 (feature buffer, melspectrogram and raw ring all byte-identical to
    // cold start after a flush; the OLD reset left 1.2 s of the wake word in
    // the detector). Verified on /v3/, the surface the wall actually runs.
    // One-line revert (-> false) is the rollback path.
    voiceHalfDuplex: true,

    // THE OTHER TWO FAILURE CUES — the house can say it did not hear you, and
    // that it heard you and cannot.
    //
    // presence-light.js designs three distinct failures on purpose: the repair
    // differs by type, and "didn't hear you" and "heard you and can't help"
    // feel nothing alike to the person who said it. Only ONE of the three could
    // ever appear. `unheard` had an exported raiser nobody called; `cannot` had
    // no raiser at all. So every failure that was not a routing miss showed the
    // room the same thing a broken wall shows it: nothing.
    //
    // On: the agent reports a turn that ended in nothing to /api/voice/unheard
    // (no speech after the wake, an empty transcript, STT unreachable, a
    // barge-in it could not win) and the page raises the `unheard` pulse; and a
    // converse turn whose tool call was refused or failed comes back with
    // toolFailed, which raises the `cannot` light after the reply is spoken.
    // Off: neither listener acts, the converse response is read as before, and
    // the agent's report fans out to a page that ignores it — today's silence,
    // exactly. One-line revert (-> false) is the rollback path.
    //
    // Flipped ON 2026-08-20 after live verification on the G11, in two parts —
    // the mechanism, then the timing, because the first was not enough:
    //   · the cue paints end to end on the wall (null -> "unheard" -> null),
    //     and the PAINT was measured, not just the attribute: peak opacity 0.58
    //     with the glow growing ~156px off the bottom edge and receding;
    //   · ⚠ AND IT WAS STILL USELESS UNTIL V2. The report could not arrive for
    //     10-13s, because a failed capture never gets a clean endpoint and ran
    //     to MAX_UTTER_MS. The owner watched, saw nothing, and was right to.
    //     With speech endpointing it lands at ~1.6s and they can see it fire.
    // ⚠ THE AGENT HALF IS NOT DEPLOYED BY A GIT PULL — voice-agent.service runs
    // /home/dashboard/voice-agent/voice_agent.py, outside the repo. Flag-on with
    // an un-copied agent means the route is live and nothing ever posts to it.
    // ⚠ SUITE CONSEQUENCE, now real rather than theoretical: voiceBus is
    // process-wide, so one /api/voice/unheard POST reaches EVERY page in the
    // run, and with this on they all paint. The `cannot` control asserts
    // not.toBe("cannot") rather than an empty fail state for exactly that.
    // One-line revert (-> false) is the rollback path.
    voiceFailureCues: true,

    // STREAMED REPLIES — speak sentence one while the model writes sentence two.
    //
    // The conversational turn is four blocking steps in series: wake+STT, a HA
    // Assist round trip, the whole model reply, then the whole Kokoro WAV.
    // Nothing streamed, so the room heard silence for the sum of all four —
    // 2-4 s by this file's own measurement, against the 200-500 ms that natural
    // turn-taking sits at.
    //
    // On: /api/voice/converse is POSTed with stream:true and answers over SSE,
    // emitting whole sentences as they are written; tts.createSpeech() plays
    // them in order, so time-to-first-audio is one sentence plus one synthesis
    // instead of the whole reply plus the whole synthesis.
    // Off: the JSON route, byte-identical to before — and the JSON route is
    // still the fallback whenever a stream fails before speaking anything.
    //
    // MEASURED ON THE KIOSK 2026-08-16 and flipped on the numbers. Paired runs,
    // same three questions in both states, time from __v3Transcript() to the
    // first play() call (muted, so the metric is unaffected):
    //
    //   question            off      on     saved
    //   washing in         1998ms  1731ms   0.27s
    //   eat outside        4514ms  1437ms   3.08s
    //   blinds             2043ms   958ms   1.09s
    //
    // The pattern is the point and it matches the mechanism: the saving scales
    // with reply LENGTH, because non-streaming waits for the whole answer while
    // streaming waits for one sentence. Short replies gain a little, long ones
    // gain seconds. Never slower in any sample, and one turn cleared the
    // sub-second target.
    //
    // ⚠ Kokoro synthesis is ~1.75s for a short uncached line, so that is the
    // floor TTFA cannot go below however good the streaming is. Chasing lower
    // means a faster TTS, not more work here.
    //
    // ⚠ An earlier 2-sample read showed a 2.1s saving and was WRONG — the two
    // baselines were ~5.9s outliers from the known ~6s first-fetch stall. Take
    // paired samples on the same questions; the variance here is large.
    //
    // Revert = false. It touches tts.js, the chokepoint for blob revocation and
    // the half-duplex mic gate on BOTH surfaces, so if audio ever misbehaves
    // this is the first thing to put back.
    voiceStreaming: true,

    // SOUND PRESENCE — the room's own noise as a second presence source.
    //
    // V3 reads presence from binary_sensor.kitchen_motion_detected, and that
    // camera's detection gets deliberately switched off by a member of the
    // household. recoveryService guard 1 then re-arms it, so the house has been
    // quietly undoing a person's choice. A second source means the camera can
    // just stay off.
    //
    // The mic is already open 24/7 for the wake word; nothing new listens. The
    // agent reports one level AND one silero speech probability per second over
    // loopback — no audio, no transcript, nothing logged — and
    // server/services/soundPresence.js requires BOTH: speech >= SPEECH_THRESHOLD
    // (0.3) AND level >= NEAR_DB (-24 dBFS), on CONSECUTIVE (2) seconds.
    //
    // Speech answers "is this a voice"; level answers "is it in THIS room".
    // Loudness alone CANNOT work at any threshold — a real conversation and the
    // empty room overlap (see the measured tables in soundPresence.js). The
    // neighbours' children are what forced the proximity half: their voices are
    // genuinely speech, so the VAD is right and the presence verdict was wrong.
    // CONSECUTIVE is load-bearing, not an impulse filter — outside noise through
    // a window produces isolated loud speech-positive samples but does not hold.
    //
    // ⚠ NEAR_DB is ABSOLUTE dBFS and is therefore COUPLED TO THE MIC'S CAPTURE
    // GAIN (+22.5 dB, 23/30). Change the gain and this number is void. Re-check
    // with GET /api/voice/ambient: floorDb should sit near -30 dB.
    //
    // On: a `sound:presence` bus event feeds presence.sawMotion(), additively
    // with the camera — whichever notices first wins, neither can veto. Off: the
    // event is still emitted and still ignored, so the surface behaves exactly
    // as it did before. One-line revert (-> false) is the rollback path.
    //
    // Flipped default-on 2026-08-12, after the failure it was built for actually
    // happened: four eufy cameras (incl. the kitchen) delivered nothing for days
    // because eufy-ws re-presented a stale FCM push token, so the wall sat
    // presence-blind while every automated recovery reported "ok". Verified the
    // same day: floorDb -30.9 (gain unchanged), decidedBy "speech", peakSpeech
    // 0.995. A second source means one dead sensor can no longer blind the room.
    soundPresence: true,

    // The webcam on the G11 as a THIRD presence source (tools/camera-presence,
    // deploy/camera-presence.service): YOLOX-Nano scores PEOPLE at 1 fps — not
    // the dogs, the fan or the (masked) TV — 07:00-22:00 only, since the Brio
    // 100's light cannot be switched off. No image leaves the agent; the server
    // hears { person, count, score } and the page a `camera:presence` event
    // (rising edge, then ≤ 1 per 30 s). Additive like sound: feeds sawMotion
    // ("webcam"), never absence. Built 2026-09-26 while the kitchen PIR had been
    // silent since 09-18. Off: the event is still relayed and ignored, read per
    // event. Rollback: -> false (a kiosk cache-bypass reload); the camera itself
    // (and its light) off: `sudo systemctl disable --now camera-presence`.
    // FLIPPED ON 2026-09-26 at the owner's ask. Live before the flip: service
    // installed + running, a real walk-through 13:03 confirmed in 1 s (57 person
    // frames, 6 emits in 2.5 min, throttle held). ⚠ The dog walk-past negative
    // control was SKIPPED by the owner — if Benji or Teddy trip it, the symptom
    // is the wall thinking someone is home.
    // ⛔ FLIPPED OFF 2026-09-28 at the owner's ask — the family did not want a
    // camera in the kitchen. Service disabled on the G11 too. Don't re-enable
    // without asking the owner. ⚠ That leaves the MIC as the only live source:
    // the eufy kitchen sensor has had 0 on-edges since 2026-09-18 (HA history,
    // probed 10-02). Committed 2026-10-02. Revert: -> true (+ re-enable the
    // service — the flag alone does nothing with no camera feeding it).
    cameraPresence: false,

    // PRESENCE EARNS MEDIUM — the bar moves with the room.
    //
    // attention.js normally requires score >= 70 (High) before a candidate can
    // take the glance cell. That line exists so the wall never lights up for
    // nobody. When someone IS in the room that reason is spent — the house has
    // an audience, and the audience is the visible cause the calm law asks for.
    //
    // On: while isPresent(), the bar drops to the Medium floor (50), so things
    // that are worth a glance if you are already standing there — bin night, a
    // real change in the day — can earn depth 1. Off: the bar is 70 always, so
    // the flag-off surface is behaviourally identical to before.
    //
    // ⚠ Low band (40-49) never earns the screen at ANY presence. Commute, plex
    // and tonight's menu are the day's readouts — permanently true, and a wall
    // that surfaced them on every entry would be furniture inside a week.
    // ⚠ The bar is read PER TICK, not cached — presence changes between ticks
    // and the bar has to move with it. Live readout: `__v3().attention.bar`.
    presenceEarnsMedium: true,

    // TIMELY CANDIDATES — a fact that matters for twenty minutes is scored for
    // those twenty minutes, not for the whole day.
    //
    // Some candidates are permanently true and only sometimes worth the screen.
    // The drive to work is identical at 07:00 Tuesday, when it is the most
    // useful thing the wall can say, and at 23:00 Sunday, when it is noise — so
    // a fixed score (42, Low band) meant it could never be shown at all.
    //
    // On, the windows are:
    //   commute        weekdays 06:30–08:00  → 72 (High: earns the hero)
    //   tonight's menu every day 17:00–18:30 → 72, AND stackOnly lifted
    //
    // ⚠ The menu needed BOTH. attentionRank picks the hero with
    // `eligible.find(c => !c.stackOnly)`, so a stackOnly candidate can never be
    // the centred hero at any score — raising its number alone changes nothing.
    //
    // Off: every score and every stackOnly is exactly as before, so the flag-off
    // surface is behaviourally identical. One-line revert (-> false).
    //
    // ⚠ V3 only. focusHero (the incumbent) does not pass `timely`, so it keeps
    // the old flat scores — deliberate, since the incumbent is the rollback
    // surface and should not drift while it is the thing we fall back to.
    // ⚠ Windows are LOCAL time and half-open: 08:00 is already outside.
    timelyCandidates: true,

    // BOM WARNING SEVERITY — not every warning is a storm.
    //
    // Off (default): every BOM warning is score 95 + interrupt, exactly as
    // before. On: the warning's own `warning_group_type` and `type` set the
    // score, and marine warnings are demoted at every severity.
    //
    //   severe (land) → 95, interrupt      a storm still takes the wall
    //   moderate      → 75, no interrupt
    //   minor         → 45, no interrupt
    //   marine_*      → 45, no interrupt   any severity; this house is not a boat
    //   unknown/absent→ 95, interrupt      absence is never read as "safe"
    //
    // Why it exists, measured on the live wall 2026-09-06 08:20: a MINOR MARINE
    // WIND WARNING FOR QUEENSLAND (BOM's own words) was hero at 95 against a
    // next-best of 44, holding depth 1 with `present: false` — the wall lit for
    // a statewide boating advisory in an empty room, for hours.
    //
    // ⚠⚠ The `interrupt` half is what actually does the work. AMBIENT filters to
    // interrupt-only candidates and `earnsGlance` is `interrupt || score >= bar`,
    // so demoting the score alone is a NO-OP on the glass. Both move together.
    //
    // ⚠ V3 only, on the same reasoning as timelyCandidates above: focusHero and
    // computeFocus (the incumbent) keep the flat ladder deliberately, because
    // the incumbent is the rollback surface and must not drift while it is the
    // thing we fall back to.
    //
    // ✅ VERIFIED LIVE on the G11 kiosk 2026-09-06 12:06 AEST, against the real
    // renewed warning (sensor.nudgee_warnings, expiry 06T06:00Z), by CDP eval —
    // flag toggled on the live page and ticked with __v3Tick, all three states
    // in one pass:
    //
    //   off      score 95  interrupt true   reason "attention:bom"
    //   ON       score 45  interrupt false  reason "attention:spread", depth 2
    //   back off score 95  interrupt true   recovered
    //
    // Note the ON row is a DEMOTION, not a suppression: the warning is still in
    // the queue (45, just above memory at 44) and still readable at the wall.
    // It simply can no longer seize a room nobody is standing in.
    //
    // One-line revert (-> false), and the flag-off queue is identical.
    bomWarningSeverity: true,

    // GROUND MEMORIES — the ambient photograph becomes "on this day".
    //
    // The ground held ONE photograph for the whole day by design (see the long
    // note at the top of v3/core/ground.js). In practice a day spent with a
    // picture you don't much like has no way out, and the wall stops being
    // looked at — which fails the only test that matters.
    //
    // On: /api/immich/on-this-day supplies the same date across every year in
    // the library (116 photographs from 2011–2023 on the day this shipped),
    // drawn ONCE per local day, walked in shuffled order, one cross-fade per
    // ten-minute tick — no new timer, and no repeat until the day's set is
    // exhausted. A caption names who / where / when where Immich knows them.
    //
    // ⚠ The screenshot and receipt filter rides along already: the memories
    // search requests `withExif`, which is what lets `isScreenshot` see the
    // dimensions and missing camera make at all. IMMICH_EXCLUDE_SCREENSHOTS=1
    // is set on the G11. ⚠ Two more aggressive filters were built and REJECTED
    // for dropping real memories — sample the library before building a third.
    //
    // ⚠ Falls back to the old random endpoint on a date with no memories; some
    // days have none, and a blank wall is worse than a random photograph.
    // ⚠ The caption is hidden at night, matching Daily Memories.
    //
    // ✅ DEFAULT-ON 2026-08-14. It was held off for two days by the caption's
    // contrast gate, which turned out to be a defect in the CAPTION, not in the
    // feature: `#ground-caption` sat inside `.photo`'s stacking context and
    // painted UNDER the scrim at 1.02:1 (4fb64fc), at a size 30% below the
    // system's type floor (ad4ec3f). Fixed, it measures 5.29:1 white / 5.77:1
    // sky in daylight, 4.60:1 worst-case under the presence rim. The gate now
    // PINS THIS FLAG ON and asserts the caption was actually measured — flag-off
    // green said nothing about flag-on, which is how a 1.02:1 survived four runs.
    //
    // Off: one random photograph held for the day, and no caption — byte-for-
    // byte the previous behaviour. One-line revert (-> false).
    groundMemories: true,

    // GROUND DIPTYCH — two portraits side by side instead of one, butchered.
    //
    // The arithmetic is the whole argument. An Immich preview of a portrait is
    // 1440x1920 and there is no larger rendition to fetch (measured 2026-08-12:
    // `?size=fullsize` 302s to the same file, `/original` is HEIC and Chromium
    // cannot render it). Full-bleed on the 1920x1080 wall that preview is
    // upscaled 1.33x and cropped to ~42% of the picture — the only upscale
    // anywhere in the path. In a 952x1080 half it is DOWNSCALED to 0.667x and
    // keeps ~84%: a better rendition than a landscape photograph gets today,
    // and a crop that goes from half-butchered to slightly tightened.
    //
    // On: portraits from the day's on-this-day pool are paired SAME YEAR,
    // NEAREST IN TIME — on-this-day means one date, so same-year portraits are
    // almost always the same occasion, which is what makes a pair read as one
    // moment and lets both halves share one true caption. 16px of the living
    // substrate sits between them, like matting between two framed prints.
    // Frames (landscapes and pairs alike) are then shuffled together, because a
    // paired portrait is no longer the case worth deferring.
    //
    // ⚠ AN ODD PORTRAIT IS OMITTED — not repeated, not shown full-bleed, not
    // held for tomorrow (owner's call, 2026-08-13). At most one per year.
    // ⚠ REQUIRES groundMemories: pairing needs `aspect` + `localDateTime`, and
    // only the on-this-day pool carries them. This flag alone does nothing.
    //
    // ✅ DEFAULT-ON 2026-08-14, after a real pair was SEEN — drawn from the live
    // on-this-day pool in the headless probe on the G11, wall untouched:
    // `pair: true`, two assets, one shared caption ("Nudgee · 2020"), and
    // `layers: 1` (the soak metric still counts PHOTOGRAPHS, not elements).
    // Both halves are visibly sharper than the full-bleed frame beside them and
    // the 16px seam reads as matting rather than a tear.
    //
    // ⚠ What the live pool says about the pairing rule, measured the same day:
    // 22 of 118 assets are portraits → 10 pairs, and NINE of them fall within
    // ~3 hours of each other (0, 1, 4, 43, 63, 113, 154, 166, 369 min). One
    // outlier at 1339 min — same date, same year, different day entirely. So
    // "same year, nearest in time" reads as one moment ~90% of the time, and
    // the failure mode when it doesn't is a harmless collage, not a wrong claim:
    // the shared caption names only place and year, which stays true of both.
    //
    // Off: landscape-first ordering, one photograph per frame — the previous
    // behaviour to the element. One-line revert (-> false).
    groundDiptych: true,

    // GROUND FRAMING — where a landscape sits inside the crop it cannot avoid.
    //
    // `object-fit: cover` throws a photograph's overflow away from the CENTRE
    // outwards, half off the top and half off the bottom. That is the right
    // default only for a 16:9 library, because 16:9 into a 16:9 panel overflows
    // by nothing.
    //
    // ⚠ THIS LIBRARY IS NOT 16:9. Measured 2026-08-24 over 681 deduped assets
    // across fifteen month-windows spanning 2013-2023 (/api/immich/browse):
    // portrait 339 (49.8%), 4:3 285 (41.9%), 3:2 49 (7.2%), 16:9 SIX (0.9%),
    // wider 2. So 83.3% of every landscape here is 4:3, and the shape that
    // loses nothing to cover is six photographs out of 681. Today's on-this-day
    // pool agreed and was starker: 6 of its 7 landscapes were 4:3, none 16:9.
    //
    // A 4:3 preview is 1920x1440 on a 1080-tall panel: 360 source pixels of
    // overflow, 180 off each end. This anchors it at 0.35 of the overflow
    // instead — 126 off the top against 234 off the bottom, recovering 54px of
    // exactly the band the owner's F6 report named ("heads are being cropped,
    // tops of cocktails being left off"). Both live near the top of a frame.
    //
    // ⚠ IT ONLY MOVES A KNOWN LANDSCAPE. A portrait belongs in the diptych,
    // which barely crops it at all; an UNKNOWN aspect is the ~4% of HEICs whose
    // orientation Immich never recorded, and sliding a photograph we cannot
    // measure is the guess `isKnownPortrait` already refuses to make. A 16:9 or
    // wider frame has no vertical overflow and is untouched at any setting.
    //
    // ⚠ THE SCRIM FOLLOWS IT. core/scrim.js models cover itself to decide how
    // much scrim the text needs; ground.js writes the anchor onto the element
    // and the sampler reads it back, so it never solves for a band that is off
    // the glass. One number, on the element, written in one place.
    //
    // ✅ DEFAULT-ON 2026-08-25, ON THE OWNER'S CALL, TAKEN IN DAYLIGHT AT THE
    // WALL — the A/B this flag was built default-off for. Depth 0, a real 4:3
    // from the live pool (1920x1440), centre against 0.35, back and forth.
    //
    // 🔑 THE PHOTOGRAPH THE WALL HAPPENED TO DRAW WAS THE ORIGINAL COMPLAINT.
    // A food tray: at centre the rice bowl was cut through its rim and the
    // glass beside it was sliced off at the top — "tops of cocktails being left
    // off", verbatim, three months later. At 0.35 the bowl came back whole,
    // rim and shadow, and the glass with it. What it cost was the bottom rim of
    // the nearer plate. That is the trade, and it was accepted with both halves
    // of it on the glass.
    //
    // ⚠⚠ THE ANCHOR BUYS PICTURE AND PAYS IN SCRIM, and the bill is written by
    // the PHOTOGRAPH, not by this constant. Measured live, same setting:
    //   · food tray, even luminance top to bottom   scrim 0.533 -> 0.542  (+0.009)
    //   · city vista, bright sky along the top      scrim 0.596 -> 0.762  (+0.166)
    // and at 0.2 that second photograph drove the scrim into SCRIM_MAX (0.85)
    // and clamped. Pulling the frame up pushes whatever is at the TOP into the
    // text band, and chooseAlpha darkens the WHOLE wall to keep the text legible.
    // A fixed bias is subject-blind: it recovers a head or a bowl, and on a
    // landscape vista it buys sky and pays for it. 0.35 is where those two
    // stayed acceptable together. Nothing in the arithmetic above can see this
    // — it is why the flag shipped off and was judged on the glass.
    //
    // The lever survives the flip: `window.__groundBias(n)`, bounded [0, 0.5],
    // re-frames the photograph already up and re-fires the scrim. 0.5 is centre,
    // so today's wall is one command away without a deploy.
    //
    // Off: centred cover, byte-identical DOM — no inline style, no dataset
    // mark. One-line revert (-> false).
    groundFraming: true,

    // PHOTO VETO — "not this one", and the wall never shows it again.
    //
    // The ground holds a photograph for ten minutes at a time and there was no
    // way to say no to one. Every automatic alternative was measured and
    // rejected first (2026-08-14, 494 assets): favourites 0.2%, star ratings 0%,
    // Immich duplicate detection never run, and a sharpness sweep ranked the
    // photograph the owner actually objected to 20th of 118 while the soft end
    // of the distribution was almost all legitimate night photographs. There is
    // no signal to filter on, so this asks instead of guessing.
    //
    // On: "not this one" (and kin) hides every photograph currently on the
    // ground — both halves of a diptych, since that is the frame being looked
    // at — and moves on. "Bring that back" undoes the last one. The list lives
    // server-side in data/photos/hidden.json and is applied at the single choke
    // point every Immich search passes through, so a veto also holds on the
    // screensaver and in Daily Memories.
    //
    // ⚠ THE UNDO IS NOT A NICETY. A veto is spoken and speech misfires — the
    // television, a guest, half a sentence — so without a way back one
    // mishearing removes a photograph permanently and silently.
    //
    // ✅ DEFAULT-ON 2026-08-14, after the whole round trip was proven on the
    // live box: a real photograph vetoed, persisted to data/photos/hidden.json,
    // absent from the next on-this-day search, then restored by the undo and
    // back in the pool — the library left exactly as it was found.
    //
    // Off: the handler refuses and the turn falls through to the next lane
    // exactly as it did before this existed, so nothing can ever be added to
    // the list, and an empty list filters nothing. (The intent still MATCHES —
    // the matcher is pure and shared with the incumbent — which is why the
    // rollback is asserted on the POST never happening, not on the words.)
    // One-line revert (-> false).
    photoVeto: true,

    // The list write lane (docs/AUGUST-IMPROVEMENTS.md §3) — "add oat milk to
    // the shopping list", "we got the milk", "take bread off the list", and the
    // undo the destructive two require.
    //
    // Why it exists: every write endpoint in this repo is about the dashboard's
    // own state, and not one is about the household's. You stand in front of a
    // wall that knows the shopping list and take out your phone to add to it.
    //
    // ⚠ TWO KEYS. This flag decides whether the phrasing is matched; the box's
    // VOICE_LIST_WRITES=1 decides whether the house can actually be changed.
    // With this off the regexes never run and the utterance falls through to HA
    // Assist exactly as it does today — the rollback is asserted on the POST
    // never happening, the same way photoVeto's is.
    //
    // ⚠ THE WALL ONLY CLAIMS WHAT THE SERVER RE-READ. Every spoken line is
    // built from the readback's `state`, and the word "added" appears on
    // `confirmed` alone. A write that reports success and does not show up on
    // the list is said out loud to have failed — which is the honesty the
    // floodlight lane still lacks (docs/BACKLOG.md:722-729).
    //
    // Default-off pending the live round trip on the glass. One-line revert.
    voiceListWrites: false,

    // Voice timers and reminders (src/v3/core/timers.js; docs/research/
    // FIELD-SCAN.md round 1). "set a pasta timer for 12 minutes", "remind me
    // in 20 minutes to check the oven", "how long left", "cancel the timer",
    // and a bare "stop" while one is ringing. The local lane claims these
    // BEFORE the mutation guard, because no other lane here can keep time.
    // A running timer is a top-right pill at --t-rail; a finished one is said
    // aloud, repeated every 30 s up to 3 times or until "stop" (owner's calls,
    // 2026-09-15). Survives a reload via localStorage end times.
    // Flag-off: the matcher never runs, "set a timer" falls through to Assist
    // exactly as before, and the pill is never painted.
    //
    // Shipped OFF c60f10b → verified on the wall over CDP 2026-09-16 (pill
    // top-right x1592-1824 y96-146, clear of the archive year and the media
    // band; inject-defect 7/7 RED) → FLIPPED ON 2026-09-16. ⏳ The spoken round
    // trip (TTS timing as heard in the room) is the owner's, not yet done — the
    // CDP proof covers the pill and the lane, not the sound.
    // ⚠ The ON state opens an exemption in MUTATION_RE:
    // "set a timer" is claimed by the local lane instead of falling through to
    // Assist. Both directions are pinned in tests/photo-veto.spec.js.
    // REVERT: voiceTimers: false  (rebuild + restart; the lane goes quiet and
    // the pill is never painted — no data migration, localStorage is ignored).
    voiceTimers: true,

    // A short chime before each "Timer's done." (src/v3/core/chime.js). Owner,
    // 2026-09-17, after hearing the first real ring: "it just said timer's
    // done - no ring … I would do a short chime". Two soft bell notes (~0.9 s)
    // synthesised with Web Audio — no asset, no CSP change — then the line,
    // on every repeat. "stop" during the chime also silences the line.
    // Needs voiceTimers on; alone it does nothing.
    // Shipped OFF 9c8246c (inject-defect 4/4 RED) → heard on the wall 2026-09-17
    // 17:39 by the owner via an on-box config trial (chimes:1, AudioContext
    // "running" with no gesture): "good as is" → FLIPPED ON.
    // REVERT: voiceTimerChime: false  (the line is spoken immediately, as before)
    voiceTimerChime: true,

    // A soft two-note tone when the wake word fired and nothing was heard
    // (src/v3/core/chime.js playMissTone), alongside the `unheard` rim light.
    // Owner, 2026-10-24, after a request dropped silently: "put the audible
    // miss after that". Lower, quieter and shorter than the timer chime. Needs
    // voiceFailureCues on; never sounds while a reply is playing.
    // Shipped OFF 868e3e4 (inject-defect 4/4 RED) → heard on the wall
    // 2026-10-24 10:25 via a live-page trial (missTones 0→1, wake 0.79, ended
    // lead at 2.6 s): "yes it was fine" → FLIPPED ON. Owner: play at ANY hour —
    // no quiet-hours gate, chosen knowing misses happen pre-dawn (16 Oct 05:23).
    // REVERT: v3VoiceMissTone: false  (the miss is the rim light only, as before)
    v3VoiceMissTone: true,

    // Add to the calendar by voice (docs/research/FIELD-SCAN.md round 2, #8).
    // "add dentist to the calendar on Tuesday at 3" → the shared iCloud Home
    // calendar both phones show, through the loopback /api/calendar/events. Saved
    // at once and SAID BACK WITH ITS DATE ("Dentist is on the Home calendar for
    // Tuesday the 27th at 3 pm."); "undo that" removes it within 10 minutes.
    // Owner's call 2026-10-24: no "shall I?" step, the agent has no follow-up ear.
    // ⚠ TWO KEYS, as with the lists: this decides whether the sentence is
    // claimed; the box's VOICE_CALENDAR_WRITES=1 decides whether iCloud can be
    // written. Every line comes from the server's RE-READ of the event.
    // Off: the sentence is never matched and goes to Assist as before.
    // ON 2026-10-25: the owner's spoken trial at 09:45 was read back from the TTS
    // cache: "Test is on the Home calendar for tomorrow at 3 pm.", then "undo
    // that" → "Test is off the Home calendar." Three misheard rounds before it
    // were fixed (e49afe8, 779dcbc, e6aabbc).
    // REVERT: v3VoiceCalendarAdd: false
    v3VoiceCalendarAdd: true,

    // Speaker ID (docs/design/HANDOVER-SPEAKER-ID.md). When the box's STT names
    // the voice, the turn carries it: "am I free" counts only the speaker's own
    // feed plus the shared ones (CALENDAR_OWNERS in .env), and /converse swaps
    // "you cannot tell who is speaking" for a NEUTRAL speaker-known line — no
    // tease licence (owner, 2026-10-16). Off, or no speaker on the turn, is
    // today's behaviour exactly: the speaker is never read.
    // REVERT: v3SpeakerId: false
    v3SpeakerId: false,

    // RETIRED 2026-08-15 — `motionWakeGate` was here, and the wall outgrew it.
    // Audit M5 built it to stop plain camera motion waking the kiosk (61 wakes
    // measured in 24h, 49 of them plain motion). It lived in
    // cameraPopupOverlay.js, which V3 does not import: 0 occurrences in
    // dist/assets/v3-*.js. V3's only unasked wake path is core/alerts.js ->
    // services/alertRouter.js, whose entire trigger set is doorbell-ring,
    // doorbell-person and side-gate-person — so plain motion cannot reach the
    // panel at all, and the gate's own rule is now structural and stricter.
    // A flag that cannot change what is on the wall is not a lever, it is a
    // reader's trap; the restraint is kept, the switch is gone.

    // Audit M11. The Pi's crontab already powers the panel down 21:00→05:00
    // (`xset dpms force off`), so a doorbell ring at 3am currently speaks its
    // alert and draws its popup to a dark screen. With this on, a live-worthy
    // trigger (person/ring — NOT kitchen presence, and not plain motion) POSTs
    // /api/display/wake, which lights the panel for DISPLAY_WAKE_HOLD_MS and
    // then lets it fall back. Outside the window the route is a no-op.
    // FLIPPED ON 2026-08-08 on the owner's call, having been shipped flag-off
    // since the audit. Prerequisites confirmed live on the G11 first: the
    // crontab survived the Pi→G11 migration (`0 21` / `0 5`), `xset` is present
    // and `GET /api/display/state` reports `dpmsEnabled: true, monitor: on`.
    //
    // ⚠ BOTH SURFACES. The incumbent's cameraPopupOverlay and V3's core/alerts
    // share this one flag deliberately — same rule, one answer. On V3 it also
    // requires `v3EnergySaver` below.
    //
    // ⚠ SCOPE IS WIDER THAN "THE DOORBELL". The gate is isLiveWorthy, which is
    // {person, doorbell} across all six triggerEntityIds — so a PERSON detected
    // on the driveway or in the backyard at 3am lights the panel too, not only a
    // ring. Plain motion, pets and cars never do. If that turns out to be too
    // much: narrow LIVE_WORTHY_DETECTIONS to ["doorbell"], or shorten the lit
    // period with DISPLAY_WAKE_HOLD_MS in the G11's .env (default 90s).
    //
    // Revert = `displayWake: false`. Proven reversible by
    // scripts/verify/flag-reversibility.mjs at flip time.
    displayWake: true,

    // V3 step 5.1. Whether V3 knows the panel's power state at all.
    //
    // NOT a port of modules/energySaver.js — the panel already goes dark on V3,
    // because DPMS belongs to the X display rather than to the URL and the
    // `xset` crontab survived the Pi→G11 migration. What V3 lacked is the two
    // things that follow from the panel being off: it kept animating the
    // substrate at 15fps for a dark screen on any windy night, and its alert
    // path — the one thing that puts itself on the wall unasked — announced a
    // doorbell to a screen nobody could see.
    //
    // With this on, V3 tracks the off-window (server-owned, confirmed against
    // X's own `monitor` reading so a broken DPMS cannot freeze a lit panel),
    // pauses the substrate while dark, and lets core/alerts.js ask for the
    // panel. That last part ALSO requires `displayWake` above: same rule, same
    // flag, both surfaces — security events only, never kitchen presence.
    //
    // FLIPPED ON 2026-08-14, the last actionable box on the V3 parity bar.
    // Verified across a GENUINE 21:00 crontab transition on the G11 — not a
    // forced belief and not a simulated window. At 21:01 X's own `monitor` read
    // `off`, `data-panel-dark` went to "1", and the substrate reported paused.
    // The saving is measured, not argued: 15.0 fps sustained beforehand (459
    // frames in 30.6 s), then ZERO frames in the next 30.6 s, with the
    // gpu-process falling 5.9% → 0.0% of one core and the renderer 5.3% → 0.0%.
    // Then a synthetic doorbell (`__v3Alert()`) took it all the way back: X went
    // `off` → `on`, `wakes` 1, depth forced to 3 `alert:doorbell`, substrate
    // resumed. Numbers and confounds in docs/audit/HOST-BASELINES.md.
    //
    // ⚠ THIS IS THE FLAG THAT MAKES `displayWake` REAL. displayWake has been on
    // since 2026-08-08 but has never once taken effect on the wall, because the
    // V3 half needs this flag too and `/` has served V3 since the cutover.
    //
    // ⚠ AND ITS SCOPE NOTE ABOVE IS STALE FOR THE LIVE SURFACE. "{person,
    // doorbell} across all six triggerEntityIds… a PERSON on the driveway or in
    // the backyard at 3am" describes cameraPopupOverlay, which is the INCUMBENT
    // and is cold standby. V3's night-wake scope is alertRouter.LOCATIONS:
    // THREE entities — doorbell_ringing, doorbell_person_detected,
    // side_gate_person_detected. No driveway, no backyard. Measured before the
    // flip: across the whole of the previous 21:00→05:00 window all three held
    // an unbroken `off` — zero wakes — and the doorbell person sensor is alive
    // (it fired that afternoon), so that is a quiet night and not a dead feed.
    //
    // ⚠ EVERY UNKNOWN IN THIS PATH FAILS TOWARDS LIT BY DESIGN — no window from
    // the server, an unparseable one, or an unreachable server all answer "not
    // dark". Do not "fix" a probe that reads lit; read the header of
    // src/v3/core/display.js first. The one deliberate exception is inside the
    // window with no `xset` at all (any dev box): monitor null is not "on", so
    // the clock wins. That is what makes the suite's night behaviour real.
    //
    // Revert = `v3EnergySaver: false` = no timer, no fetch, no attribute, and
    // the substrate never pauses. Proven reversible by
    // scripts/verify/flag-reversibility.mjs at flip time.
    v3EnergySaver: true,

    // V3's ambient now-playing surface. Whether the field says what the room
    // can hear.
    //
    // V3 has had a media surface since Phase 4 and nobody has ever seen it:
    // subjects/media.js is DEPTH 3 and VOICE-SUMMONED ("show me what's
    // playing"). Nothing in V3 has ever put music on the screen because music
    // STARTED. Confirmed by `DISPLAY=:0 scrot` on the G11 on 2026-08-09 while
    // media_player.living_room was playing: photograph and hour, nothing else.
    // The owner's call — "when plex or spotify is playing I would want it to
    // see it on the screen anyway" — is what this builds.
    //
    // On: core/now-playing.js subscribes to media_player entity updates and
    // writes a small band at the bottom right of DEPTH 0 ONLY — artwork,
    // artist, title, in the clock's measured voice. It reads houseSnapshot(),
    // the same reader subjects/media.js and the attention queue use, so the
    // ambient band, the depth-2 spread and the depth-3 subject can never
    // disagree about what is playing. Off: no subscription, no timer, no
    // attribute — the nodes sit in index.html inert at `visibility: hidden`,
    // the way every V3 mount does before its phase lands.
    //
    // ⚠ TV audio is not "what's playing" — owner's call, and the rule lives in
    // houseSnapshot.nowPlayingFrom (one authority, both surfaces) rather than
    // in the band, because the config scan is ordered and a filter at the band
    // would have blanked it while music played in the other room.
    //
    // Nothing else changes: the hour does not move (the band is absolutely
    // positioned), the rail cannot collide with it (rail is depths 1-2, this is
    // depth 0), and there is no per-second repaint — no progress bar, and the
    // glass is written only when the ANSWER changes, never per entity update.
    //
    // FLIPPED ON 2026-08-09, after being SEEN ON THE GLASS with the flag forced
    // on for one page load (CDP addScriptToEvaluateOnNewDocument, nothing
    // shipped) rather than flipped and hoped for. `DISPLAY=:0 scrot` at 17:33
    // showed the band bottom-right, the hour bottom-left, no collision, and the
    // band's box measured at x1482 y864 342x120 — bottom 984 and right 1824,
    // i.e. exactly the 96px safe inset on a 1920x1080 panel.
    //
    // That look caught two defects the 1035-green suite did not, because both
    // are about what the pixels LOOK like: the Plex episode was named by its
    // date ("2022-01-27") instead of its show, and a 16:9 still was being
    // centre-cropped into a square plate and read as a rendering fault. Both
    // fixed before this flip.
    //
    // Revert = `v3NowPlaying: false`. Proven reversible by
    // scripts/verify/flag-reversibility.mjs at flip time.
    v3NowPlaying: true,

    // ── V3 MEDIA ROOMS ─────────────────────────────────────────────────────
    // The band above, rebuilt as ONE ROW PER ROOM. Owner's report, 2026-08-23:
    // "only 1 displays" and "when I'm playing Plex in the Piano Room it's
    // currently saying Edge". Both reproduced on the live house within the
    // hour, with two Plex streams running at once — the glass named the Apple
    // TV and gave no sign the piano room existed.
    //
    // ⚠ THIS FLAG AND `v3NowPlaying` ARE MUTUALLY EXCLUSIVE and both own the
    // bottom-right corner of depth 0. initNowPlaying() stands down when this is
    // on; initMediaRooms() does nothing when it is off. Turning this on without
    // that interlock would put two surfaces in one corner.
    //
    // FLIPPED ON 2026-08-23, after being SEEN ON THE GLASS with the flag forced
    // on for one page load (CDP addScriptToEvaluateOnNewDocument, nothing
    // shipped) — the same way v3NowPlaying was verified above, and for the same
    // reason. The wall showed both rooms at once with two Plex streams running:
    // "LOUNGE ROOM · High Potential · S2 E14" over "PIANO ROOM · I Became a
    // Legend… · S1 E3", each with its own progress rule, each named by its ROOM
    // rather than by "Apple TV" and "Edge". `__v3NowPlaying()` read null in the
    // same breath, so the interlock holds in production and not only in a spec.
    // Geometry measured on the live panel: 96px from right and bottom, band top
    // at y=0.402 — inside the 0.46 core/scrim.js guarantees.
    //
    // ⚠ THE RECORD'S COST IS BELOW THIS WALL'S MEASUREMENT NOISE, which is a
    // weaker statement than "free" and is deliberately written that way. Two
    // records held on the glass measured 28.0/31.0/27.3% of one core against a
    // verified no-record baseline of 22.6/30.6/29.9%: the archive's own swing
    // is ~8 points and swamps the difference. Three earlier attempts produced
    // garbage — one sampled the transient of a DOM write plus two image
    // decodes (+9%, false alarm), two more sampled a window in which the 60s
    // recheck had already replaced the injected rows (+0.6%, measuring
    // nothing). Any future reading must assert the disc count at each sample.
    //
    // Revert = `v3MediaRooms: false`, which restores the single-row band
    // untouched — it is still there, still tested (tests/v3-now-playing.spec.js
    // pins this flag off precisely so the rollback target stays proven), and
    // simply stops standing down.
    v3MediaRooms: true,

    // ── V3 CELL CONTEXT ────────────────────────────────────────────────────
    // The eyebrow above every composed cell and above the glance line: what the
    // value underneath it IS. Owner's verdict on a photograph of the live wall,
    // 2026-08-13 — "we have gone too far minimalist and lost context on most of
    // the information". The spread was showing "11 min · 18 min" at 132px with
    // nothing saying whose drive either number was, and "Colin from Accounts"
    // with nothing saying it was the lounge room TV.
    //
    // Nothing is authored for this. Every candidate has carried `title`/`sub`
    // since the Tier-1a rich cards and V3 simply never rendered them; the flag
    // turns the existing field into a rendered line (core/spread.js labelNode).
    // `text` remains the line — attentionEngine rewrites `text` with the AI/
    // personality phrasing and leaves `title` alone, so rendering the title
    // instead would throw the house's own voice away.
    //
    // Flag-off is NO NODE and no attribute, not an empty label: the off DOM is
    // the one that shipped before this, which is what makes it the rollback.
    //
    // FLIPPED ON 2026-08-13, after being SEEN ON THE GLASS with the flag forced
    // on for one page load over CDP (nothing shipped) rather than flipped and
    // hoped for. `DISPLAY=:0 scrot` at 18:29 showed the three cells the owner
    // photographed, each now carrying its label: TONIGHT'S MENU over the dish,
    // DRIVE TO WORK over "Greg 11 min · Brett 18 min", LOUNGE ROOM TV over
    // "Colin from Accounts" — and no rail fragment in the corner. The same
    // probe read `commuteInQueue: false` at 18:28, which is the afternoon
    // commute gone from the live house rather than merely from a spec.
    //
    // Revert = `v3CellContext: false`. The off state is asserted by
    // tests/v3-cell-context.spec.js at both depths, so the rollback is a tested
    // state and not an assumption.
    v3CellContext: true,

    // ── V3 CURATED YEAR ────────────────────────────────────────────────────
    // Depth 3, "show me the year": lead the 3×3 with the memories the household
    // AUTHORED (data/memories/authored.json, 73 of them, every one photo-anchored
    // and titled in a person's own words through Memory Studio) and fill the rest
    // from raw on-this-day.
    //
    // This is the design decision src/v3/subjects/memories.js asked for by name
    // and refused to answer with a heuristic. What the wall showed on 2026-08-08
    // was seven lovely border collie photographs, a product shot of two
    // supplement bottles, and a close-up of a sandwich — real photographs of
    // unremarkable things, which no pixel rule can catch and which two previously
    // built, previously rejected filters prove is the wrong lane to fix it in.
    // Nothing is excluded here; something is PREFERRED.
    //
    // Depends on nothing else being on: the plates are read straight off
    // /api/memories, NOT through the memory runtime, which rations to one memory
    // a day behind a budget and months-long cooldowns. That rationing is right
    // for an unasked-for line and wrong for a screen somebody just asked to see.
    //
    // Flag-off ⇒ /api/memories is never fetched by the subject and the grid is
    // the raw on-this-day pool in its original order, which is what shipped
    // before — that is the rollback, and tests/v3-curated-year.spec.js asserts
    // it. (The runtime still loads the same file at boot for the attention
    // queue; this flag governs the SUBJECT, not the store.)
    //
    // ⚠⚠ FLIPPED ON 2026-08-15 ON THE OWNER'S CALL, and the honest caveat is
    // that it was NOT flipped after a sighting of the feature working — it
    // could not be. Measured on the G11 the same day: the 73 authored memories
    // land on 47 DISTINCT DAYS of the year, and 15 August is not one of them.
    // On the other 318 days a year this flag changes nothing at all, so what
    // was verified live is the flag-on build being INERT on a non-curated day
    // (the year still opened, nine raw plates, no extra behaviour), plus 11
    // specs covering the curated day itself.
    //
    // ⏳ THE SIGHTING IS STILL OWED, and it is dated: 2026-08-20, one memory,
    // "Boof loved his bear". August's curated days are 1,2,3,5,7,9,10,11,12,
    // 20,26 — and 38 of the 73 are anchored in JULY, so the feature is close to
    // invisible until then.
    //
    // ⚠ That first day is also a TENDER entry — 12 of the 73 are. A tender
    // photograph appears in the year and is captioned "20 years ago" and
    // nothing else: memoryEngine.toSurface's one rule about grief
    // (`caption: null`) is honoured rather than excepted for a screen that was
    // asked for. If the year should read those sentences back, that is a
    // deliberate change to make, not a default to drift into.
    v3CuratedYear: true,

    // ── The dinner panel, returned to V3 ────────────────────────────────────
    // The incumbent's recipePanel (flag `recipePanel`, above) has exactly one
    // caller — js/core/app.js — and V3 does not import it. Since the cutover
    // (77f5fb1, 2026-08-11) `/` serves V3, so that panel has not run on the
    // wall since, and it was the ONLY thing that auto-fetched each night's
    // Meal: dish into data/recipe-cache. Measured on the G11: a cache write at
    // 17:00 on every meal-day from 23 Jul to 6 Aug, then nothing at 17:00 ever
    // again; 11 Aug and 14 Aug have no cache entry at all. So the recipe book
    // stopped filling and the method stopped showing, from one cause.
    //
    // This is the same subsystem for V3: a 30 s tick over the calendar cache,
    // the same 1 h-before / 20 min-after window, forcing depth 3 with the
    // recipe subject the way alerts.js forces it with a camera. Warming the
    // cache is a side effect of showing the panel, which is what refills the
    // book — and it warms TOMORROW's dish too, so a dish gets two chances at
    // the same single billable web search.
    //
    // Flag-off ⇒ initDinner registers no tick and no handle, and the recipe
    // subject is reachable only by voice, exactly as it is today.
    //
    // FLIPPED ON 2026-08-16 after live verification on the G11: the strip, the
    // month and the recipe were each mounted over CDP and photographed on the
    // wall before this line moved. The panel itself could only be verified
    // armed — flag-off it registers no tick and no handle — which is the same
    // deadlock the recipePanel flag above records. One-line revert (-> false).
    v3DinnerPanel: true,

    // ── The week of weather ─────────────────────────────────────────────────
    // /api/weather/forecast has served 7 days of high/low/code/rain-chance all
    // along; nothing rendered it and the voice never saw it. houseDigest()
    // wrote only today's numbers into the model's context, so "the next seven
    // days" got an honest refusal. This adds the show.forecast subject (a
    // lottie week strip) and the digest line behind one flag, because a strip
    // nobody can ask for and an answer with nothing to look at are each half a
    // feature.
    //
    // ⚠ This flag is why V3 loads a lottie player at all — window.lottie was
    // set only in the incumbent's app.js. The player is imported unconditionally
    // (a bundle cannot be conditional), but with the flag off nothing ever
    // calls loadLottieAnimation on this surface and no animation is created.
    //
    // ⚠⚠ The digest half is the risky half. The character has invented weather
    // it was never given twice (039dfa2, cc30c89), so the line carries ONLY
    // days present in forecast.days and is absent entirely when the array is.
    //
    // FLIPPED ON 2026-08-16. Photographed on the wall: seven cells, seven
    // lottie icons actually rasterised, live Open-Meteo data. One-line revert.
    v3ForecastWeek: true,

    // ── The month ahead ─────────────────────────────────────────────────────
    // show.day is deliberately today-only (localIntents DAY_INTENTS) and the
    // incumbent's widest window was 9 days on a surface nobody sees. Nothing
    // on the wall could answer "what have I got on next month". This adds
    // show.ahead: an agenda grouped THIS WEEK / NEXT WEEK / LATER, listing only
    // days that carry something.
    //
    // ⚠ The horizon is a SERVER fact, not a rendering one. getRecurrenceWindow
    // expands recurring events only to last-of-month + 7 days, so on 16 Aug the
    // feed carried nothing between 27 Aug and 19 Nov. CALENDAR_LOOKAHEAD_DAYS
    // (server-side, default 0 = unchanged) widens it. This flag governs the
    // SUBJECT; without the env var the subject renders an honestly short month.
    //
    // FLIPPED ON 2026-08-16, and CALENDAR_LOOKAHEAD_DAYS=45 was set in the G11's
    // .env FIRST — verified by measurement, not assumption: before it the feed
    // carried nothing between 27 Aug and 19 Nov; after it, four September dates
    // appear. Flipping this without that env var draws a truthful picture of a
    // truncated feed, which is honest but not what was asked for.
    v3CalendarAhead: true,

    // ── Goodnight, on V3 ────────────────────────────────────────────────────
    // "Goodnight" / "night night" / "I'm going to bed" has matched in
    // localIntents.js since long before V3, and services/vocabulary.js lists
    // action.goodnight in ALWAYS_TRUE — so the wall's own "what can I say" card
    // has been advertising it since the cutover, to a surface with no handler
    // for it. answer() has no action.* case BY DESIGN, so the turn fell through
    // to Assist and then to the model: the house chatted about bedtime instead
    // of running the routine. Fourth instance of the cutover's one defect —
    // behaviour that was never broken, only never wired.
    //
    // On: the shared half runs (HA script.goodnight + tomorrow's first three
    // events spoken at rate 0.88) and the wall settles to depth 0.
    // Off: handleGoodnight() returns null before touching anything and the turn
    // falls through exactly as it does today, so the flag-off build is the
    // build that shipped before this. One-line revert (-> false).
    //
    // ⚠ It FIRES AN HA SCRIPT — the only thing in this batch that changes the
    // house rather than the screen. Default-off until it has been heard, and
    // said, on the real wall.
    v3Goodnight: false,

    // ── The Ambient Archive, rebuilt on V3 as depth 0 ───────────────────────
    // F4. The incumbent archive (modules/ambientArchive.js + its 513-line
    // stylesheet) has not been on the wall since the cutover: / serves V3, V3
    // has no screensaver, and a grep of src/v3/ for the archive returned one
    // CSS comment. `ambientArchive: true` above is therefore true of a surface
    // nobody sees, which is also why `archiveMotionLoop` has been "not
    // assessable" for weeks.
    //
    // With this on, depth 0 stops being "a photograph with the hour on it" and
    // becomes the archive composition: the memory as a lit card on a tilted
    // plane, TWO large desaturated ghosts of itself bleeding off opposite
    // edges, the year engraved 400px behind the plate, and one bold strip
    // across the top carrying THE YEARS THIS DATE EXISTS IN, with the card's
    // own year lit.
    //
    // ⚠⚠ THE STRIP IS THE THIRD YEAR RAIL BUILT FOR THIS SURFACE AND THE FIRST
    // TWO WERE BOTH REJECTED ON THE PANEL (AMBIENT-ARCHIVE.md:120). It is here
    // on the owner's direct instruction, 2026-08-18, after re-reading the
    // reference frames — and it differs from both in the two ways they died:
    // it carries information the wall does not already state (which years this
    // date lives in, not just which one is up), and it takes the TOP band,
    // which at depth 0 is empty, so the card keeps its full 1040x609 box.
    // Build 1 cut the card to 53% of its area; this costs it nothing.
    //
    // ⚠⚠ IT DELIBERATELY CONTRADICTS A WRITTEN LAW, and the amendment ships
    // with it. compose.css and DESIGN_SYSTEM.md §5.4 both say depth 0 is
    // QUIESCENT, <=8% of one core, "anything that animates here is a bug".
    // Four continuous loops at depth 0 move it into the LIVE AMBIENT band
    // (<=25% sustained). Law 1's 2026-08-01 rewrite permits exactly this — the
    // cause is nameable by anyone in the room, "the house is leafing through
    // its album" — but a shipped surface that contradicts a written law
    // silently repeals the law, so §5.4 names this state explicitly now.
    //
    // Motion hangs off `:root[data-depth="0"]:not([data-panel-dark="1"])`.
    // Two consequences the incumbent never had: something arriving switches the
    // loops OFF rather than hiding them, and a dark panel stops them too.
    //
    // ⚠ FLIPPED DEFAULT-ON 2026-08-20, in daylight and at depth 0 — which is
    // the only condition it can honestly be judged in: the plate and the
    // engraved year hide at night by design, so a night capture reads as an
    // empty right two-thirds and overstates the problem. Both earlier year
    // rails were rejected within the hour of being looked at, so this one is
    // on trial rather than settled; the revert below is the whole plan if the
    // room says no.
    //
    // ⚠⚠ THE CONTRAST SWEEP PINS THIS FLAG **OFF**, deliberately, and that pin
    // is load-bearing rather than tidy-mindedness. At depth 0 the archive hides
    // #ground-caption, and tests/verify/v3-contrast.spec.js asserts the caption
    // was actually measured in the day phase — a guard that exists because this
    // gate once went green across four runs for a node it had never looked at,
    // which then came back at 1.02:1. Inheriting a default-on here would buy
    // the plate and lose the caption. The plate's own words are measured in
    // tests/v3-archive.spec.js instead, against the real painted stack.
    //
    // One-line revert (-> false): initArchive() returns before building
    // anything — no host children, no listener, no hook, no CSS var — and
    // depth 0 is the full-bleed photograph and the solved scrim, unchanged.
    // That rollback path is not theoretical: it is the SAME path every depth
    // above 0 takes, so production exercises it on every doorbell.
    v3Archive: true,
    // ── The archive as ONE PLANE ────────────────────────────────────────────
    // The composition of depth 0, rebuilt. Owner's verdict on the glass
    // 2026-09-04: "the spine looks haphazard and often is obscured; the tilt on
    // the main photo often looks skewed and out of kilter as opposed to
    // designed." Three measured causes, each with a named fix, and the whole
    // brief is docs/design/HANDOVER-ARCHIVE-ONE-PLANE.md.
    //
    // 1. THE TILT IS THREE AXES AT ONCE. `--arch-plane` is
    //    `rotateY(-12deg) rotateX(8deg) rotateZ(2deg)`, and the rotateZ is the
    //    culprit: a 2 degree ROLL has no cause a room can see, so the eye files
    //    it as a mistake rather than as perspective. On: rotateY(-9deg) alone,
    //    perspective 1400 -> 2800px, and the perspective-origin and the plane's
    //    own transform-origin are THE SAME POINT. That last one is what makes
    //    the card foreshorten instead of keystone, and it is the whole
    //    difference between "tilted" and "skewed".
    //
    // 2. THE SPINE IS A CANVAS ON A RECEDING DECK, so its geometry has to be
    //    derived against the projection — ~120 hand-probed constants that exist
    //    only to keep a ruler on the glass, and that have already produced two
    //    shipped defects at BOTH ends. Owner's call: delete the ruler and keep
    //    what it was saying, as one line under the plate.
    //
    // 3. TWO GHOSTS AT 22% OVER A DARK PHOTOGRAPH COMPOSITE AS BLACK SLABS with
    //    visible corners. On: ONE ghost, lifted rather than crushed, and a
    //    radial mask — a ghost with a corner is not a ghost, it is a rectangle.
    //
    // Also new, and the reason this is a composition change rather than a
    // geometry fix: depth 0 carries the DAY and the SKY. It keeps everything it
    // already carried — hour, fault pill, now-playing — and the fault pill
    // moves down to make room for the date, which is why the card's top edge is
    // set by the pill's maximum reach rather than by taste.
    //
    // ⚠⚠ FLIPPED DEFAULT-ON 2026-09-05, ON THE OWNER'S DIRECT INSTRUCTION AND
    // BEFORE ANYONE HAD SEEN IT ON THE GLASS — which is not the usual ceremony
    // and is recorded here rather than smoothed over. The house rule is "flip
    // the default only after live Pi verification"; the owner read the
    // before/after captures and said flip. So the evidence behind this default
    // is a full-suite run in BOTH flag states (1923 passed / 1 skipped each
    // way), nineteen injected defects every one of which went red, and painted
    // geometry measured at 1920x1080 — not a person standing in the kitchen.
    // The live look is what comes next, and this stays on trial until it
    // happens.
    //
    // ⚠ THE TEST SWEEP FOUND A REAL ASSUMED DEFAULT, which is the whole reason
    // that sweep exists: tests/v3-health.spec.js asserted the fault pill's top
    // is 96, and this composition steps it down to 168 to make room for the
    // date. That number was an assertion about WHICH COMPOSITION IS UP, not
    // about the pill. It pins the flag off now.
    //
    // ONE-LINE REVERT (-> false): `data-arch-plane` is never written, so not
    // one of the plane's ~30 CSS rules matches, none of its nodes are built,
    // the year strip comes back and the fault pill returns to `var(--safe)`.
    // The off state is the surface that ran on the wall from 2026-08-20 to
    // 2026-09-05, and it is verified by the same spec file on every run.
    v3ArchivePlane: true,

    // ── The Live Photo burst, on V3's card ──────────────────────────────────
    // A memory's ~3s motion part plays over the still it belongs to, for a
    // moment as the memory arrives. The incumbent has had this since
    // `ambientArchiveMotion` (deleted with the incumbent 2026-10-03); this is
    // the V3 half.
    //
    // ⚠⚠ THE SERVER HALF IS A SEPARATE SWITCH AND IS NOT THIS FLAG.
    // `IMMICH_POOL_MOTION` (AND-ed with `IMMICH_LIVE_MOTION`) is what warms
    // clips for the on-this-day pool V3 rotates through. With this flag ON and
    // that env OFF, `motion` is false for every asset and the card simply never
    // bursts — no error, no video, no fetch. Measured on the live library
    // 2026-09-18: the pool is 57 assets of which 27 carry a motion part (47%),
    // so the supply is real and the two switches must BOTH be on to see it.
    //
    // ⛔ THE CARD KEEPS MOVING — owner's call 2026-09-19, reversing the pause of
    // 2026-09-18 once it was measured. A/B/A on the wall: gpu 18.7 running /
    // 19.2 paused / 18.9 running, i.e. 0 ± 0.5 points with the paused sample
    // highest. It bought nothing, so it went.
    //
    // ⚠⚠ THAT MEANS THE CLIP DECODES UNDER A MOVING ANCESTOR, by decision. The
    // guardrail that still holds is on `.archive__clip` itself — no animation,
    // no transform on the decoding element — which is the form the incumbent
    // actually measured at 3.0-4.3 points. The ancestor form has never been
    // measured; if a burst ever does cost real points, the pause is four lines
    // and known to work (see the removal note in archive.css).
    //
    // ✅ MEASURED 2026-09-18 and the guess was half wrong: A/B/A on the wall at
    // depth 0, gpu 18.7 running / 19.2 PAUSED / 18.9 running. Pausing buys
    // NOTHING (0 ± 0.5, paused reading highest) and costs nothing. So the pause
    // is a DESIGN decision — one thing moves at a time — and not a performance
    // win; it is not the settle row's 6.3-point saving. HOST-BASELINES.md holds
    // the numbers.
    //
    // ⏳ WHAT IS STILL UNMEASURED IS THE THING THE PAUSE EXISTS FOR: a clip
    // decoding under a MOVING ancestor. That reading needs an organic burst, and
    // `armBurst` correctly refuses at night, so it waits for daylight with
    // IMMICH_POOL_MOTION=1 on the box. Headroom if it turns out to cost the
    // incumbent's 3.0-4.3: depth 0 sits at ~19-21 against §5.4's 25
    // live-ambient ceiling, and a 3.6s burst is a PEAK episode (≤35).
    //
    // ✅ FLIPPED ON 2026-09-19, and it was SEEN on the wall first — the flip
    // ceremony's own precondition, which this feature could not meet until
    // daylight because `armBurst` correctly refuses at night. Live sighting,
    // flag forced on in the served config with no deploy: memory
    // `cc4ffb8d…` burst for 2854ms, readyState 4, 780x1040, 45 frames decoded,
    // currentTime 0.49 -> 1.88 (it genuinely played), with the card's own moves
    // `arch-breathe: running` and `arch-kenburns: running` — the clip decoding
    // under a moving ancestor, as decided.
    //
    // Cost, measured the same morning against an identical no-video control
    // (same forced-exchange churn, 40s windows): gpu 32.5 vs 29.4, renderer
    // 29.9 vs 24.9 — so the decode is +3.1 gpu / +5.0 renderer at a 32% burst
    // duty cycle. That worst case is INSIDE §5.4's ≤35 peak ceiling, and it is
    // a storm rather than a state: in normal operation one ~3.6s burst per
    // ten-minute rotation is ~0.6% duty, where the ambient cost is negligible.
    //
    // ⚠ WHAT THAT READING CANNOT SEPARATE: the cost of decoding from the cost
    // of decoding UNDER A MOVING ANCESTOR. Isolating it needs the pause back,
    // and the pause was removed on its own numbers. If a future reading shows
    // the burst costing more than this, that is the first lever to try.
    //
    // ONE-LINE REVERT (-> false): no <video> is built at all — no element, no
    // timer, no listener, no fetch. That is the rollback, and it is proven by
    // scripts/verify/flag-reversibility.mjs at flip time.
    v3ArchiveMotion: true,

    // ── A tall print goes into the middle ───────────────────────────────────
    // The plane above pins every card's LEFT edge at 88, which is honest for a
    // landscape and strands a portrait: a 3:4 memory paints 394 wide and ends at
    // x494, while the engraved year does not start until x1093. The owner named
    // the hole twice — "~890px of soft middle" on 2026-09-05, then "go into the
    // middle - might need to look at the posioning of the ghosts and year stamp
    // to balance the compostion" on 2026-09-07, which is the decision this flag
    // implements and the reason all three objects move rather than just the card.
    //
    // ⚠⚠ THE NIGHT CASE IS WHY THIS IS NOT A TASTE QUESTION. The daytime answer
    // recorded in memory was that the year fills the right-hand side, so the gap
    // is gone. The night rule takes the year to opacity 0 and the year is the
    // ONLY thing occupying x1093-1838 — so after dark the wall from the card's
    // right edge to the screen edge is ~1,400px holding nothing but a ghost.
    // Captured live over CDP on 2026-09-06 with a portrait memory up.
    //
    // What it does, all three ramped on ONE number (`portraitLean`, 0 at
    // square-or-wider and 1 at 3:4, so nothing jumps between two photographs a
    // person would call the same shape):
    //   the card   slides right until its right edge lands on the spine at 1066,
    //              where a landscape already ends and the year begins, and grows
    //              550 -> 660 tall because the cap that held it at 550 existed to
    //              keep it off the clock it no longer stands over
    //   the year   drops 122px, so it is centred against the print instead of
    //              level with its top
    //   the ghost  moves left and up and scales 1.09, so the glow comes out from
    //              behind the print's right shoulder instead of pooling in the
    //              far corner — this is the half that carries the night
    //   the caption tightens its cap 1050 -> 900, because the moved ghost's mask
    //              reaches further left and --ink-dim over a mid-grey wash is the
    //              1.96:1 shape this house has already paid for once
    //
    // ⚠⚠ FLIPPED DEFAULT-ON 2026-09-07, ON THE OWNER'S DIRECT INSTRUCTION AND
    // BEFORE IT HAD BEEN SEEN ON THE GLASS — the same departure from the house
    // ceremony that `v3ArchivePlane` records two blocks up, recorded here rather
    // than smoothed over. The rule is "flip only after live Pi verification"; the
    // owner read four before/after captures (portrait, day and night) and said
    // flip. So the evidence behind this default at the moment of flipping was:
    // the full suite green in BOTH flag states (1994 passed / 1 skipped each
    // way), NINE injected defects of which eight went red for the reason named
    // and the ninth exposed a test that could not fail, and painted geometry
    // measured at 1920x1080 — not a person standing in the kitchen. The live
    // check is step 5 of the flip and happens within minutes of this line.
    //
    // 🔑 THE MEASUREMENT THAT MADE IT A DEFECT, taken off the live wall at 17:44
    // on the evening of the flip, with a real portrait memory up and `night=1`:
    // the card painted x97-493, the engraved year x1094-1839 at `opacity: 0`.
    // Six hundred pixels of bare wall between them, and nothing at all beyond the
    // year's dead box to the screen edge.
    //
    // ONE-LINE REVERT (-> false): `data-arch-portrait` is never written and
    // `--arch-portrait` stays 0, so every calc in archive.css reduces to the
    // number it holds today and `cardRectForPlane` is called with its default
    // second argument — the pinned rectangle, to the pixel. Proven by flipping
    // back on the live kiosk once, immediately after this flip, and watching the
    // wall return to the composition above.
    v3ArchivePortrait: true,

    // The travel map: a small Mapbox tile with a pin, under the day, for an
    // archive photo taken outside Australia (the incumbent's `.screensaver__place-map`,
    // lost in the 2026-10-03 retirement). Server half never left —
    // /api/immich/map proxies and caches the tile, MAP_API_KEY stays server-side.
    // Plane surface only. Off: no <img> is built and nothing is fetched.
    // ON 2026-11-07 (built + deployed off in 96388a1). Live proof was a CDP-driven
    // tile on the wall — no on-this-day photo from abroad that day; the first
    // natural one is still owed. Revert: `v3ArchiveMap: false`.
    v3ArchiveMap: true,

    // ── The Memory Journey ──────────────────────────────────────────────────
    // Depth 0 redesigned (core/journey.js, css/journey.css): one photograph at a
    // time, as large as it can be; the memory's year, place and who top-right;
    // today's date above the hour bottom-left. A memory from ABROAD arrives
    // through a small map — a point, a move towards it, the photograph surfacing
    // — drawn from LOCAL Natural Earth geometry (core/journey-world.js), so it
    // works offline and sends no photo coordinates anywhere. Home or unknown
    // arrives through the photograph's own colour. SUPERSEDES v3ArchivePlane /
    // Portrait / Motion / Map while on: none of their nodes are built.
    // Off: initArchive builds the plane surface exactly as before.
    // ON 2026-11-08 (built + deployed off in c57b1c3). Live proof: forced on in-page
    // on the G11 with real photos (portrait wash, year after settle, 0 exceptions);
    // no photo from abroad in that day's pool, so the map is unseen live.
    // Revert: `v3MemoryJourney: false`.
    v3MemoryJourney: true,

    // The grade (round 2, Phase B): the journey photograph wears the hour's light.
    // Golden and late golden from the real sun (none under heavy cloud), twilight,
    // night, and a grey softened look in rain. CSS layer inside each journey frame,
    // chosen as each photograph arrives (src/v3/core/journey-grade.js), and the
    // corner shades are solved WITH the grade so the words keep 3.5:1. Five looks,
    // each approved by the owner from stills on 2026-11-14. Needs v3MemoryJourney.
    // Off: no `data-grade`, no grade node, the journey exactly as before.
    // FLIPPED ON 2026-11-14 on the owner's word ("flip all outstanding"); golden seen
    // live, dusk/night/rain not yet. Rollback: -> false, then a HARD reload of the kiosk.
    v3GoldenHour: true,

    // Photo transitions (round 2, Phase C): a home memory's daytime exchange on the
    // journey runs through a shader instead of the colour wash: a light leak in golden
    // light, a wipe from the sun's side in plain daylight, a developing print in twilight
    // and rain (src/v3/stage3d/journey-stage.js, three in its own chunk). The map, a
    // veto, the first photograph and the night keep their own reveals. Each look approved
    // by the owner from stills on 2026-11-14. Needs v3MemoryJourney.
    // Off: the chunk is never fetched, no canvas exists, the wash is exactly as before.
    // FLIPPED ON 2026-11-14 on the owner's word ("flip all outstanding"); live gate 49/49,
    // owner's eye not yet. Rollback: -> false, then a HARD reload of the kiosk.
    v3PhotoTransitions: true,

    // Rain on the glass (round 2, Phase D): while it rains (data-atmo-raining), drops
    // land on the glass in front of the journey photograph, each a small upside-down
    // lens of the picture, and now and then a big one slides down. Drawn in bursts on
    // Phase C's canvas (src/v3/stage3d/journey-stage.js); between bursts nothing renders.
    // Approved by the owner from a still on 2026-11-14. Needs v3MemoryJourney.
    // Drive it on a dry day: window.__v3Atmo.force({rain: "heavy"}).
    // Off: no canvas, no texture, the chunk is never fetched for it.
    // FLIPPED ON 2026-11-14 on the owner's word ("flip all outstanding"); live gate clean
    // (rain-gate.cjs), owner's eye not yet. Rollback: -> false, then a HARD reload of the kiosk.
    v3RainGlass: true,

    // Droplets are the wall's only rain. The overlay's tiled streaks (src/v3/atmo/overlay.js
    // __rain) are never built, and the field greys but draws no falling lines (gl.js uStreaks).
    // With a card up the tiled ones moved for 6-8 s, then hung frozen for 45-240 s as white
    // scratches. Owner, 2026-12-23: "remove the streaks".
    // The drops stay on the glass behind a card instead (journey.js syncRain draws them over the
    // ground photograph, under the scrim). With no photograph on the wall there are no drops.
    // Needs v3RainGlass. Off: the streaks as before, drops at depth 0 only.
    // FLIPPED ON 2026-12-23 by the owner, from stills ("switch it on"). Suite 2841/0 with it off (badfc9f).
    // Rollback: v3RainDropsOnly: false, then a HARD reload of the kiosk.
    v3RainDropsOnly: true,

    // Bolder droplets: 2.6x the size, twice as many, a darker edge, a stronger lens, and a glint in the
    // band of the photograph no word sits in (never behind a card). Owner, 2026-12-23: "really
    // hard to see even during the day". Drawn by journey-stage.js. Needs v3RainGlass.
    // Off: the drops exactly as before.
    // FLIPPED ON 2026-12-23 by the owner, from stills. Suite 2844/0 with it off (d74dacd).
    // Rollback: v3RainBold: false, then a HARD reload of the kiosk.
    v3RainBold: true,

    // Droplets that run: each one lands, clings for a moment, then trails down the glass leaving a
    // wet tail that dries behind it, instead of just appearing. Owner, 2026-12-24. Drawn by
    // journey-stage.js. Needs v3RainGlass. Off: the drops as before (a big one slides now and then).
    // FLIPPED ON 2026-12-24 by the owner, from stills. Suite 2849/0 with it off (9af086a). On the G11 in
    // heavy rain: gpu + renderer 23 -> 31 % of one core.
    // Rollback: v3RainRun: false, then a HARD reload of the kiosk.
    v3RainRun: true,

    // Hail on the glass: while it storms under a severe thunderstorm warning and the Bureau names
    // hail, stones strike the glass, bounce, settle along the bottom edge and melt. The ice is
    // pale, so it fades out before it reaches a word. Owner, 2026-12-24. Drawn by journey-stage.js.
    // Needs v3RainGlass and v3RainRun. Try it: window.__journeyHail(true) while it rains.
    // Off: no ice, the drops as before.
    // FLIPPED ON 2026-12-24 by the owner, from stills.
    // Rollback: v3Hail: false, then a HARD reload of the kiosk.
    v3Hail: true,

    // Cold glass (round 2, Phase E): mist on a humid morning (90%+), frost at or below
    // 8 °C, on the wall's edges over the journey photograph, clearing as the sun climbs
    // (gone by 10° altitude). One static SVG layer (src/v3/assets/glass-*.svg) under the
    // corner shades, which are solved over it. Approved from stills on 2026-11-14.
    // Needs v3MemoryJourney. Force it: window.__coldGlass("frost") / ("mist", 0.5) / ().
    // Off: no `data-cold-glass`, no glass node, the journey exactly as before.
    // FLIPPED ON 2026-12-30: owner saw frost and mist on the wall and said yes.
    // Rollback: v3ColdGlass: false, then a HARD reload of the kiosk.
    v3ColdGlass: true,

    // Globe flight (round 2, Phase F): an overseas memory by day flies in on a globe
    // instead of the flat map: centred on home, a turn along the great circle with the
    // arc drawing itself, the country lit gold, a dive, and the photograph opening out of
    // the pin. Lit for the photo's own moment (the terminator). On Phase C's canvas
    // (src/v3/stage3d/journey-stage.js); home comes rounded from /api/weather/home.
    // Approved from stills on 2026-11-14. Needs v3MemoryJourney. Any failure: the flat map.
    // Off: the flat map exactly as before; neither the chunk nor /api/weather/home is fetched for it.
    // FLIPPED ON 2026-11-15: live gate 30/30 flights done, 0 errors, CSP 0; owner saw it on the wall
    // ("looks really good") and asked for a slower flyover (2019263), then saw that too. Suite 2764/0
    // on, reversibility green. Rollback: -> false, then a HARD reload of the kiosk.
    v3JourneyGlobe: true,

    // Live Photo motion on the Journey: a memory's ~3s motion part plays ONCE over its own
    // photograph, just after the reveal settles. v3ArchiveMotion's burst, moved onto the
    // journey (which superseded the card on 2026-11-08 and with it the burst). Same server
    // half (IMMICH_LIVE_MOTION + IMMICH_POOL_MOTION, clips already on disk), same refusals:
    // depth 0 only, never after dark, never with the panel dark, never under reduced motion,
    // never while rain is on the glass. Needs v3MemoryJourney.
    // Off: no <video> is built at all. Rollback: -> false, then a HARD reload of the kiosk.
    // FLIPPED ON 2026-12-30: owner saw two bursts on the wall, softer than the still, and said yes.
    v3JourneyMotion: true,

    // The weather line on the Journey, between the day and the hour: "24° now · top of 33° ·
    // drizzle", with "feels" when that is 3° or more above. The plane had one; the journey
    // dropped it on 2026-11-08. Owner, 2026-12-30: the weather is extreme, put it back. The day's
    // word covers only the hours still to come, so a storm that has passed drops off; it follows
    // the week ahead's own rule (weekIcon). A reading over 30 min old comes down.
    // Needs v3MemoryJourney. Off: no node, the date and its shade exactly as before.
    // FLIPPED ON 2026-12-30 by the owner, from stills ("put it on the wall"). Suite 2902/0 with it
    // off (46f50e2). Tried in-page on the G11 first: line right, clear of the hour and the memory.
    // Revert: v3JourneySky: false, then a HARD reload of the kiosk.
    v3JourneySky: true,

    // ── The depth census ────────────────────────────────────────────────────
    // Asked on 2026-08-23 and unanswerable: how many times has each depth been
    // reached in the last fortnight? Nothing knew. core/depth.js keeps one
    // integer and one reason string, both overwritten in place, and says so in
    // its own header ("There is no router, no view registry and no history").
    // Nothing ships a depth change anywhere, server.js logs only [ha-api]
    // proxy calls, and /api/routines is aggregates-only by charter. So the
    // surface's whole behaviour left no trace, and "which depth is worth
    // designing for" was a question that could only be answered by taste.
    //
    // The same trap as the HA dispatch work: 24 of 26 dashboard_command
    // scripts had never fired, and only a measurement said so. Build the
    // instrument before the thing it is meant to justify.
    //
    // On: core/census.js subscribes to onDepth, tallies entries + dwell + cause
    // per depth, and POSTs the delta to /api/census/depth every 5 minutes.
    // Aggregates only, on-device only, at most 30 days — it cannot become a
    // record of who was in the kitchen at 6pm, because nothing it stores is
    // finer-grained than a day.
    //
    // ⚠ DEFAULT-ON, and unusually it was flipped the same day it shipped. The
    // ordinary ceremony — ship off, watch it live, flip later — cannot apply to
    // this one: default-off means it counts NOTHING, so every day spent
    // observing it in the off state is another day of the exact blindness it
    // was built to end. The off state was verified live first (356d92b: kiosk
    // on bundle v3-DCNZDwEU.js, flag false, __v3Census undefined, all 31 boot
    // stages ok), and the on state is covered by 27 tests plus a live
    // __v3CensusFlush() round-trip.
    //
    // Revert (-> false): initCensus() is never called, so there is no
    // subscription, no interval, no listener and no fetch. The route stays
    // mounted and answers { days: {} } to a GET, having been written to by
    // nobody. Already-collected days survive the revert — nothing deletes the
    // file — so flipping off pauses the count rather than discarding it. The
    // off state is asserted in tests/depth-census.spec.js, which pins the flag
    // false rather than inheriting whichever way this line points.
    v3DepthCensus: true,

    // The FEATURE census (src/v3/core/feature-census.js,
    // server/routes/censusFeatures.js). docs/AUGUST-IMPROVEMENTS.md §1, and the
    // sibling of v3DepthCensus above: that one answers "which depth does this
    // house live at", this one answers "what has been silently dead for a
    // month".
    //
    // On: four observers already sitting at chokepoints — the attention tick,
    // showSubject(), matchIntent() and routeAlert() — record `<ns>:<name>:
    // <outcome>` into a ledger that POSTs its delta to /api/census/features
    // every 5 minutes. Aggregates only, on-device only, at most 30 days of
    // counts plus a sticky per-key first/last so a regression is still legible
    // after its last firing has aged out. Nothing it stores is finer-grained
    // than a day.
    //
    // WHY IT EXISTS: eight features have shipped, gone dead, and stayed dead
    // for weeks — bomWarning empty since the cutover so the wall could not say
    // a storm was coming, robotCandidate never read, __intent undefined on the
    // glass, 24 of 26 HA dispatch scripts never fired. A green suite was
    // compatible with every one of them, and so was the eight-feed watchdog: a
    // test proves a path CAN run, a watchdog proves a FEED is fresh, and
    // neither proves anything about the wall.
    //
    // ⚠ FLAG-OFF IS BEHAVIOURALLY IDENTICAL, NOT BYTE-IDENTICAL — unlike the
    // depth census, which subscribes or does not. The four record() calls are
    // in the bundle either way and return immediately on a null ledger, the
    // same shape v3HouseIntent's note describes. Off means: no ledger, no
    // interval, no pagehide listener, no __v3Features handle, and no request.
    //
    // Revert (-> false): one line. The route stays mounted and answers
    // { days: {}, seen: {}, roster: [] } to a GET, having been written to by
    // nobody. Already-collected days survive — nothing deletes the file — so
    // flipping off pauses the count rather than discarding it. The off state is
    // asserted in tests/feature-census.spec.js, which pins the flag false
    // rather than inheriting whichever way this line points.
    //
    // ✅ ON 2026-08-29, the day it shipped, on the precedent directly above: a
    // census that is off counts NOTHING, so every day in the off state is
    // another day of the blindness it was built to end. Waiting would have cost
    // exactly the thing it exists to prevent.
    //
    // Verified flag-OFF live on the G11 first (4c34c87): the kiosk's bundle hash
    // matched the local build, `typeof window.__v3Features` was "undefined" on
    // the glass — the spec's own off-state assertion, confirmed as a browser
    // fact rather than a fixture fact — no page errors, and GET
    // /api/census/features answered the honest day-one shape, rosterSize 0 and
    // dead [], having been written to by nobody.
    v3FeatureCensus: true,

    // ── The chore roster ────────────────────────────────────────────────────
    // Who feeds the dogs tonight, and whose turn the bins are. Owner's rules,
    // 2026-08-27: the dogs alternate by NIGHT starting with Brett; the bins
    // alternate by COLOUR — Brett takes red + green, Greg takes red + yellow.
    //
    // The roster itself is server-side (server/services/choreRoster.js) and
    // this flag gates only who READS it: the briefing's prompt line, the fast
    // lane's "whose turn is it" sentence, and the digest line the conversational
    // voice sees. One roster, three surfaces — a client-side copy of the date
    // math would be a fourth answer waiting to disagree with the other three.
    //
    // ⚠ THE FAST LANE'S ROW IS GATED AT THE MATCHER, not at the answerer. With
    // the flag off "whose turn is it to feed the dogs" is claimed by nothing and
    // falls through to the model exactly as it did before this existed; with it
    // on, the row sits ABOVE house.bins, which matches a bare `bins` and would
    // otherwise swallow "who's on the bins" and answer with the colours.
    //
    // Flipped default-on 2026-08-28 after the flag-off live check on the kiosk:
    // /api/chores answered from source:"calendar" (the real council feed, not
    // the date-math fallback), and a page load fetched /api/bins + /api/fuel and
    // never /api/chores — the gate measured rather than argued.
    //
    // Revert (-> false): briefingData stops fetching /api/chores so the payload
    // carries no `chores` and the prompt has no Chores line; the intent row is
    // skipped; voiceSnapshot stops fetching and the digest key never appears.
    // The route stays mounted and answers a GET nobody makes. Both states are
    // asserted in tests/chore-roster.spec.js.
    choreRoster: true,

    // ── The house saying a mystery cleared up ───────────────────────────────
    // `server/services/unresolved.js` has always been ANSWERED-NEVER-ANNOUNCED:
    // it holds the things the house saw and cannot explain, and mentions them
    // only when someone asks. This flag opens ONE half of that — a RESOLVED
    // observation ("the kitchen camera is reporting again, on its own") may
    // reach the wall. Open ones stay silent, permanently and by design: the
    // asymmetry is argued at the top of that file and it is the whole feature.
    //
    // ⚠ LOW BAND, SCORE 41, AND NEVER SPOKEN. `src/v3/core/resolutions.js`
    // announces at 41 with `interrupt: false`, so `attentionRank.selectForMode`
    // keeps it off the glance (needs 70 or `interrupt`) and away from an empty
    // room (MODE.AMBIENT is interrupt-only). It reaches the glass only as one
    // cell of a depth-2 spread, to somebody who has already stood there for
    // thirty seconds. There is no speak() on the path. This is the register
    // core/health.js was REVERSED INTO on 2026-09-01 after the owner's verdict
    // that "the big text error messages take away from the dashboard itself" —
    // good news in the loud register is not an improvement on bad news in it.
    //
    // ⚠ Flag-off is BEHAVIOURALLY identical, not byte-identical: the module is
    // in the bundle either way and `initResolutions` returns before arming
    // anything. Off means no interval, no `window.__v3Resolutions` handle, and
    // neither /api/house/resolutions nor its /aired POST is ever called — so
    // nothing is ever marked aired and the store is untouched. Both routes stay
    // mounted and answer a caller that does not exist.
    //
    // Revert (-> false): this one line. Nothing to undo server-side; `airedAt`
    // on already-aired items is inert and only ever suppresses a repeat.
    //
    // ✅ ON 2026-09-05, on the owner's call, verified flag-on live on the G11
    // first (CDP, no deploy — the F1 precedent). What that proved and what it
    // did not is worth being exact about, because the two halves were proved
    // by different means:
    //   · the LANE is armed and polls — `__v3Resolutions()` returns a verdict
    //     and `__v3().resolutions` is non-null on the glass.
    //   · the BAND is honoured — a resolution-shaped candidate at 41 sits in
    //     the queue, leaves `#glance-said` empty and does not move the depth.
    //   · ⏳ NOT YET PROVED ON THE GLASS: a real resolution rendering in a
    //     depth-2 spread cell. See the note below — the store could not supply
    //     one yet, and no fake was written into it to manufacture the proof.
    //
    // ⚠⚠ EVERY RESOLUTION IN THE LIVE STORE AT FLIP TIME IS UNSAYABLE, AND
    // THAT IS CORRECT. All ~20 of them predate the deploy, so none carries the
    // `subject`/`cleared` the adapter now writes, and `ambientLine()` refuses
    // rather than inventing one from `what`. GET /api/house/resolutions
    // answered `{"resolutions":[]}` immediately after the flip. An empty feed
    // here is the refusal working, NOT a broken flip — do not go chasing it.
    // Only a camera that goes quiet and comes back AFTER 2026-09-05 18:33 can
    // produce a line.
    //
    // ⚠ THE SUPPLY IS HIGHER THAN THIS FEATURE ASSUMED. The kitchen and
    // side_gate cameras are flapping (the open motion-divergence issue), and
    // the store shows ~5 distinct resolution moments in 24 h, kitchen and
    // side_gate usually together. MAX_AMBIENT caps a single POLL at one line,
    // not the day — so this can be ~5 low-band cells a day, which is more than
    // "a small true thing you see occasionally". If it reads as chatter on the
    // wall, the lever is MAX_AMBIENT/AMBIENT_WINDOW_MS in unresolved.js or a
    // per-day cap, NOT this flag.
    //
    // ⚠ A LATENT SUITE HAZARD, recorded because it is invisible on the box it
    // was checked on. CLAUDE.md's ⚠⚠ rule: a scored candidate lane can silently
    // replace a spec's own fixture. With this flag on, every booted V3 page in
    // the suite polls /api/house/resolutions, so on a box where
    // data/unresolved.json EXISTS and holds a fresh sayable resolution, a
    // score-41 candidate can enter any spec's queue. It is empty on this dev
    // box (the file is gitignored and the test server never reaches HA), which
    // is why the suite is green — that is a fact about the box, not a
    // guarantee. A spec that composes a spread and asserts its cells is the
    // one that would go red. Assert the TEXT, not just the count.
    v3ResolutionVoice: true,

    // The sun-dimmed hour (src/v3/core/sun-clock.js) — V3's form of the
    // incumbent's `ambientClock`, which V3 never read and never had (F1 flag
    // census, family 4, 2026-09-11). The hour's opacity tracks the sun: 0.7 at
    // astronomical twilight (-18°) rising to 1 once the sun is 6° up, eased on
    // the hour's existing transition. Opacity only; no new motion.
    // FLIPPED ON 2026-09-14. The contrast sweep now pins it: the designed 0.3
    // floor failed AA-large on every night ground (1.59-2.08:1), so the owner
    // took a measured 0.7 (worst 3.11:1). Rollback: -> false.
    v3SunClock: true,

    // Pause the substrate while the archive covers it (src/v3/main.js,
    // syncSubstrateCover). At depth 0 with v3Archive on, `.archive` is inset:0
    // over an opaque --surface, so the field beneath cannot be seen — and it
    // drew at 15 fps there anyway: ~1.4 gpu-process / ~7.5 renderer points on
    // the live wall (HOST-BASELINES.md, "the Living Window baseline",
    // 2026-09-12, A/B/A). Nothing on the glass changes; leaving depth 0 draws a
    // fresh frame before anything can see it. Shipped OFF (`9db0d96`), measured
    // live with the flag toggled in-page: A/B/A off 20.1 / on 18.2 / off 20.1
    // gpu, renderer 13.5 / 6.3 / 13.9; frames froze while covered and resumed
    // at 15 fps. FLIPPED ON 2026-09-12. Rollback: -> false (V3 reads it every
    // minute and on every depth change, so an in-page flip needs no reload).
    // ⚠ A Living Window direction that lets the substrate SHOW through the
    // archive's mat (variant C) must narrow "covered", or this hides it.
    // → v3FieldMat below is that direction, and it does exactly that.
    v3SubstrateCoveredPause: true,

    // THE FIELD BECOMES THE MATTING (src/v3/main.js syncSubstrateCover,
    // css/archive.css). At depth 0 the archive paints an opaque --surface over
    // the whole wall, so the WebGL field underneath is not merely unseen, it is
    // deliberately PAUSED — measured live 2026-09-22 as `paused: true` in the
    // wall's default state, which is where it sits ~8.5 of every 10 minutes.
    // On: the mat's background-color goes transparent and the field shows
    // through as the matting the photo card floats on; the full-bleed ground
    // and the scrim beneath it stand down, because the archive already owns the
    // depth-0 face and neither can be seen through a transparent mat without
    // showing the photograph twice.
    // Cost: the field runs again at depth 0 — the ~1.4 gpu-process
    // v3SubstrateCoveredPause was added to save, taking the settled wall from
    // 19.9 to ~21.4 against §5.4's ≤25 (G11-GPU-CEILING-2026-09-22.md).
    // ⚠ background-COLOR, never the `background` shorthand: v3AtmoNightSky
    // paints its 110 stars as `background-image` on this same element
    // (css/atmosphere.css), and a shorthand would silently delete them.
    // ⚠ Inert under prefers-reduced-motion, where the archive stands down to
    // `display: none` and depth 0 falls back to the full-bleed photograph —
    // hiding the ground there would leave the wall with no photograph at all.
    // FLIPPED ON 2026-09-22, after the wall proved it. Served to the live kiosk
    // over CDP with no deploy (field-trial.cjs): mat `rgba(0, 0, 0, 0)`, ground
    // `hidden`, field `animating: true` — 1105 frames in 74.7 s, ~15 fps, on
    // real Brisbane wind rather than a forced cause. Cost, 60 s window with the
    // field running: gpu 20.2 / renderer 14.9 against a settled control cluster
    // of 19.8 / 19.9 / 20.1 — **+0.3**, because the mat also stands DOWN the
    // full-bleed photograph and the scrim, so two composited layers leave the
    // stack as the field joins it. §5.4 sustained ceiling is 25.
    // Contrast: the sweep gained a `mat` variant AND an `archive` control, and
    // the control is what made the numbers mean anything — worst 4.05 day /
    // 4.14 night, the same node and value as the control, i.e. the field is not
    // the limiting factor anywhere (docs/audit/G11-GPU-CEILING-2026-09-22.md).
    // Rollback: -> false (read every minute and on every depth change, so an
    // in-page flip needs no reload).
    v3FieldMat: true,

    // THE RENDER LIFT (src/v3/substrate/gl.js liftedSky, main.js pushCauses).
    // Living Window 2.0 Stage 2, first slice. The field gets a real horizon
    // (altitude-dependent scattering, forward scatter under the sun) and two
    // cloud decks in perspective with parallax at their own heights, drawn on
    // the full 1920x1080 store at a steady 15 fps (the base tier's 66 ms sheds
    // frames to vsync jitter — 14.2-14.8 measured live).
    // Same five causes; the lift adds form, not causes, and moves nothing new.
    // Cost basis: 480x270 -> 1920x1080 at the same cap measured +0.4 gpu
    // (G11-GPU-CEILING-2026-09-22.md) — that was the v2 program, so the lift
    // is measured again on the wall before any flip.
    // Off: the v2 program on the 480x270 store at 66 ms, as measured.
    // Rollback: -> false (read every minute; the store resizes in place).
    // FLIPPED ON 2026-09-22 by the owner ("flip all", with v3FieldWeather).
    // Seen live over CDP 18:29-18:59 (clear night) and in the slice-2 trial;
    // lift-on windows read gpu 22.1 / 22.5 at 14.7 fps, depth pinned. ⚠ Clouds
    // not yet seen on the panel on a real cloudy day.
    v3FieldRender: true,

    // THE WEATHER IN THE FIELD (src/v3/substrate/gl.js, SHADER_VERSION 4).
    // Living Window 2.0 Stage 2, second slice. The lifted program draws what the
    // CSS layers fake: rain in three sheets at three depths, leaning with the
    // real wind; stars behind the cloud decks (an overcast night shows none);
    // lightning that lights the cloud it is in, on the SAME strike() call and
    // curve as the overlay's flash (core/atmosphere-fx.js onStrike), so the
    // pacing is still the incumbent planner's. Per-cause frame caps: still sky
    // draws once, wind 15 fps, rain 30, a strike 60 for its 1.6 s decay only.
    // NEEDS v3FieldRender — on the v2 program it draws nothing (and with
    // v3AtmoOverlay/v3AtmoLightning off, no strike ever reaches it).
    // While on, with v3FieldMat, the mat's painted starfield and twinkle AND
    // the overlay's pane rain stand down (css/atmosphere.css). The pane rain
    // was kept at first ("rain on the glass and in the sky are both true"); the
    // owner saw it on the wall 2026-09-22 as two rains leaning OPPOSITE ways —
    // its lean is baked into the texture, the field's follows the wind. The
    // flash stays (the pane and the sky flash together, one curve).
    // Cost, measured live 2026-09-22 (depth pinned, rain forced, A/B/A/B on the
    // same bundle): gpu 22.1/22.5 weather off -> 25.4/24.9 on, +2.85; renderer
    // +1.75; field 14.7 -> 29.5 fps. That is AT the <=25 sustained ceiling,
    // and the owner ACCEPTED it there (2026-09-22) rather than drop rain to
    // 20 fps. Any cost added to a rainy depth 0 now has no headroom left.
    // Rollback: -> false (read every minute, like the lift).
    // FLIPPED ON 2026-09-22 by the owner ("flip all"). Live trial: rain 29.5
    // fps, strike 96 frames / 1.6 s then dark, clear-night field stars with the
    // mat's stood down, one rain (the pane stood down).
    v3FieldWeather: true,

    // THE FIELD'S NEW CAUSES (src/v3/substrate/gl.js SHADER_VERSION 5,
    // substrate/index.js toCauses). Living Window 2.0 Stage 3, scoped by the
    // owner 2026-09-22 to exactly three: GUSTS (wind_gust_kph, new on
    // /api/weather/now) surge the cloud drift and the rain's lean; the MOON at
    // its real altitude/azimuth and phase (vendored suncalc, moon functions
    // restored), lit toward the sun, with moonlight on the cloud rims; HUMIDITY
    // hazes the low sky and softens distant cloud. UV skipped (invisible);
    // presence/media rooms deliberately not yet. Each is NO effect when its
    // reading is unknown. Gusts add no frames (they ride the wind's own rate);
    // the moon and haze draw once per minute's cause tick.
    // NEEDS v3FieldRender (drawn only by the lifted program).
    // Rollback: -> false (read every minute).
    // FLIPPED ON 2026-09-22 by the owner ("deploy then flip"). Suite green both
    // states; contrast `causes` variant (humid 95 + moon forced) day 4.07 = twin,
    // night 3.84 on #hour (moon behind the digits; AA-large 3.0). ⚠ Flipped with
    // the panel dark — the on-glass look was not yet seen live.
    v3FieldCauses: true,

    // ── HOUSE-MIND S0 (docs/design/HOUSE-MIND.md §5): two levers that were
    // wired on the incumbent and dead on V3.
    //
    // V3's arrival (src/v3/core/arrival.js) emits `arrival:home`, so the
    // personality runtime's home-after-away delight (a >=2-day absence,
    // budgeted once per return) can fire. The incumbent's arrivalGreeting was
    // the only emitter, so the moment has been impossible on the wall since the
    // cutover. A celebration scores 47 (Low band): it surfaces in the dwell
    // spread, never the glance. Rollback: -> false (read per arrival).
    // FLIPPED ON 2026-09-23 by the owner ("do both"). Deployed off first
    // (ee0caec); spec pins both states; inject-defect 5/5 red.
    v3ArrivalDelight: true,

    // V3's attention tick passes routineRuntime.attentionWeights() to the
    // ranker, as the incumbent's focusHero always did. A per-source nudge,
    // clamped -15..+10, from the dwell/shown ratio after 4+ appearances: it
    // tilts sort ORDER, never the displayed score, so it changes WHICH line
    // wins the glance. Needs routineLearning. Rollback: -> false (read every
    // tick).
    // FLIPPED ON 2026-09-23 by the owner ("do both"). Live weights at the
    // flip: commute +7, delight +10, arrival -5, cameraTrigger -8, nowPlaying
    // -12 (only 4 shown). ⚠ Specs that do not stub /api/routines rank against
    // the machine's own data/routines/aggregates.json (untracked).
    v3AttentionWeights: true,

    // ── HOUSE-MIND S2 (docs/design/HOUSE-MIND.md §5): the observation store.
    // The server reads weather, forecast, nowcast, calendar, commute, bins and
    // Plex ONCE per 5 min (server/services/houseStore.js) and pushes each good
    // read over /api/house/stream; the page re-publishes it as
    // `house:observation` (src/js/services/houseStream.js). One flag PER
    // CONSUMER, so they move over one at a time. With a consumer's flag on it
    // takes the pushes and skips its own fetch of a key while the store is
    // fresh (11 min); stale or absent, it fetches for itself as before. The
    // stream opens (and the server polls) only when at least one is on.
    // Rollback for each: -> false + hard reload (read per refresh and per push).
    // ⚠ At flip time: a spec that stubs /api/weather/now etc. with page.route
    // cannot stub the SERVER's loopback read, so the stream would overwrite
    // its fixture with the test server's live answer. Stub /api/house/stream too.
    //
    // houseSnapshot, the attention engine's HTTP half (weather, calendar,
    // commute, Plex).
    // FLIPPED ON 2026-09-23 by the owner, second of the three (after Field,
    // 80761a9, whose poll skip was measured live: /api/weather/now 6 -> 5 per
    // 10 min). Rollback: v3HouseStoreGlance: false (+ hard reload).
    v3HouseStoreGlance: true,
    // voiceSnapshot, the fast lane and the house voice's digest (weather,
    // forecast, nowcast, calendar, bins, commute). Fuel and chores stay fetched.
    // FLIPPED ON 2026-09-23 by the owner, third of the three (after Field
    // 80761a9 and Glance 77b5c2f). Inert on the incumbent, which never opens
    // the stream. Rollback: v3HouseStoreVoice: false (+ hard reload).
    v3HouseStoreVoice: true,
    // briefingData (the briefing, insight and attention context, and S4's
    // predictive lane): weather, forecast, nowcast, calendar and bins. Fuel,
    // news, chores and the per-leg commute stay fetched. Pulled, not polled,
    // so it holds the last push per key (bounded, one per key).
    // FLIPPED ON 2026-09-24, fourth of the six (deployed off first in
    // baa3e13/bbda34b: inert live, 0 exceptions).
    // Rollback: v3HouseStoreBriefing: false (+ hard reload).
    v3HouseStoreBriefing: true,
    // intentEngine's 5-min calendar read (today's upcoming events).
    // FLIPPED ON 2026-09-25, fifth of the six (deployed off first in
    // baa3e13/bbda34b: inert live, 0 exceptions).
    // Rollback: v3HouseStoreIntent: false (+ hard reload).
    v3HouseStoreIntent: true,
    // personalityRuntime's 6-hourly birthday read. With it on the birthday is
    // re-derived on every calendar push instead. Live witness is
    // __v3HouseCalendar().personality.from, not a request count.
    // FLIPPED ON 2026-09-25, last of the six (deployed off first in
    // baa3e13/bbda34b: inert live, 0 exceptions).
    // Rollback: v3HouseStorePersonality: false (+ hard reload).
    v3HouseStorePersonality: true,
    // ── HOUSE-MIND S3 (docs/design/HOUSE-MIND.md §5): the arbiter
    // (src/js/core/arbiter.js). One owner of who may SPEAK and who may take
    // the depth-3 STAGE. Speech by priority (voice 50, doorbell 40, timer 30,
    // briefing 20, arrival 10): a lower speaker is dropped, never cuts a
    // higher one, and a reply superseded or barged-in DURING synthesis never
    // plays. Stage: doorbell, voice and command are the reflex lane and always
    // take it; briefing and dinner only take a free stage, and an overtaken
    // mount is torn down rather than left open. Unauthored calls (the
    // incumbent, debug hooks) are never arbitrated.
    // Rollback: v3Arbiter: false (+ hard reload) — read per call.
    // FLIPPED ON 2026-09-24 by the owner ("flip v3Arbiter on"). Deployed off
    // first (9031694/764a5b5: inert live, 0 exceptions); spec pins both
    // states, doorbell→TTS median off 1.1 ms / on 1.2 ms, inject-defect 7/7.
    v3Arbiter: true,

    // ── HOUSE-MIND S4 (docs/design/HOUSE-MIND.md §5): prediction, under the
    // owner's rule "learned timing, live words" (2026-09-24). The learned
    // departure (routineLearning, above its confidence bar) opens a window from
    // 45 min before to 5 min after; while someone is in the room, a card with
    // each driver's LIVE drive time earns the glance, its data line naming
    // live rain or traffic. Its words never contain the learned time,
    // "usually" or "leave by". Interrupt in the last 30 min, so the "rushed"
    // tempo cannot hide it. The plain commute line stands down while it shows.
    // Rollback: v3PredictDeparture: false (+ hard reload) — read per tick.
    // FLIPPED ON 2026-09-24 by the owner ("flip v3PredictDeparture on").
    // Deployed off first (5370ae9: inert live, 0 exceptions). The live house's
    // learned weekday departure at the flip: 475 min (7:55), so the card's
    // window is 7:10–8:00 on weekdays.
    v3PredictDeparture: true,

    // ── HOUSE-MIND S5a (docs/design/HOUSE-MIND.md §S5): evidence. Every
    // candidate names the reading it stands on, `evidence: {key, at}`
    // (src/js/services/evidence.js has the vocabulary and the ages). With this
    // on, V3's tick ranks only candidates whose evidence is present, known and
    // current: a polled reading older than 20 min, or an event with no
    // `expiresAt`, is dropped, and `__v3().attention.dropped` says why.
    // __forceCandidate is exempt. The incumbent never arms the gate.
    // Rollback: v3EvidenceGate: false (+ hard reload) — read per tick.
    // FLIPPED ON 2026-09-27 by the owner. Deployed off first (3321ead), then
    // a 24 h live soak with the gate forced on over CDP (09-25 17:18 → 09-26
    // 17:18): 2,878 ticks, gate on 99.7%, 0 drops, 0 errors, 11 lanes seen.
    v3EvidenceGate: true,

    // ── HOUSE-MIND S5b (docs/design/HOUSE-MIND.md §S5): the arrival greeting
    // is spoken only if it won the room. V3's arrival.js reads the selection
    // announce() returns and calls speak() only when its own candidate is the
    // hero; a greeting that lost stays in the queue, unspoken. Off: spoken
    // unconditionally, as it shipped. `__v3().arrival` carries `won` and
    // `spoken` either way.
    // Rollback: v3ArrivalEarnsSpeech: false — read per arrival, no reload.
    // FLIPPED ON 2026-10-05 by the owner (/flag-flip). Deployed off first
    // (5892ec3). Seen on the wall with the flag forced on over CDP: an arrival
    // that lost the room to a forced rival read won:false, spoken:false and made
    // 0 /api/tts/speak requests. The winning arrival was not driven live (it
    // speaks aloud); it is the same path in both states.
    v3ArrivalEarnsSpeech: true,

    // ── HOUSE-MIND S5d (docs/design/HOUSE-MIND.md §S5d): an arrival greeting
    // is silenced ONLY by a hot camera trigger in the queue, never by whatever
    // holds the hero (a BOM warning at 95 beat arrival's 92 four times in
    // October). On: overrides v3ArrivalEarnsSpeech's hero test. Ranking and the
    // glance are unchanged. `__v3().arrival.camera` says whether one was live.
    // Rollback: v3ArrivalYieldsToCamera: false — read per arrival, no reload.
    // FLIPPED ON 2026-11-08 by the owner (/flag-flip). Deployed off first
    // (57ac7e9). Seen on the G11 with the flag forced on over CDP: an arrival
    // that held the hero, with a hot camera trigger in the queue, read
    // camera:true, spoken:false and made 0 /api/tts/speak requests. The spoken
    // case was not driven live (it speaks aloud); it is the spec's.
    v3ArrivalYieldsToCamera: true,

    // "While you were out" (src/v3/core/away-recap.js + server/services/
    // awayRecap.js; field-scan #3 Phase 2, owner's option 2 on 2026-11-20).
    // On: the first person back to an empty house gets one glass line from the
    // camera captions — a tally by camera ("someone at the front door twice")
    // plus one quoted caption under it — or "All quiet while you were out."
    // when the caption lane watched the whole absence. Never spoken. Needs
    // CAMERA_CAPTIONS=1 on the server; without it the route says nothing.
    // Deployed OFF fa0e994. Seen on the live wall 2026-11-20 12:39: the box's
    // real recap (3 places + "A man is standing outside a house.") forced in by
    // CDP, read cleanly over the photo, cleared with the glance's own hold.
    // FLIPPED ON 2026-11-20 (owner: /flag-flip).
    // Rollback: v3AwayRecap: false — read per arrival, no reload.
    v3AwayRecap: true,

    // ── HOUSE-MIND S6a (docs/design/HOUSE-MIND.md §S6): the wall's log. One
    // row per presentation (glance / spread / stage / voice): id, source,
    // evidence key, arbiter decision, start, end. NO presence, person or home
    // field; an id naming a person entity is logged as its source. Rows go to
    // POST /api/presentations fire-and-forget, kept 90 days on the box
    // (data/presentations/, untracked). Nothing reads it back into ranking.
    // Read once at boot. Off: nothing subscribes, no request is made.
    // Rollback: v3PresentationLog: false (+ hard reload).
    // FLIPPED ON 2026-09-27 by the owner (/flag-flip). Deployed off first
    // (2e67f86: armed:false live, 0 requests, GET 200 with 90-day retention).
    v3PresentationLog: true,

    // V3's field weather (src/v3/main.js loadWeather): the substrate's causes,
    // the Living Window's slice and the archive's sky line.
    // FLIPPED ON 2026-09-23 by the owner, first of the three. Deployed off first
    // (2323d71: store inert live, 4 /api/weather/now per page load at baseline).
    // Rollback: v3HouseStoreField: false (+ hard reload).
    v3HouseStoreField: true,

    // ── The Living Window on V3 (src/v3/core/atmosphere-fx.js,
    // css/atmosphere.css): a thin weather layer at z4 — above the archive card
    // and its mat, BELOW every word — carrying rain, the sky's warmth and a
    // lightning one-shot. Rain is a tiled texture moved by a compositor-only
    // keyframe, and only while it actually rains (§5.1's cause test).
    //
    // Chosen by the owner on the wall 2026-09-12 over two other directions
    // built beside it (the grade; the mat opened onto the substrate), both
    // deleted on merge — docs/design/LIVING-WINDOW-VARIANTS.md holds the
    // evidence. Measured live on the panel at depth 0: rest 17.1, sustained
    // rain 19.4, a strike every 4 s 18.9 gpu (ceiling 25 live / 35 peak).
    //
    // FLIPPED ON 2026-09-12, after the contrast sweep was taught to pin this
    // flag AND force a weather state — pinning alone measured a layer that was
    // not there. That measurement earned its keep immediately: the warm wash at
    // 0.5 pushed `#heard` (--ink-faint, already a known-open debt) from 2.90:1
    // to 2.72:1 over the bright-sky ground. The wash is now masked out of the
    // top band and reads 2.90/2.94 — see css/atmosphere.css.
    // Drive it by hand with `window.__v3Atmo.force({rain: "heavy"})`.
    // Rollback: -> false (one line; V3 reads the flag at boot, so it needs a
    // kiosk reload, which /flag-flip's ceremony does).
    v3AtmoOverlay: true,

    // ── The Living Window, step 3 — the effects the overlay carries
    // (docs/design/HANDOVER-LIVING-WINDOW-V3.md). Each is read ONLY while
    // v3AtmoOverlay is on, each writes its own root attribute, and each ships
    // OFF until it has been seen on the wall. Pacing is the incumbent's
    // (atmoFx/planner.js); the motion is CSS, never rAF. Every one can be driven
    // by hand: `__v3Atmo.force({...})`, and `__v3Atmo.fire(lane)` runs an armed
    // lane's episode now. Rollback for each: -> false (read at boot, so a kiosk
    // reload).
    //
    // The accent hue turns rain-cool (OKLCH 240) under rain and storm, by day
    // only; L and C are untouched. force({accent: "cool"}) jumps; real weather
    // walks the hue there in 12 steps over 60 s (a CSS transition on --atmo-hue
    // measured gpu 51 / renderer 68 on the G11 — see css/atmosphere.css).
    // Shown ON on the live wall 2026-09-13 by config interception: the cool mat
    // is plainly visible, the walk read 65 -> 94.2 -> ... -> 240 and handed back
    // to CSS, gpu 20.2 / renderer 6.6 against a 19.6 / 5.4 baseline; contrast
    // gate pins it on (worst nodes unchanged).
    // FLIPPED ON 2026-09-13. Rollback: v3AtmoAccent: false (read at boot — a
    // kiosk cache-bypass reload).
    v3AtmoAccent: true,
    // Strikes arrive on their own while thunder is live: 40-160 s apart, 0-2
    // aftershocks. force({thunder: true}), then fire("lightning").
    // Shown ON on the live wall 2026-09-13 by config interception: the strike
    // reads as a glow off the horizon, under every word; gpu 19.9 / renderer
    // 5.5 armed, 20.3 / 6.0 with a full sequence every 10 s. Not in the
    // contrast gate: a 1.6 s one-shot nobody reads by, and the sweep kills motion.
    // FLIPPED ON 2026-09-13. Rollback: v3AtmoLightning: false (read at boot — a
    // kiosk cache-bypass reload).
    v3AtmoLightning: true,
    // Fog / heat (>= 32 °C) / cold (<= 8 °C) vignettes at the edges, a fog
    // bank's drift every 40-80 s and a heat pulse every 3-7 min.
    // force({textures: ["fog"]}) · force({weather: {category: "fog"}}).
    // Masked OFF the words (a top-band ramp + a soft oval round the clock and
    // caption): at visible strength, unmasked, they took #hour to 2.87:1 and
    // #ground-caption to 1.89:1. Shown ON on the live wall 2026-09-13 — fog,
    // heat, frost and the drift all visible with no mask edge; gpu 20.7 at
    // rest / 21.0 drifting; contrast gate pins it on with all three forced,
    // worst nodes unchanged.
    // FLIPPED ON 2026-09-13. Rollback: v3AtmoTextures: false (read at boot — a
    // kiosk cache-bypass reload).
    v3AtmoTextures: true,
    // A clear night's 110 stars on the archive's MAT (never the photograph),
    // and a 2-4 star twinkle every 3-6 min. force({night: true,
    // weather: {category: "clear"}}), then fire("twinkle").
    // Shown ON on the live wall 2026-09-13 by config interception: the field
    // sits on the mat with the card covering the centre, never the photograph;
    // gpu 19.8 / renderer 5.5 with the field up, 19.3 / 6.2 twinkling every
    // 10 s. Not in the contrast gate (it pins v3Archive off, so there is no mat).
    // FLIPPED ON 2026-09-13. Rollback: v3AtmoNightSky: false (read at boot — a
    // kiosk cache-bypass reload).
    v3AtmoNightSky: true,
    // Rain moves in bursts (6 s, 8 s heavy) and the pane holds still between
    // (45-240 s by intensity); flag-off it falls continuously while it rains.
    // force({rain: "moderate"}), then fire("rain").
    // Shown ON on the live wall 2026-09-13 by config interception: the paused
    // pane still reads as rain (paused, never removed — no snap to the top);
    // gpu 19.0 / renderer 5.5 between bursts, 19.6 / 5.3 with a burst every
    // 15 s. The contrast gate is unaffected: a paused pane keeps its opacity.
    // FLIPPED ON 2026-09-13. Rollback: v3AtmoRainEpisodes: false (read at boot —
    // a kiosk cache-bypass reload).
    v3AtmoRainEpisodes: true,

    // Benji and Teddy pop up on their own (src/v3/core/dog-schedule.js): a
    // season's outfits in its window (New Year, Australia Day, Easter,
    // Halloween, Christmas — more often toward the day, ≤ 5 an hour), a
    // birthday's on the day, generic peeks otherwise (~1, ≤ 2 an hour). Only
    // to someone present, never 22:00–07:00, never over a SUBJECT. Birthdays
    // come from DOG_BIRTHDAYS in the box's .env — never this file (public).
    // Off: nothing calls dogOccasion, which is the build before this flag.
    // Rollback: -> false (read at boot — a kiosk cache-bypass reload).
    // FLIPPED ON 2026-09-26 at the owner's ask, once cameraPresence was live
    // (the kitchen PIR has been dead since 09-18, so presence = webcam + mic).
    // All six new occasions were shown on the live wall by CDP first.
    v3DogSchedule: true,

    // "Show me the dogs" (src/v3/core/dog-show.js): a spoken ask plays the
    // dog show — every look of today's occasion, one pair after another (the
    // generic five, or Christmas's three and a run in December). Naming one
    // dog ("show me Teddy") plays just him. Any hour, no presence gate: the
    // ask IS the presence. Off: the sentence is not claimed at all and falls
    // through to Assist, exactly as before. V3 only. Rollback: -> false (read
    // per turn by the matcher; a cache-bypass reload for the built copy).
    // FLIPPED ON 2026-09-27 at the owner's ask. Deployed off first (55a4bb4);
    // live, with the flag set on the running page, "show me the dogs" went the
    // local lane and all five generic pairs played in order, each on its own
    // timing, 0 overlays/timers after, 0 exceptions.
    v3DogVoice: true,

    // Smoother dogs (src/v3/core/dog-occasion.js, "Smooth"): every look plays
    // a second sheet with up to two interpolated frames between its drawn
    // ones (static/assets/dogs/smooth/, generated by
    // scripts/dogs/smooth-sheets.py) — 12 drawn frames become up to 34, a run
    // cycle's 16 become 48. Each performance is exactly as long as before:
    // an in-between takes its time out of the drawn frame before it.
    // Transitions that smeared when interpolated (102 of 538) stay hard cuts
    // and play as drawn. Off: the drawn sheets, exactly as before — no smooth
    // sheet is ever requested. Rollback: -> false (read per show; a kiosk
    // cache-bypass reload for the built copy).
    // FLIPPED ON 2026-10-08 at the owner's ask ("push"), after they approved
    // every look in a side-by-side gallery. Deployed off first (821e007):
    // live, the drawn peek played its 12 frames from the drawn sheet; then,
    // with the flag set on the running page, a peek (32 frames), a Christmas
    // peek (26) and a run (48 a cycle) each played every frame in order from
    // its smooth sheet at the drawn size and place, 0 overlays/timers after,
    // 0 exceptions, CSP 0.
    v3DogSmooth: true,

    // Effects on the glass around a dog peek, drawn by a three.js stage
    // (core/dog-fx.js → stage3d/stage.js; docs/design/HANDOVER-threejs-stage.md).
    // Phase 1: snow at Christmas, confetti on a birthday, fireworks at New Year,
    // bats at Halloween; other occasions and reduced motion get none. One
    // renderer for the page's life, capped at 30 fps, scene emptied after every
    // show. Off: the stage module is never imported, so three is never fetched
    // and the dogs are exactly as before. Rollback: -> false (read per show; a
    // kiosk cache-bypass reload for the built copy).
    // Phase 2 added the glass marks (lick smear, nose fog, paw prints) on Benji's
    // generic looks. Deployed OFF b8860d7 / e7b735e (live gates 40 + 45 shows clean).
    // FLIPPED ON 2026-11-14 on the owner's word. Rollback: v3DogFx: false.
    v3DogFx: true,

    // ── Public holidays (L3 of the incumbent retirement) ───────────────────
    // QLD public holidays join the calendar every V3 reader sees (the day, the
    // ahead list, "what's on Monday") and, on the day, the ground photo gets
    // the incumbent's warm edge (body[data-holiday], css/compose.css). One
    // merge point: voiceSnapshot() via services/publicHolidays.js. The house
    // cache is not merged — next-event skips all-day events anyway.
    // Off: no /api/calendar/holidays fetch, the calendar array is passed
    // through by reference, and no attribute is ever set.
    //
    // FLIPPED ON 2026-10-03 after a forced-on run on the live G11 wall: the month
    // ahead read "Mon 5 · King's Birthday" as an all-day row beside the family
    // calendar (screenshot in the session). The warm edge could not be seen live —
    // it only paints ON a holiday; the suite proves the CSS both ways.
    // One-line revert (-> false), then a HARD reload of the kiosk.
    v3PublicHolidays: true,

    // ── The doorbell says WHO (src/v3/core/alerts.js NAME_WAIT_MS) ─────────
    // Eufy's face recognition writes the name ~550 ms AFTER person_detected
    // turns on (4/4 recognised visits in 14 days of HA history, 2026-10-03),
    // so the alert always read the "Unknown Person" placeholder. On: a door
    // with no name yet waits up to 1.5 s (overlapping the camera mount) for
    // sensor.<door>_person_name to become a name, then picks a named line.
    // Off: the line is chosen at the trigger, as before (the placeholder is
    // no longer mistaken for a name either way — services/personName.js).
    // Rollback: -> false (read per alert; a cache-bypass reload for the build).
    // Deployed OFF ea5714b (inject-defect 3/3 RED). FLIPPED ON 2026-10-03 at
    // the owner's ask; live proof = the owner walking to the front door.
    v3DoorbellNameWait: true,

    // Parcels: Mail and Packages (HACS, Gmail OAuth) counts in HA become a
    // `parcel:moment` on the bus (src/v3/core/parcels.js), played as a van +
    // box card (parcel-animation.js). Off: nothing subscribes.
    // Deployed OFF 8b66aea; seen in-page on the G11 11-07 (real AusPost count
    // seeded the baseline, card clear of the media corner, gone at 8 s).
    // FLIPPED ON 2026-11-07 at the owner's ask.
    // Rollback: -> false, with a cache-bypass reload for the build.
    v3Parcels: true,

    // Kath and Kim remark on a parcel moment from prerendered clips
    // (src/v3/core/parcel-voice.js; events parcel:delivering / parcel:delivered
    // in the private data/cast/ script). Needs v3CastVoice too. Silent in quiet
    // hours (22-07), while gaming, or with no clip. Off: the card stays silent.
    // Deployed OFF a2ae750; in-page on the G11 11-07 the moment picked
    // parcel:delivering and fetched its clip. FLIPPED ON 2026-11-07.
    // Rollback: -> false, with a cache-bypass reload for the build.
    v3ParcelVoice: true,

    // The truth gate on the ordinary briefing: the page sends `gate` with
    // /api/ai/brief and the server drops any sentence holding a number, day,
    // invented past or claimed action the prompt never gave it (the check the
    // cast's lines already pass through). All dropped = no briefing. Off: the
    // model's text is served as written. docs/design/HANDOVER-truth-gate.md.
    // Deployed OFF e7797db. Seen flag-on against the live G11 server 11-16
    // (loopback POST, invented facts): 6 of 6 replies lost an invented "42
    // minutes" sentence and nothing else. Eval on the box, 46 briefings: 4 drops,
    // all invented, 0 briefings blanked. FLIPPED ON 2026-11-16.
    // ⚠ It does not catch today's figures said about tomorrow (see the memory entry).
    // Rollback: -> false, with a cache-bypass reload for the build.
    v3TruthGate: true,

    // Overlay priority (src/v3/core/overlay-priority.js; visual audit 2026-11-12,
    // phase 3). On: a subject reaching depth 3 takes the dogs off the glass, and
    // the door puts away a finished turn's lingering transcript. The door taking
    // the dogs off is NOT behind this flag (it shipped as a defect fix).
    // Off: both overlays stay up, as before.
    // Deployed OFF 6e0a62c. Seen in-page on the G11 2026-11-13 06:10, both ways:
    // forced off, the dogs stayed up over the status readout; forced on, they
    // left as it opened. The door-clears-transcript half was NOT run on the wall
    // (it would speak the doorbell line); it rests on tests/v3-alerts.spec.js.
    // FLIPPED ON 2026-11-13 at the owner's ask.
    // Rollback: -> false, with a cache-bypass reload for the build.
    v3OverlayPriority: true,

    // Three look flags from the same audit (phase 4). Each is one CSS rule in
    // src/v3/css/compose.css hanging off a root marker main.js stamps; each is a
    // taste call for the owner's eye on the glass, so each is its own lever.
    // Deployed OFF 6e0a62c. Seen in-page on the G11 2026-11-13 06:00 with all
    // three forced on: hour 200 -> 300 over the journey photo, the photograph at
    // opacity 0 behind ten status rows, seven forecast icons at saturate(0.55);
    // forced back off, the wall read 200 / opacity 1 / no markers again.
    // FLIPPED ON 2026-11-13 together, at the owner's ask (one flip for the three
    // look flags). Rollback for any ONE: -> false, with a cache-bypass reload
    // for the build; they do not depend on each other.
    //
    // Depths 2 and 3 sit on the plain living field instead of the ground
    // photograph dimmed to near-black (faces were still recognisable under ten
    // rows of status). Depth 1 keeps its photograph. Off: as before.
    v3SubjectField: true,
    // Depth 0 with NO photograph yet (Immich unreachable at boot): the field
    // draws at the spread's exposure, so the wall reads as resting sky, not
    // "off" (critique 2026-11-24). Drops back the moment a photo lands. Off: as before.
    // DEPLOYED OFF ffcd5de; live trial on the G11 2026-12-06 (immich failed in-page):
    // field drawing, exposure 2.2, 0 exceptions. FLIPPED ON 2026-12-06 (owner's go).
    // Revert: v3FieldSky: false
    v3FieldSky: true,
    // The hour at weight 300, not 200, while the Memory Journey's photograph is
    // behind it at depth 0 (hairline strokes over a textured photo). Off: 200.
    v3HourWeight: true,
    // The week forecast's icons desaturated and slightly dimmed, so the one
    // cartoon-coloured thing on the wall sits nearer the palette. Off: full colour.
    v3ForecastTint: true,
    // The week (depth 3) answers in one said line built only from its own rain
    // figures ("Wet from Thursday."), over a row with no icons and no lottie
    // players. Off: the 7-column strip with animated weather icons.
    // ON 2026-12-05: deployed off at 62538f5, live in-page trial on the G11 read
    // "Wet from Monday." against the real forecast, 0 icons, row clear of the clock.
    // Revert: v3WeekQuiet: false
    v3WeekQuiet: true,
    // The quiet week gets one STILL drawing per day (sun, cloud, rain, storm...)
    // under its said line: the owner could not read the week at a glance without
    // pictures (2026-12-29). Drawn in the palette, no lottie, nothing moves.
    // Needs v3WeekQuiet. Off: the icon-free row.
    // ON 2026-12-29 (owner OK'd the stills): deployed off at ee9b4ab, live trial on the
    // G11 drew 7 icons matching the feed, row 895 above the clock at 919, 0 exceptions.
    // Revert: v3WeekIcons: false
    v3WeekIcons: true,
    // Said lines fit by MEASUREMENT, never a third line (core/spread.js fitSaid):
    // 132 -> broken at the dot -> 96 -> broken; still over two lines at 96 is
    // marked data-overfit and left as written. A number is glued to the word
    // after it ("75 min" never splits). Off: the
    // 40-character count, which let "Rain in about 75 min — 83% chance." take
    // three lines at 132px on the wall (critique 2026-11-25).
    // ON 2026-11-25 after a live in-page check on the G11: that line fit in two
    // lines at 96px with "75 min" glued. Revert: v3SaidFit: false
    v3SaidFit: true,
    // The time at depths 2-3, bottom-right at 72px (css/compose.css
    // .corner-clock; main.js paintHour). Hidden under the triple-footer
    // template, whose side cell owns that corner. Off: no node, as before.
    // ON 2026-11-25 after a live in-page check on the G11: depth 2 clear of
    // every cell; at depth 3 it yields to ahead/status/year/lapse/robot, whose
    // content reached the corner. Revert: v3CornerClock: false
    v3CornerClock: true,
    // At depth 2 a forecast keeps the dominant cell only when it starts within
    // 30 min; otherwise the first chore (bins) leads (core/composer.js
    // leadWithChore). Off: dominant by score alone.
    // ON 2026-11-25 after a live in-page check on the G11: rain 75 min out gave
    // the bins the dominant cell; 10 min out kept the rain. Revert: v3ChoreFirst: false
    v3ChoreFirst: true,

    // BOM's own forecast for today (src/js/services/weather/bomOutlook.js):
    // a wall line on a storm / 10 mm+ day or a fire danger of High or above,
    // and "what's the weather going to be like today" answered in BOM's words.
    // Off: no line, and that question is answered as weather.now, as before.
    // Deployed OFF 6ec1419; in-page on the G11 11-08 (flag forced, a storm day
    // emitted, room present): hero at 52, on the glass 1.5-15 s; flag off: gone.
    // FLIPPED ON 2026-11-08 at the owner's ask.
    // Rollback: -> false, with a cache-bypass reload for the build.
    v3BomOutlook: true,

    // The cast: Kath and Kim speak from preloaded clips (src/v3/core/cast.js,
    // server/routes/cast.js). Needs HOUSE_CAST_ENABLED=1 and data/cast/ on the
    // server as well: any of the three missing and the house speaks as before.
    // Deployed OFF 1e00f70: heard on the wall, barge-in proven by the page's own
    // audio log (stopped within a second of the wake word), live eval read twice.
    // FLIPPED ON 2026-11-01 at the owner's ask.
    // Rollback: -> false, with a cache-bypass reload for the build.
    v3CastVoice: true,

    // Who the cast is: off, Kath and Kim; on, the house AI, one voice, from the
    // same clips folder (src/js/services/castAsk.js). Needs v3CastVoice too, and
    // on the server persona-house.txt, wall-house.txt and its clips in data/cast/.
    // The PC's speech server must know the "house" voice (tts_server.py).
    // Deployed OFF d8eb1f9: clips checked by transcript, live eval read, emergencies
    // fixed first (cc0b95d). FLIPPED ON 2026-12-30 at the owner's ask.
    // Rollback: -> false, with a cache-bypass reload for the build.
    v3HouseAiVoice: true,

    // ── The camera plan (src/v3/subjects/camera-plan.js) ───────────────────
    // On: asking for a camera dives from the illustrated house plan onto what
    // that camera sees, and a doorbell or side gate alert gets a small corner
    // locator instead (the door never waits). The camera underneath mounts as
    // before either way. Needs data/house-plan/ on the box, which is gitignored
    // because this repo is public; without it the flag adds nothing.
    // Rollback: -> false, then a HARD reload of the kiosk.
    // Deployed OFF bc84368 (inject-defect 10/10 RED). FLIPPED ON 2026-10-31
    // after the owner watched the dive and the locator on the wall.
    v3CameraPlan: true,

    // ── The diorama (src/v3/core/diorama.js) ───────────────────────────────
    // On: when an arrival or the bins reach the glass, the front of the house
    // fills the wall for about six seconds: the car rolls up the driveway, or
    // the night's bins sit at the kerb. Needs the diorama pieces in the
    // gitignored data/house-plan/; without them the flag adds nothing.
    // Rollback: -> false, then a HARD reload of the kiosk.
    // Deployed OFF 89136c4 (inject-defect 13/14 RED, the 14th an unreachable
    // guard, deleted). FLIPPED ON 2026-10-31 after the owner watched the moments
    // on the wall.
    v3Diorama: true,

    // On: on a birthday or in a season the dogs already keep, the diorama uses
    // that occasion's dressed plate if data/house-plan/ has one. Needs v3Diorama.
    // Rollback: -> false, then a HARD reload of the kiosk.
    // Deployed OFF 400e389 (inject-defect 7/7 RED). FLIPPED ON 2026-10-31 after
    // the owner saw both plates on the wall and both played as real moments.
    v3DioramaDressed: true,

    // Phase 3 of the three.js stage (docs/design/HANDOVER-threejs-stage.md):
    // the diorama's moments play on the stage, the plate kept flat and crisp,
    // with soft wall shadows cast from the real sun (walls located by
    // data/house-plan/plan-depth.webp on the box), a slow push-in, the cars,
    // bins and robot trail, and rain on a wet day. No height map, reduced
    // motion, a dead stage or the dogs holding the stage: the flat diorama
    // plays as before. Off: neither the map nor the stage chunk is fetched.
    // Needs v3Diorama. Rollback: -> false, then a HARD reload of the kiosk.
    // Direction B, after the owner rejected the height-map lift on the wall.
    // Deployed OFF fb778d4 (inject-defect 16/16 RED, live gate 45/45 clean).
    // FLIPPED ON 2026-11-14 after the owner saw it on the wall.
    v3DioramaDepth: true,

    // Phase 4 of the three.js stage: on the deep diorama, the owner's night plate
    // (data/house-plan/plan-night.webp on the box, the same drawing with the
    // lights on) fades in as the sun goes down, the wall shadows fade out, and
    // the car rolling in has its headlights on. No night plate, or a dressed
    // plate: the night tint, as before. Off: plan-night is never fetched.
    // Needs v3DioramaDepth. Rollback: -> false, then a HARD reload of the kiosk.
    // Deployed OFF a32958d (inject-defect 6/6 RED, night gate 29/30, the 30th a
    // real doorbell). FLIPPED ON 2026-11-14 on the owner's word.
    v3DioramaNight: true,

    // ── The day in 20 seconds (src/v3/subjects/day-lapse.js) ───────────────
    // On: "how was today?" plays the day back across the empty house plan:
    // camera pulses, the door, bin night, the rain coming through. Only when
    // asked. No people in it. Needs data/house-plan/; without it, or with
    // nothing logged today, the question falls through as it did before.
    // Rollback: -> false, then a HARD reload of the kiosk.
    // Deployed OFF ef63617 (inject-defect 33/35 RED, then 8/8 on the tuning).
    // FLIPPED ON 2026-11-01 on the owner's word, after a forced run on the wall.
    v3DayLapse: true,

    // ── The robot on the house plan (src/v3/core/robot-watch.js) ───────────
    // On: the vacuum's trail and position are drawn on the plan as a diorama
    // moment when it heads out, finishes or gets stuck, and "where's the vacuum"
    // opens the plan with the robot on it. Needs v3Diorama, a `robot.affine` in
    // data/house-plan/ and ROBOT_VACUUM_ENTITY in the box's .env; missing any of
    // them, nothing is drawn. Its "stuck" card is separate from robotCandidate's.
    // Rollback: -> false, then a HARD reload of the kiosk.
    // FLIPPED ON 2026-11-14 on the owner's word ("flip all outstanding"); the asked view was
    // seen live 11-11, a real clean not yet.
    v3RobotPlan: true,

    // ── "Show me Boof" (src/v3/subjects/dog-video.js) ──────────────────────
    // On: asked by name, the wall plays one of the family's own videos of that dog, whole
    // and with its sound, then rests. Asked for only: never scheduled, never at random.
    // The clips are private (data/dog-videos/, gitignored, copied to the box by hand);
    // without them the house says it cannot find that video.
    // FLIPPED ON 2026-12-24 on the owner's word, after three clips played on the G11 with 0 dropped
    // frames at full speed. Suite 2879/0 with it off.
    // Rollback: -> false, then a HARD reload of the kiosk.
    v3DogVideos: true,

    // ── Latest wins (src/v3/core/voice.js submit) ──────────────────────────
    // On: a request made while an older one is still being answered replaces it. Off: it is
    // dropped in silence, which is how "Show me Brodie" did nothing on 2026-12-25 while
    // the wall spent 78 s on the request before it.
    // FLIPPED ON 2026-12-25 on the owner's word, after a live trial on the G11: a question
    // asked 1.5 s into a slow one was answered in its place. Suite 2891/0 with it off.
    // Rollback: -> false, then a HARD reload of the kiosk.
    v3LatestWins: true,

    // ── The storm on a map (src/v3/core/storm-radar.js) ────────────────────
    // On: while a storm, rain, flood or cyclone warning is on the glass, the last two hours
    // of rain radar loop on a map beside it, centred on the house. "Show me the radar"
    // plays the same loop across the whole wall. Off: words only, and the radar is a still.
    // FLIPPED ON 2026-12-31 on the owner's word, after a trial on the G11: up in 0.3-1.8 s,
    // 60 fps, 0 page errors. Suite green both ways.
    // Rollback: -> false, then a HARD reload of the kiosk.
    v3StormRadar: true,
  },

  /* --------------------------------------------------------------
     REFRESH INTERVALS (milliseconds)
  --------------------------------------------------------------*/
  clock: {
    refreshMs: 1000
  },

  weather: {
    refreshMs: 10 * 60 * 1000 // 10 minutes
  },

  calendar: {
    refreshMs: 60 * 1000 // 1 minute
  },

  commute: {
    visibilityCheckMs: 60 * 1000,
    refreshMs: 10 * 60 * 1000
  },

  plex: {
    refreshMs: 30 * 1000
  }
};
