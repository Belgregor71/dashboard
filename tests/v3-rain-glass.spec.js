import { test, expect } from "./fixtures/coverage.js";

/* RAIN ON THE GLASS — features.v3RainGlass (stage3d/journey-stage.js rain, journey.js
   syncRain). While it rains, drops sit on the glass in front of the journey photograph,
   drawn on Phase C's canvas in the top frame. Pinned: nothing exists flag off; drops and
   ONE texture while raining; the loop goes idle between bursts (rain lasts hours); dry,
   depth > 0 and a dark panel let go of the texture; an exchange mid-rain carries the
   drops onto the new photograph. Rain is driven the way the wall is driven by hand:
   window.__v3Atmo.force({ rain }). */

const NOON = new Date("2026-07-06T02:00:00Z");
const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900" viewBox="0 0 900 900">${body}</svg>`;
const PHOTOS = {
  "p-1": svg(`<rect width="900" height="900" fill="#3a6ea5"/><circle cx="300" cy="600" r="220" fill="#f2c14e"/>`),
  "p-2": svg(`<rect width="900" height="900" fill="#2e8b57"/><rect x="100" y="500" width="700" height="300" fill="#f4f1de"/>`),
  "p-3": svg(`<rect width="900" height="900" fill="#6d597a"/><circle cx="450" cy="450" r="300" fill="#eaac8b"/>`)
};
const at = (id) => ({ id, aspect: 1, localDateTime: "2019-07-06T09:00:00Z", city: "Nudgee", state: "Queensland", country: "Australia", lat: -27.37, lng: 153.08, people: [] });

// Black and white stripes: every drop's lens sees white over black, so a drop that may
// lighten what is under it cannot hide.
const STRIPES = svg(`<rect width="900" height="900" fill="#101010"/>` +
  Array.from({ length: 30 }, (_, i) => `<rect x="${i * 30}" width="15" height="900" fill="#f4f4f4"/>`).join(""));

async function boot(page, { on, photos = PHOTOS, dropsOnly = false, bold = false, run = false, hail = false }) {
  const errors = [];
  const chunks = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => { if (/journey-stage/.test(r.url())) chunks.push(r.url()); });
  await page.clock.setFixedTime(NOON);
  await page.route("**/js/config.js", async (route) => {
    const res = await route.fetch({ maxRetries: 3 });
    await route.fulfill({
      response: res,
      body: (await res.text()) +
        `\nwindow.CONFIG.features.v3Archive = true;` +
        `\nwindow.CONFIG.features.v3MemoryJourney = true;` +
        `\nwindow.CONFIG.features.groundMemories = true;` +
        `\nwindow.CONFIG.features.groundDiptych = false;` +
        `\nwindow.CONFIG.features.v3HouseStoreField = false;` +
        `\nwindow.CONFIG.features.v3AtmoOverlay = true;` +
        `\nwindow.CONFIG.features.v3GoldenHour = false;` +
        `\nwindow.CONFIG.features.v3PhotoTransitions = false;` +
        `\nwindow.CONFIG.features.v3JourneyGlobe = false;` +
        `\nwindow.CONFIG.features.v3RainDropsOnly = ${dropsOnly};` +
        `\nwindow.CONFIG.features.v3RainBold = ${bold};` +
        `\nwindow.CONFIG.features.v3RainRun = ${run};` +
        `\nwindow.CONFIG.features.v3Hail = ${hail};` +
        `\nwindow.CONFIG.features.v3RainGlass = ${on};\n`
    });
  });
  await page.route("**/api/voice/stream", (r) => r.fulfill({ status: 200, contentType: "text/plain", body: "" }));
  await page.route("**/api/immich/on-this-day", (r) =>
    r.fulfill({ contentType: "application/json", body: JSON.stringify({ assets: Object.keys(photos).map(at) }) }));
  await page.route("**/api/immich/asset/*/thumb", (r) => {
    const id = new URL(r.request().url()).pathname.split("/").at(-2);
    return r.fulfill({ contentType: "image/svg+xml", body: photos[id] ?? Object.values(photos)[0] });
  });
  await page.goto("/v3/");
  await page.waitForFunction(() => typeof window.__journey === "function" && typeof window.__v3Atmo?.force === "function");
  await expect.poll(async () => (await page.evaluate(() => window.__journey()))?.shownFrames ?? 0, { timeout: 15_000 }).toBeGreaterThan(0);
  // The boot reveal must be over: rain waits for a reveal to end.
  await expect.poll(() => page.evaluate(() => window.__journey().timers.reveal), { timeout: 10_000 }).toBe(false);
  return { errors, chunks };
}

const rainState = (page) => page.evaluate(() => {
  const t = window.__journey().transition;
  return typeof t === "object" ? { ...t.rain, memory: t.memory, shown: t.shown } : t;
});

async function startRain(page, level = "heavy") {
  await page.evaluate((rain) => window.__v3Atmo.force({ rain }), level);
  await expect.poll(async () => (await rainState(page))?.on ?? false, { timeout: 10_000 }).toBe(true);
}

/* features.v3RainDropsOnly: with a card up (depth 1) the overlay's streaks used to take
   over from the drops. ON the streaks are never built and the drops move onto the ground
   photograph behind the card; OFF is the rollback: streaks, and no drops. */
for (const dropsOnly of [true, false]) {
  test(`v3RainDropsOnly ${dropsOnly ? "ON: drops and no streaks behind a card" : "OFF: streaks and no drops behind a card"}`, async ({ page }) => {
    const { errors } = await boot(page, { on: true, dropsOnly });
    await startRain(page);
    expect((await rainState(page)).drops, "no drops on the photograph").toBeGreaterThan(0);
    await page.evaluate(() => window.__setDepth(1, "spec"));
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.depth)).toBe("1");
    const r = await page.evaluate(() => {
      const host = document.querySelector(".atmo-overlay");
      const streaks = host?.querySelector(".atmo-overlay__rain");
      return {
        raining: document.documentElement.dataset.atmoRaining ?? null,
        host: host ? getComputedStyle(host).display : null,
        children: [...(host?.children ?? [])].map((e) => e.className),
        streaks: streaks ? getComputedStyle(streaks).display : null,
        lanes: Object.keys(window.__v3Atmo().lanes)
      };
    });
    // It IS raining and the overlay IS up: the missing streaks are the flag's doing.
    expect(r.raining).toBe("1");
    expect(r.host).toBe("block");
    expect(r.children).toContain("atmo-overlay__warm");
    expect(r.children).toContain("atmo-overlay__flash");
    expect(r.streaks).toBe(dropsOnly ? null : "block");
    expect(r.lanes.includes("rain"), "the burst timer").toBe(!dropsOnly);
    await expect.poll(async () => (await rainState(page)).on, { timeout: 5_000 }).toBe(dropsOnly);
    if (dropsOnly) {
      // Drawn on the ground photograph, one texture, and the soak's leak metric still reads 1 layer.
      const g = await page.evaluate(() => {
        const c = document.querySelector(".journey__gl");
        const b = c.getBoundingClientRect();
        return { parent: c.parentElement.className, display: getComputedStyle(c).display, w: b.width, h: b.height, layers: window.__ground().layers };
      });
      expect(g).toEqual({ parent: "photo", display: "block", w: 1920, h: 1080, layers: 1 });
      expect((await rainState(page)).memory).toEqual({ geometries: 1, textures: 1 });
      expect((await rainState(page)).drops).toBeGreaterThan(0);
      // Back to the photograph: the drops go home. Dry: everything is let go.
      await page.evaluate(() => window.__setDepth(0, "spec"));
      await expect.poll(() => page.evaluate(() => Boolean(document.querySelector(".journey__frame.is-top > .journey__gl"))), { timeout: 5_000 }).toBe(true);
      await page.evaluate(() => window.__setDepth(2, "spec"));
      await expect.poll(() => page.evaluate(() => Boolean(document.querySelector(".photo > .journey__gl"))), { timeout: 5_000 }).toBe(true);
      await page.evaluate(() => window.__v3Atmo.force({ rain: null }));
      await expect.poll(() => rainState(page), { timeout: 5_000 }).toMatchObject({ on: false, drops: 0, memory: { geometries: 0, textures: 0 } });
    }
    expect(errors).toEqual([]);
  });
}

test("flag OFF: rain on the wall makes no canvas and never fetches the chunk", async ({ page }) => {
  const { errors, chunks } = await boot(page, { on: false });
  await page.evaluate(() => window.__v3Atmo.force({ rain: "heavy" }));
  expect(await page.evaluate(() => document.documentElement.dataset.atmoRaining)).toBe("1");
  await page.waitForTimeout(1000);
  const p = await page.evaluate(() => ({ canvases: document.querySelectorAll(".journey__gl").length, t: window.__journey().transition }));
  expect(p).toEqual({ canvases: 0, t: "idle" });
  expect(chunks).toEqual([]);
  expect(errors).toEqual([]);
});

test("flag ON, dry: the chunk loads but nothing is on the glass", async ({ page }) => {
  const { errors } = await boot(page, { on: true });
  await expect.poll(() => page.evaluate(() => typeof window.__journey().transition), { timeout: 10_000 }).toBe("object");
  expect(await page.evaluate(() => document.documentElement.dataset.atmoRaining ?? null)).toBe(null);
  const s = await rainState(page);
  expect(s).toMatchObject({ on: false, drops: 0, shown: false });
  expect(errors).toEqual([]);
});

test("flag ON, raining: drops on the glass in the top frame on ONE texture; dry lets go of everything", async ({ page }) => {
  const { errors } = await boot(page, { on: true });
  await startRain(page);
  const mid = await page.evaluate(() => {
    const c = document.querySelector(".journey__gl");
    return {
      node: Boolean(c),
      inTop: Boolean(c?.closest(".journey__frame.is-top")),
      display: c ? getComputedStyle(c).display : null,
      w: c ? Math.round(c.getBoundingClientRect().width) : 0,
      h: c ? Math.round(c.getBoundingClientRect().height) : 0
    };
  });
  expect(mid.node, "the canvas must exist before where it is is judged").toBe(true);
  expect(mid).toEqual({ node: true, inTop: true, display: "block", w: 1920, h: 1080 });
  const s = await rainState(page);
  expect(s.drops).toBeGreaterThan(0);
  expect(s.frames).toBeGreaterThan(0);
  expect(s.memory).toEqual({ geometries: 1, textures: 1 });

  await page.evaluate(() => window.__v3Atmo.force(null));
  await expect.poll(() => rainState(page), { timeout: 5_000 })
    .toMatchObject({ on: false, drops: 0, running: false, shown: false, memory: { geometries: 0, textures: 0 } });
  expect(errors).toEqual([]);
});

test("between bursts nothing renders: the loop goes idle while it rains", async ({ page }) => {
  await boot(page, { on: true });
  // Every draw of the dice says "yes": big drops, and the first burst (heavy: 3 s) slides one,
  // so the loop has RUN before idle is judged. Without this the test passes on a loop that
  // never started, which is how it first shipped (inject-defect, 11-14).
  await page.evaluate(() => { Math.random = () => 0.01; });
  await startRain(page, "heavy");
  await expect.poll(async () => { const s = await rainState(page); return s.sliding > 0 && s.running; }, { timeout: 10_000 }).toBe(true);
  // From here every draw says "no": no new slides, so idle must come.
  await page.evaluate(() => { Math.random = () => 0.99; });
  await expect.poll(async () => { const s = await rainState(page); return s.on && !s.running && s.sliding === 0; }, { timeout: 20_000 }).toBe(true);
  const f0 = (await rainState(page)).frames;
  await page.waitForTimeout(1500);
  const s = await rainState(page);
  // A 15 fps loop left running is ~22 frames here; one burst (heavy: every 3 s) is 1.
  expect(s.on).toBe(true);
  expect(s.frames - f0).toBeLessThanOrEqual(1);
});

test("a drop never lightens the wall: the words keep the contrast their shades were solved for", async ({ page }) => {
  await boot(page, { on: true, photos: { "s-1": STRIPES, "s-2": STRIPES } });
  await expect.poll(() => page.evaluate(() => typeof window.__journey().transition), { timeout: 10_000 }).toBe("object");
  // The rest ease finished, so the photograph holds still between the two shots.
  await page.evaluate(() => document.getAnimations().forEach((a) => a.finish()));
  const dry = await page.screenshot();
  // Drops spread over the wall by a fixed sequence, so the run is the same every time.
  await page.evaluate(() => { let i = 0; Math.random = () => ((i++ * 0.6180339887) % 1); });
  await startRain(page);
  expect((await rainState(page)).drops).toBeGreaterThan(10);
  const wet = await page.screenshot();
  const d = await page.evaluate(async ([a, b]) => {
    const px = async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const ctx = c.getContext("2d");
      ctx.drawImage(bmp, 0, 0);
      return ctx.getImageData(0, 0, bmp.width, bmp.height).data;
    };
    const [x, y] = [await px(a), await px(b)];
    let lighter = 0, darker = 0, at = null, n = 0;
    for (let i = 0; i < x.length; i += 4) {
      for (let k = 0; k < 3; k++) {
        const v = y[i + k] - x[i + k];
        if (v > 12) n++;
        if (v > lighter) { lighter = v; at = [(i / 4) % 1920, Math.floor(i / 4 / 1920)]; }
        darker = Math.max(darker, -v);
      }
    }
    return { lighter, darker, at, n };
  }, [dry.toString("base64"), wet.toString("base64")]);
  // The drops are THERE (something darkened) before "nothing lightened" means anything.
  expect(d.darker, JSON.stringify(d)).toBeGreaterThan(30);
  // A glint or a lens over a brighter patch is >80; resampling noise is a few units.
  expect(d.lighter, JSON.stringify(d)).toBeLessThan(12);
});

/* The words behind which the drops now sit were solved against the photograph: a drop may
   darken it, never lighten it. Everything but the photograph and its drops is hidden. */
test("behind a card a drop darkens the ground photograph and never lightens it", async ({ page }) => {
  await boot(page, { on: true, dropsOnly: true, photos: { "p-1": STRIPES } });
  await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important; } body > :not(.photo) { visibility: hidden !important; } .photo, .photo * { visibility: visible !important; }" });
  await page.evaluate(() => window.__setDepth(1, "spec"));
  await startRain(page);
  await expect.poll(() => page.evaluate(() => Boolean(document.querySelector(".photo > .journey__gl")))).toBe(true);
  const wet = await page.screenshot();
  await page.evaluate(() => window.__v3Atmo.force({ rain: null }));
  await expect.poll(async () => (await rainState(page)).on).toBe(false);
  const dry = await page.screenshot();
  const d = await page.evaluate(async ([a, b]) => {
    const px = async (s) => {
      const i = await createImageBitmap(await (await fetch("data:image/png;base64," + s)).blob());
      const x = new OffscreenCanvas(i.width, i.height).getContext("2d");
      x.drawImage(i, 0, 0);
      return x.getImageData(0, 0, i.width, i.height).data;
    };
    const [p, q] = [await px(a), await px(b)];
    let lighter = 0, darker = 0, bright = 0;
    for (let i = 0; i < p.length; i += 4) {
      const v = q[i + 1] - p[i + 1];
      if (v > lighter) lighter = v;
      if (-v > darker) darker = -v;
      if (p[i + 1] > 200) bright += 1;
    }
    return { lighter, darker, bright };
  }, [dry.toString("base64"), wet.toString("base64")]);
  // The striped photograph is really on screen, and the drops really are on it.
  expect(d.bright, JSON.stringify(d)).toBeGreaterThan(100_000);
  expect(d.darker, JSON.stringify(d)).toBeGreaterThan(30);
  // Resampling is a few units; a lens over the wrong stripe is ~200.
  expect(d.lighter, JSON.stringify(d)).toBeLessThan(12);
});

test("leaving depth 0 releases the texture and keeps the drops; coming back puts them back", async ({ page }) => {
  await boot(page, { on: true });
  await startRain(page);
  const drops = (await rainState(page)).drops;
  await page.evaluate(() => window.__setDepth(2, "test"));
  await expect.poll(() => rainState(page), { timeout: 5_000 })
    .toMatchObject({ on: false, shown: false, memory: { geometries: 0, textures: 0 } });
  expect((await rainState(page)).drops, "the glass is still wet").toBeGreaterThanOrEqual(Math.min(drops, 1));
  await page.evaluate(() => window.__setDepth(0, "test"));
  await expect.poll(async () => (await rainState(page)).on, { timeout: 5_000 }).toBe(true);
  expect((await rainState(page)).memory).toEqual({ geometries: 1, textures: 1 });
});

test("an exchange mid-rain carries the drops onto the new photograph", async ({ page }) => {
  const { errors } = await boot(page, { on: true });
  await startRain(page);
  const slot0 = await page.evaluate(() => document.querySelector(".journey__gl").closest(".journey__frame").dataset.slot);
  const before = await page.evaluate(() => window.__journey().seq);
  await page.evaluate(() => window.__groundDissolve(2600, 5_000));
  await expect.poll(() => page.evaluate(() => window.__journey().seq), { timeout: 10_000 }).toBeGreaterThan(before);
  // During the reveal the rain stands down...
  await expect.poll(async () => (await rainState(page)).on, { timeout: 5_000 }).toBe(false);
  // ...and comes back on the new top frame with one texture.
  await expect.poll(async () => (await rainState(page)).on, { timeout: 10_000 }).toBe(true);
  const after = await page.evaluate(() => {
    const c = document.querySelector(".journey__gl");
    return { slot: c.closest(".journey__frame").dataset.slot, inTop: Boolean(c.closest(".journey__frame.is-top")) };
  });
  expect(after.inTop).toBe(true);
  expect(after.slot).not.toBe(slot0);
  expect((await rainState(page)).memory).toEqual({ geometries: 1, textures: 1 });
  expect(errors).toEqual([]);
});

/* features.v3RainBold: bigger drops, and a glint that LIGHTENS. The shades under the words
   were solved against the dry photograph, so light is allowed only in the band no word sits
   in (y 380-700), never above or below it, and nowhere at all behind a card. */
async function wetAgainstDry(page, { bold, run = false, depth = 0 }) {
  await boot(page, { on: true, dropsOnly: true, bold, run, photos: { "s-1": STRIPES, "s-2": STRIPES } });
  await expect.poll(() => page.evaluate(() => typeof window.__journey().transition), { timeout: 10_000 }).toBe("object");
  await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important; }" +
    // Only the photograph and its drops: the words and shades come and go between the two shots.
    " body * { visibility: hidden !important; } " + (depth ? ".photo, .photo *" : ".journey__frame.is-top, .journey__frame.is-top *") + " { visibility: visible !important; }" });
  // The 30 s rest ease is WAAPI, so the style above does not stop it; the drops' copy is of its END.
  await page.evaluate(() => document.getAnimations().forEach((x) => x.finish()));
  if (depth) await page.evaluate((d) => window.__setDepth(d, "spec"), depth);
  await page.evaluate(() => { let i = 0; Math.random = () => ((i++ * 0.7548776662) % 1); });
  await startRain(page);
  if (depth) await expect.poll(() => page.evaluate(() => Boolean(document.querySelector(".photo > .journey__gl")))).toBe(true);
  // Past the bold cap's half, so drops lie in every band.
  await expect.poll(async () => (await rainState(page)).drops, { timeout: 25_000 }).toBeGreaterThan(run ? 15 : bold ? 40 : 18);
  // Several runs under way, so tails lie over the wall when it is judged.
  if (run) await expect.poll(async () => (await rainState(page)).tail, { timeout: 25_000 }).toBeGreaterThan(80);
  const wet = await page.screenshot();
  await page.evaluate(() => window.__v3Atmo.force({ rain: null }));
  await expect.poll(async () => (await rainState(page)).on).toBe(false);
  const dry = await page.screenshot();
  const d = await page.evaluate(async ([a, b]) => {
    const px = async (str) => {
      const i = await createImageBitmap(await (await fetch("data:image/png;base64," + str)).blob());
      const x = new OffscreenCanvas(i.width, i.height).getContext("2d");
      x.drawImage(i, 0, 0);
      return x.getImageData(0, 0, i.width, i.height).data;
    };
    const [p, q] = [await px(a), await px(b)];
    const out = { band: 0, words: 0, darkBand: 0, darkWords: 0, touched: 0 };
    for (let i = 0; i < p.length; i += 4) {
      const y = Math.floor(i / 4 / 1920);
      const v = q[i + 1] - p[i + 1];
      const k = y >= 380 && y <= 700 ? "band" : "words";
      const dk = k === "band" ? "darkBand" : "darkWords";
      if (v > out[k]) out[k] = v;
      if (-v > out[dk]) out[dk] = -v;
      if (Math.abs(v) > 12) out.touched += 1;
    }
    return out;
  }, [dry.toString("base64"), wet.toString("base64")]);
  return d;
}

test("v3RainBold ON: drops glint in the clear band and never lighten the ground the words sit on", async ({ page }) => {
  const d = await wetAgainstDry(page, { bold: true });
  expect(d.darkWords, JSON.stringify(d)).toBeGreaterThan(30); // drops ARE over the word bands
  expect(d.band, JSON.stringify(d)).toBeGreaterThan(80);
  expect(d.words, JSON.stringify(d)).toBeLessThan(12);
});

test("v3RainBold ON behind a card: bigger drops, and no glint anywhere", async ({ page }) => {
  const d = await wetAgainstDry(page, { bold: true, depth: 1 });
  expect(d.darkBand, JSON.stringify(d)).toBeGreaterThan(30);
  expect(d.touched, JSON.stringify(d)).toBeGreaterThan(8000);
  expect(Math.max(d.band, d.words), JSON.stringify(d)).toBeLessThan(12);
});

test("v3RainBold OFF: the small drops, no glint", async ({ page }) => {
  const d = await wetAgainstDry(page, { bold: false });
  expect(Math.max(d.darkBand, d.darkWords), JSON.stringify(d)).toBeGreaterThan(30);
  expect(d.touched, JSON.stringify(d)).toBeLessThan(8000);
  expect(Math.max(d.band, d.words), JSON.stringify(d)).toBeLessThan(12);
});

/* features.v3RainRun: a drop lands, clings, then runs down the glass with a wet tail behind it. */
test("v3RainRun ON: a drop runs DOWN the glass, leaves a tail, and is gone off the bottom", async ({ page }) => {
  const { errors } = await boot(page, { on: true, dropsOnly: true, bold: true, run: true });
  await startRain(page);
  await expect.poll(async () => (await rainState(page)).runners.length, { timeout: 15_000 }).toBeGreaterThan(0);
  const first = (await rainState(page)).runners[0];
  const ys = [first.y];
  let tail = 0;
  await expect.poll(async () => {
    const s = await rainState(page);
    const me = s.runners.find((r) => r.id === first.id);
    if (me) { ys.push(me.y); tail = Math.max(tail, s.tail); }
    return Boolean(me);
  }, { timeout: 25_000, intervals: [100] }).toBe(false);
  expect(ys.length, "seen on its way").toBeGreaterThan(2);
  expect(ys.every((y, i) => i === 0 || y >= ys[i - 1]), ys.join()).toBe(true);
  expect(ys.at(-1), ys.join()).toBeGreaterThan(900);
  expect(tail).toBeGreaterThan(10);
  await page.evaluate(() => window.__v3Atmo.force({ rain: null }));
  await expect.poll(() => rainState(page), { timeout: 5_000 })
    .toMatchObject({ on: false, drops: 0, tail: 0, running: false, memory: { geometries: 0, textures: 0 } });
  expect(errors).toEqual([]);
});

test("v3RainRun ON: with every drop clinging the loop sleeps, and wakes itself for the run", async ({ page }) => {
  await boot(page, { on: true, dropsOnly: true, bold: true, run: true });
  // Small drops landing at once and clinging 3 s; bursts are 6.9 s apart in light rain.
  // Only for the stage: anything else on the page drawing one number shifted the sequence, and
  // the drops then clung for 8 s (seen in a full run, 2026-12-25). The CALLER must be the
  // stage: three.js draws its uuids under it, which put the first run at 4.06 s, and a quick
  // machine stopped looking just before that (2026-12-29).
  await page.evaluate(() => {
    const real = Math.random;
    let i = 0;
    Math.random = () => (new Error().stack.split("\n")[2].includes("journey-stage") ? [0.5, 0.5, 0.3, 0.5, 0, 0][i++ % 6] : real());
  });
  await startRain(page, "light");
  await expect.poll(async () => { const s = await rainState(page); return s.drops > 0 && !s.running; }, { timeout: 5_000, intervals: [50] }).toBe(true);
  const f0 = (await rainState(page)).frames;
  await page.waitForTimeout(1000);
  expect((await rainState(page)).frames - f0, "a loop left running is ~30").toBeLessThanOrEqual(1);
  // Before the next burst (6.9 s after the start), which would wake the loop for it.
  await expect.poll(async () => (await rainState(page)).runners.length, { timeout: 3_000, intervals: [50] }).toBeGreaterThan(0);
});

test("v3RainRun OFF: the drops do as they did, no tail", async ({ page }) => {
  await boot(page, { on: true, dropsOnly: true, bold: true });
  await page.evaluate(() => { Math.random = () => 0.01; });
  await startRain(page);
  await expect.poll(async () => (await rainState(page)).sliding, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(await rainState(page)).toMatchObject({ tail: 0, runners: [] });
});

for (const depth of [0, 1]) {
  test(`v3RainRun ON: runs and tails never lighten the ground under the words (depth ${depth})`, async ({ page }) => {
    const d = await wetAgainstDry(page, { bold: true, run: true, depth });
    expect(d.darkWords, JSON.stringify(d)).toBeGreaterThan(30);
    expect(d.words, JSON.stringify(d)).toBeLessThan(12);
    if (depth) expect(d.band, JSON.stringify(d)).toBeLessThan(12);
  });
}

/* features.v3Hail: stones strike, bounce, settle along the bottom edge and melt, off every word. */
const hailState = async (page) => (await rainState(page)).hail;

test("v3Hail OFF: a warned storm is rain, no ice", async ({ page }) => {
  await boot(page, { on: true, dropsOnly: true, bold: true, run: true });
  await page.evaluate(() => { document.documentElement.dataset.hail = "1"; window.__journeyHail(true); });
  await startRain(page);
  await page.waitForTimeout(1500);
  expect(await hailState(page)).toEqual({ on: false, stones: 0, chips: 0, pile: [] });
});

test("v3Hail ON: rain without a hail warning is rain, no ice", async ({ page }) => {
  await boot(page, { on: true, dropsOnly: true, bold: true, run: true, hail: true });
  await startRain(page);
  await page.waitForTimeout(1500);
  expect(await hailState(page)).toEqual({ on: false, stones: 0, chips: 0, pile: [] });
});

test("v3Hail ON, warned: stones settle on the bottom edge and melt; dry lets go of everything", async ({ page }) => {
  test.setTimeout(90_000); // a stone lies 9 s and melts for 16
  const { errors } = await boot(page, { on: true, dropsOnly: true, bold: true, run: true, hail: true });
  await startRain(page);
  await page.evaluate(() => { document.documentElement.dataset.hail = "1"; });
  await expect.poll(async () => (await hailState(page)).pile.length, { timeout: 15_000 }).toBeGreaterThan(5);
  const { pile } = await hailState(page);
  expect(pile.every((p) => p.y > 1080 - 70 && p.y <= 1080 && p.x > 0 && p.x < 1920), JSON.stringify(pile)).toBe(true);
  expect((await rainState(page)).memory).toEqual({ geometries: 1, textures: 1 });

  // The storm passes: nothing more falls, and what lies there melts away with the rain still on.
  await page.evaluate(() => { delete document.documentElement.dataset.hail; });
  await expect.poll(async () => (await hailState(page)).on).toBe(false);
  await expect.poll(async () => (await hailState(page)).pile.length, { timeout: 35_000 }).toBe(0);
  expect((await rainState(page)).on).toBe(true);

  await page.evaluate(() => window.__journeyHail(true));
  await expect.poll(async () => (await hailState(page)).pile.length, { timeout: 15_000 }).toBeGreaterThan(0);
  await page.evaluate(() => window.__v3Atmo.force({ rain: null }));
  await expect.poll(() => rainState(page), { timeout: 5_000 })
    .toMatchObject({ on: false, running: false, hail: { on: false, stones: 0, chips: 0, pile: [] }, memory: { geometries: 0, textures: 0 } });
  expect(errors).toEqual([]);
});

for (const depth of [0, 1]) {
  test(`v3Hail ON: ice shows, and never lightens the ground around a word (depth ${depth})`, async ({ page }) => {
    // A dark photograph and no glint, so whatever is pale on the canvas is ice.
    const DARK = svg(`<rect width="900" height="900" fill="#203040"/>`);
    await boot(page, { on: true, dropsOnly: true, run: true, hail: true, photos: { "d-1": DARK, "d-2": DARK } });
    if (depth) await page.evaluate((d) => window.__setDepth(d, "spec"), depth);
    // A word where stones would otherwise fall and lie: mid-wall, and right down on the sill.
    await page.evaluate(() => {
      for (const [x, y] of [[600, 420], [900, 1000]]) {
        const w = document.createElement("div");
        w.textContent = "Christmas Eve";
        w.className = "spec-word";
        w.style.cssText = `position:fixed;left:${x}px;top:${y}px;font-size:70px;line-height:80px;z-index:99;color:transparent`;
        document.body.append(w);
      }
    });
    await startRain(page);
    // Glints lighten too, and the drops are not what is judged here: read the ice off the canvas itself.
    await page.evaluate(() => {
      const gl = document.querySelector(".journey__gl");
      const boxes = [...document.querySelectorAll(".spec-word")].map((w) => w.getBoundingClientRect());
      const c = new OffscreenCanvas(1920, 1080).getContext("2d", { willReadFrequently: true });
      window.__ice = { word: 0, elsewhere: 0, looks: 0 };
      window.__journeyHail(true);
      const look = () => {
        c.clearRect(0, 0, 1920, 1080);
        c.drawImage(gl, 0, 0, 1920, 1080);
        const d = c.getImageData(0, 0, 1920, 1080).data;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] < 25 || d[i + 1] < 90) continue;
          const x = (i / 4) % 1920;
          const y = Math.floor(i / 4 / 1920);
          const near = boxes.some((b) => x > b.left - 12 && x < b.right + 12 && y > b.top - 12 && y < b.bottom + 12);
          window.__ice[near ? "word" : "elsewhere"] += 1;
        }
        window.__ice.looks += 1;
      };
      const raf = () => { look(); if (window.__ice.looks < 60) setTimeout(() => requestAnimationFrame(raf), 120); };
      requestAnimationFrame(raf);
    });
    await expect.poll(() => page.evaluate(() => window.__ice.looks), { timeout: 40_000 }).toBeGreaterThanOrEqual(60);
    const seen = await page.evaluate(() => window.__ice);
    expect(seen.elsewhere, JSON.stringify(seen)).toBeGreaterThan(5000);
    expect(seen.word, JSON.stringify(seen)).toBe(0);
  });
}

for (const [sky, code, falls] of [["rain", 61, false], ["a storm", 95, true]]) {
  test(`v3Hail ON: hail warned under ${sky}: ${falls ? "ice until the warning goes" : "no ice"}`, async ({ page }) => {
    await page.route("**/api/weather/now", (r) => r.fulfill({ contentType: "application/json", body: JSON.stringify({ now: { temp_c: 24, wind_kph: 10, condition: { code, label: "x", icon: "rain", intensity: "heavy", thunder: falls } } }) }));
    await boot(page, { on: true, dropsOnly: true, bold: true, run: true, hail: true });
    await expect.poll(() => page.evaluate(() => window.__v3Context().conditionCode)).toBe(code);
    await expect.poll(async () => (await rainState(page))?.on ?? false, { timeout: 10_000 }).toBe(true);
    const warn = (warnings) => page.evaluate((w) => {
      window.__emitHaState({ entity_id: "sensor.nudgee_warnings", state: String(w.length), last_changed: new Date().toISOString(), attributes: { warnings: w } });
      window.__v3Tick();
      return document.documentElement.dataset.hail ?? null;
    }, warnings);
    expect(await warn([])).toBeNull();
    expect(await warn([{ title: "Severe Thunderstorm Warning", type: "severe_thunderstorm_warning", phenomena_summary: ["Large hailstones"] }])).toBe(falls ? "1" : null);
    if (!falls) return;
    // The warning card may take the wall; the ice is on whichever photograph shows.
    await expect.poll(async () => (await hailState(page)).on, { timeout: 10_000 }).toBe(true);
    expect(await warn([])).toBeNull();
    await expect.poll(async () => (await hailState(page)).on, { timeout: 10_000 }).toBe(false);
  });
}
