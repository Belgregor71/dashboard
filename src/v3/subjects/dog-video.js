/* ═══════════════════════════════════════════════════════════════════════════
   "SHOW ME BOOF" — one of the family's own videos of a dog they have lost,
   with its sound (features.v3DogVideos).

   Only ever asked for: nothing schedules this and nothing announces it. The house
   says nothing over it either, because the clip's own sound is the answer.

   The clips are private: see server/routes/dogVideos.js.
   ═══════════════════════════════════════════════════════════════════════════ */

import { playClip } from "../../js/core/tts.js";
import { DEPTH, getDepth, setDepth } from "../core/depth.js";
import { DOG_QUIET, isQuiet } from "../core/dog-schedule.js";
import { getJson } from "./dom.js";

const REST_MS = 5_000;      // on the last frame, before the wall goes back to resting
const SLACK_MS = 30_000;    // for a clip that is slow to start or never ends
const MAX_ENLARGE = 2.5;    // a small old clip stays a small sharp picture
const LONGEST_MS = 120_000; // shortcut: the longest clip is 100 s, raise it if a longer one is added

const seen = new Set();     // ids played since the page loaded; at most the whole collection

/** One clip with every dog asked for, not a repeat until they have all had a turn. */
export function pickClip(clips, dogs, random = Math.random) {
  const all = clips.filter((clip) => dogs.every((dog) => clip.dogs.includes(dog)));
  if (!all.length) return null;
  let fresh = all.filter((clip) => !seen.has(clip.id));
  if (!fresh.length) {
    for (const clip of all) seen.delete(clip.id);
    fresh = all;
  }
  const clip = fresh[Math.floor(random() * fresh.length)];
  seen.add(clip.id);
  return clip;
}

/** No clips while the screen is off (owner, 2026-12-25), nor one that would run into it. */
export function clipsAreOff(now = Date.now()) {
  return isQuiet(new Date(now), DOG_QUIET) || isQuiet(new Date(now + LONGEST_MS), DOG_QUIET);
}

export async function showDogVideo(dogs, isCurrent = () => true) {
  if (!dogs?.length || clipsAreOff()) return null;
  const clips = await getJson("/api/dog-videos");
  if (!isCurrent()) return null;   // replaced meanwhile: playing it would cut off the newer answer
  const clip = Array.isArray(clips) ? pickClip(clips, dogs) : null;
  if (!clip) return null;

  const wrap = document.createElement("div");
  wrap.className = "subject subject--dog-video";

  const backdrop = document.createElement("img");
  backdrop.className = "subject__frame dog-video__backdrop";
  backdrop.alt = "";
  backdrop.src = clip.backdrop;

  const video = document.createElement("video");
  video.className = "dog-video__clip";
  video.playsInline = true;
  video.preload = "auto";
  video.style.maxWidth = `min(100%, ${clip.width * MAX_ENLARGE}px)`;
  video.style.maxHeight = `min(100%, ${clip.height * MAX_ENLARGE}px)`;
  video.src = `/api/dog-videos/${clip.id}`;

  const caption = document.createElement("p");
  caption.className = "subject__caption said said--2";
  caption.textContent = `${new Intl.ListFormat("en-AU").format(clip.dogs)}, ${new Date(clip.date).getFullYear()}`;

  wrap.append(backdrop, video, caption);

  let open = true;
  const player = playClip(video, { author: "voice" });
  // Finished, failed or told to stop: rest a moment, then recede.
  player.done.then(() => {
    if (open && getDepth() === DEPTH.SUBJECT) setDepth(DEPTH.SUBJECT, "dog-video-done", { holdMs: REST_MS });
  });

  return {
    node: wrap,
    holdMs: clip.seconds * 1000 + SLACK_MS,
    teardown: () => {
      open = false;
      player.stop();
      // Without the load() Chromium keeps the decoder and the connection.
      video.removeAttribute("src");
      video.load();
      backdrop.src = "";
      wrap.remove();
    }
  };
}
