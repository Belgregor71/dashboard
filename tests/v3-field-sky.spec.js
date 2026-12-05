import { test, expect } from "@playwright/test";

/* features.v3FieldSky — depth 0 with NO photograph yet (Immich unreachable at
   boot). Before: the Memory Journey's opaque --surface over a PAUSED field, a
   flat near-black wall that read as "off" (critique 2026-11-24). With the flag
   the journey goes transparent, the field is uncovered and drawn at the
   spread's exposure. Measured on the SCREENSHOT, because the failure was a
   field drawing correctly behind something opaque: the GL buffer alone would
   have passed. */

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);
const POOL = [{ id: "a", aspect: 1, localDateTime: "2011-12-06T09:00:00Z", city: "Nudgee", people: [] }];

async function boot(page, { on, photo }) {
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await page.route("**/js/config.js", async (route) => {
    const res = await route.fetch({ maxRetries: 3 });
    await route.fulfill({ response: res, body: `${await res.text()}\nwindow.CONFIG.features.v3FieldSky = ${on};\n` });
  });
  await page.route("**/api/**", (route) => {
    const p = new URL(route.request().url()).pathname;
    if (photo && (p === "/api/immich/on-this-day" || p === "/api/immich/random")) {
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ assets: POOL }) });
    }
    if (photo && /^\/api\/immich\/asset\/[^/]+\/thumb$/.test(p)) return route.fulfill({ contentType: "image/png", body: PNG });
    return route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
  });
  // Midday in Brisbane: a lit sky, so "brighter" has room to show.
  await page.clock.install({ time: new Date("2026-12-06T02:00:00Z") });
  await page.clock.resume();
  await page.goto("/v3/");
  await page.waitForFunction(() => typeof window.__ground === "function" && typeof window.__setDepth === "function");
  expect(await page.evaluate(() => window.CONFIG.features.v3FieldSky)).toBe(on);
  return pageErrors;
}

/* Mean luminance (0-255) of a mid-panel block of what the room sees. */
async function midLum(page) {
  const buf = await page.screenshot({ clip: { x: 760, y: 340, width: 400, height: 400 } });
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width; c.height = img.height;
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let s = 0;
    for (let i = 0; i < d.length; i += 4) s += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    return s / (d.length / 4);
  }, buf.toString("base64"));
}

const state = (page) => page.evaluate(() => ({
  depth: window.__depth().depth,
  marker: document.documentElement.dataset.fieldSky ?? null,
  journey: document.documentElement.dataset.journey ?? null,
  journeyBg: getComputedStyle(document.querySelector(".journey")).backgroundColor,
  paused: window.__substrate().paused,
  exposure: window.__substrate().exposure,
  shown: window.__ground().shown
}));

for (const on of [true, false]) {
  test(`v3FieldSky ${on ? "ON" : "OFF"}: depth 0 with no photograph ${on ? "is the lit field" : "is the flat surface, as before"}`, async ({ page }) => {
    const pageErrors = await boot(page, { on, photo: false });
    await page.evaluate(() => window.__setDepth(0, "spec"));
    await page.waitForTimeout(1500);

    const s = await state(page);
    expect(s.depth).toBe(0);
    expect(s.shown).toBe(false);
    // The journey is what covered the field; without it this test measures nothing.
    expect(s.journey).toBe("1");
    expect(s.marker).toBe(on ? "1" : null);
    expect(s.paused).toBe(!on);
    expect(s.exposure).toBe(on ? 2.2 : 1);
    expect(s.journeyBg === "rgba(0, 0, 0, 0)").toBe(on);

    // Local midday measured 89 on, 13 off (2026-12-06, software GL).
    const lum = await midLum(page);
    if (on) expect(lum, "mid-panel luminance").toBeGreaterThan(40);
    else expect(lum, "mid-panel luminance").toBeLessThan(25);

    // Only depth 0 is lifted: a glance has its own ground.
    if (on) {
      await page.evaluate(() => window.__setDepth(1, "spec"));
      await expect.poll(() => state(page).then((x) => x.exposure)).toBe(1);
    }
    expect(pageErrors).toEqual([]);
  });
}

test("v3FieldSky ON: a photograph landing ends it — the journey is opaque again and the field is back at 1", async ({ page }) => {
  const pageErrors = await boot(page, { on: true, photo: true });
  await page.evaluate(() => window.__setDepth(0, "spec"));
  await expect.poll(() => state(page).then((x) => x.shown), { timeout: 15000 }).toBe(true);

  const s = await state(page);
  expect(s.marker).toBe(null);
  expect(s.exposure).toBe(1);
  expect(s.journeyBg).not.toBe("rgba(0, 0, 0, 0)");
  expect(pageErrors).toEqual([]);
});
