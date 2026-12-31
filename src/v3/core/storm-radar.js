/* ═══════════════════════════════════════════════════════════════════════════
   STORM RADAR — where the storm is (features.v3StormRadar).

   While a storm, rain, flood or cyclone warning is on the glass, the last two
   hours of rain radar loop on a map beside it. "Show me the radar" plays the
   same loop across the whole wall (subjects/index.js).

   Measured rain only: every frame is a past reading, and its own time is
   written under it. Radar that cannot be read, or has gone old, shows nothing,
   and the warning stands alone as it always did.
   ═══════════════════════════════════════════════════════════════════════════ */

import { DEPTH, getDepth } from "./depth.js";

const STEP_MS = 400;
const REST_MS = 2500;              // on the newest frame, which is the one that matters
const REFRESH_MS = 5 * 60_000;     // a new frame lands every 10
const STALE_S = 40 * 60;           // older than this is not where the storm is

export const stormRadarOn = () => Boolean(globalThis.window?.CONFIG?.features?.v3StormRadar);

/** Does this candidate warn of something a rain radar can show? Only an interrupt:
 *  BOM's minor, marine and heat bulletins never take the wall. Pure. */
export function wantsRadar(candidate) {
  return candidate?.source === "bom" && candidate.interrupt === true &&
    /storm|rain|flood|cyclone|severe weather/i.test(candidate.id);
}

/** The tiles that touch a width × height view centred on `home`, and where each goes. Pure. */
export function tilesInView(tiles, home, { width, height, tile }) {
  return tiles
    .map(({ x, y }) => ({
      x, y,
      // Whole pixels, or neighbouring tiles leave a seam.
      left: Math.round((x - home.x) * tile + width / 2),
      top: Math.round((y - home.y) * tile + height / 2)
    }))
    .filter(({ left, top }) => left < width && top < height && left + tile > 0 && top + tile > 0);
}

async function picture(src) {
  const image = new Image();
  image.src = src;
  await image.decode();
  return image;
}

/** One canvas holding every tile of one layer. Throws if any tile is missing: half a
 *  map would read as clear sky. */
async function paint(view, spots, srcOf, filter = null) {
  const canvas = document.createElement("canvas");
  canvas.width = view.width;
  canvas.height = view.height;
  const ctx = canvas.getContext("2d");
  const images = await Promise.all(spots.map((spot) => picture(srcOf(spot))));
  images.forEach((image, i) => ctx.drawImage(image, spots[i].left, spots[i].top, view.tile, view.tile));
  if (filter) {
    // The whole map at once: filtering each tile fades its edges and draws the grid.
    ctx.filter = filter;
    ctx.globalCompositeOperation = "copy";
    ctx.drawImage(canvas, 0, 0);
  }
  return canvas;
}

/**
 * Build the loop. `tile` is the size one z7 tile (about 280 km here) is drawn at.
 * @returns {Promise<{node: HTMLElement, teardown: () => void, isStale: () => boolean}|null>}
 */
export async function radarLoop(view) {
  const frames = new Map();        // unix seconds → canvas, oldest first
  let base = null;

  const load = async () => {
    const res = await fetch("/api/weather/radar/meta");
    if (!res.ok) return;
    const meta = await res.json();
    if (!meta.frames?.length || !meta.home) return;
    const spots = tilesInView(meta.tiles, meta.home, view);
    base ??= await paint(view, spots, ({ x, y }) => `/api/weather/radar/basemap/${meta.z}/${x}/${y}`,
      "grayscale(1) invert(1) brightness(0.75)");
    const hold = async (times) => {
      const painted = await Promise.all(times.filter((time) => !frames.has(time)).map(async (time) => [
        time,
        await paint(view, spots, ({ x, y }) => `/api/weather/radar/frame/${time}/${x}/${y}`).catch(() => null)
      ]));
      const all = new Map([...frames, ...painted]);
      const next = meta.frames.filter((time) => all.get(time)).map((time) => [time, all.get(time)]);
      if (!next.length) return;    // keep the frames there are; isStale() ends them
      frames.clear();
      for (const [time, canvas] of next) frames.set(time, canvas);
    };
    // The newest first, on its own: where the storm is now should not wait for two hours of tiles.
    await hold(meta.frames.slice(-1));
    const rest = hold(meta.frames);
    if (!frames.size) await rest;
  };
  const isStale = () => !((Date.now() / 1000 - Math.max(...frames.keys())) < STALE_S);

  try { await load(); } catch { /* no map: the caller is told below */ }
  if (!base || !frames.size || isStale()) return null;

  const node = document.createElement("figure");
  node.className = "radar-loop";
  const map = document.createElement("div");
  map.className = "radar-loop__map";
  const canvas = document.createElement("canvas");
  canvas.width = view.width;
  canvas.height = view.height;
  map.append(canvas);
  const caption = document.createElement("figcaption");
  const clock = document.createElement("span");
  clock.className = "radar-loop__time";
  const credit = document.createElement("span");
  credit.className = "radar-loop__credit";
  credit.textContent = "RainViewer · © OpenStreetMap";
  caption.append(clock, credit);
  node.append(map, caption);

  const ctx = canvas.getContext("2d");
  const still = Boolean(globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  let at = still ? Infinity : 0;
  let timer = null;
  const step = () => {
    const times = [...frames.keys()];
    at = Math.min(at, times.length - 1);
    const newest = at === times.length - 1;
    ctx.drawImage(base, 0, 0);
    ctx.drawImage(frames.get(times[at]), 0, 0);
    clock.textContent = new Date(times[at] * 1000)
      .toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" });
    node.dataset.frame = String(times[at]);
    if (!still) at = newest ? 0 : at + 1;
    else at = Infinity;
    timer = setTimeout(step, newest && times.length > 1 ? REST_MS : STEP_MS);
  };
  step();

  // A failed refresh keeps the frames it has; isStale() is what ends them.
  const refresh = setInterval(() => { load().catch(() => {}); }, REFRESH_MS);

  return {
    node,
    isStale,
    teardown: () => {
      clearTimeout(timer);
      clearInterval(refresh);
      node.remove();
    }
  };
}

/* ── The card beside the warning ──────────────────────────────────────────── */

const CARD = { width: 704, height: 510, tile: 640 };

let card = null;                   // the loop on the glass
let building = false;
let wanted = false;

/** The card holds the tall rectangle, so the spread must not (composer.js). */
export const stormRadarUp = () => Boolean(card);

/** Called by the attention tick with the candidates on the glass. */
export async function stormRadarSee(candidates) {
  // At depth 3 the tick draws nothing, so an empty list there does not mean the warning ended.
  if (getDepth() === DEPTH.SUBJECT) return;
  wanted = stormRadarOn() && candidates.some(wantsRadar);
  if (card && (!wanted || card.isStale())) {
    card.teardown();
    card = null;
  }
  if (!wanted || card || building) return;

  building = true;
  const loop = await radarLoop(CARD);
  building = false;
  if (!loop) return;               // the next tick tries again
  const stage = document.querySelector(".stage");
  if (!wanted || !stage) { loop.teardown(); return; }
  loop.node.classList.add("storm-radar");
  stage.append(loop.node);
  card = loop;
}
