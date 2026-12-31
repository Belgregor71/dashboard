import { test, expect } from "./fixtures/coverage.js";
import { tilesInView, wantsRadar } from "../src/v3/core/storm-radar.js";

/* The storm on a map (features.v3StormRadar). Tiles are fixtures and the date is
   pinned; timers are real, so the loop really runs. */

const NOW = new Date("2026-06-16T12:00:00+10:00");
const NEWEST = NOW.getTime() / 1000 - 300;
const FRAMES = [NEWEST - 1200, NEWEST - 600, NEWEST];
const TILES = [73, 74, 75].flatMap((y) => [117, 118, 119].map((x) => ({ x, y })));
const HOME = { x: 118.43, y: 74.12 };
const meta = (frames = FRAMES) => ({ z: 7, tiles: TILES, frameTime: frames.at(-1), frames, home: HOME });
// Tile-sized: a 3px fixture scaled to 640 fades for a hundred pixels at its edges.
const TILE = '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#aad3df"/></svg>';

const STORM = {
  id: "bom:Severe Thunderstorm Warning - Southeast Queensland for DAMAGING WINDS and HEAVY RAINFALL",
  source: "bom", score: 95, interrupt: true, cooldownMs: 0,
  text: "Severe Thunderstorm Warning - Southeast Queensland for DAMAGING WINDS and HEAVY RAINFALL"
};
const PEER = { id: "spec:peer", source: "weather", text: "Thunderstorm · 27°", score: 91, interrupt: true, cooldownMs: 0 };

async function boot(page, { on = true, frames = FRAMES, broken = () => false, stuck = () => false } = {}) {
  const asked = [];
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  await page.route("**/api/**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (!pathname.startsWith("/api/weather/radar/")) {
      return route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    }
    asked.push(pathname);
    if (stuck(pathname)) return undefined;   // never answered
    if (broken(pathname)) return route.fulfill({ status: 502, contentType: "application/json", body: "{}" });
    if (pathname.endsWith("/meta")) return route.fulfill({ json: meta(frames) });
    return route.fulfill({ status: 200, contentType: "image/svg+xml", body: TILE });
  });
  await page.route("**/js/config.js", async (route) => {
    const res = await route.fetch({ maxRetries: 3 });
    await route.fulfill({
      response: res,
      body: `${await res.text()}\nObject.assign(window.CONFIG.features, { v3StormRadar: ${on}, voiceSession: true });\n`
    });
  });
  await page.clock.setFixedTime(NOW);
  await page.goto("/v3/");
  await page.waitForFunction(() => typeof window.__v3 === "function");
  return { asked, pageErrors };
}

const warn = (page, candidates, presence = "present") => page.evaluate(([list, who]) => {
  window.__forceCandidate(list);
  window.__v3Presence(who);
  window.__v3Tick();
}, [candidates, presence]);

const card = (page) => page.locator(".storm-radar");

test("only an interrupting storm, rain, flood or cyclone warning asks for the radar", () => {
  expect(wantsRadar(STORM)).toBe(true);
  expect(wantsRadar({ ...STORM, id: "bom:Flood Warning for the Bremer River" })).toBe(true);
  expect(wantsRadar({ ...STORM, id: "bom:Fire Weather Warning for Southeast Coast" })).toBe(false);
  expect(wantsRadar({ ...STORM, interrupt: false })).toBe(false);
  expect(wantsRadar({ ...STORM, source: "outlook" })).toBe(false);
  expect(wantsRadar(null)).toBe(false);
});

test("the map is centred on the house, and only tiles in view are fetched", () => {
  const view = { width: 704, height: 510, tile: 640 };
  const spots = tilesInView(TILES, HOME, view);
  const house = spots.find((s) => s.x === 118 && s.y === 74);
  expect(Math.abs(house.left + 0.43 * 640 - 352)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(house.top + 0.12 * 640 - 255)).toBeLessThanOrEqual(0.5);
  // The view reaches 0.55 of a tile east and west, 0.4 north and south.
  expect(spots.map(({ x, y }) => `${x}/${y}`)).toEqual(["117/73", "118/73", "117/74", "118/74"]);
});

test("a storm warning brings the moving radar up beside it, clear of its words", async ({ page }) => {
  const { pageErrors } = await boot(page);
  await warn(page, [STORM]);
  await expect(card(page)).toBeVisible();

  const seen = await page.evaluate(async () => {
    const node = document.querySelector(".storm-radar");
    const frames = new Set();
    for (let i = 0; i < 100 && frames.size < 3; i += 1) {
      frames.add(Number(node.dataset.frame));
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return [...frames].sort();
  });
  expect(seen).toEqual(FRAMES);

  const at = await page.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.getElementById("glance-said"));
    const words = range.getBoundingClientRect();
    const map = document.querySelector(".storm-radar").getBoundingClientRect();
    return { wordsWide: words.width, wordsRight: words.right, left: map.left, right: map.right, bottom: map.bottom };
  });
  expect(at.wordsWide).toBeGreaterThan(400);
  expect(at.left).toBeGreaterThan(at.wordsRight);
  expect(at.right).toBe(1824);
  expect(at.bottom).toBeLessThanOrEqual(750);   // row 6, where the footer cells start
  await expect(page.locator(".radar-loop__time")).toHaveText(/^1\d:\d\d\s?[ap]m$/i);
  expect(pageErrors).toEqual([]);
});

test("the map is painted with the tiles, not blank", async ({ page }) => {
  await boot(page);
  await warn(page, [STORM]);
  await expect(card(page)).toBeVisible();
  const corners = await page.evaluate(() => {
    const canvas = document.querySelector(".storm-radar canvas");
    const ctx = canvas.getContext("2d");
    return [[1, 1], [702, 1], [1, 508], [702, 508], [352, 255]].map(([x, y]) => ctx.getImageData(x, y, 1, 1).data[3]);
  });
  expect(corners).toEqual([255, 255, 255, 255, 255]);
});

test("someone dwelling keeps the map, and the other news moves under the warning", async ({ page }) => {
  await boot(page);
  await warn(page, [STORM]);
  await expect(card(page)).toBeVisible();
  await warn(page, [STORM, PEER], "dwell");
  await expect(page.locator("#spread-lattice")).toHaveAttribute("data-template", "pair-note");
  await expect(page.locator("#spread-lattice")).toContainText("Thunderstorm · 27°");
  await expect(card(page)).toBeVisible();
});

test("the warning ending takes the map with it", async ({ page }) => {
  await boot(page);
  await warn(page, [STORM]);
  await expect(card(page)).toBeVisible();
  await warn(page, []);
  await expect(card(page)).toHaveCount(0);
});

for (const [why, opts] of [
  ["radar that is down", { broken: (path) => path.endsWith("/meta") }],
  ["a base map with a tile missing", { broken: (path) => path.includes("/basemap/7/118/74") }],
  ["radar an hour old", { frames: FRAMES.map((t) => t - 3600) }]
]) {
  test(`${why} leaves the warning alone on the wall`, async ({ page }) => {
    const { asked, pageErrors } = await boot(page, opts);
    await warn(page, [STORM]);
    await expect.poll(() => asked.length).toBeGreaterThan(0);
    await page.waitForLoadState("networkidle").catch(() => {});
    await page.waitForTimeout(500);
    await expect(page.locator("#glance-said")).toContainText("Severe Thunderstorm");
    await expect(card(page)).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });
}

test("a frame with a tile missing is left out, never shown as clear sky", async ({ page }) => {
  await boot(page, { broken: (path) => path.includes(`/frame/${FRAMES[1]}/118/74`) });
  await warn(page, [STORM]);
  await expect(card(page)).toBeVisible();
  const seen = await page.evaluate(async () => {
    const frames = new Set();
    for (let i = 0; i < 80; i += 1) {
      frames.add(Number(document.querySelector(".storm-radar").dataset.frame));
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return [...frames].sort();
  });
  expect(seen).toEqual([FRAMES[0], FRAMES[2]]);
});

test("where the storm is now shows before the earlier frames have loaded", async ({ page }) => {
  await boot(page, { stuck: (path) => path.includes(`/frame/${FRAMES[0]}/`) });
  await warn(page, [STORM]);
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toHaveAttribute("data-frame", String(NEWEST));
});

test("'show me the radar' plays the loop across the wall, and leaves nothing behind", async ({ page }) => {
  const { pageErrors } = await boot(page);
  await page.evaluate(() => window.__v3Transcript("show me the radar"));
  const map = page.locator(".subject--sky .radar-loop__map");
  await expect(map).toBeVisible();
  expect(await map.boundingBox()).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
  await page.evaluate(() => window.__setDepth(0));
  await expect(page.locator(".radar-loop")).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test("flag off: no map, nothing fetched, and a peer keeps its column", async ({ page }) => {
  const { asked } = await boot(page, { on: false });
  await warn(page, [STORM, PEER], "dwell");
  await expect(page.locator("#spread-lattice")).toHaveAttribute("data-template", "pair");
  await page.waitForTimeout(500);
  await expect(card(page)).toHaveCount(0);
  expect(asked).toEqual([]);
});
