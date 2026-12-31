import { test as base, expect } from "@playwright/test";
import { withVoiceBusLock } from "./fixtures/voice-bus-lock.js";

// `voiceBus` serialises the tests that post or suffer a barge-in — see the fixture.
// Since 2026-10-05 the tests here that post a TRANSCRIPT or an UNHEARD report hold it
// too: both reach every V3 page with a voice stream, and v3-voice.spec.js holds the
// lock for every one of its tests.
const test = withVoiceBusLock(base);
import express from "express";
import { networkInterfaces } from "os";
import { createHash } from "crypto";
import { mkdir, rm, stat, utimes, writeFile } from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { pickSensorPath } from "../server/routes/system.js";
import { isScreenshot } from "../server/services/immichClient.js";
import depthCensusRoutes from "../server/routes/census.js";
import featureCensusRoutes from "../server/routes/censusFeatures.js";
import routinesRoutes from "../server/routes/routines.js";
import delightRoutes from "../server/routes/delight.js";
import presentationsRoutes from "../server/routes/presentations.js";
import immichRoutes from "../server/routes/immich.js";
import { TEST_ORIGIN } from "../playwright.config.js";

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * API contract tests.
 *
 * These run against a real `node server.js` with whatever .env the machine
 * has, so upstreams (HA, Sonarr, calendars, open-meteo…) may be up or down.
 * The contract is therefore: every route must answer with JSON in one of its
 * KNOWN statuses and its KNOWN shape — never crash, never 404 on a real
 * route, never fall through to an HTML error page. That is exactly the class
 * of regression that would brick the kiosk after a push.
 */

/* ⚠⚠ NEVER LEAVE A REQUEST IN FLIGHT WHEN A TEST IS ABOUT TO END.
   Blocked a push 2026-08-16: "Target page, context or browser has been closed".

   The SSE tests below fire a POST on a timer to provoke the frame they are
   waiting for, then resolve the instant that frame arrives — which is caused
   BY that POST, so the POST is by definition still in flight. Playwright then
   tears the request context down underneath it, and the rejection surfaces
   with no owning test, intermittently, in whichever run happens to be fast
   enough. It passed three full suites before it failed one.

   The fix is ownership: capture the promise the timer creates and settle it
   before the test returns. `.catch()` because a POST cut short by a stream
   that already closed is an expected outcome here, not a failure — the frame
   arriving is the assertion. */
async function settle(promise) {
  if (promise) await Promise.resolve(promise).catch(() => {});
}

async function expectJson(request, path, { statuses = [200], method = "get", data } = {}) {
  const res = await request[method](path, data ? { data } : undefined);
  expect(statuses, `${method.toUpperCase()} ${path} returned ${res.status()}`).toContain(res.status());
  const contentType = res.headers()["content-type"] || "";
  expect(contentType, `${path} should return JSON`).toContain("application/json");
  return { status: res.status(), body: await res.json() };
}

test.describe("system", () => {
  test("GET /api/config", async ({ request }) => {
    const { body } = await expectJson(request, "/api/config");
    expect(body).toHaveProperty("homeAssistant");
    expect(body).toHaveProperty("calendar");
  });

  test("GET /env.js is JS defining window.__ENV__", async ({ request }) => {
    const res = await request.get("/env.js");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain("javascript");
    const text = await res.text();
    expect(text).toContain("window.__ENV__");
    // Audit S9: no upstream address and no home address. The suite pins HA_HOST
    // (playwright.config.js), so a key coming back would also carry a value —
    // but the KEY is what is asserted, because an unset one serialises as "".
    for (const key of ["HA_HOST", "GO2RTC_HOST", "HOME_BASE"]) {
      expect(text, `/env.js publishes ${key} again`).not.toContain(key);
    }
  });

  test("GET /api/system/health", async ({ request }) => {
    const { body } = await expectJson(request, "/api/system/health");
    expect(["ok", "warn", "error"]).toContain(body.overall);
    expect(Array.isArray(body.feeds)).toBe(true);
    expect(body.feeds.length).toBeGreaterThanOrEqual(7);
    for (const feed of body.feeds) {
      expect(feed).toHaveProperty("id");
      expect(["ok", "warn", "error"]).toContain(feed.level);
    }
    expect(Array.isArray(body.recoveries)).toBe(true);
  });

  test("GET /api/system/metrics", async ({ request }) => {
    const { body } = await expectJson(request, "/api/system/metrics");
    expect(typeof body.cpuLoadPercent).toBe("number");
    expect(body.memory.total).toBeGreaterThan(0);
    expect(typeof body.uptimeSeconds).toBe("number");
    // tempC was entirely unasserted, so the System-view tile could go blank
    // forever and no test would notice — which is exactly what a host migration
    // does to a hardcoded sensor path. null is legitimate (this dev box has no
    // readable CPU sensor), so pin the shape and the plausible range, not a value.
    expect(body.tempC === null || typeof body.tempC === "number").toBe(true);
    if (typeof body.tempC === "number") {
      expect(body.tempC).toBeGreaterThan(20);
      expect(body.tempC).toBeLessThan(120);
    }
  });
});

/**
 * pickSensorPath — CPU temperature sensor selection.
 *
 * The Pi reads /sys/class/thermal/thermal_zone0/temp; x86 exposes the CPU die
 * under /sys/class/hwmon instead, where thermal_zone0 may be absent or a
 * different sensor. The ordering is the part worth pinning, because getting it
 * wrong means latching a board or fan sensor and rendering a confident wrong
 * number instead of an honest blank. Tested without a filesystem, same as
 * isWithinOffWindow.
 */
test.describe("pickSensorPath — portable CPU sensor selection", () => {
  const entry = (name) => ({ name, path: `/sys/class/hwmon/${name}/temp1_input` });

  test("prefers the AMD CPU sensor over a board sensor", () => {
    // The G11's real shape: acpitz enumerates first but k10temp is the CPU die.
    expect(pickSensorPath([entry("acpitz"), entry("k10temp")]))
      .toBe("/sys/class/hwmon/k10temp/temp1_input");
  });

  test("prefers Intel coretemp over a board sensor", () => {
    expect(pickSensorPath([entry("acpitz"), entry("coretemp")]))
      .toBe("/sys/class/hwmon/coretemp/temp1_input");
  });

  test("resolves the Pi's own hwmon name, so rollback keeps reporting", () => {
    expect(pickSensorPath([entry("cpu_thermal")]))
      .toBe("/sys/class/hwmon/cpu_thermal/temp1_input");
  });

  test("falls back to acpitz when nothing better is present", () => {
    expect(pickSensorPath([entry("acpitz")]))
      .toBe("/sys/class/hwmon/acpitz/temp1_input");
  });

  test("returns null on no match, so the caller can try thermal_zone0", () => {
    expect(pickSensorPath([entry("nvme"), entry("iwlwifi_1")])).toBeNull();
    expect(pickSensorPath([])).toBeNull();
  });
});

// Audit 2026-07-26 S1/S2/S3. The billable routes are additionally gated to
// loopback (server/middleware/security.js) — not asserted here because the test
// client IS loopback; what these cover is that the gate did not break the
// kiosk's own access, and that the headers/limiter are actually mounted.
test.describe("security middleware", () => {
  test("helmet headers are set on every response", async ({ request }) => {
    const res = await request.get("/api/config");
    const headers = res.headers();
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["x-frame-options"]).toBeTruthy();
    expect(headers["referrer-policy"]).toBeTruthy();
  });

  test("CSP ships report-only and never upgrades to https on a LAN", async ({ request }) => {
    const res = await request.get("/api/config");
    const headers = res.headers();
    // CSP_ENFORCE=1 flips this to the enforcing header; until a live Pi pass
    // confirms zero violations, an enforcing CSP here is the regression.
    const csp = headers["content-security-policy-report-only"];
    expect(csp, "CSP should be report-only until verified on the Pi").toBeTruthy();
    expect(headers["content-security-policy"]).toBeFalsy();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("https://fonts.gstatic.com");
    expect(csp).toContain("https://api.open-meteo.com");
    // Plain HTTP on the LAN — this directive would break every asset.
    expect(csp).not.toContain("upgrade-insecure-requests");
  });

  // The limiter is LAN-only. This asserts the exemption, not the ceiling: a
  // 2000/min global ceiling was measured throttling the suite's own loopback
  // traffic (~2,700 req/min peak), which on the Pi means a silent 429 to the
  // kiosk. A burst well past any sane per-minute ceiling must still all pass.
  test("loopback is never rate-limited", async ({ request }) => {
    const statuses = await Promise.all(
      Array.from({ length: 60 }, () => request.get("/api/config").then((r) => r.status()))
    );
    expect(statuses.every((s) => s === 200)).toBe(true);
    expect(statuses).not.toContain(429);
  });

  test("a foreign origin gets no CORS grant", async ({ request }) => {
    const res = await request.get("/api/config", { headers: { Origin: "http://evil.example" } });
    expect(res.status()).toBe(200); // the response is made; the browser blocks the read
    expect(res.headers()["access-control-allow-origin"]).toBeFalsy();

    const preflight = await request.fetch("/api/config", {
      method: "OPTIONS",
      headers: { Origin: "http://evil.example", "Access-Control-Request-Method": "POST" }
    });
    expect(preflight.status()).toBe(403);
  });

  // H4. CORS blocks the cross-origin READ; these cover the WRITE, which a
  // `mode: 'no-cors'` fetch from a malicious LAN page lands regardless. Each of
  // these would actuate real state if it got through.
  const CROSS_ORIGIN_WRITES = [
    ["post", "/api/ha/services/light/turn_on", {}],
    ["post", "/api/ha/shopping_list", { name: "csrf" }],
    ["put", "/api/routines", { routines: {} }],
    ["post", "/api/presentations", { row: { surface: "glance", id: "csrf", source: "csrf", start: 1, end: 2 } }],
    ["post", "/api/census/depth", { day: "2099-12-31", entries: [0, 0, 0, 0], dwellMs: [0, 0, 0, 0] }],
    ["post", "/api/census/features", { day: "2099-12-31", counts: {} }],
    ["put", "/api/delight", { budgets: {} }],
    ["post", "/api/memories", { title: "csrf" }],
    ["delete", "/api/memories/anything", undefined],
    ["post", "/api/recipe", { title: "csrf" }],
    ["delete", "/api/recipe/anything", undefined],
    // The list write lane. These reach the HOUSEHOLD's state rather than the
    // dashboard's, so a foreign origin landing one of them puts a real item on
    // a real list — the only rows in this table with that reach besides the
    // two HA proxies at the top.
    ["post", "/api/lists/shopping/items", { item: "csrf" }],
    ["post", "/api/lists/shopping/items/complete", { item: "csrf" }],
    ["delete", "/api/lists/shopping/items", { item: "csrf" }],
    ["post", "/api/lists/undo", {}],
    // The calendar write lane: an event on the household's shared iCloud calendar.
    ["post", "/api/calendar/events", { title: "csrf", date: "2099-12-31" }],
    ["post", "/api/calendar/events/undo", {}]
  ];

  for (const [method, path, data] of CROSS_ORIGIN_WRITES) {
    test(`${method.toUpperCase()} ${path} rejects a foreign origin`, async ({ request }) => {
      const res = await request[method](path, {
        headers: { Origin: "http://evil.example" },
        ...(data ? { data } : {})
      });
      expect(res.status(), `${path} let a cross-origin write through`).toBe(403);
      expect((await res.json()).error).toContain("Cross-origin");
    });
  }

  test("a browser that sends only Sec-Fetch-Site is still judged on it", async ({ request }) => {
    const blocked = await request.put("/api/routines", {
      headers: { "sec-fetch-site": "cross-site" },
      data: { routines: {} }
    });
    expect(blocked.status()).toBe(403);

    const allowed = await request.put("/api/routines", {
      headers: { "sec-fetch-site": "same-origin" },
      data: { routines: {} }
    });
    expect(allowed.status()).toBe(200);
  });

  // The guard must not cost the kiosk anything. Two shapes have to keep working:
  // the page's own write (Origin === the host it was served from) and the
  // header-less write every node-side caller makes — the pregenerate script, the
  // mic bridge, and every other mutating test in this file.
  test("the kiosk's own same-origin write is untouched", async ({ request, baseURL }) => {
    const res = await request.put("/api/routines", {
      headers: { Origin: new URL(baseURL).origin },
      data: { routines: {} }
    });
    expect(res.status()).toBe(200);
  });

  // ORDER, which security.js:158 calls load-bearing and nothing above checks:
  // applySecurity (server.js:90) must stay ABOVE express.json (server.js:91), so
  // a rejected write is never parsed. Reversing those two lines changes no
  // status code on any test in this file — every body above is small and legal —
  // so the invariant would go quietly.
  //
  // A body over the 256kb json limit is the discriminator, because the two
  // orders disagree on it and on nothing else:
  //   guard first  -> 403, the body is never read
  //   parser first -> 413, the server buffered a quarter-megabyte for a request
  //                   it was always going to refuse
  // Which matters beyond one wasted read: it is the shape that lets an attacker
  // page make this box do work before it says no.
  test("a cross-origin write is refused BEFORE its body is parsed", async ({ request }) => {
    const oversized = { routines: { junk: "x".repeat(300 * 1024) } };
    const res = await request.put("/api/routines", {
      headers: { Origin: "http://evil.example" },
      data: oversized
    });

    expect(
      res.status(),
      "413 means express.json() parsed the body first — applySecurity must stay above it in server.js"
    ).toBe(403);
    expect((await res.json()).error).toContain("Cross-origin");
  });
});

// S5. The HA proxy mounts forward to HA with the bearer token attached, and
// Express strips the mount prefix before http-proxy-middleware sees the path —
// so before the pathFilter, everything below returned 200 with real HA data to
// any LAN caller. The contract is the BLOCK, which is deterministic whether or
// not this machine has HA configured: 404 when the proxy is mounted and the
// filter declines (falls through to Express), 503 when HA_HOST is unset.
test.describe("home assistant proxy path filter", () => {
  const ESCAPES = [
    "/api/image_proxy/api/",
    "/api/image_proxy/api/states",
    "/api/image_proxy/api/config",
    "/api/image_proxy/api/services/light/turn_on",
    "/api/camera_proxy/api/states",
    "/api/camera_proxy/api/config",
    // Traversal back out of an allowed prefix, percent-encoded so no client
    // normalises it away before the wire — HPM's own string filters are a bare
    // indexOf on an unnormalised path, which this would have satisfied.
    "/api/image_proxy/api/media_player_proxy/%2e%2e/%2e%2e/states"
  ];

  // "Did the filter decline?" is the real question, and status alone cannot
  // answer it — HA answers 404 itself for a path it does not serve, so 404 is
  // ambiguous. Express's fall-through 404 is an HTML error page; anything the
  // proxy forwarded carries HA's own (here bodiless) response. Discriminate on
  // that, not on the number.
  const EXPRESS_FALLTHROUGH = "<!DOCTYPE html>";

  for (const path of ESCAPES) {
    test(`GET ${path} never reaches Home Assistant`, async ({ request }) => {
      const res = await request.get(path);
      expect([404, 503], `${path} escaped the proxy filter`).toContain(res.status());
      const body = await res.text();
      // A 200 here would be HA's own JSON/config. Prove it is not.
      expect(body).not.toContain("entity_id");
      if (res.status() === 404) {
        expect(body, `${path} was forwarded rather than declined`).toContain(EXPRESS_FALLTHROUGH);
      }
    });
  }

  // Writes must not reach the proxy at all: express.json() has already drained
  // the body, so a forwarded POST left HA waiting on a body forever and the
  // socket hung open — a free way for a LAN client to pile up sockets.
  test("POST to an otherwise-allowed proxy path is refused, not hung", async ({ request }) => {
    const res = await request.post("/api/image_proxy/api/media_player_proxy/media_player.x", {
      data: {},
      timeout: 5000
    });
    expect([404, 503]).toContain(res.status());
  });

  // The one shape the dashboard genuinely needs (modules/mediaPanels.js prefixes
  // this mount onto a media_player's entity_picture) must still be routed.
  //
  // Routing is the assertion, never the upstream's answer. An earlier version of
  // this test asserted `status !== 404` and passed for the wrong reason: HA
  // replies 404 to a bogus signed token, so the test tracked whatever
  // media_player.piano_room happened to be doing that hour — a live-data
  // dependency of exactly the kind the file header forbids. It duly broke the
  // moment the entity stopped playing.
  test("a real media_player entity_picture path still proxies", async ({ request }) => {
    const res = await request.get(
      "/api/image_proxy/api/media_player_proxy/media_player.piano_room?token=probe",
      { timeout: 10_000 }
    );
    // 503 = HA unconfigured on this machine, which is the mount answering, not
    // Express. Otherwise: whatever HA said, as long as Express did not say it.
    if (res.status() !== 503) {
      expect(
        await res.text(),
        "the live media-art path was declined by the filter"
      ).not.toContain(EXPRESS_FALLTHROUGH);
    }
  });

  // ⚠ Regression guard for a request nobody ever answered. server.js supplies
  // its own `error` handler to the HA proxy, and doing so REPLACES
  // http-proxy-middleware's default responder — the thing that would otherwise
  // reply. It used to log and return, so an unreachable HA left the socket open
  // until the client gave up. A kiosk never gives up.
  //
  // The reason this is worth a test rather than a shrug: the browser allows six
  // connections per host, so hung requests accumulate against that pool and
  // starve unrelated fetches on the same origin. That is not theoretical — it
  // is exactly how the ambient-archive motion specs failed on 2026-08-05, where
  // two long-lived SSE streams stopped a <video> range request from ever being
  // served. HA lives on the NAS, and a sleeping NAS is a recurring condition.
  //
  // HA_HOST is pinned to a dead port in playwright.config.js, so this request is
  // guaranteed to reach the error handler rather than the house.
  test("an unreachable Home Assistant is ANSWERED, never left hanging", async ({ request }) => {
    const started = Date.now();
    const res = await request.get(
      "/api/image_proxy/api/media_player_proxy/media_player.piano_room?token=probe",
      { timeout: 5_000 }
    );
    expect([502, 503]).toContain(res.status());
    expect(
      Date.now() - started,
      "the proxy answered, but only after a delay that suggests it is waiting rather than refusing"
    ).toBeLessThan(5_000);
  });
});

test.describe("document root", () => {
  // Phase 5 removed the legacy static/index.html fallback — `/` must serve the
  // Vite-built document unconditionally. Guards against a broken build or a
  // regression that 404s the kiosk's entry point.
  //
  // Surface-agnostic on purpose: WHICH built document `/` serves is the V3
  // cutover flag's business (tests/root-surface.spec.js), and this test must
  // stay green in both states. Hence the case-insensitive doctype — Vite emits
  // `<!DOCTYPE html>` for the incumbent entry and `<!doctype html>` for V3's,
  // and a case-sensitive assertion here would have gone red on the flip for a
  // reason that has nothing to do with what it is guarding.
  test("GET / returns 200 and the built HTML document", async ({ request }) => {
    const res = await request.get("/");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"] || "").toContain("text/html");
    const html = await res.text();
    expect(html).toMatch(/<!doctype html>/i);
    // The built app links the split-tree bundle, never the retired legacy CSS.
    expect(html).toContain("/assets/");
    expect(html).not.toContain("/css/styles.css");
  });
});

test.describe("cameras", () => {
  /* Field-scan #3 Phase 1, shadow. The suite runs with CAMERA_CAPTIONS="" (see
     playwright.config.js), so the lane is off and reports so — and the read is
     still a bounded list, because rows from an earlier enabled run would be
     served from data/camera-captions.jsonl. */
  test("GET /api/camera-captions reports the lane off and a bounded row list", async ({ request }) => {
    const { body } = await expectJson(request, "/api/camera-captions?limit=3");
    expect(body.status.enabled).toBe(false);
    expect(["stopped", "running", "external"]).toContain(body.status.server);
    expect(Array.isArray(body.rows)).toBe(true);
    expect(body.rows.length).toBeLessThanOrEqual(3);
    for (const row of body.rows) {
      expect(Object.keys(row).sort()).toEqual(["at", "burst", "camera", "caption", "ms"]);
    }
  });
});

/* Routes retired with the incumbent's leftovers (2026-11-08). V3 never called
   them; a 404 here means nobody quietly re-added one. */
test.describe("retired routes stay gone", () => {
  for (const path of [
    "/api/arr/summary",
    "/api/cameras",
    "/api/camera/doorbell/status",
    "/api/calendar/google",
    "/api/system/ping",
    "/api/photos",
    "/api/nrl/broncos"
  ]) {
    test(`GET ${path} is 404`, async ({ request }) => {
      expect((await request.get(path)).status()).toBe(404);
    });
  }
});

test.describe("weather", () => {
  test("GET /api/weather/now keeps its shape even when upstream is down", async ({ request }) => {
    const { body } = await expectJson(request, "/api/weather/now", { statuses: [200, 502] });
    expect(body).toHaveProperty("now");
    expect(body.now).toHaveProperty("temp_c");
    expect(typeof body.now.condition.label).toBe("string");
    // Living-window fields: intensity is a tier or null, thunder is always a boolean —
    // including on the 502 fallback shape.
    expect([null, "light", "moderate", "heavy"]).toContain(body.now.condition.intensity);
    expect(typeof body.now.condition.thunder).toBe("boolean");
    expect(body).toHaveProperty("day");
    // What the rest of today will do (v3JourneySky), on every path like the fields below.
    expect(typeof body.day.rest.condition.label).toBe("string");
    expect(body.day.rest).toHaveProperty("rain_chance_pct");

    // Substrate causes: wind_bearing and cloud_pct must be PRESENT on every
    // path (Open-Meteo, the BOM fallback, and the 502 shape) because the schema
    // requires them and `additionalProperties: false` makes a mismatch a hard
    // validation failure rather than a missing field. Values may be null — the
    // V3 substrate reads null as "unknown" and disables drift rather than
    // inventing a direction.
    expect(body.now).toHaveProperty("wind_bearing");
    expect(body.now).toHaveProperty("cloud_pct");
    expect(["number", "object"]).toContain(typeof body.now.wind_bearing);
    expect(["number", "object"]).toContain(typeof body.now.cloud_pct);
    if (typeof body.now.wind_bearing === "number") {
      expect(body.now.wind_bearing).toBeGreaterThanOrEqual(0);
      expect(body.now.wind_bearing).toBeLessThanOrEqual(360);
    }
    if (typeof body.now.cloud_pct === "number") {
      expect(body.now.cloud_pct).toBeGreaterThanOrEqual(0);
      expect(body.now.cloud_pct).toBeLessThanOrEqual(100);
    }
    // Gusts (v3FieldCauses) — present on every path, same reason. ⚠ A schema
    // miss here does not error: getWeatherNormalized swaps in the "Unavailable"
    // fallback and the whole wall loses its weather. Null = no gusts known.
    expect(body.now).toHaveProperty("wind_gust_kph");
    expect(["number", "object"]).toContain(typeof body.now.wind_gust_kph);
    if (typeof body.now.wind_gust_kph === "number") expect(body.now.wind_gust_kph).toBeGreaterThanOrEqual(0);
  });

  test("GET /api/weather/forecast", async ({ request }) => {
    const { body } = await expectJson(request, "/api/weather/forecast", { statuses: [200, 502] });
    expect(Array.isArray(body.days)).toBe(true);
  });

  test("GET /api/weather/home is whole degrees or null, never the house's location", async ({ request }) => {
    const { body } = await expectJson(request, "/api/weather/home", { statuses: [200] });
    expect(body).toHaveProperty("home");
    if (body.home !== null) {
      expect(Object.keys(body.home).sort()).toEqual(["lat", "lng"]);
      expect(Number.isInteger(body.home.lat)).toBe(true);
      expect(Number.isInteger(body.home.lng)).toBe(true);
    }
  });

  test("GET /api/weather/nowcast keeps its shape and degrades to null when upstream is down", async ({ request }) => {
    const { body } = await expectJson(request, "/api/weather/nowcast", { statuses: [200, 502] });
    expect(body).toHaveProperty("nowcast");
    if (body.nowcast !== null) {
      expect(typeof body.nowcast.startsInMin).toBe("number");
      expect(body.nowcast.startsInMin).toBeGreaterThan(0);
      expect(typeof body.nowcast.mm).toBe("number");
      // probabilityPct is a number or null (Open-Meteo may omit it)
      expect(["number", "object"]).toContain(typeof body.nowcast.probabilityPct);
    }
  });

  /* AUGUST-IMPROVEMENTS.md §4 — what the house remembers about its own sky.
     ⚠ NEVER 502s, unlike every other route in this describe: an unreadable or
     absent record is an EMPTY one. A box that has not started counting yet has
     no past, which is a fact about the box and not an upstream failure — and
     the refusal to claim anything is the answer, not an error. */
  test("GET /api/weather/lately answers even with no record at all", async ({ request }) => {
    const { body } = await expectJson(request, "/api/weather/lately");
    expect(typeof body.minDays).toBe("number");
    expect(Array.isArray(body.history)).toBe(true);
    expect(body.claims).toBeTruthy();
    expect(typeof body.claims.ready).toBe("boolean");
    expect(typeof body.claims.observedDays).toBe("number");
    expect(body.claims.records).toBeTruthy();
    expect(Array.isArray(body.claims.todayHolds)).toBe(true);

    /* The guard that matters, asserted as an INVARIANT rather than against
       whatever this box happens to hold: no verdict below the floor, ever. A
       fixture would pass here and miss the case the suite actually runs in. */
    if (body.claims.observedDays < body.minDays) {
      expect(body.claims.ready).toBe(false);
      expect(Object.keys(body.claims.records)).toHaveLength(0);
      expect(body.claims.todayHolds).toHaveLength(0);
    }
    // A claim is never made about a day the record does not contain.
    for (const rec of Object.values(body.claims.records)) {
      expect(body.history.some((r) => r.day === rec.day)).toBe(true);
    }
  });

  /* AUGUST-IMPROVEMENTS.md §4.6 — what the house remembers about ITSELF.
     The sibling of /api/weather/lately above, and it shares that route's one
     unusual property: it NEVER 502s. Three files feed it and none of them need
     exist yet; a box that has not started counting has no past, which is a fact
     about the box rather than an upstream failure.

     ⛔ Loopback-gated, harder than the unresolved list is: that one names
     cameras, this one names residents and counts what they asked. The suite
     runs on loopback, so a 403 here would mean the guard is wrong, not tight. */
  test("GET /api/house/day answers today's span and a list of beats", async ({ request }) => {
    const { body } = await expectJson(request, "/api/house/day");
    expect(body.from).toBeLessThan(body.to);
    expect(body.to - body.from).toBeLessThanOrEqual(25 * 3_600_000);
    expect(Array.isArray(body.beats)).toBe(true);
  });

  test("GET /api/house/lately answers even with nothing counted at all", async ({ request }) => {
    const { body } = await expectJson(request, "/api/house/lately");
    expect(typeof body.minDays).toBe("number");
    expect(body.claims).toBeTruthy();
    expect(typeof body.claims.ready).toBe("boolean");
    expect(typeof body.claims.observedDays).toBe("number");
    expect(body.claims.groups).toBeTruthy();
    expect(body.claims.occupancy).toBeTruthy();

    /* The invariant, asserted against whatever this box actually holds rather
       than a fixture — no verdict below the floor, ever. On a dev machine the
       census is usually empty and on the kiosk it is not, and both must pass. */
    if (body.claims.observedDays < body.minDays) {
      expect(body.claims.ready).toBe(false);
      expect(Object.keys(body.claims.groups)).toHaveLength(0);
    }
    if (body.claims.occupancy.observedDays < body.minDays) {
      expect(body.claims.occupancy.ready).toBe(false);
      expect(body.claims.occupancy.people).toHaveLength(0);
    }

    /* ⚠⚠ NO CLAIM MAY NAME A DAY OUTSIDE THE OBSERVED WINDOW. This is the
       route-level form of the trap the module exists for: a day the wall was
       asleep is not in the window, and a busiest-day or last-seen pointing at
       one would be a claim about a day nothing was watching. */
    for (const group of Object.values(body.claims.groups)) {
      if (group.busiest) {
        expect(group.busiest.day >= body.claims.since).toBe(true);
        expect(group.busiest.day <= body.claims.until).toBe(true);
      }
      for (const quiet of group.quiet ?? []) {
        expect(quiet.lastDay >= body.claims.since).toBe(true);
        expect(quiet.daysSince).toBeGreaterThanOrEqual(2);
      }
    }
  });


  /* The ambient half of the same store — services/unresolved.js. RESOLUTIONS
     ONLY: an open observation is answered when asked and never reaches here,
     and that asymmetry is argued at the top of that file.

     ⚠⚠ THIS TEST MUST NOT BURN A REAL RESOLUTION. The suite runs against the
     server's own data/unresolved.json — there is no test seam across an HTTP
     boundary — so the GET is asserted for SHAPE only (it is pure; reading
     consumes nothing, which is the whole reason the airing is a separate POST)
     and the POST is only ever sent keys that cannot match anything. A contract
     test that silenced a line the room was about to see would be the feature's
     own failure mode, committed. */
  test("GET /api/house/resolutions is a bounded list of sayable lines", async ({ request }) => {
    const { body } = await expectJson(request, "/api/house/resolutions");
    expect(Array.isArray(body.resolutions)).toBe(true);
    // MAX_AMBIENT. Three cameras coming back at once is still one line — the
    // wall has one slot for this and a list of four is paperwork.
    expect(body.resolutions.length).toBeLessThanOrEqual(1);
    for (const r of body.resolutions) {
      expect(typeof r.key).toBe("string");
      expect(typeof r.text).toBe("string");
      expect(r.text.trim().length).toBeGreaterThan(0);
      // A line is one sentence at a readable length — it lands in a Low-band
      // spread cell, not in a paragraph. personality.phrase() caps at 140.
      expect(r.text.length).toBeLessThanOrEqual(140);
      expect(typeof r.resolvedAt).toBe("number");
    }
  });

  test("GET /api/house/resolutions is PURE — two reads agree", async ({ request }) => {
    const first = await expectJson(request, "/api/house/resolutions");
    const second = await expectJson(request, "/api/house/resolutions");
    /* ⚠ The property that makes the feature debuggable. A GET that burned what
       it returned would consume the only copy the moment anyone looked, and the
       wall would then show nothing — a bug that appears only under observation
       and reads as a broken client. */
    expect(second.body.resolutions.map((r) => r.key)).toEqual(first.body.resolutions.map((r) => r.key));
  });

  test("POST /api/house/resolutions/aired counts what it marked, and ignores what it cannot", async ({ request }) => {
    // Nothing to mark: the empty case, which is what a wall with nothing to say
    // would send if it ever sent one at all.
    const empty = await expectJson(request, "/api/house/resolutions/aired", {
      method: "post", data: { keys: [] }
    });
    expect(empty.body.aired).toBe(0);

    // An unknown key is ignored rather than an error — a wall replaying a stale
    // list after a restart is a no-op, which is the behaviour that wants no
    // handling. ⚠ This key cannot collide with a real observation.
    const unknown = await expectJson(request, "/api/house/resolutions/aired", {
      method: "post", data: { keys: ["contract-test:no-such-observation"] }
    });
    expect(unknown.body.aired).toBe(0);

    // A body the wall would never send. Still 200, still marks nothing —
    // failing here would take the request down and leave the line unburned,
    // which repeats rather than loses, but a 500 in the log is a false alarm.
    const rubbish = await expectJson(request, "/api/house/resolutions/aired", {
      method: "post", data: { keys: "not-an-array" }
    });
    expect(rubbish.body.aired).toBe(0);
  });
  // ⚠ This key cannot collide with a real observation, so nothing is written.
  test("POST /api/house/unresolved/:key/ack refuses a key with nothing open", async ({ request }) => {
    const { body } = await expectJson(request, "/api/house/unresolved/contract-test:no-such-observation/ack", {
      method: "post", data: {}
    });
    expect(body).toEqual({ acknowledged: false });
  });

  test("GET /api/immich/screened lists flagged ids and counts, off by default", async ({ request }) => {
    const { body } = await expectJson(request, "/api/immich/screened");
    expect(body.enabled).toBe(false);
    expect(body.docs).toBe(false);
    expect(Array.isArray(body.flagged)).toBe(true);
    expect(Array.isArray(body.documents)).toBe(true);
    for (const key of ["ok", "flag", "allowed"]) expect(typeof body[key]).toBe("number");
  });

  test("POST /api/immich/screened/:id/allow refuses a bad id and an unflagged one", async ({ request }) => {
    await expectJson(request, "/api/immich/screened/not-a-uuid/allow", { method: "post", data: {}, statuses: [400] });
    const { body } = await expectJson(request, "/api/immich/screened/00000000-0000-4000-8000-0000000000ff/allow", {
      method: "post", data: {}
    });
    expect(body).toEqual({ allowed: false });
  });

  test("GET /api/weather/radar/meta", async ({ request }) => {
    const { status, body } = await expectJson(request, "/api/weather/radar/meta", { statuses: [200, 502] });
    if (status === 200) {
      expect(typeof body.z).toBe("number");
      expect(body.tiles).toHaveLength(9);
      expect(body.frames.at(-1)).toBe(body.frameTime);
      // The house sits inside the middle tile of the nine.
      expect(body.tiles[4]).toEqual({ x: Math.floor(body.home.x), y: Math.floor(body.home.y) });
    } else {
      expect(body).toHaveProperty("error");
    }
  });

  test("GET /api/weather/radar/frame refuses a frame it does not list", async ({ request }) => {
    const { body } = await expectJson(request, "/api/weather/radar/frame/1/118/74", { statuses: [404, 502] });
    expect(body).toHaveProperty("error");
  });
});

test.describe("calendar", () => {
  test("GET /api/calendar/all", async ({ request }) => {
    const { status, body } = await expectJson(request, "/api/calendar/all", { statuses: [200, 500] });
    if (status === 200) {
      expect(Array.isArray(body)).toBe(true);
    } else {
      expect(body).toHaveProperty("error");
    }
  });

  test("GET /api/calendar/holidays returns an array", async ({ request }) => {
    const { body } = await expectJson(request, "/api/calendar/holidays");
    expect(Array.isArray(body)).toBe(true);
  });

  test("GET /api/calendar/holidays rejects a bad year", async ({ request }) => {
    await expectJson(request, "/api/calendar/holidays?year=1800", { statuses: [400] });
  });
});

test.describe("recipe", () => {
  // Web-search-backed recipe lookup, cached to data/recipe-cache. The test
  // server has no ANTHROPIC_API_KEY, so a cache miss degrades to 502 with the
  // same {title, ingredients, steps} shape — no API spend, no network.
  test("GET /api/recipe keeps its shape and degrades when upstream is down", async ({ request }) => {
    const { status, body } = await expectJson(request, "/api/recipe?dish=test-dish", { statuses: [200, 502] });
    expect(body.title === null || typeof body.title === "string").toBe(true);
    expect(Array.isArray(body.ingredients)).toBe(true);
    expect(Array.isArray(body.steps)).toBe(true);
    if (status === 200) {
      expect(body.ingredients.length).toBeGreaterThan(0);
      expect(body.steps.length).toBeGreaterThan(0);
    }
  });

  test("GET /api/recipe rejects a missing dish", async ({ request }) => {
    await expectJson(request, "/api/recipe", { statuses: [400] });
  });

  // The Recipe Book portal (static/recipes/) writes hand-added recipes into the
  // same cache, so a saved dish is found for free when its Meal: event fires.
  test("GET /api/recipes lists cached recipes in a stable shape", async ({ request }) => {
    const { body } = await expectJson(request, "/api/recipes");
    expect(Array.isArray(body.recipes)).toBe(true);
    for (const r of body.recipes) {
      expect(typeof r.slug).toBe("string");
      expect(typeof r.title).toBe("string");
      expect(Array.isArray(r.ingredients)).toBe(true);
      expect(Array.isArray(r.steps)).toBe(true);
      expect(typeof r.authored).toBe("boolean");
    }
  });

  test("POST /api/recipe saves, appears in the list, then DELETE removes it", async ({ request }) => {
    const dish = { title: "Test Portal Dish", servings: "4", ingredients: ["400g pasta"], steps: ["Boil it."] };
    const { body: saved } = await expectJson(request, "/api/recipe", { method: "post", data: dish, statuses: [200] });
    expect(saved.ok).toBe(true);
    expect(saved.slug).toBe("test-portal-dish");
    expect(saved.recipe.authored).toBe(true);

    const { body: list } = await expectJson(request, "/api/recipes");
    expect(list.recipes.some((r) => r.slug === "test-portal-dish" && r.authored)).toBe(true);

    // It must also resolve through the panel's read path.
    const { body: fetched } = await expectJson(request, "/api/recipe?dish=Test%20Portal%20Dish", { statuses: [200] });
    expect(fetched.title).toBe("Test Portal Dish");

    await expectJson(request, "/api/recipe/test-portal-dish", { method: "delete", statuses: [200] });
    await expectJson(request, "/api/recipe/test-portal-dish", { method: "delete", statuses: [404] });
  });

  test("POST /api/recipe rejects an empty or shapeless recipe", async ({ request }) => {
    await expectJson(request, "/api/recipe", { method: "post", data: {}, statuses: [400] });
    await expectJson(request, "/api/recipe", { method: "post", data: { title: "No Steps", ingredients: ["x"], steps: [] }, statuses: [400] });
  });

  test("DELETE /api/recipe rejects a path-traversal slug", async ({ request }) => {
    await expectJson(request, "/api/recipe/..%2F..%2Fsecret", { method: "delete", statuses: [400, 404] });
  });
});

test.describe("feeds", () => {
  test("GET /api/news", async ({ request }) => {
    const { status, body } = await expectJson(request, "/api/news", { statuses: [200, 500, 502] });
    if (status === 200) expect(Array.isArray(body.headlines)).toBe(true);
  });

  /* No plan on most machines (it is gitignored), and the wall must survive that. */
  test("GET /api/dog-videos", async ({ request }) => {
    const { status, body } = await expectJson(request, "/api/dog-videos", { statuses: [200, 404] });
    if (status === 200) for (const clip of body) expect(Object.keys(clip)).toEqual(expect.arrayContaining(["id", "dogs", "date", "seconds", "width", "height"]));
    for (const id of ["ffff", "..%2Findex", "index.json", "..%2F..%2F.env"]) {
      expect((await request.get(`/api/dog-videos/${id}`)).status(), id).toBe(404);
    }
  });

  test("GET /api/house-plan", async ({ request }) => {
    const { status, body } = await expectJson(request, "/api/house-plan", { statuses: [200, 404] });
    if (status === 404) return expect(typeof body.error).toBe("string");
    expect(body.width).toBeGreaterThan(0);
    expect(body.height).toBeGreaterThan(0);
    expect(Object.keys(body.cameras).length).toBeGreaterThan(0);
  });

  test("GET /api/house-plan/image", async ({ request }) => {
    const res = await request.get("/api/house-plan/image");
    expect([200, 404]).toContain(res.status());
    if (res.status() === 200) expect(res.headers()["content-type"]).toContain("image/webp");
  });

  test("GET /api/house-plan/layer/:name", async ({ request }) => {
    const known = await request.get("/api/house-plan/layer/plan-empty");
    expect([200, 404]).toContain(known.status());
    if (known.status() === 200) expect(known.headers()["content-type"]).toContain("image/webp");

    // The list is the guard. Name the error: with no plan on this machine, a request
    // that got past the list would 404 as well, on the missing file.
    // Each dressed plate is on the list: a missing file is a different 404 from a refused name.
    // plan-depth is the deep diorama's height map (features.v3DioramaDepth), plan-night its night plate.
    for (const occasion of ["birthday", "newYear", "australiaDay", "easter", "halloween", "christmas", "depth", "night"]) {
      const res = await request.get(`/api/house-plan/layer/plan-${occasion}`);
      if (res.status() === 404) expect((await res.json()).error).toBe("No house plan on this box");
    }

    for (const name of ["cameras", "plan-generic", "..%2F..%2Fpackage"]) {
      const res = await request.get(`/api/house-plan/layer/${name}`);
      expect(res.status()).toBe(404);
      expect((await res.json()).error).toBe("No such layer");
    }
  });

  /* No robot on most machines: ROBOT_VACUUM_ENTITY arms it. */
  test("GET /api/robot/track", async ({ request }) => {
    const { status, body } = await expectJson(request, "/api/robot/track", { statuses: [200, 404] });
    if (status === 404) return expect(body.error).toBe("No robot on this box");
    expect(Array.isArray(body.trail)).toBe(true);
    for (const key of ["state", "startedAt", "endedAt", "robot", "dock"]) expect(body).toHaveProperty(key);
  });

  test("GET /api/bins", async ({ request }) => {
    const { body } = await expectJson(request, "/api/bins");
    expect(typeof body.configured).toBe("boolean");
    if (!body.configured) return;

    expect(typeof body.due).toBe("boolean");
    // HA is stubbed to a dead port under test, so this also proves the route
    // DEGRADES to the date-math rather than 500ing when the calendar is gone.
    expect(["calendar", "fallback"]).toContain(body.source);

    if (!body.due) return;
    expect(Array.isArray(body.bins)).toBe(true);
    expect(Array.isArray(body.words)).toBe(true);
    expect(body.bins.length).toBe(body.words.length);
    expect(typeof body.label).toBe("string");
    // The two windows are mutually exclusive by construction — a reminder is
    // either "the day before" or "last chance", never both.
    expect(body.eve && body.lastChance).toBe(false);
  });

  /* The chore roster. Deliberately answers whose turn it is even when nothing
     is DUE — /api/bins is a reminder and goes quiet outside its window, which
     is right for a nag and wrong for a roster. So this asserts the roster is
     present regardless of the window, which is the difference between the two
     routes and the reason the second one exists. */
  /* Birthdays for the dogs' popups. The test server runs a FIXTURE
     (playwright.config.js: "Benji 20/5, Fixture Person 1/3"), so the answer is
     known: a dog's day and a person's day. What matters most: no entry carries
     a NAME — dates, dog ids and a family flag only; a person's name must never
     leave the server. Non-empty is asserted FIRST: with no fixture the loop
     below ran over nothing and passed with names injected into the answer. */
  test("GET /api/dogs/birthdays", async ({ request }) => {
    const { body } = await expectJson(request, "/api/dogs/birthdays");
    expect(Object.keys(body)).toEqual(["days"]);
    expect(body.days).toEqual([
      { month: 3, day: 1, dogs: [], family: true },
      { month: 5, day: 20, dogs: ["benji"], family: false }
    ]);
    expect(JSON.stringify(body)).not.toMatch(/fixture|person|benji 20/i);
    for (const d of body.days) {
      expect(Object.keys(d).sort()).toEqual(["day", "dogs", "family", "month"]);
      expect(Number.isInteger(d.month) && d.month >= 1 && d.month <= 12).toBe(true);
      expect(Number.isInteger(d.day) && d.day >= 1 && d.day <= 31).toBe(true);
      expect(d.dogs.every((id) => ["benji", "teddy"].includes(id))).toBe(true);
      expect(typeof d.family).toBe("boolean");
    }
  });

  test("GET /api/chores", async ({ request }) => {
    const { body } = await expectJson(request, "/api/chores");
    expect(body.configured).toBe(true);

    // The dogs are date math against a fixed anchor, so they are answerable on
    // any box on any day — a name here is not a live-data assumption.
    expect(typeof body.dogs.tonight).toBe("string");
    expect(typeof body.dogs.tomorrow).toBe("string");
    expect(body.dogs.tonight).not.toBe(body.dogs.tomorrow);
    expect(Array.isArray(body.rules)).toBe(true);

    expect(typeof body.bins.configured).toBe("boolean");
    if (!body.bins.configured) return;
    expect(["calendar", "fallback"]).toContain(body.bins.source);
    expect(body.bins.eve && body.bins.lastChance).toBe(false);

    // HA is stubbed to a dead port under test, so `next` comes from the
    // date-math fallback — present when a collection day is configured, and
    // legitimately null when neither source can name one.
    if (!body.bins.next) return;
    expect(body.bins.next.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Array.isArray(body.bins.next.colours)).toBe(true);
    // ⚠ THE BINS GO OUT THE NIGHT BEFORE THE TRUCK. Every sentence the house
    // says about a bin night is about the eve, so the two must differ by one.
    expect(body.bins.next.eve.inDays).toBe(body.bins.next.inDays - 1);
    // Either a name or an honest null — never a guess.
    expect(body.bins.next.person === null || typeof body.bins.next.person === "string").toBe(true);
  });

  test("GET /api/fuel", async ({ request }) => {
    await expectJson(request, "/api/fuel", { statuses: [200, 500, 502] });
  });

  test("GET /api/plex/sessions", async ({ request }) => {
    const { status, body } = await expectJson(request, "/api/plex/sessions", { statuses: [200, 500, 502] });
    /* Contract, not live data — Plex may be off on any machine, and on this one
       it usually is. What must hold is that every session names WHERE it is
       playing (or honestly says null), because the wall now renders that as the
       eyebrow over the title. `player` missing entirely is the shape that put
       "Colin from Accounts" on the glass with no room attached. */
    if (status === 200 && Array.isArray(body.sessions)) {
      for (const s of body.sessions) {
        expect(s, "a session must carry a player field, even as null").toHaveProperty("player");
      }
    }
  });
});

/* ── The Plex session parser ────────────────────────────────────────────────
   Pure, and unreachable through the route on a box with no Plex — which is
   every box the suite runs on. The payload below is the real shape: `<Player>`
   is a CHILD of `<Video>`, which is exactly why the opening-tag scan this
   replaced could never see it.
─────────────────────────────────────────────────────────────────────────── */
test.describe("parsePlexSessions", () => {
  const XML = `<MediaContainer size="2">
    <Video ratingKey="1" title="2022-01-27" grandparentTitle="Colin from Accounts" type="episode" thumb="/library/metadata/1/thumb">
      <Media id="1" />
      <User id="1" title="greg" />
      <Player address="192.168.0.50" device="SHIELD" product="Plex for Android (TV)" title="Lounge Room TV" state="playing" />
    </Video>
    <Video ratingKey="2" title="Arrival" type="movie" thumb="/library/metadata/2/thumb">
      <Player address="192.168.0.51" device="iPhone" product="Plex for iOS" title="Brett's iPhone" state="playing" />
    </Video>
  </MediaContainer>`;

  test("each session gets the player NESTED INSIDE IT, never the next one's", async () => {
    const { parsePlexSessions } = await import("../server/routes/plex.js");
    const sessions = parsePlexSessions(XML);

    expect(sessions).toHaveLength(2);
    expect(sessions[0].grandparentTitle).toBe("Colin from Accounts");
    expect(sessions[0].player).toBe("Lounge Room TV");
    /* The attribution guard. A document-wide `<Player>` search would give both
       sessions the first player, and the wall would confidently name the wrong
       room — worse than naming none. */
    expect(sessions[1].player).toBe("Brett's iPhone");
  });

  test("XML entities are decoded — the wall showed `X-Men &#39;97`", async () => {
    /* ⚠ SEEN ON THE GLASS, 2026-08-13, in the ambient band. These are attribute
       values: the entities are XML encoding, not content. Every consumer renders
       with textContent — correctly, this is data — so an undecoded `&#39;` goes
       to the wall verbatim. */
    const { parsePlexSessions } = await import("../server/routes/plex.js");
    const [s] = parsePlexSessions(
      `<Video title="X-Men &#39;97" grandparentTitle="Law &amp; Order" thumb="/p?w=1&amp;h=2">
         <Player title="Brett&apos;s iPhone" />
       </Video>`
    );

    expect(s.title).toBe("X-Men '97");
    expect(s.grandparentTitle).toBe("Law & Order");
    expect(s.player).toBe("Brett's iPhone");
    // The thumb is a URL, and `&amp;` is how XML spells the separator. Left
    // encoded it would be requested as a literal "&amp;" and 404.
    expect(s.thumb).toBe("/p?w=1&h=2");
  });

  test("a double-escaped entity decodes once, not twice", async () => {
    // `&amp;lt;` is a literal "&lt;". Decoding the ampersand before the angle
    // brackets would invent a "<" that was never in the title.
    const { parsePlexSessions } = await import("../server/routes/plex.js");
    const [s] = parsePlexSessions(`<Video title="a &amp;lt; b" thumb="/t" />`);
    expect(s.title).toBe("a &lt; b");
  });

  test("a client with no friendly name falls back, and no player is null", async () => {
    const { parsePlexSessions } = await import("../server/routes/plex.js");

    const [noTitle] = parsePlexSessions(
      `<Video title="X" thumb="/t"><Player device="SHIELD" product="Plex for Android" /></Video>`
    );
    expect(noTitle.player).toBe("SHIELD");

    const [none] = parsePlexSessions(`<Video title="X" thumb="/t"><Media id="1" /></Video>`);
    expect(none.player).toBeNull();
  });

  /* ⚠ PARSED AWAY UNTIL 2026-08-23. Both fields were sitting in every payload
     and thrown on the floor, so no Plex stream on this wall could ever show how
     far through it was. Milliseconds in, seconds out — the wall works in
     seconds and a factor of 1000 in a progress bar is not subtle. */
  test("viewOffset and duration survive the parse, in seconds", async () => {
    const { parsePlexSessions } = await import("../server/routes/plex.js");
    const [s] = parsePlexSessions(
      `<Video title="Practical Magic" type="movie" year="1998" thumb="/t"
              viewOffset="2033000" duration="6250000" />`
    );
    expect(s.position).toBe(2033);
    expect(s.duration).toBe(6250);
    expect(s.year).toBe(1998);
    /* The type is carried because it, not the length, decides whether the clock
       reads in hours or in minutes. */
    expect(s.type).toBe("movie");
  });

  /* ⚠ 0 IS A LEGITIMATE POSITION and "not reported" is not. A reader cannot
     tell a film at the very beginning from a film that told us nothing if both
     arrive as 0, and a progress ring would confidently draw the wrong one. */
  test("an unreported position is null, not zero", async () => {
    const { parsePlexSessions } = await import("../server/routes/plex.js");
    const [none] = parsePlexSessions(`<Video title="X" thumb="/t" />`);
    expect(none.position).toBeNull();
    expect(none.duration).toBeNull();

    const [start] = parsePlexSessions(`<Video title="X" thumb="/t" viewOffset="0" duration="60000" />`);
    expect(start.position).toBe(0);
  });
});

/* ── The client → room map ──────────────────────────────────────────────────
   Owner's report, 2026-08-23: "when I'm playing Plex in the Piano Room it's
   currently saying Edge". The wall was rendering a Plex CLIENT name, which is
   not a place anything is playing.

   ⚠ THE MAP IS RESOLVED SERVER-SIDE ON PURPOSE. `src/js/config.js` is tracked
   AND shipped in the public bundle, and a machineIdentifier is a stable
   per-device identifier for a machine in this house. Doing the lookup here
   means the browser is handed a room name and never an identifier.
─────────────────────────────────────────────────────────────────────────── */
test.describe("plex room mapping", () => {
  const MAP = "14AC104F-CB01=Lounge Room|v3y8sn5z993=Piano Room|Plex Web/Windows=Piano Room";

  test("a known machineIdentifier names its room", async () => {
    const { parseRoomMap, roomForPlayer } = await import("../server/routes/plex.js");
    const map = parseRoomMap(MAP);
    expect(roomForPlayer({ machineIdentifier: "14AC104F-CB01", title: "Apple TV" }, map)).toBe("Lounge Room");
    expect(roomForPlayer({ machineIdentifier: "v3y8sn5z993", title: "Microsoft Edge" }, map)).toBe("Piano Room");
  });

  /* ⚠ A BROWSER'S IDENTIFIER IS NOT FOREVER. Plex Web stores it in the browser,
     so clearing site data mints a new one — and because an unmapped client is
     HIDDEN rather than guessed at, the piano room would silently stop appearing
     on the wall with nothing anywhere to say why. This is the rule that
     survives that reset. */
  test("a reset browser id still finds its room by product and device", async () => {
    const { parseRoomMap, roomForPlayer } = await import("../server/routes/plex.js");
    const map = parseRoomMap(MAP);
    const reminted = { machineIdentifier: "brand-new-id", product: "Plex Web", device: "Windows" };
    expect(roomForPlayer(reminted, map)).toBe("Piano Room");
  });

  /* ⚠ NULL IS THE ANSWER, NOT THE DEVICE NAME. The eyebrow on this surface is
     always a real room in this house, so a stream on someone's phone at work
     must never claim to be one. The wall drops what it cannot place. */
  test("an unknown client is null rather than named after its device", async () => {
    const { parseRoomMap, roomForPlayer } = await import("../server/routes/plex.js");
    const map = parseRoomMap(MAP);
    const stranger = { machineIdentifier: "xyz", title: "Brett's iPhone", product: "Plex for iOS", device: "iPhone" };
    expect(roomForPlayer(stranger, map)).toBeNull();
    expect(roomForPlayer(null, map)).toBeNull();
    expect(roomForPlayer({ machineIdentifier: "xyz" }, parseRoomMap(""))).toBeNull();
  });

  test("the room reaches the session, and the device name is still there to debug with", async () => {
    const { parsePlexSessions, parseRoomMap } = await import("../server/routes/plex.js");
    const [s] = parsePlexSessions(
      `<Video title="Practical Magic" type="movie" thumb="/t">
         <Player title="Microsoft Edge" product="Plex Web" device="Windows" machineIdentifier="v3y8sn5z993" />
       </Video>`,
      parseRoomMap(MAP)
    );
    expect(s.room).toBe("Piano Room");
    expect(s.player).toBe("Microsoft Edge");
  });

  test("with no map configured every session is roomless, and nothing throws", async () => {
    const { parsePlexSessions, parseRoomMap } = await import("../server/routes/plex.js");
    const [s] = parsePlexSessions(
      `<Video title="X" thumb="/t"><Player title="Apple TV" machineIdentifier="a" /></Video>`,
      parseRoomMap(undefined)
    );
    expect(s.room).toBeNull();
    expect(s.player).toBe("Apple TV");
  });
});

test.describe("routines (Phase 8 behavioural learning)", () => {
  // On-device aggregate store. Cold start degrades to an object, never an error;
  // a PUT round-trips; a bad body is a JSON 400 (never an HTML error page).
  test("GET /api/routines returns { routines: object }", async ({ request }) => {
    const { body } = await expectJson(request, "/api/routines");
    expect(typeof body.routines).toBe("object");
    expect(Array.isArray(body.routines)).toBe(false);
  });

  test("PUT then GET round-trips the aggregate blob", async ({ request }) => {
    const marker = { wake: { weekday: { n: 6, mean: 421, variance: 9 } } };
    await expectJson(request, "/api/routines", { method: "put", data: { routines: marker } });
    const { body } = await expectJson(request, "/api/routines");
    expect(body.routines.wake.weekday.mean).toBe(421);
  });

  test("PUT with a non-object body is a JSON 400", async ({ request }) => {
    const { body } = await expectJson(request, "/api/routines", {
      method: "put",
      data: { routines: [1, 2, 3] },
      statuses: [400]
    });
    expect(body).toHaveProperty("error");
  });
});

test.describe("depth census", () => {
  /* On-device depth tallies (server/routes/census.js). Cold start degrades to
     an empty object, a delta ADDS rather than replaces, and every malformed
     body is a JSON 400 — never an HTML error page, and never a silent accept
     that corrupts a number nobody is watching.

     A synthetic far-future day so these never distort a real reading and never
     get pruned out from under themselves: the window drops the OLDEST keys, and
     this one sorts last. */
  const DAY = "2099-12-31";
  const delta = (over = {}) => ({
    day: DAY,
    entries: [1, 0, 0, 0],
    dwellMs: [1000, 0, 0, 0],
    reasons: { boot: 1 },
    ...over
  });

  const readDay = async (request) => {
    const { body } = await expectJson(request, "/api/census/depth");
    return body.census.days?.[DAY]
      ?? { entries: [0, 0, 0, 0], dwellMs: [0, 0, 0, 0], reasons: {}, byDepth: [{}, {}, {}, {}] };
  };

  /** Sum the four cause maps of a stored day back into a flat total. */
  const flat = (maps = []) => {
    const out = {};
    for (const map of maps) {
      for (const [key, n] of Object.entries(map ?? {})) out[key] = (out[key] ?? 0) + n;
    }
    return out;
  };

  test("GET /api/census/depth returns { census: { days: object } }", async ({ request }) => {
    const { body } = await expectJson(request, "/api/census/depth");
    expect(typeof body.census).toBe("object");
    expect(typeof body.census.days).toBe("object");
    expect(Array.isArray(body.census.days)).toBe(false);
  });

  test("a POSTed delta is ADDED to what was already there", async ({ request }) => {
    // Asserted as a difference rather than an absolute, because this file is a
    // running total on whatever box the suite happens to be on — an absolute
    // would pass once and fail on every later run.
    const before = await readDay(request);
    await expectJson(request, "/api/census/depth", { method: "post", data: delta() });
    const after = await readDay(request);

    expect(after.entries[0]).toBe(before.entries[0] + 1);
    expect(after.dwellMs[0]).toBe(before.dwellMs[0] + 1000);
    expect(after.reasons.boot).toBe((before.reasons.boot ?? 0) + 1);
  });

  test("an all-zero delta from a freshly-reloaded page changes nothing", async ({ request }) => {
    const before = await readDay(request);
    await expectJson(request, "/api/census/depth", {
      method: "post",
      data: delta({ entries: [0, 0, 0, 0], dwellMs: [0, 0, 0, 0], reasons: {} })
    });
    const after = await readDay(request);

    expect(after.entries).toEqual(before.entries);
    expect(after.dwellMs).toEqual(before.dwellMs);
  });

  for (const [what, data] of [
    ["a missing day", { entries: [0, 0, 0, 0], dwellMs: [0, 0, 0, 0] }],
    ["a malformed day", { ...delta(), day: "yesterday" }],
    ["the wrong number of depths", { ...delta(), entries: [1, 0, 0] }],
    ["a negative dwell", { ...delta(), dwellMs: [-1, 0, 0, 0] }],
    ["a dwell longer than a day", { ...delta(), dwellMs: [86_400_001, 0, 0, 0] }],
    ["entries that are not numbers", { ...delta(), entries: ["1", 0, 0, 0] }],
    ["reasons as an array", { ...delta(), reasons: ["boot"] }],
    ["byDepth as an object", { ...delta(), byDepth: { 0: { boot: 1 } } }],
    ["byDepth with the wrong number of depths", { ...delta(), byDepth: [{}, {}, {}] }],
    ["byDepth holding an array", { ...delta(), byDepth: [["boot"], {}, {}, {}] }]
  ]) {
    test(`POST rejects ${what} with a JSON 400`, async ({ request }) => {
      const { body } = await expectJson(request, "/api/census/depth", {
        method: "post",
        data,
        statuses: [400]
      });
      expect(body).toHaveProperty("error");
    });
  }

  test("an unnameable cause is dropped, not fatal to the flush it rode in on", async ({ request }) => {
    const before = await readDay(request);
    await expectJson(request, "/api/census/depth", {
      method: "post",
      data: delta({ reasons: { "not a reason!": 3, recede: 2 } })
    });
    const after = await readDay(request);

    expect(after.reasons["not a reason!"]).toBeUndefined();
    expect(after.reasons.recede).toBe((before.reasons.recede ?? 0) + 2); // the rest still landed
    expect(after.entries[0]).toBe(before.entries[0] + 1);
  });

  test("a byDepth delta lands per depth and sums into the flat total", async ({ request }) => {
    const before = await readDay(request);
    await expectJson(request, "/api/census/depth", {
      method: "post",
      data: delta({ reasons: undefined, byDepth: [{ recede: 1 }, {}, { "attention:spread": 3 }, {}] })
    });
    const after = await readDay(request);

    expect(after.byDepth[2]["attention:spread"]).toBe((before.byDepth?.[2]?.["attention:spread"] ?? 0) + 3);
    expect(after.byDepth[0].recede).toBe((before.byDepth?.[0]?.recede ?? 0) + 1);
    // The flat total is derived, so it moves by the same amount.
    expect(after.reasons["attention:spread"]).toBe((before.reasons["attention:spread"] ?? 0) + 3);
  });

  test("a body carrying BOTH shapes is counted once, not twice", async ({ request }) => {
    /* byDepth WINS and the flat field is ignored. A server that added both
       would double every cause in silence, and a doubled counter reads exactly
       like a busy house — there is no wrong pixel to catch it. */
    const before = await readDay(request);
    await expectJson(request, "/api/census/depth", {
      method: "post",
      data: delta({ reasons: { recede: 5 }, byDepth: [{ recede: 5 }, {}, {}, {}] })
    });
    const after = await readDay(request);

    expect(after.reasons.recede).toBe((before.reasons.recede ?? 0) + 5); // not + 10
    expect(after.byDepth[0].recede).toBe((before.byDepth?.[0]?.recede ?? 0) + 5);
  });

  test("a delta with no byDepth is still accepted — that path is the deploy window", async ({ request }) => {
    // The kiosk keeps POSTing the bundle it loaded until something reloads it.
    const before = await readDay(request);
    await expectJson(request, "/api/census/depth", { method: "post", data: delta({ reasons: { recede: 2 } }) });
    const after = await readDay(request);

    expect(after.reasons.recede).toBe((before.reasons.recede ?? 0) + 2);
    // Unattributed: the flat total moved and the attribution did not, which is
    // the honest record of a cause whose depth was never sent.
    expect(flat(after.byDepth).recede ?? 0).toBe(flat(before.byDepth).recede ?? 0);
  });
});

test.describe("feature census", () => {
  /* Which named features are still alive on the wall
     (server/routes/censusFeatures.js, docs/AUGUST-IMPROVEMENTS.md §1). Same
     contract discipline as the depth census above: cold start degrades to an
     empty object, a delta ADDS rather than replaces, and every malformed body
     is a JSON 400 — never an HTML error page, and never a silent accept.

     A synthetic far-future day for the same two reasons: it never distorts a
     real reading, and the window prunes the OLDEST keys so this one sorts last
     and cannot be dropped out from under itself. */
  const DAY = "2099-12-31";
  const KEY = "attn:spec_contract:offered";
  const delta = (over = {}) => ({ day: DAY, counts: { [KEY]: 1 }, ...over });

  const readDay = async (request) => {
    const { body } = await expectJson(request, "/api/census/features");
    return body.census.days?.[DAY] ?? {};
  };

  test("GET returns { census: { days, seen, roster }, report }", async ({ request }) => {
    const { body } = await expectJson(request, "/api/census/features");
    expect(typeof body.census.days).toBe("object");
    expect(typeof body.census.seen).toBe("object");
    expect(Array.isArray(body.census.roster)).toBe(true);
    // The report is the whole point of the route — raw counts and a suggestion
    // to diff them by hand is what this is replacing.
    expect(Array.isArray(body.report.dead)).toBe(true);
    expect(Array.isArray(body.report.silent)).toBe(true);
    expect(Array.isArray(body.report.offeredNeverShown)).toBe(true);
    expect(typeof body.report.today).toBe("string");
  });

  test("a POSTed delta is ADDED to what was already there", async ({ request }) => {
    // A difference rather than an absolute: this file is a running total on
    // whatever box the suite happens to be on, so an absolute would pass once
    // and fail on every later run.
    const before = await readDay(request);
    await expectJson(request, "/api/census/features", { method: "post", data: delta() });
    const after = await readDay(request);
    expect(after[KEY]).toBe((before[KEY] ?? 0) + 1);
  });

  test("an empty delta from a freshly-reloaded page changes nothing", async ({ request }) => {
    const before = await readDay(request);
    await expectJson(request, "/api/census/features", { method: "post", data: delta({ counts: {} }) });
    expect(await readDay(request)).toEqual(before);
  });

  test("the roster is remembered, and a later flush cannot shrink it", async ({ request }) => {
    await expectJson(request, "/api/census/features", {
      method: "post", data: delta({ counts: {}, roster: ["attn:spec_contract"] })
    });
    await expectJson(request, "/api/census/features", { method: "post", data: delta({ counts: {} }) });
    const { body } = await expectJson(request, "/api/census/features");
    // ⚠ Without a remembered roster the report can never say "dead" — a key
    // that fires zero times and a key that does not exist are the same file.
    expect(body.census.roster).toContain("attn:spec_contract");
  });

  test("`seen` records a first and last day outside the 30-day window", async ({ request }) => {
    await expectJson(request, "/api/census/features", { method: "post", data: delta() });
    const { body } = await expectJson(request, "/api/census/features");
    expect(body.census.seen[KEY]).toMatchObject({ first: expect.any(String), last: DAY });
  });

  test("the report carries the AGE of the census, not just its verdict", async ({ request }) => {
    await expectJson(request, "/api/census/features", { method: "post", data: delta() });
    const { body } = await expectJson(request, "/api/census/features");
    /* ⚠ Without these four fields "dead" is unreadable, and the live wall proved
       it: nine minutes after the flag flip the report said `dead: 71` of a
       73-key roster, because nothing recorded when counting began. `notYetSeen`
       is the honest observation; `dead` is the verdict, withheld until the
       census has watched for `deadDays`. */
    expect(body.census.since).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(body.report.since).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(typeof body.report.observedDays).toBe("number");
    expect(typeof body.report.deadReady).toBe("boolean");
    expect(Array.isArray(body.report.notYetSeen)).toBe(true);
    // A census too young to judge says so instead of indicting the surface.
    if (!body.report.deadReady) expect(body.report.dead).toEqual([]);
  });

  test("deadDays is clamped rather than trusted", async ({ request }) => {
    // Posted first so this holds on a cold box too, not only after the tests
    // above happen to have written the file.
    await expectJson(request, "/api/census/features", { method: "post", data: delta() });
    const { body } = await expectJson(request, "/api/census/features?deadDays=abc");
    expect(body.report.deadDays).toBe(7);
    // 0 is the deliberate escape hatch: judge now, I know what this file is.
    const { body: b2 } = await expectJson(request, "/api/census/features?deadDays=0");
    expect(b2.report).toMatchObject({ deadDays: 0, deadReady: true });
  });

  test("silentDays is clamped rather than trusted", async ({ request }) => {
    const { body } = await expectJson(request, "/api/census/features?silentDays=abc");
    expect(body.report.silentDays).toBe(14);
    const { body: b2 } = await expectJson(request, "/api/census/features?silentDays=7");
    expect(b2.report.silentDays).toBe(7);
  });

  for (const [what, data] of [
    ["a missing day", { counts: {} }],
    ["a malformed day", { ...delta(), day: "yesterday" }],
    ["counts as an array", { ...delta(), counts: [1, 2] }],
    ["a roster that is not an array", { ...delta(), roster: "attn:bom" }]
  ]) {
    test(`POST rejects ${what} with a JSON 400`, async ({ request }) => {
      const { body } = await expectJson(request, "/api/census/features", { method: "post", data, statuses: [400] });
      expect(body).toHaveProperty("error");
    });
  }

  test("an unnameable key is dropped, not fatal to the flush it rode in on", async ({ request }) => {
    const before = await readDay(request);
    await expectJson(request, "/api/census/features", {
      method: "post",
      data: delta({ counts: { "not a key!": 3, [KEY]: 2, "attn:x:offered": "2" } })
    });
    const after = await readDay(request);

    expect(after["not a key!"]).toBeUndefined();
    expect(after["attn:x:offered"]).toBeUndefined();   // a string is not a count
    expect(after[KEY]).toBe((before[KEY] ?? 0) + 2);   // the rest still landed
  });
});

test.describe("delight budgets (Phase 10 personality)", () => {
  // On-device budget store. Cold start degrades to an object, never an error; a
  // PUT round-trips; a bad body is a JSON 400 (never an HTML error page).
  test("GET /api/delight returns { budgets: object }", async ({ request }) => {
    const { body } = await expectJson(request, "/api/delight");
    expect(typeof body.budgets).toBe("object");
    expect(Array.isArray(body.budgets)).toBe(false);
  });

  test("PUT then GET round-trips the budgets blob", async ({ request }) => {
    const marker = { "christmas-eve": "xmas:2026" };
    await expectJson(request, "/api/delight", { method: "put", data: { budgets: marker } });
    const { body } = await expectJson(request, "/api/delight");
    expect(body.budgets["christmas-eve"]).toBe("xmas:2026");
  });

  test("PUT with a non-object body is a JSON 400", async ({ request }) => {
    const { body } = await expectJson(request, "/api/delight", {
      method: "put",
      data: { budgets: [1, 2, 3] },
      statuses: [400]
    });
    expect(body).toHaveProperty("error");
  });
});

test.describe("memories (Phase 9 memory engine)", () => {
  // Authored-memory loader — read-only, on-device. Cold start (no directory, or
  // no files) degrades to an empty list, never an error or an HTML page.
  test("GET /api/memories returns { memories: array }", async ({ request }) => {
    const { body } = await expectJson(request, "/api/memories");
    expect(Array.isArray(body.memories)).toBe(true);
    for (const m of body.memories) {
      expect(typeof m.id).toBe("string"); // every returned entry is identified
    }
  });

  // Portal write path (Memory Studio). Writes are confined to authored.json; the
  // round-trip cleans up its own entry so a repo/CI run leaves no residue.
  test("POST rejects an entry with no photo (JSON 400)", async ({ request }) => {
    const { body } = await expectJson(request, "/api/memories", {
      method: "post",
      data: { title: "no photo here" },
      statuses: [400]
    });
    expect(body).toHaveProperty("error");
  });

  test("POST → GET → DELETE round-trips one authored memory", async ({ request }) => {
    const id = `test-studio-${Date.now()}`;
    const { body: saved } = await expectJson(request, "/api/memories", {
      method: "post",
      data: {
        id,
        title: "a test memory",
        photos: [{ immich: "b55feb89-5cbd-4e94-a9eb-613fc351634b" }],
        date: "2016-07-14",
        tags: ["winter", "grey"],
        sensitivity: "normal"
      }
    });
    expect(saved.ok).toBe(true);
    expect(saved.entry.id).toBe(id);

    const { body: after } = await expectJson(request, "/api/memories");
    expect(after.memories.some((m) => m.id === id)).toBe(true);

    const { body: del } = await expectJson(request, `/api/memories/${id}`, { method: "delete" });
    expect(del.ok).toBe(true);

    const { body: gone } = await expectJson(request, "/api/memories");
    expect(gone.memories.some((m) => m.id === id)).toBe(false);
  });

  test("POST without an id derives one from the title (never the string 'undefined')", async ({ request }) => {
    const { body } = await expectJson(request, "/api/memories", {
      method: "post",
      data: {
        title: "a slugged title here",
        photos: [{ immich: "b55feb89-5cbd-4e94-a9eb-613fc351634b" }]
      }
    });
    expect(body.entry.id).not.toBe("undefined");
    expect(body.entry.id).toMatch(/^a-slugged-title-here-/); // title slug + unique suffix
    await request.delete(`/api/memories/${body.entry.id}`); // clean up
  });

  test("DELETE of an unknown id is a JSON 404", async ({ request }) => {
    const { body } = await expectJson(request, "/api/memories/no-such-entry-xyz", {
      method: "delete",
      statuses: [404]
    });
    expect(body).toHaveProperty("error");
  });
});

// House knowledge base (docs/design/VAULT.md). Read-only: the vault's write path
// is Obsidian, so there is nothing to round-trip here. VAULT_ENABLED=1 is set by
// playwright.config.js; data/vault/ does not exist on a test machine, so this
// covers the COLD START — the same state the Pi is in before the vault is
// cloned, and the one that must degrade to empty rather than crash.
test.describe("vault (house knowledge base)", () => {
  test("GET /api/vault/status reports counts, never content", async ({ request }) => {
    const { body } = await expectJson(request, "/api/vault/status");
    expect(typeof body.notes).toBe("number");
    expect(body.notes).toBeGreaterThanOrEqual(0);
    // null before the first index pass, an ISO string after it — never absent.
    expect(body.indexedAt === null || typeof body.indexedAt === "string").toBe(true);
    // The status route is LAN-safe precisely because it leaks nothing.
    expect(body).not.toHaveProperty("body");
    expect(body).not.toHaveProperty("notesList");
  });

  test("GET /api/vault/search returns { query, notes: array }", async ({ request }) => {
    const { body } = await expectJson(request, "/api/vault/search?q=tasmania");
    expect(body.query).toBe("tasmania");
    expect(Array.isArray(body.notes)).toBe(true);
    for (const n of body.notes) {
      expect(typeof n.id).toBe("string");
      expect(typeof n.title).toBe("string");
      expect(Array.isArray(n.tags)).toBe(true);
    }
  });

  // A 400 rather than a 403 is the assertion that matters: it proves the request
  // got PAST loopbackOnly and into the handler. The test client is itself
  // loopback, so the 403-from-LAN leg is proved live on the Pi, exactly as the
  // cost routes were (see the security middleware block above).
  test("GET /api/vault/search with no q is a JSON 400, not a 403", async ({ request }) => {
    const { body } = await expectJson(request, "/api/vault/search", { statuses: [400] });
    expect(body).toHaveProperty("error");
  });

  test("a query matching nothing is an empty list, not an error", async ({ request }) => {
    const { body } = await expectJson(request, "/api/vault/search?q=zzzznotathing");
    expect(body.notes).toEqual([]);
  });
});

test.describe("immich photo source (Phase 9.5)", () => {
  // Read-only proxy. With no IMMICH_URL/KEY (the test machine) every endpoint
  // degrades to empty/404 — never a 500-to-HTML page, never a crash.
  test("GET /api/immich/on-this-day returns { assets: array }", async ({ request }) => {
    const { body } = await expectJson(request, "/api/immich/on-this-day");
    expect(Array.isArray(body.assets)).toBe(true);
  });

  /* The V3 archive's pool, brought onto the same internal/public split the
     daily set has had since the motion work landed. Measured on the live
     library 2026-09-18: 57 assets, 27 of them Live Photos — so this route,
     not the daily set, is where most of the house's motion actually is.

     ⚠⚠ THESE THREE ARE SHAPE GUARDS, NOT THE TEST. With no IMMICH_URL/KEY —
     every test machine — each route answers `{ assets: [] }` and every loop
     below iterates zero times, which passes against the unstripped code too.
     The assertion with teeth is the pure-function pair in immich.spec.js
     ("the pool motion knob, and the strip..."), over a fixture that genuinely
     carries a motion id. If you are here to prove the strip works, inject the
     defect THERE — it will stay green here. */
  test("GET /api/immich/on-this-day never leaks the internal motion id", async ({ request }) => {
    const { body } = await expectJson(request, "/api/immich/on-this-day");
    for (const a of body.assets) {
      expect(a).not.toHaveProperty("motionId");
      if ("motion" in a) expect(typeof a.motion).toBe("boolean");
      if ("motionPending" in a) expect(typeof a.motionPending).toBe("boolean");
      if (a.motion === true) expect(a.motionPending).toBe(false);
    }
  });

  test("GET /api/immich/random never leaks the internal motion id", async ({ request }) => {
    const { body } = await expectJson(request, "/api/immich/random?count=5");
    for (const a of body.assets) expect(a).not.toHaveProperty("motionId");
  });

  test("GET /api/immich/browse never leaks the internal motion id", async ({ request }) => {
    const { body } = await expectJson(
      request,
      "/api/immich/browse?after=2016-07-01T00:00:00.000Z&before=2016-08-01T00:00:00.000Z"
    );
    for (const a of body.assets) expect(a).not.toHaveProperty("motionId");
  });

  test("GET /api/immich/random returns { assets: array }", async ({ request }) => {
    const { body } = await expectJson(request, "/api/immich/random?count=5");
    expect(Array.isArray(body.assets)).toBe(true);
  });

  test("GET /api/immich/browse without after/before is a JSON 400", async ({ request }) => {
    // Params are validated before the config check, so the contract holds even
    // on a machine with no Immich configured.
    const { body } = await expectJson(request, "/api/immich/browse", { statuses: [400] });
    expect(body).toHaveProperty("error");
  });

  test("GET /api/immich/browse with a valid window returns { assets: array }", async ({ request }) => {
    const { body } = await expectJson(
      request,
      "/api/immich/browse?after=2016-07-01T00:00:00.000Z&before=2016-08-01T00:00:00.000Z"
    );
    expect(Array.isArray(body.assets)).toBe(true);
  });

  test("GET /api/immich/asset/:id/thumb rejects a non-UUID id with a JSON 400", async ({ request }) => {
    const { body } = await expectJson(request, "/api/immich/asset/not-a-uuid/thumb", { statuses: [400] });
    expect(body).toHaveProperty("error");
  });

  test("GET /api/immich/asset/:id/thumb for a well-formed id is image, 404, or 502 — never HTML", async ({ request }) => {
    const res = await request.get("/api/immich/asset/b55feb89-5cbd-4e94-a9eb-613fc351634b/thumb");
    expect([200, 404, 502]).toContain(res.status());
    const ct = res.headers()["content-type"] || "";
    expect(ct.startsWith("image/") || ct.includes("application/json")).toBe(true);
  });

  // Live Photo motion parts (features.ambientArchiveMotion). The clip is
  // transcoded overnight to local disk; this route only ever serves a finished
  // file.
  test("GET /api/immich/asset/:id/clip rejects a non-UUID id with a JSON 400", async ({ request }) => {
    const { body } = await expectJson(request, "/api/immich/asset/not-a-uuid/clip", { statuses: [400] });
    expect(body).toHaveProperty("error");
  });

  // ⚠ Note what is NOT in this status set: 502. /thumb above allows one because
  // it may fetch from Immich on a miss. /clip never reaches Immich at all — a
  // lazy fetch here would wake a sleeping Synology mid-rotation to serve a 3s
  // clip. That difference is the "never fetch on the render path" decision,
  // encoded as a contract rather than left as a comment.
  test("GET /api/immich/asset/:id/clip is video or 404 — never HTML, never 502", async ({ request }) => {
    const res = await request.get("/api/immich/asset/b55feb89-5cbd-4e94-a9eb-613fc351634b/clip");
    expect([200, 404]).toContain(res.status());
    const ct = res.headers()["content-type"] || "";
    expect(ct.startsWith("video/") || ct.includes("application/json")).toBe(true);
  });

  test("GET /api/immich/asset/:id/clip honours a Range request", async ({ request }) => {
    const res = await request.get("/api/immich/asset/b55feb89-5cbd-4e94-a9eb-613fc351634b/clip", {
      headers: { Range: "bytes=0-99" }
    });
    expect([206, 404, 416]).toContain(res.status());
    if (res.status() === 206) expect(res.headers()["content-range"]).toBeTruthy();
  });

  // Daily Memories — the frozen per-day set. With no Immich configured it degrades
  // to { date, photos: [] } (the client then falls back to the random blend).
  test("GET /api/immich/daily-set returns { date, photos: array }", async ({ request }) => {
    const { body } = await expectJson(request, "/api/immich/daily-set");
    expect(typeof body.date).toBe("string");
    expect(Array.isArray(body.photos)).toBe(true);
  });

  // The internal/public split. `motionId` is what the overnight transcoder reads
  // off the frozen set on disk; the browser gets `motion`, a boolean that means
  // "a playable clip is on local disk right now" — a stat(), not a claim Immich
  // made. Every failure (NAS asleep, HEVC source, no ffmpeg, encode failed,
  // clip pruned) collapses into false, so the client cannot request a 404.
  test("GET /api/immich/daily-set never leaks the internal motion id", async ({ request }) => {
    const { body } = await expectJson(request, "/api/immich/daily-set");
    for (const p of body.photos) {
      expect(p).not.toHaveProperty("motionId");
      if ("motion" in p) expect(typeof p.motion).toBe("boolean");
    }
  });

  // The other half of that boolean. `motion: false` alone cannot tell the client
  // whether a clip is coming or was never going to exist — and the one response
  // that seeds the client's day-stable pool is the response that BUILDS the day's
  // set, which is guaranteed to precede its own transcode. `motionPending` is
  // what makes asking again worthwhile, so the two must never both be true:
  // a clip that is on disk is not pending.
  test("GET /api/immich/daily-set marks an unfinished clip pending, never a finished one", async ({ request }) => {
    const { body } = await expectJson(request, "/api/immich/daily-set");
    for (const p of body.photos) {
      expect(typeof p.motionPending).toBe("boolean");
      if (p.motion === true) expect(p.motionPending).toBe(false);
    }
  });

  test("GET /api/immich/map without lat/lng is a JSON 400", async ({ request }) => {
    // Coordinates are validated before the key check, so the contract holds on any
    // machine (with or without MAP_API_KEY).
    const { body } = await expectJson(request, "/api/immich/map", { statuses: [400] });
    expect(body).toHaveProperty("error");
  });

  test("GET /api/immich/map with valid coords is image, 404 (no key), or 502 — never HTML", async ({ request }) => {
    const res = await request.get("/api/immich/map?lat=35.0116&lng=135.7681");
    expect([200, 404, 502]).toContain(res.status());
    const ct = res.headers()["content-type"] || "";
    expect(ct.startsWith("image/") || ct.includes("application/json")).toBe(true);
  });
});

test.describe("home assistant", () => {
  test("GET /api/ha/health", async ({ request }) => {
    const { body } = await expectJson(request, "/api/ha/health");
    expect(body.ok).toBe(true);
    expect(typeof body.enabled).toBe("boolean");
    expect(typeof body.connected).toBe("boolean");
  });

  test("GET /api/ha/snapshot", async ({ request }) => {
    const { status, body } = await expectJson(request, "/api/ha/snapshot", { statuses: [200, 502] });
    if (status === 502) expect(body.error.code).toBe("HA_UNAVAILABLE");
  });
});

/* The list write lane (docs/AUGUST-IMPROVEMENTS.md §3) — the only routes in the
   tree that change the HOUSEHOLD's state rather than the dashboard's.

   ⚠ WHAT THIS ASSERTS IS THE SHIPPED STATE: VOICE_LIST_WRITES is unset here, as
   it is in the repo and on any box nobody has deliberately armed, and the whole
   lane answers 403. That is the contract worth pinning — a router mounted
   unconditionally is only safe if the guard is, and a test that armed the env
   first would prove the writes work while proving nothing about the default
   every other machine runs. */
test.describe("list writes", () => {
  const WRITES = [
    ["post", "/api/lists/shopping/items", { item: "contract test" }],
    ["post", "/api/lists/household/items", { item: "contract test" }],
    ["post", "/api/lists/shopping/items/complete", { item: "contract test" }],
    ["delete", "/api/lists/shopping/items", { item: "contract test" }],
    ["post", "/api/lists/undo", {}]
  ];

  test("GET /api/lists reports the lane disabled and names both lists", async ({ request }) => {
    const { body } = await expectJson(request, "/api/lists");
    expect(body.enabled).toBe(false);
    expect(Object.keys(body.lists).sort()).toEqual(["household", "shopping"]);
    // The labels are what the wall says out loud, so they belong to the server
    // rather than to a string in the browser that could drift from the entity.
    expect(body.lists.shopping.label).toBe("shopping list");
  });

  for (const [method, path, data] of WRITES) {
    test(`${method.toUpperCase()} ${path} is inert until the box arms it`, async ({ request }) => {
      const res = await request[method](path, { data });
      expect(res.status(), `${path} was reachable with VOICE_LIST_WRITES unset`).toBe(403);
      expect((await res.json()).error).toContain("not enabled");
    });
  }

  test("an unknown list is refused before anything is written", async ({ request }) => {
    // Belt and braces with the 403 above: whichever guard runs first, an entity
    // id in the path must never resolve to a list. The two personal lists in
    // this house are the reason (todo.greg, todo.brett).
    const res = await request.post("/api/lists/todo.greg/items", { data: { item: "contract test" } });
    expect([400, 403]).toContain(res.status());
  });
});

/* The calendar write lane (services/calendarWrite.js) — the same shipped-state
   contract as the lists above: VOICE_CALENDAR_WRITES is unset here, so nothing
   can reach iCloud, and that default is what is pinned. */
test.describe("calendar writes", () => {
  for (const [path, data] of [
    ["/api/calendar/events", { title: "contract test", date: "2099-12-31" }],
    ["/api/calendar/events/undo", {}]
  ]) {
    test(`POST ${path} is inert until the box arms it`, async ({ request }) => {
      const res = await request.post(path, { data });
      expect(res.status(), `${path} was reachable with VOICE_CALENDAR_WRITES unset`).toBe(403);
      expect((await res.json()).error).toContain("not enabled");
    });
  }
});

test.describe("ai + tts", () => {
  test("POST /api/tts/speak without text is a JSON 400", async ({ request }) => {
    const { body } = await expectJson(request, "/api/tts/speak", {
      method: "post",
      data: {},
      statuses: [400]
    });
    expect(body).toHaveProperty("error");
  });

  // S1: unbounded text is unbounded synthesis cost and SD-card writes. Every
  // real line (alert, briefing, concierge reply) is well under 400 chars.
  test("POST /api/tts/speak rejects text over the length cap", async ({ request }) => {
    const { body } = await expectJson(request, "/api/tts/speak", {
      method: "post",
      data: { text: "a".repeat(401) },
      statuses: [400]
    });
    expect(body.error).toContain("400 characters");
  });

  // M2 converted the cache read from existsSync + readFileSync to a single
  // async readFile. This pins the behaviour that conversion had to preserve:
  // a hit is served verbatim, from disk, with no upstream involved (KOKORO_URL
  // is stubbed unreachable, so a miss here could not return audio at all).
  test("POST /api/tts/speak serves a cache hit from disk", async ({ request }) => {
    const text = `cache hit contract probe ${Date.now()}`;
    const speed = 1.25;
    const key = createHash("sha256").update(`${text}::${speed}`).digest("hex");
    const cacheDir = path.join(REPO_ROOT, "server", "tts-cache");
    const cachePath = path.join(cacheDir, `${key}.wav`);
    // Not real audio — the route is a byte pipe and never parses the WAV.
    const payload = Buffer.from("RIFF....WAVEfmt cache-hit-probe");

    await mkdir(cacheDir, { recursive: true });
    await writeFile(cachePath, payload);
    try {
      const res = await request.post("/api/tts/speak", { data: { text, rate: speed } });
      expect(res.status()).toBe(200);
      expect(res.headers()["content-type"]).toContain("audio/wav");
      expect(Buffer.from(await res.body()).equals(payload)).toBe(true);
    } finally {
      await rm(cachePath, { force: true });
    }
  });

  test("a cache hit refreshes the entry's mtime, so eviction is least-recently-USED", async ({ request }) => {
    // The prune evicts on age, and mtime only moves on WRITE. Without a touch
    // on read, the doorbell lines — pre-warmed once at boot and thereafter only
    // ever read — were deleted on day 15 no matter how often they rang, and a
    // kiosk up longer than a fortnight then waited ~10-17s on live synthesis
    // at the front door. This asserts the touch actually happens.
    const text = `mtime refresh probe ${Date.now()}`;
    const speed = 1.25;
    const key = createHash("sha256").update(`${text}::${speed}`).digest("hex");
    const cacheDir = path.join(REPO_ROOT, "server", "tts-cache");
    const cachePath = path.join(cacheDir, `${key}.wav`);
    const payload = Buffer.from("RIFF....WAVEfmt mtime-probe");

    await mkdir(cacheDir, { recursive: true });
    await writeFile(cachePath, payload);

    // Age the entry to 20 days — comfortably past the 14-day ceiling.
    const stale = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000);
    await utimes(cachePath, stale, stale);
    const before = (await stat(cachePath)).mtimeMs;

    try {
      const res = await request.post("/api/tts/speak", { data: { text, rate: speed } });
      expect(res.status()).toBe(200);

      // The touch is fire-and-forget so the reply never waits on it.
      await expect
        .poll(async () => (await stat(cachePath)).mtimeMs, { timeout: 5000 })
        .toBeGreaterThan(before);

      const after = (await stat(cachePath)).mtimeMs;
      expect(Date.now() - after, "entry is still older than the 14-day ceiling").toBeLessThan(60_000);
    } finally {
      await rm(cachePath, { force: true });
    }
  });

  test("POST /api/ai/brief answers with a summary key (AI stubbed off)", async ({ request }) => {
    const { body } = await expectJson(request, "/api/ai/brief", {
      method: "post",
      data: { type: "concierge", time: "6pm" },
      statuses: [200, 502]
    });
    expect(body).toHaveProperty("summary");
  });

  /* An unknown type is a 400 — it used to be a full morning briefing. The route
     read `SYSTEM_PROMPTS[body.type] ? body.type : "morning"`, so a caller naming
     a type that does not exist was indistinguishable from one naming none, and
     `{ type: "insight" }` put a model refusal on the wall that opened "I need
     the actual time, day of the week, and season to give you a proper briefing"
     — with nobody having asked for a briefing. */
  test("POST /api/ai/brief rejects an unknown type instead of briefing", async ({ request }) => {
    const { body } = await expectJson(request, "/api/ai/brief", {
      method: "post",
      data: { type: "insight", text: "Bins go out tonight" },
      statuses: [400]
    });
    expect(body).toHaveProperty("error");
    expect(body.summary).toBeNull();
    // The message must name the real options, or the next caller guesses again.
    expect(body.error).toContain("concierge");
  });

  // Naming no type at all is a different statement from naming a wrong one, and
  // keeps its documented "morning" default — the three real callers all send one.
  test("POST /api/ai/brief still defaults to morning when no type is given", async ({ request }) => {
    const { body } = await expectJson(request, "/api/ai/brief", {
      method: "post",
      data: { time: "Thursday afternoon, 4:26 pm, winter in Brisbane" },
      statuses: [200, 502]
    });
    expect(body).toHaveProperty("summary");
  });

  // Phase 4 voice lanes (docs/vision/phase-4-voice.md). Assist proxies text to
  // HA's conversation API (502 when HA is down/misconfigured); converse is the
  // Claude house-voice (502 with reply:null when both AI upstreams are out,
  // which is the stubbed test environment). Text-only — no audio endpoints.
  test("POST /api/voice/assist without text is a JSON 400", async ({ request }) => {
    const { body } = await expectJson(request, "/api/voice/assist", {
      method: "post",
      data: {},
      statuses: [400]
    });
    expect(body).toHaveProperty("error");
  });

  test("POST /api/voice/assist answers the lane contract", async ({ request }) => {
    const { status, body } = await expectJson(request, "/api/voice/assist", {
      method: "post",
      data: { text: "hello" },
      statuses: [200, 502]
    });
    expect(typeof body.handled).toBe("boolean");
    expect(body).toHaveProperty("speech");
    if (status === 502) expect(body.handled).toBe(false);
  });

  test("POST /api/voice/converse without text is a JSON 400", async ({ request }) => {
    const { body } = await expectJson(request, "/api/voice/converse", {
      method: "post",
      data: {},
      statuses: [400]
    });
    expect(body).toHaveProperty("error");
  });

  // Also the flag-off contract for the tool lane (VOICE_TOOLS_ENABLED unset here):
  // no `tools` key is sent and the shape is unchanged. The loop itself cannot be
  // covered from this suite — ANTHROPIC_API_KEY is stubbed to "" in
  // playwright.config.js, so the Claude leg never runs. What decides whether a
  // tool call is ALLOWED is pure and covered in tests/voice-tools.spec.js instead.
  test("POST /api/voice/converse answers with a reply key (AI stubbed off)", async ({ request }) => {
    const { body } = await expectJson(request, "/api/voice/converse", {
      method: "post",
      data: { text: "hello there", history: [] },
      statuses: [200, 502]
    });
    expect(body).toHaveProperty("reply");
  });

  // Mic-bridge transcript injection (project-voice-mic-bridge): the on-device
  // wake/STT agent POSTs the finished transcript here (loopback only); the
  // server fans it out over /api/voice/stream to the kiosk. Audio never reaches
  // the server — text only. Tests run from loopback so they clear the guard.
  test("POST /api/voice/transcript without text is a JSON 400", async ({ request }) => {
    const { body } = await expectJson(request, "/api/voice/transcript", {
      method: "post",
      data: {},
      statuses: [400]
    });
    expect(body).toHaveProperty("error");
  });

  test("POST /api/voice/transcript accepts a transcript from loopback", async ({ request, voiceBus }) => {
    const { status, body } = await expectJson(request, "/api/voice/transcript", {
      method: "post",
      data: { text: "what time is it" },
      statuses: [200]
    });
    expect(status).toBe(200);
    expect(body).toHaveProperty("ok", true);
  });

  // Microphone LEVEL, not audio — the guardrail is unchanged: no audio ever
  // reaches this server. The level feeds the listening light so the rim
  // responds to the real room rather than to a timer.
  test("POST /api/voice/level accepts an rms frame and answers 204 with no body", async ({ request }) => {
    const res = await request.post("/api/voice/level", { data: { rms: 1840 } });
    // 204 deliberately: this is a ~12.5Hz hot path, so it returns no body at all.
    expect(res.status()).toBe(204);
    expect((await res.body()).length).toBe(0);
  });

  test("POST /api/voice/level rejects a missing or nonsense rms", async ({ request }) => {
    for (const data of [{}, { rms: "loud" }, { rms: -1 }, { rms: null }]) {
      const res = await request.post("/api/voice/level", { data });
      expect(res.status(), `accepted junk: ${JSON.stringify(data)}`).toBe(400);
      expect(await res.json()).toHaveProperty("error");
    }
  });

  test("a level frame reaches /api/voice/stream as a voice_level event", async ({ request }) => {
    // Prove the fan-out END TO END. A client listening for an event nothing
    // emits is precisely the silent no-op this route exists to fix, and only a
    // real subscriber can show the frame actually arrives.
    //
    // Raw node http rather than the request fixture: an SSE response never
    // ends, so awaiting its body simply times out.
    const http = await import("node:http");
    let posted;
    const received = await new Promise((resolve, reject) => {
      const req = http.get(`${TEST_ORIGIN}/api/voice/stream`, (res) => {
        let buf = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          buf += chunk;
          if (buf.includes("event: voice_level")) {
            req.destroy();
            resolve(buf);
          }
        });
      });
      req.on("error", (err) => { if (err.code !== "ECONNRESET") reject(err); });
      setTimeout(() => { req.destroy(); resolve(buf_fallback()); }, 6000);
      function buf_fallback() { return "TIMEOUT"; }
      // Post once the subscriber is definitely attached.
      setTimeout(() => { posted = request.post("/api/voice/level", { data: { rms: 2222 } }); }, 500);
    });

    await settle(posted);

    expect(received, "no voice_level frame reached the SSE subscriber").not.toBe("TIMEOUT");
    expect(received).toContain("event: voice_level");
    expect(received).toContain('"rms":2222');
  });

  /* ── Half duplex ─────────────────────────────────────────────────────────
     The kiosk's mic hears its own speakers. On 2026-08-08 the wake agent
     transcribed the dashboard's replies back into this very pipeline and the
     house answered itself. Two facts have to cross the wire for that to stop:
     the page saying "I am talking", and the agent saying "stop talking".     */

  test("POST /api/voice/speaking rejects anything that is not a boolean", async ({ request }) => {
    // Truthiness would be a disaster here: "false" and 0 are both things a
    // caller sends by accident, and either one silently inverts the gate —
    // muting the microphone for good, or never gating it at all.
    for (const data of [{}, { speaking: "true" }, { speaking: 1 }, { speaking: null }]) {
      const res = await request.post("/api/voice/speaking", { data });
      expect(res.status(), `${JSON.stringify(data)} was accepted`).toBe(400);
      expect((await res.json()).error).toBeTruthy();
    }
  });

  /* ⚠ The three tests that WRITE the speaking state hold `voiceBus`. It is one
     process-wide value on a server every worker shares, so a parallel
     `speaking:false` lands between another test's `true` and its connect —
     measured 2026-09-23: 1 of 3 failed at --repeat-each=3 with two workers, 3/3
     green with one, and once in a full pre-push run. */
  test("POST /api/voice/speaking accepts a boolean and answers 204 with no body", async ({ request, voiceBus }) => {
    for (const speaking of [true, false]) {
      const res = await request.post("/api/voice/speaking", { data: { speaking } });
      expect(res.status()).toBe(204);
      expect(await res.text()).toBe("");
    }
  });

  test("POST /api/voice/barge-in is accepted from loopback", async ({ request, voiceBus }) => {
    const { status, body } = await expectJson(request, "/api/voice/barge-in", { method: "post", data: {} });
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
  });

  test("the agent stream states the CURRENT speaking state on connect", async ({ request, voiceBus }) => {
    // The agent reconnects after every deploy. A subscriber that learns
    // nothing until the next CHANGE sits on a stale default through whatever
    // is already playing as it connects — which is the exact window the fix
    // exists to cover.
    await request.post("/api/voice/speaking", { data: { speaking: true } });
    const http = await import("node:http");
    const received = await new Promise((resolve) => {
      const req = http.get(`${TEST_ORIGIN}/api/voice/stream?agent=1`, (res) => {
        let buf = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          buf += chunk;
          if (buf.includes("event: voice_speaking")) { req.destroy(); resolve(buf); }
        });
      });
      req.on("error", () => resolve("TIMEOUT"));
      setTimeout(() => { req.destroy(); resolve("TIMEOUT"); }, 6000);
    });
    await request.post("/api/voice/speaking", { data: { speaking: false } }); // leave it clear

    expect(received, "the agent stream said nothing on connect").not.toBe("TIMEOUT");
    expect(received).toContain("event: voice_speaking");
    expect(received).toContain('"speaking":true');
  });

  test("the agent stream carries speaking and NOT the level firehose", async ({ request, voiceBus }) => {
    // ~12.5 level frames a second, pushed at the process that generated them.
    // Harmless-looking, and the reason this route takes a flavour at all.
    const http = await import("node:http");
    let posted;
    const received = await new Promise((resolve) => {
      const req = http.get(`${TEST_ORIGIN}/api/voice/stream?agent=1`, (res) => {
        let buf = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          buf += chunk;
          if (buf.includes('"speaking":true')) { req.destroy(); resolve(buf); }
        });
      });
      req.on("error", () => resolve("TIMEOUT"));
      setTimeout(() => { req.destroy(); resolve("TIMEOUT"); }, 6000);
      setTimeout(() => {
        posted = (async () => {
          await request.post("/api/voice/level", { data: { rms: 3333 } });
          await request.post("/api/voice/transcript", { data: { text: "agent stream isolation" } });
          await request.post("/api/voice/speaking", { data: { speaking: true } });
        })();
      }, 500);
    });
    await settle(posted);
    await request.post("/api/voice/speaking", { data: { speaking: false } });

    expect(received, "the agent never saw the speaking change").not.toBe("TIMEOUT");
    expect(received).toContain('"speaking":true');
    expect(received, "the level firehose leaked onto the agent stream").not.toContain("voice_level");
    expect(received, "transcripts leaked onto the agent stream").not.toContain("voice_transcript");
  });

  test("a barge-in reaches the KIOSK stream, which is what silences the page", async ({ request, voiceBus }) => {
    const http = await import("node:http");
    let posted;
    const received = await new Promise((resolve) => {
      const req = http.get(`${TEST_ORIGIN}/api/voice/stream`, (res) => {
        let buf = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          buf += chunk;
          if (buf.includes("event: voice_barge_in")) { req.destroy(); resolve(buf); }
        });
      });
      req.on("error", () => resolve("TIMEOUT"));
      setTimeout(() => { req.destroy(); resolve("TIMEOUT"); }, 6000);
      setTimeout(() => { posted = request.post("/api/voice/barge-in", { data: {} }); }, 500);
    });
    await settle(posted);

    expect(received, "no voice_barge_in frame reached the kiosk").not.toBe("TIMEOUT");
    expect(received).toContain("event: voice_barge_in");
  });

  // --- The turn that ended in nothing (V1) ---
  // The agent is the only party that can report this, so the route is the whole
  // mechanism: without the fan-out the page's `unheard` cue has no raiser and
  // two of the three designed failures can never appear.
  test("POST /api/voice/unheard accepts a report from loopback", async ({ request, voiceBus }) => {
    const { status, body } = await expectJson(request, "/api/voice/unheard", {
      method: "post",
      data: { reason: "no-speech" },
      statuses: [200]
    });
    expect(status).toBe(200);
    expect(body).toHaveProperty("ok", true);
  });

  test("POST /api/voice/unheard takes a bare body — the report is the point, not the reason", async ({ request, voiceBus }) => {
    // The reason is diagnostic; the page shows one cue for all of them. An
    // agent that reports WITHOUT one must still reach the wall, or a future
    // caller that forgets the field silently loses the cue.
    const res = await request.post("/api/voice/unheard", { data: {} });
    expect(res.status()).toBe(200);
    expect(await res.json()).toHaveProperty("ok", true);
  });

  test("an unheard report reaches the KIOSK stream and NOT the agent's", async ({ request, voiceBus }) => {
    // Both halves in one test on purpose: the agent generated this event, and
    // handing it back would have it re-report its own silence in a loop.
    const http = await import("node:http");
    // Resolves with the frames when one arrives, or "NO-UNHEARD" if none does.
    // The kiosk half asserts the first; the agent half asserts the second, so
    // the timeout is a RESULT on one side and a failure on the other.
    const open = (url) => new Promise((resolve) => {
      const req = http.get(url, (res) => {
        let buf = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          buf += chunk;
          if (buf.includes("event: voice_unheard")) { req.destroy(); resolve(buf); }
        });
      });
      req.on("error", () => resolve("TIMEOUT"));
      setTimeout(() => { req.destroy(); resolve("NO-UNHEARD"); }, 4000);
    });

    let posted;
    const kiosk = open(`${TEST_ORIGIN}/api/voice/stream`);
    const agent = open(`${TEST_ORIGIN}/api/voice/stream?agent=1`);
    setTimeout(() => {
      posted = request.post("/api/voice/unheard", { data: { reason: "empty-transcript" } });
    }, 500);

    const received = await kiosk;
    await settle(posted);

    expect(received, "no voice_unheard frame reached the kiosk").not.toBe("NO-UNHEARD");
    expect(received, "the kiosk stream errored").not.toBe("TIMEOUT");
    expect(received).toContain("event: voice_unheard");
    expect(received).toContain("empty-transcript");
    expect(await agent, "the agent was told about its own silence").toBe("NO-UNHEARD");
  });
});


/**
 * isScreenshot — keeping screenshots off the ambient substrate.
 *
 * A screenshot is not a photograph, and on the living window it wrecks the
 * premise: the live rotation served a car-configurator web page, browser chrome
 * and cursor included, as Mode-0 wallpaper.
 *
 * The cases below are real assets from the household library, and the
 * false-positive ones matter far more than the true positives. An earlier rule
 * ("PNG with no camera EXIF make") looked exact on a 621-image random sample —
 * 9/9 true screenshots — and was still wrong: over a fixed date window it
 * dropped a 360-degree panorama of a park and a photo of the dog on the grass.
 * Both are PNGs with no EXIF at all, so no camera-detail field can rescue them.
 * Hence the pixel-exact device-panel rule, and hence these tests.
 */
test.describe("isScreenshot — ambient pool curation", () => {
  const png = (w, h, make) => ({
    originalMimeType: "image/png",
    exifInfo: { exifImageWidth: w, exifImageHeight: h, ...(make ? { make } : {}) }
  });

  test("drops pixel-exact device screenshots", () => {
    expect(isScreenshot(png(1170, 2532))).toBe(true); // iPhone 12/13, x17 in the library
    expect(isScreenshot(png(1024, 768))).toBe(true);  // iPad, x24
    expect(isScreenshot(png(1668, 2388))).toBe(true); // iPad Pro 11
    expect(isScreenshot(png(2048, 1536))).toBe(true); // iPad retina, landscape
  });

  test("matches either orientation", () => {
    expect(isScreenshot(png(2532, 1170))).toBe(true);
    expect(isScreenshot(png(768, 1024))).toBe(true);
  });

  /**
   * The regressions that made this rule what it is. Both were dropped by the
   * previous "PNG + no make" rule and are genuine memories.
   */
  test("KEEPS the 360 panorama and the dog — the two real false positives", () => {
    expect(isScreenshot(png(4096, 2048))).toBe(false); // equirectangular park panorama
    expect(isScreenshot(png(540, 540))).toBe(false);   // border collie on the grass
  });

  test("keeps EXIF-stripped photographs at non-panel sizes", () => {
    // 58 of these in the sample: forwarded and resized family pictures.
    expect(isScreenshot(png(3024, 4032))).toBe(false);
    expect(isScreenshot(png(619, 907))).toBe(false);
    expect(isScreenshot(png(2645, 1617))).toBe(false);
  });

  test("keeps a PNG that carries camera EXIF even at a panel size", () => {
    expect(isScreenshot(png(1170, 2532, "Apple"))).toBe(false);
  });

  test("keeps non-PNG assets regardless of size", () => {
    expect(isScreenshot({ originalMimeType: "image/jpeg", exifInfo: { exifImageWidth: 1024, exifImageHeight: 768 } })).toBe(false);
    expect(isScreenshot({ originalMimeType: "image/heic", exifInfo: { exifImageWidth: 1170, exifImageHeight: 2532 } })).toBe(false);
  });

  test("never drops on missing information", () => {
    // No dimensions (searchRandom omits withExif) → inert, never a guess.
    expect(isScreenshot({ originalMimeType: "image/png", exifInfo: {} })).toBe(false);
    expect(isScreenshot({ originalMimeType: "image/png" })).toBe(false);
    expect(isScreenshot({})).toBe(false);
    expect(isScreenshot(null)).toBe(false);
    expect(isScreenshot(undefined)).toBe(false);
  });
});

/* Audit 2026-09-10, S2 — the census routes take writes from the kiosk alone.

   Every other loopback gate in this file is proved only half-way locally ("a 400,
   not a 403"), because the suite's client IS loopback and the LAN leg was left to
   a live probe. This one proves both halves here: the two routers are mounted on
   an ephemeral server bound to every interface, and the LAN leg dials this
   machine's own non-loopback IPv4 — so the socket's remoteAddress is a real LAN
   address, which is exactly what `isLoopback` reads.

   ⚠ Both legs send a MALFORMED day on purpose. With the guard present the LAN
   leg is a 403; with it deleted, the same body is a 400 from the handler — so
   the test goes red on the defect without ever writing data/census/ on the
   machine running it. The loopback leg's 400 is the positive control: it proves
   the route is mounted and the guard lets the kiosk through, so the 403 is the
   guard and not a missing route. */
test.describe("the census routes take writes from the kiosk alone (audit S2)", () => {
  const ROUTES = [
    { path: "/api/census/depth", label: "The depth census" },
    { path: "/api/census/features", label: "The feature census" }
  ];
  const lanAddress = () => Object.values(networkInterfaces()).flat()
    .find((i) => i && i.family === "IPv4" && !i.internal)?.address;
  const post = (host, port, route) => fetch(`http://${host}:${port}${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ day: "not-a-day" })
  });

  let server;
  let port;
  let savedAllow;
  test.beforeAll(async () => {
    // The worker may have inherited the override; it would open the gate.
    savedAllow = process.env.ALLOW_LAN_COST_ROUTES;
    delete process.env.ALLOW_LAN_COST_ROUTES;
    const app = express();
    app.use(express.json());
    app.use(depthCensusRoutes);
    app.use(featureCensusRoutes);
    server = await new Promise((resolve) => {
      const s = app.listen(0, "0.0.0.0", () => resolve(s));
    });
    port = server.address().port;
  });
  test.afterAll(async () => {
    if (savedAllow !== undefined) process.env.ALLOW_LAN_COST_ROUTES = savedAllow;
    await new Promise((resolve) => server.close(resolve));
  });

  for (const { path: route, label } of ROUTES) {
    test(`POST ${route} from a LAN address is refused before the handler`, async () => {
      const lan = lanAddress();
      test.skip(!lan, "this machine has no non-loopback IPv4 to dial from");
      const res = await post(lan, port, route);
      const body = await res.json();
      expect(res.status, `${route} from ${lan} said ${JSON.stringify(body)}`).toBe(403);
      expect(body.error).toBe(`${label} is available to the kiosk only`);
    });

    test(`POST ${route} from loopback reaches the handler`, async () => {
      const res = await post("127.0.0.1", port, route);
      const body = await res.json();
      expect(res.status, `${route} from loopback said ${JSON.stringify(body)}`).toBe(400);
      expect(body.error).toBe("expected { day: 'YYYY-MM-DD' }");
    });
  }
});

/* External audit 2026-10-03 — five writes whose only caller is the wall.

   Same two-leg shape as the census block above, for the same reason. Each body
   is one the handler refuses, so a deleted guard turns the LAN leg's 403 into
   the handler's own 400 without writing data/ on the machine running it.

   ⚠ /api/immich/hidden/undo has no body to refuse — with its guard gone a
   request would really undo this machine's last veto. So it is not dialled:
   the route's first handler is called with a LAN socket address and must
   answer 403 without passing the request on. */
test.describe("the wall's own writes are refused from the LAN (audit 2026-10-03)", () => {
  const ROUTES = [
    { method: "PUT", path: "/api/routines", label: "The routines write", refusal: "expected { routines: object }" },
    { method: "PUT", path: "/api/delight", label: "The delight write", refusal: "expected { budgets: object }" },
    { method: "POST", path: "/api/presentations", label: "The wall's log", refusal: "expected { row: object }" },
    { method: "POST", path: "/api/immich/hidden", label: "The photo veto", refusal: "no valid asset id" }
  ];
  const lanAddress = () => Object.values(networkInterfaces()).flat()
    .find((i) => i && i.family === "IPv4" && !i.internal)?.address;
  const send = (host, port, { method, path: route }) => fetch(`http://${host}:${port}${route}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: "{}"
  });

  let server;
  let port;
  let savedAllow;
  test.beforeAll(async () => {
    // The worker may have inherited the override; it would open the gate.
    savedAllow = process.env.ALLOW_LAN_COST_ROUTES;
    delete process.env.ALLOW_LAN_COST_ROUTES;
    const app = express();
    app.use(express.json());
    app.use(routinesRoutes);
    app.use(delightRoutes);
    app.use(presentationsRoutes);
    app.use(immichRoutes);
    server = await new Promise((resolve) => {
      const s = app.listen(0, "0.0.0.0", () => resolve(s));
    });
    port = server.address().port;
  });
  test.afterAll(async () => {
    if (savedAllow !== undefined) process.env.ALLOW_LAN_COST_ROUTES = savedAllow;
    await new Promise((resolve) => server.close(resolve));
  });

  for (const route of ROUTES) {
    test(`${route.method} ${route.path} from a LAN address is refused before the handler`, async () => {
      const lan = lanAddress();
      test.skip(!lan, "this machine has no non-loopback IPv4 to dial from");
      const res = await send(lan, port, route);
      const body = await res.json();
      expect(res.status, `${route.path} from ${lan} said ${JSON.stringify(body)}`).toBe(403);
      expect(body.error).toBe(`${route.label} is available to the kiosk only`);
    });

    test(`${route.method} ${route.path} from loopback reaches the handler`, async () => {
      const res = await send("127.0.0.1", port, route);
      const body = await res.json();
      expect(res.status, `${route.path} from loopback said ${JSON.stringify(body)}`).toBe(400);
      expect(body.error).toBe(route.refusal);
    });
  }

  test("POST /api/immich/hidden/undo answers a LAN socket with 403 and goes no further", () => {
    const layer = immichRoutes.stack.find((l) => l.route?.path === "/api/immich/hidden/undo" && l.route.methods.post);
    expect(layer, "the undo route is not mounted").toBeTruthy();
    const first = layer.route.stack[0].handle;

    const answered = {};
    let passedOn = false;
    const res = {
      status(code) { answered.status = code; return this; },
      json(body) { answered.body = body; return this; }
    };
    first({ socket: { remoteAddress: "192.168.0.50" }, headers: {} }, res, () => { passedOn = true; });

    expect(passedOn, "a LAN request reached the undo handler").toBe(false);
    expect(answered.status).toBe(403);
    expect(answered.body?.error).toBe("The photo veto is available to the kiosk only");
  });
});
