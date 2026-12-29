import http from "node:http";
import express from "express";
import { test, expect } from "@playwright/test";

/* The live camera route against a fake house that behaves as the real one was measured
   to on 2026-12-30: video flows at once but the start call is answered 9 s later, a second
   start is a 500, and a stream begun within 15 s of a stop is cut when those 15 s are up. */

test.describe.configure({ mode: "parallel" });   // each waits out real seconds

const ANSWER_MS = 9000;
const OLD_FEED_MS = 15_000;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const listen = (handler) => new Promise((resolve) => {
  const server = http.createServer(handler).listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
});

async function withHouse(run) {
  const seen = { on: false, starts: [], stops: [], refused: 0, cuts: 0, warnings: [] };
  const upstream = await listen(async (req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname.endsWith("/start_p2p_livestream")) {
      if (seen.on) { seen.refused += 1; res.statusCode = 500; return res.end("500 Internal Server Error"); }
      const now = Date.now();
      const cutIn = (seen.stops.at(-1) ?? 0) + OLD_FEED_MS - now;
      seen.on = true;
      seen.starts.push(now);
      if (cutIn > 0) setTimeout(() => { if (seen.on) { seen.on = false; seen.cuts += 1; } }, cutIn);
      await wait(ANSWER_MS);
      return res.end("[]");
    }
    if (url.pathname.endsWith("/stop_p2p_livestream")) {
      seen.on = false;
      seen.stops.push(Date.now());
      return res.end("[]");
    }
    if (url.pathname === "/api/stream.mjpeg") {
      res.setHeader("content-type", "multipart/x-mixed-replace; boundary=frame");
      return res.write("--frame\r\n");
    }
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify({
      // As read off the real go2rtc: no `receivers` until something is watching.
      producers: [{ url: "tcp://127.0.0.1:65535" }, ...(seen.on ? [{ format_name: "h264", bytes_recv: 174185 }] : [])],
      consumers: null
    }));
  });
  const set = { HA_HOST: upstream.url, HA_TOKEN: "fake", GO2RTC_HOST: upstream.url };
  const before = Object.fromEntries(Object.keys(set).map((key) => [key, process.env[key]]));
  const warn = console.warn;
  Object.assign(process.env, set);
  console.warn = (...args) => seen.warnings.push(args.join(" "));
  // A fresh copy per test: the module remembers which cameras it has on.
  const { default: router } = await import(`../server/routes/camera.js?live=${encodeURIComponent(test.info().title)}`);
  const app = await listen(express().use(router));
  const watch = () => {
    const page = new AbortController();
    const asked = Date.now();
    const frame = fetch(`${app.url}/api/camera/doorbell/live`, { signal: page.signal }).then(async (res) => {
      expect(res.status).toBe(200);
      expect(new TextDecoder().decode((await res.body.getReader().read()).value)).toContain("--frame");
      return Date.now() - asked;
    });
    frame.catch(() => {});
    return { frame, leave: () => page.abort() };
  };
  try {
    await run(seen, watch);
  } finally {
    // The route stops the camera 3 s after its last viewer: let that land on this
    // house, not on the next test's.
    app.server.closeAllConnections();
    await wait(3500);
    console.warn = warn;
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    for (const { server } of [app, upstream]) { server.closeAllConnections(); server.close(); }
  }
}

test("the picture does not wait for Home Assistant to answer, and a late answer is no fault", async () => {
  await withHouse(async (seen, watch) => {
    const visit = watch();
    expect(await visit.frame).toBeLessThan(4000);
    await wait(ANSWER_MS);
    expect(seen.starts).toHaveLength(1);
    expect(seen.warnings).toEqual([]);
  });
});

test("three asks at once, and one more later, start the camera once", async () => {
  await withHouse(async (seen, watch) => {
    await Promise.all([watch().frame, watch().frame, watch().frame]);
    await wait(ANSWER_MS + 500);   // the first start has been answered by now
    await watch().frame;
    expect(seen.starts).toHaveLength(1);
    expect(seen.refused).toBe(0);
  });
});

test("a visitor who comes straight back gets a stream that lasts", async () => {
  test.setTimeout(60_000);
  await withHouse(async (seen, watch) => {
    const first = watch();
    await first.frame;
    first.leave();
    await expect.poll(() => seen.stops.length, { timeout: 6000 }).toBe(1);
    await wait(1000);
    const second = watch();
    await second.frame;
    expect(seen.starts).toHaveLength(2);
    // Watch past the moment the old feed lets go, or a doomed stream looks healthy.
    await wait(Math.max(0, seen.stops[0] + OLD_FEED_MS + 2000 - Date.now()));
    expect(seen.cuts).toBe(0);
    expect(seen.on).toBe(true);
  });
});

test("leaving while the restart waits neither starts nor stops the camera", async () => {
  test.setTimeout(60_000);
  await withHouse(async (seen, watch) => {
    const first = watch();
    await first.frame;
    first.leave();
    await expect.poll(() => seen.stops.length, { timeout: 6000 }).toBe(1);
    const second = watch();
    await wait(500);
    second.leave();
    await wait(18_000);
    expect(seen.starts).toHaveLength(1);
    expect(seen.stops).toHaveLength(1);
  });
});
