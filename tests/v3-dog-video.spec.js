import { readFileSync } from "fs";

import { test, expect } from "./fixtures/coverage.js";
import { matchIntent } from "../src/js/services/localIntents.js";
import { clipsAreOff, pickClip } from "../src/v3/subjects/dog-video.js";

/* "Show me Boof" (features.v3DogVideos). The real clips are gitignored and private, so
   the page gets an invented one: two seconds of a test card and a tone. */

const MIDDAY = new Date("2026-06-16T12:00:00+10:00");
const CLIP = readFileSync(new URL("./fixtures/clip.webm", import.meta.url));
const PIXEL = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const clip = (id, dogs, seconds = 2) => ({
  id, dogs, date: "2016-12-25T05:00:00.000Z", seconds, width: 90, height: 160, backdrop: PIXEL
});
const CLIPS = [clip("aa", ["Boof"]), clip("bb", ["Boof", "Sooty"])];

function withFlag(on, fn) {
  const before = globalThis.window;
  globalThis.window = { CONFIG: { features: { v3DogVideos: on, v3DogVoice: true } } };
  try { return fn(); } finally { globalThis.window = before; }
}

test("asking for a dog by name, however the name was heard", () => {
  const dogs = (text) => {
    const intent = withFlag(true, () => matchIntent(text));
    return intent?.id === "show.dog" ? intent.slots.dogs : null;
  };
  expect(dogs("Show me Boof.")).toEqual(["Boof"]);
  expect(dogs("play a video of buff")).toEqual(["Boof"]);
  expect(dogs("Can we see Brody again?")).toEqual(["Brodie"]);
  expect(dogs("let me hear sooty")).toEqual(["Sooty"]);
  expect(dogs("show me Boof, Sooty and Brodie")).toEqual(["Boof", "Sooty", "Brodie"]);
  // Word for word what the recogniser wrote on 2026-12-25.
  for (const [text, dog] of [["Shut me both.", "Boof"], ["Show me boo.", "Boof"], ["Show me boo-boo.", "Boof"],
    ["Show me, sweetie.", "Sooty"], ["Show me sorting", "Sooty"], ["Shiny sooty", "Sooty"], ["Show me sorry.", "Sooty"], ["Shows so the", "Sooty"],
    ["Show me brother", "Brodie"], ["Show me Brodie.", "Brodie"]]) {
    expect(dogs(text), text).toEqual([dog]);
  }
  for (const other of ["show me something", "so the", "shows so the weather", "show me the study", "play both", "let me see both", "can i hear both",
    "show me both cameras", "sorry", "shiny", "shut both blinds", "show me the dogs", "show me benji", "show me the driveway", "where is boof",
    "play brodie smith", "put boof on the shopping list"]) {
    expect(dogs(other), other).toBeNull();
  }
});

test("flag off: the sentence is not recognised", () => {
  expect(withFlag(false, () => matchIntent("show me boof"))).toBeNull();
});

test("every clip gets a turn before one repeats, and two dogs means both of them", () => {
  const clips = [clip("p1", ["Boof"]), clip("p2", ["Boof"]), clip("p3", ["Boof", "Sooty"])];
  const round = [0, 0, 0].map(() => pickClip(clips, ["Boof"], () => 0).id);
  expect(new Set(round).size).toBe(3);
  expect(pickClip(clips, ["Boof"], () => 0)).not.toBeNull();
  expect(pickClip(clips, ["Boof", "Sooty"], () => 0).id).toBe("p3");
  expect(pickClip(clips, ["Brodie"], () => 0)).toBeNull();
});

async function bootV3(page, { on = true, clips = CLIPS, now = MIDDAY } = {}) {
  const state = { asked: 0, speaking: [], spoken: [], assist: 0, pageErrors: [] };
  page.on("pageerror", (err) => state.pageErrors.push(err.message));
  await page.clock.setFixedTime(now);
  await page.route("**/api/**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/api/dog-videos") {
      state.asked += 1;
      return clips ? route.fulfill({ json: clips }) : route.fulfill({ status: 404, json: {} });
    }
    if (pathname.startsWith("/api/dog-videos/")) return route.fulfill({ contentType: "video/webm", body: CLIP });
    if (pathname === "/api/voice/speaking") {
      state.speaking.push(route.request().postDataJSON().speaking);
      return route.fulfill({ json: {} });
    }
    if (pathname === "/api/tts/speak") state.spoken.push(route.request().postDataJSON().text);
    if (pathname === "/api/voice/assist" || pathname === "/api/voice/converse") state.assist += 1;
    return route.fulfill({ status: 503, json: {} });
  });
  await page.route("**/js/config.js", async (route) => {
    const res = await route.fetch({ maxRetries: 3 });
    await route.fulfill({
      response: res,
      body: `${await res.text()}\nObject.assign(window.CONFIG.features, { v3DogVideos: ${on}, voiceSession: true, voiceHalfDuplex: true, v3Arbiter: true });\n`
    });
  });
  await page.goto("/v3/");
  await page.waitForFunction(() => typeof window.__v3Transcript === "function");
  return state;
}

const ask = (page, text) => page.evaluate((t) => window.__v3Transcript(t), text);
const video = (page) => page.locator("#subject-mount video");
const isPlaying = (page) => video(page).evaluate((v) => !v.paused && v.currentTime > 0 && !v.muted && v.volume === 1);

test("the clip plays whole, with its sound, the microphone is told, and then the wall rests", async ({ page }) => {
  const state = await bootV3(page);
  await ask(page, "show me boof and sooty");
  await expect.poll(() => isPlaying(page)).toBe(true);

  expect(await video(page).getAttribute("src")).toBe("/api/dog-videos/bb");
  await expect(page.locator("#subject-mount .subject__caption")).toHaveText("Boof and Sooty, 2016");
  expect(await page.evaluate(() => window.__v3().depth.depth)).toBe(3);
  await expect.poll(() => state.speaking).toEqual([true]);

  // Upright and small: never cropped, never enlarged past two and a half times.
  const box = await video(page).evaluate((v) => ({ ...v.getBoundingClientRect().toJSON(), fit: getComputedStyle(v).objectFit }));
  expect(box.fit).toBe("contain");
  expect(box.width).toBeCloseTo(225, 0);
  expect(box.height).toBeCloseTo(400, 0);

  await expect.poll(() => state.speaking).toEqual([true, false]);   // the clip ended
  await expect(video(page)).toHaveCount(1);                         // resting on its last frame
  await expect(video(page)).toHaveCount(0, { timeout: 10_000 });
  expect(await page.evaluate(() => window.__v3().depth.depth)).toBeLessThan(3);
  expect(state.spoken).toEqual([]);   // the house says nothing over it
  expect(state.pageErrors).toEqual([]);
});

test("a long clip is not cut off at the usual hold", async ({ page }) => {
  await bootV3(page, { clips: [clip("aa", ["Boof"], 100)] });
  await page.evaluate(() => {
    window.__holds = [];
    const real = window.setTimeout;
    window.setTimeout = (fn, ms, ...rest) => { window.__holds.push(ms); return real(fn, ms, ...rest); };
  });
  await ask(page, "show me boof");
  await expect(video(page)).toHaveCount(1);
  expect(await page.evaluate(() => window.__holds)).toContain(130_000);
});

test("being interrupted stops the sound at once", async ({ page }) => {
  const state = await bootV3(page);
  await ask(page, "show me boof");
  await expect.poll(() => isPlaying(page)).toBe(true);
  const stopped = await page.evaluate(async () => {
    const clipNode = document.querySelector("#subject-mount video");
    window.__v3Transcript("what time is it");
    return clipNode.paused;
  });
  expect(stopped).toBe(true);
  await expect.poll(() => state.speaking.at(-1)).toBe(false);
});

test("leaving the screen stops the sound and lets go of the file", async ({ page }) => {
  await bootV3(page);
  await ask(page, "show me boof");
  await expect.poll(() => isPlaying(page)).toBe(true);
  const left = await page.evaluate(() => {
    const clipNode = document.querySelector("#subject-mount video");
    window.__setDepth(0, "test");
    return { paused: clipNode.paused, src: clipNode.getAttribute("src"), attached: clipNode.isConnected };
  });
  expect(left).toEqual({ paused: true, src: null, attached: false });
});

test("no clips on the box: it says so, and never asks a model about a dog they lost", async ({ page }) => {
  const state = await bootV3(page, { clips: null });
  await ask(page, "show me boof");
  expect(state.asked).toBe(1);
  expect(state.spoken).toEqual(["I can't find that video."]);
  expect(state.assist).toBe(0);
  await expect(video(page)).toHaveCount(0);
});

test("clips are off from nine at night to five, and none starts that would run past nine", () => {
  const off = (h, m) => clipsAreOff(new Date(2026, 5, 16, h, m).getTime());
  expect([[5, 0], [12, 0], [20, 57]].map(([h, m]) => off(h, m))).toEqual([false, false, false]);
  expect([[20, 59], [21, 0], [0, 0], [4, 59]].map(([h, m]) => off(h, m))).toEqual([true, true, true, true]);
});

test("asked at night: it says when, and no clip is fetched or played", async ({ page }) => {
  const state = await bootV3(page, { now: new Date(2026, 5, 16, 23, 0) });
  await ask(page, "show me boof");
  expect(state.spoken).toEqual(["The dog videos are off until five in the morning."]);
  expect(state.asked).toBe(0);
  expect(state.assist).toBe(0);
  await expect(video(page)).toHaveCount(0);
});

test("flag off: nothing is fetched and nothing is shown", async ({ page }) => {
  const state = await bootV3(page, { on: false });
  await ask(page, "show me boof");
  expect(state.asked).toBe(0);
  await expect(video(page)).toHaveCount(0);
});
