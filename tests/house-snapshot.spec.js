import { test, expect } from "@playwright/test";
import {
  houseSnapshot,
  refreshHouseCache,
  houseCacheAge,
  __resetHouseCache
} from "../src/js/services/houseSnapshot.js";
import { collectSources, cameraTriggerCandidate } from "../src/js/services/candidateSources.js";
import { rankQueue } from "../src/js/services/attentionRank.js";

/* houseSnapshot's contract. Pure-node — no browser, no server, no DOM — because
   that is the entire point of the module: the attention engine's inputs were
   scraped out of forty getElementById calls in focusHero, which is why the whole
   decision layer was unreachable from V3. If this file ever needs a page, the
   module has regressed to the thing it replaced.

   Two properties matter more than the rest and most of the file is about them:

   1. SHAPE PARITY with focusHero.readState(). collectSources() must not be able
      to tell the two apart, or the engine silently loses candidates.
   2. ABSENT IS NOT EMPTY. This module touches every data path in the house, and
      this codebase has produced three "not loaded read as empty" bugs in a
      single day. A cold cache must produce NO candidates — never a confident
      empty one. */

/* Exactly the keys focusHero.readState() returns, transcribed from the module.
   A missing key here is a candidate the engine will never see again. */
const READ_STATE_KEYS = [
  "bomWarning", "bomWarningDetail", "hailWarned", "outlookText", "robotProblems", "robotConsumables", "insight",
  "weatherCondition", "weatherTemp",
  "commuteActive", "commuteText",
  "nextEventActive", "nextEventText", "nextEventTitle", "nextEventSub",
  "nowPlayingActive", "nowPlayingText", "nowPlayingImage", "nowPlayingTitle", "nowPlayingSub",
  "plexActive", "plexText", "plexSub", "plexImage",
  "menuActive", "menuName",
  "cameraTriggerName", "cameraTriggerAt", "cameraTriggerLabel", "cameraTriggerImage",
  // V3's per-room media surface. focusHero returns [] for it — see the note there.
  "mediaRooms",
  // HOUSE-MIND S4: the commute legs as numbers. focusHero returns null — see there.
  "commuteLegs",
  // HOUSE-MIND S5a: the per-lane evidence map. focusHero returns null — see there.
  "evidence"
];

const NOW = new Date("2026-08-08T18:30:00+10:00");

/* Stub the HTTP half. Each key is matched as a substring of the request url. */
function stubFetch(routes) {
  globalThis.fetch = async (url) => {
    const hit = Object.keys(routes).find((k) => String(url).includes(k));
    if (!hit) return { ok: false, status: 404, json: async () => null };
    const body = routes[hit];
    if (body === null) return { ok: false, status: 500, json: async () => null };
    return { ok: true, status: 200, json: async () => body };
  };
}

const calendarWith = (events) => events;

/* Workers are reused across spec files, so a stubbed global left in place would
   follow this file into the next pure-node spec in the same process. Capture the
   real one and always put it back. */
const realFetch = globalThis.fetch;

test.beforeEach(() => {
  __resetHouseCache();
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => null });
});

test.afterEach(() => {
  globalThis.fetch = realFetch;
  __resetHouseCache();
});

/* ── The drop-in contract ─────────────────────────────────────────────────── */

test("returns exactly the key set focusHero.readState() produces", () => {
  const snap = houseSnapshot({ now: NOW });
  expect(Object.keys(snap).sort()).toEqual([...READ_STATE_KEYS].sort());
});

/* ── Absent is not empty ──────────────────────────────────────────────────── */

test("a cold cache yields nulls, never empty strings or zero-values", () => {
  const snap = houseSnapshot({ now: NOW });

  // The scalar text fields must be null. "" would be an assertion that we
  // looked and found nothing, which a cold cache has not earned.
  for (const key of ["weatherCondition", "weatherTemp", "commuteText", "nextEventText", "menuName", "plexText"]) {
    expect(snap[key], `${key} must be null when nothing is loaded`).toBeNull();
  }
  // The *Active booleans are the adapters' gates and must be false, not true-ish.
  for (const key of ["commuteActive", "nextEventActive", "nowPlayingActive", "plexActive", "menuActive"]) {
    expect(snap[key], `${key} must be false when nothing is loaded`).toBe(false);
  }
});

test("a cold cache produces ZERO candidates — the whole point", () => {
  expect(collectSources(houseSnapshot({ now: NOW }))).toEqual([]);
});

test("houseCacheAge is null until the cache is actually filled", async () => {
  expect(houseCacheAge()).toBeNull();
  stubFetch({ "/api/weather/now": { now: { condition: { label: "Clear" }, temp_c: 19 } } });
  await refreshHouseCache();
  expect(houseCacheAge()).toBeGreaterThanOrEqual(0);
});

/* ── Weather ──────────────────────────────────────────────────────────────── */

test("a severe condition becomes an interrupt candidate carrying the temperature", async () => {
  stubFetch({ "/api/weather/now": { now: { condition: { label: "Severe thunderstorm" }, temp_c: 28.6 } } });
  await refreshHouseCache();

  const snap = houseSnapshot({ now: NOW });
  expect(snap.weatherCondition).toBe("Severe thunderstorm");
  expect(snap.weatherTemp).toBe("29°");

  const weather = collectSources(snap).find((c) => c.source === "weather");
  expect(weather).toBeTruthy();
  expect(weather.interrupt).toBe(true);
  expect(weather.text).toBe("Severe thunderstorm · 29°");
});

test('"Unavailable" is display copy for a dead upstream and must never reach the queue', async () => {
  stubFetch({ "/api/weather/now": { now: { condition: { label: "Unavailable" } } } });
  await refreshHouseCache();

  const snap = houseSnapshot({ now: NOW });
  expect(snap.weatherCondition).toBeNull();
  expect(collectSources(snap).find((c) => c.source === "weather")).toBeUndefined();
});

test("a calm condition is not severe and raises no candidate", async () => {
  stubFetch({ "/api/weather/now": { now: { condition: { label: "Clear" }, temp_c: 19 } } });
  await refreshHouseCache();
  expect(collectSources(houseSnapshot({ now: NOW })).find((c) => c.source === "weather")).toBeUndefined();
});

/* ── Next event ───────────────────────────────────────────────────────────── */

const eventAt = (offsetMin, title = "Dentist") => ({
  title,
  start: new Date(NOW.getTime() + offsetMin * 60000).toISOString()
});

test("an event inside the window becomes a candidate with split title/sub slots", async () => {
  stubFetch({ "/api/calendar/all": calendarWith([eventAt(20)]) });
  await refreshHouseCache();

  const snap = houseSnapshot({ now: NOW });
  expect(snap.nextEventActive).toBe(true);
  expect(snap.nextEventTitle).toBe("Dentist");
  expect(snap.nextEventSub).toContain("Starts in 20 min");
  // The rendered name carries the emoji; the card's icon slot owns the glyph,
  // so `title` must be the stripped form.
  expect(snap.nextEventTitle).not.toContain("📅");
  expect(snap.nextEventText).toContain("📅");

  expect(collectSources(snap).find((c) => c.source === "nextEvent")).toBeTruthy();
});

test("⚠ an authoring prefix never reaches V3's glance — SEEN ON THE WALL 2026-09-09", async () => {
  /* The wall read "📅 Bill: Ora due · Starts in 12 min • 6:00 PM". This line is
     V3-only in practice — the incumbent scrapes its own rendered next-event
     panel (focusHero) and never calls here — so `ev` arrives raw off
     /api/calendar/all: no `displayTitle`, no `category`, prefix and all.

     ⚠ Assert the CANDIDATE's text too, not just the snapshot field. What V3
     puts on the glass is `hero.text` written verbatim into #said
     (v3/core/attention.js → setSaidText); a snapshot field nobody renders
     passing is the shape of reference-adapter-output-asserted-never-ranked. */
  stubFetch({ "/api/calendar/all": calendarWith([eventAt(12, "Bill: Ora due")]) });
  await refreshHouseCache();

  const snap = houseSnapshot({ now: NOW });
  expect(snap.nextEventTitle).toBe("Ora due");
  expect(snap.nextEventText).toContain("Ora due");
  expect(snap.nextEventText).not.toContain("Bill:");

  const candidate = collectSources(snap).find((c) => c.source === "nextEvent");
  expect(candidate?.text).toBe(snap.nextEventText);
  expect(candidate.text).not.toContain("Bill:");
});

test("a descriptive prefix survives — the strip is scaffolding-only", async () => {
  /* 24 "Flight: …" events are in the real calendar and none of them is
     scaffolding. V3 has no icon column to put in the space, so stripping this
     would leave "Brisbane to Gladstone" — a row that no longer says what it is. */
  stubFetch({ "/api/calendar/all": calendarWith([eventAt(12, "Flight: Brisbane to Gladstone")]) });
  await refreshHouseCache();

  const snap = houseSnapshot({ now: NOW });
  expect(snap.nextEventTitle).toBe("Flight: Brisbane to Gladstone");
  expect(snap.nextEventText).toContain("Flight: Brisbane to Gladstone");
});

test("an event beyond the 30-minute lead-in is not yet offered", async () => {
  stubFetch({ "/api/calendar/all": calendarWith([eventAt(90)]) });
  await refreshHouseCache();
  expect(houseSnapshot({ now: NOW }).nextEventActive).toBe(false);
});

test("an event past the 15-minute tail has gone", async () => {
  stubFetch({ "/api/calendar/all": calendarWith([eventAt(-40)]) });
  await refreshHouseCache();
  expect(houseSnapshot({ now: NOW }).nextEventActive).toBe(false);
});

test("something already under way outranks something merely approaching", async () => {
  stubFetch({ "/api/calendar/all": calendarWith([eventAt(20, "Later"), eventAt(-5, "Running")]) });
  await refreshHouseCache();

  const snap = houseSnapshot({ now: NOW });
  expect(snap.nextEventTitle).toBe("Running");
  expect(snap.nextEventSub).toContain("Started 5 min ago");
});

test("an all-day event is never the next event", async () => {
  stubFetch({ "/api/calendar/all": calendarWith([{ ...eventAt(10, "Public holiday"), allDay: true }]) });
  await refreshHouseCache();
  expect(houseSnapshot({ now: NOW }).nextEventActive).toBe(false);
});

/* ── Tonight's menu ───────────────────────────────────────────────────────── */

test("tonight's Meal: event becomes the menu, with the prefix stripped", async () => {
  stubFetch({ "/api/calendar/all": calendarWith([{ title: "Meal: Butter chicken", start: NOW.toISOString() }]) });
  await refreshHouseCache();

  const snap = houseSnapshot({ now: NOW });
  expect(snap.menuName).toBe("Butter chicken");
  expect(collectSources(snap).find((c) => c.source === "tonightsMenu")).toBeTruthy();
});

test("tomorrow's meal is not tonight's dinner", async () => {
  const tomorrow = new Date(NOW.getTime() + 24 * 3600e3).toISOString();
  stubFetch({ "/api/calendar/all": calendarWith([{ title: "Meal: Lasagne", start: tomorrow }]) });
  await refreshHouseCache();
  expect(houseSnapshot({ now: NOW }).menuName).toBeNull();
});

/* ── Commute ──────────────────────────────────────────────────────────────── */

test("both legs join with the separator the panel uses, and each one is NAMED", async () => {
  /* ⚠ SEEN ON THE GLASS, 2026-08-13: "11 min · 18 min" as the dominant cell of
     the spread, at 132px, with nothing anywhere saying whose drive either
     number was. Two durations and a dot is not a readout. This is the assertion
     that the names cannot be dropped again — the numbers alone would still look
     entirely correct in a diff. */
  /* One request for both legs, and the LABELS come back with the numbers — the
     client no longer knows (or is allowed to know) either address. */
  stubFetch({
    "/api/commute/all": {
      legs: [
        { id: "greg", label: "Greg", seconds: 1380, trafficDelaySeconds: 0 },
        { id: "brett", label: "Brett", seconds: 1380, trafficDelaySeconds: 0 }
      ]
    }
  });
  await refreshHouseCache();

  const snap = houseSnapshot({ now: NOW });
  expect(snap.commuteText).toBe("Greg 23 min · Brett 23 min");
  expect(snap.commuteActive).toBe(true);
  expect(collectSources(snap).find((c) => c.source === "commute")).toBeTruthy();
});

test("a commute upstream that fails contributes nothing rather than 'Unavailable'", async () => {
  stubFetch({ "/api/commute/all": null });
  await refreshHouseCache();

  const snap = houseSnapshot({ now: NOW });
  expect(snap.commuteText).toBeNull();
  expect(snap.commuteActive).toBe(false);
  expect(collectSources(snap).find((c) => c.source === "commute")).toBeUndefined();
});

test("ONE dead leg leaves the other one NAMED, not promoted to 'the' commute", async () => {
  /* The route answers per-leg, so a half-failure is a leg with `seconds: null`
     rather than a failed request. The surviving leg has to keep its name — a
     bare "23 min" with no subject is the exact defect this whole change exists
     to remove, and a half-outage is the sneakiest way back to it. */
  stubFetch({
    "/api/commute/all": {
      legs: [
        { id: "greg", label: "Greg", seconds: null, trafficDelaySeconds: null },
        { id: "brett", label: "Brett", seconds: 1080, trafficDelaySeconds: 0 }
      ]
    }
  });
  await refreshHouseCache();

  expect(houseSnapshot({ now: NOW }).commuteText).toBe("Brett 18 min");
});

/* ── Plex ─────────────────────────────────────────────────────────────────── */

test("an active Plex stream carries a proxied poster url", async () => {
  stubFetch({ "/api/plex/sessions": { sessions: [{ title: "Arrival", thumb: "/library/metadata/1/thumb" }] } });
  await refreshHouseCache();

  const snap = houseSnapshot({ now: NOW });
  expect(snap.plexText).toBe("Arrival");
  expect(snap.plexImage).toBe("/api/plex/image?path=%2Flibrary%2Fmetadata%2F1%2Fthumb");
  expect(collectSources(snap).find((c) => c.source === "plex")).toBeTruthy();
});

test("an episode is named by its SHOW, not by its episode title", async () => {
  /* ⚠ SEEN ON THE GLASS, 2026-08-09, with the real payload below: the wall
     named what was playing "2022-01-27", because `title` on an episode is the
     episode and this show's episodes are dated rather than titled. The show
     name was in the same response the whole time. */
  stubFetch({
    "/api/plex/sessions": {
      sessions: [{
        title: "2022-01-27",
        grandparentTitle: "And Just Like That...",
        parentTitle: "Season 1",
        type: "episode",
        thumb: "/library/metadata/31022/thumb/1785381091"
      }]
    }
  });
  await refreshHouseCache();

  expect(houseSnapshot({ now: NOW }).plexText).toBe("And Just Like That...");
});

test("a film has no show above it and keeps its own title", async () => {
  stubFetch({ "/api/plex/sessions": { sessions: [{ title: "Arrival", type: "movie", thumb: "/t" }] } });
  await refreshHouseCache();
  expect(houseSnapshot({ now: NOW }).plexText).toBe("Arrival");
});

test("a Plex stream says WHERE it is playing", async () => {
  /* ⚠ SEEN ON THE GLASS, 2026-08-13: "Colin from Accounts" alone in the corner
     of the spread. The show was on the lounge room TV and the wall never said
     so — three unattached words. The `<Player>` element carrying the room has
     been in every payload all along; routes/plex.js started forwarding it in
     the same change as this. */
  stubFetch({
    "/api/plex/sessions": {
      sessions: [{ title: "Colin from Accounts", player: "Lounge Room TV", thumb: "/t" }]
    }
  });
  await refreshHouseCache();

  const snap = houseSnapshot({ now: NOW });
  expect(snap.plexSub).toBe("Lounge Room TV");
  expect(collectSources(snap).find((c) => c.source === "plex").sub).toBe("Lounge Room TV");
});

test("a payload with no player still names its source rather than nothing", async () => {
  // An older server (or a client Plex cannot identify) has no `player`. The
  // eyebrow must degrade to the source, never to an empty label.
  stubFetch({ "/api/plex/sessions": { sessions: [{ title: "Arrival", thumb: "/t" }] } });
  await refreshHouseCache();
  expect(houseSnapshot({ now: NOW }).plexSub).toBe("Plex");
});

test("no sessions is not a candidate", async () => {
  stubFetch({ "/api/plex/sessions": { sessions: [] } });
  await refreshHouseCache();
  expect(houseSnapshot({ now: NOW }).plexActive).toBe(false);
});

/* ── Home Assistant derived ───────────────────────────────────────────────── */

test("a disconnected Home Assistant yields no HA-derived candidates at all", () => {
  // No entities have been seeded — the same thing a dead HA looks like from
  // here. The house is not quiet; we simply cannot see it. Saying "nothing has
  // triggered" would be a statement about the house we are not entitled to make.
  const snap = houseSnapshot({ now: NOW });
  expect(snap.cameraTriggerName).toBeNull();
  expect(snap.nowPlayingActive).toBe(false);
  expect(snap.bomWarning).toBeNull();
  expect(snap.robotProblems).toBeNull();
});

const sensor = (entity_id, state, agoMin) => ({
  entity_id,
  state,
  last_changed: new Date(NOW.getTime() - agoMin * 60000).toISOString(),
  attributes: {}
});

/* ── The two MAP-shaped readers ───────────────────────────────────────────────
   Every case above this line asserts what a COLD path produces, and that is
   exactly why the suite could sit at 1246 green over a module where two of the
   readers were dead. `getBomWarnings` and `robotAttentionFrom` are keyed by
   entity id, not iterated; handed the array this module builds for
   `cameraTriggerFrom`, they returned a cheerful empty answer forever and the
   only test that ever looked was the disconnected one, where empty is correct.

   So these are the fixtures that CAN produce the defect: HA connected, the
   entity genuinely present and genuinely saying something. Both entity sets are
   copied from the live house on 2026-08-15. */

const withWindow = (features, fn) => {
  const had = Object.prototype.hasOwnProperty.call(globalThis, "window");
  const prev = globalThis.window;
  globalThis.window = { CONFIG: { features } };
  try {
    return fn();
  } finally {
    // Restore, never delete-and-hope: workers are reused across spec files and a
    // stray `window` would follow this one into the next pure-node spec.
    if (had) globalThis.window = prev;
    else delete globalThis.window;
  }
};

test("a live BOM warning reaches the queue — the array/map shape bug", () => {
  // sensor.nudgee_warnings is CONFIG.weather.bom.warningsEntityId. Read by id,
  // so an array-shaped lookup can only ever miss.
  const entities = [sensor("sensor.nudgee_warnings", "Severe Thunderstorm Warning for Brisbane", 2)];
  const snap = houseSnapshot({ now: NOW, entities });

  expect(snap.bomWarning).toBe("Severe Thunderstorm Warning for Brisbane");

  // The point of the fix, not a restatement of it: bom is the ONLY interrupt-band
  // candidate that survives an empty room, so losing it lost the whole ability to
  // break through to a wall nobody is standing at.
  const bom = collectSources({ ...snap, now: NOW }).find((c) => c.source === "bom");
  expect(bom?.interrupt).toBe(true);
  expect(bom?.score).toBe(95);
});

test("a quiet warnings sensor is still no warning", () => {
  // The live value on a calm day is the string "0", which bom.js treats as none.
  const entities = [sensor("sensor.nudgee_warnings", "0", 2)];
  expect(collectSources({ ...houseSnapshot({ now: NOW, entities }), now: NOW })
    .find((c) => c.source === "bom")).toBeUndefined();
});

test("the robot's overdue consumables reach the queue when the flag is on", () => {
  const entities = [
    sensor("vacuum.piano_room_deebot", "docked", 5),
    sensor("sensor.piano_room_deebot_filter_lifespan", "0", 5),
    sensor("sensor.piano_room_deebot_main_brush_lifespan", "0", 5)
  ];
  const snap = withWindow({ robotCandidate: true }, () => houseSnapshot({ now: NOW, entities }));

  expect(snap.robotConsumables).toEqual(["filter", "main brush"]);
  expect(collectSources({ ...snap, now: NOW }).find((c) => c.source === "robot")).toBeTruthy();
});

test("the same house says nothing about the robot with the flag off", () => {
  // The gate is what keeps the shape fix from flipping a default-off feature on
  // by side effect — this house has real overdue consumables right now.
  const entities = [
    sensor("vacuum.piano_room_deebot", "docked", 5),
    sensor("sensor.piano_room_deebot_filter_lifespan", "0", 5)
  ];
  const snap = withWindow({ robotCandidate: false }, () => houseSnapshot({ now: NOW, entities }));

  expect(snap.robotConsumables).toBeNull();
  expect(collectSources({ ...snap, now: NOW }).find((c) => c.source === "robot")).toBeUndefined();
});

test("the last camera trigger is derived from last_changed, with no subscription", () => {
  const entities = [sensor("binary_sensor.driveway_motion_detected", "off", 4)];

  const snap = houseSnapshot({ now: NOW, entities });
  expect(snap.cameraTriggerName).toBe("driveway");
  expect(snap.cameraTriggerAt).toBe(entities[0].last_changed);
  expect(snap.cameraTriggerLabel).toMatch(/^Last triggered /);
  expect(collectSources(snap).find((c) => c.source === "cameraTrigger")).toBeTruthy();
});

/* ⚠⚠ THIS IS THE ASSERTION THE ABOVE ONE WAS MISSING, AND THE GAP SHIPPED A
   DEAD FEATURE FOR THE WHOLE LIFE OF V3. `collectSources(...).find(...)` proves
   the adapter PRODUCED a candidate; it proves nothing about whether the candidate
   survives the queue. houseSnapshot supplies `cameraTriggerAt` as an ISO STRING,
   so `expiresAt` was string-concatenated into "…Z900000", Number() of that is
   NaN, and rankQueue drops anything whose expiresAt fails `> t`. Offered zero
   times in 8 days on the live wall while 108 doorbell alerts routed.

   So: assert it is STILL THERE AFTER RANKING, and assert the numeric type that
   is the actual defect — a string expiresAt satisfies "is not null" perfectly. */
test("a snapshot-derived camera trigger survives rankQueue, with a numeric lifetime", () => {
  const entities = [sensor("binary_sensor.driveway_motion_detected", "off", 4)];
  const snap = houseSnapshot({ now: NOW, entities });

  expect(typeof snap.cameraTriggerAt).toBe("string"); // the input shape that broke it

  const candidate = collectSources({ ...snap, now: NOW }).find((c) => c.source === "cameraTrigger");
  expect(candidate).toBeTruthy();
  expect(typeof candidate.expiresAt).toBe("number");
  expect(Number.isFinite(candidate.expiresAt)).toBe(true);
  expect(candidate.expiresAt).toBeGreaterThan(NOW.getTime());
  expect(candidate.id).toMatch(/^camera-trigger:\d+$/);

  const ranked = rankQueue([candidate], NOW);
  expect(ranked.map((c) => c.source)).toContain("cameraTrigger");
});

test("a Home Assistant restart is not somebody at the door", () => {
  // 2026-12-24 16:59: every camera stamped within 60 ms, and the wall showed a doorbell card.
  const t = NOW.getTime() - 60_000;
  const restart = ["kitchen", "driveway", "doorbell"].flatMap((c, i) => ["motion", "person"].map((k) => ({
    entity_id: `binary_sensor.${c}_${k}_detected`, state: "off", attributes: {}, last_changed: new Date(t + i * 20).toISOString()
  })));
  expect(houseSnapshot({ now: NOW, entities: restart }).cameraTriggerName).toBeNull();

  // A real event since the restart is still named, and so is a camera detecting right now.
  const real = { ...sensor("binary_sensor.patio_motion_detected", "off", 0), last_changed: new Date(t + 30_000).toISOString() };
  expect(houseSnapshot({ now: NOW, entities: [...restart, real] }).cameraTriggerName).toBe("patio");
  const live = restart.map((e) => (e.entity_id.includes("doorbell_person") ? { ...e, state: "on" } : e));
  expect(houseSnapshot({ now: NOW, entities: live }).cameraTriggerName).toBe("doorbell");
  // One camera's two sensors flipping together is one camera.
  expect(houseSnapshot({ now: NOW, entities: restart.slice(0, 2) }).cameraTriggerName).toBe("kitchen");
});

test("two warnings: the wall names the storm, not the surf that was listed first", () => {
  const warnings = [{ title: "Hazardous Surf Warning", type: "hazardous_surf_warning" }, { title: "Severe Thunderstorm Warning", type: "severe_thunderstorm_warning" }];
  const entities = [{ ...sensor("sensor.nudgee_warnings", "2", 1), attributes: { warnings } }];
  const on = withWindow({ bomWarningSeverity: true }, () => houseSnapshot({ now: NOW, entities }));
  expect(on.bomWarning).toBe("Severe Thunderstorm Warning");
  expect(on.bomWarningDetail.type).toBe("severe_thunderstorm_warning");
  const off = withWindow({ bomWarningSeverity: false }, () => houseSnapshot({ now: NOW, entities }));
  expect(off.bomWarning).toBe("Hazardous Surf Warning");
});

test("an unparseable trigger stamp yields no candidate rather than a NaN lifetime", () => {
  // The failure mode this guards is a candidate that exists and can never rank —
  // strictly worse than absence, because the census reads it as "alive upstream".
  const c = cameraTriggerCandidate({ cameraTriggerName: "driveway", cameraTriggerAt: "not a date" });
  expect(c).toBeNull();
});

test("a sensor still detecting outranks a more recent one that has cleared", () => {
  const entities = [
    sensor("binary_sensor.driveway_motion_detected", "off", 1),
    sensor("binary_sensor.front_door_person_detected", "on", 5)
  ];
  expect(houseSnapshot({ now: NOW, entities }).cameraTriggerName).toBe("front door");
});

test("a trigger older than the six-hour window is not news", () => {
  const entities = [sensor("binary_sensor.side_gate_motion_detected", "off", 7 * 60)];
  expect(houseSnapshot({ now: NOW, entities }).cameraTriggerName).toBeNull();
});

test("a configured media player that is playing becomes now-playing", () => {
  const entities = [{
    entity_id: "media_player.lounge_room",
    state: "playing",
    attributes: { media_title: "Nightswimming", media_artist: "R.E.M.", entity_picture: "/art.jpg" }
  }];

  const snap = houseSnapshot({ now: NOW, entities });
  expect(snap.nowPlayingActive).toBe(true);
  expect(snap.nowPlayingTitle).toBe("Nightswimming");
  expect(snap.nowPlayingText).toBe("R.E.M. — Nightswimming");

  /* ⚠ RESOLVED, not raw — and this assertion USED TO PIN THE BUG.
     `entity_picture` is a path relative to Home Assistant, which the browser is
     not talking to; it only loads through the server's image proxy.
     `focusHero.readNowPlaying()` reads `.media-panel__image`'s src out of the
     rendered panel, and `mediaPanels` had already put it through
     `resolveMediaImage()` before setting it — so the value focusHero returns,
     and therefore the value this module's whole contract promises to match, is
     the PROXIED one. Returning "/art.jpg" here made the media candidate carry
     an image that would never load, silently, on V3 only. */
  expect(snap.nowPlayingImage).toBe("/api/image_proxy/art.jpg");
});

test("a paused player is not playing", () => {
  const entities = [{
    entity_id: "media_player.lounge_room",
    state: "paused",
    attributes: { media_title: "Nightswimming" }
  }];
  expect(houseSnapshot({ now: NOW, entities }).nowPlayingActive).toBe(false);
});

/* ── TV audio ──────────────────────────────────────────────────────────────
   Owner's call, 2026-08-09: a Sonos carrying TV audio is not "what's playing".
   MEASURED on the live house first — `media_player.living_room` in that mode
   reports `source: "TV"` (one entry in a `source_list` whose every other member
   is a music service) and carries no title, artist or artwork at all.
─────────────────────────────────────────────────────────────────────────── */

test("a Sonos carrying TV audio is not what's playing", () => {
  const entities = [{
    entity_id: "media_player.living_room",
    state: "playing",
    // The generous case on purpose: even WITH a title, TV audio is not it.
    // The no-title case would fall out for free and would prove less.
    attributes: { source: "TV", media_title: "Channel 9", entity_picture: "/tv.jpg" }
  }];
  expect(houseSnapshot({ now: NOW, entities }).nowPlayingActive).toBe(false);
});

test("TV audio silences ONE PLAYER, not the house", () => {
  /* ⚠ The regression this exists for. The scan is ordered by config and the
     Lounge group is scanned FIRST, so a `return null` on the TV would blank the
     answer while music played in the piano room — and it would only ever be
     seen by someone with the TV on and Spotify going at the same time. */
  const entities = [
    {
      entity_id: "media_player.living_room",
      state: "playing",
      attributes: { source: "TV", media_title: "Channel 9" }
    },
    {
      entity_id: "media_player.piano_room",
      state: "playing",
      attributes: { source: "Spotify Connect", media_title: "Live to Tell", media_artist: "Madonna" }
    }
  ];

  const snap = houseSnapshot({ now: NOW, entities });
  expect(snap.nowPlayingActive).toBe(true);
  expect(snap.nowPlayingTitle).toBe("Live to Tell");
});

test("only TV is dropped — every other source is a music service", () => {
  for (const source of ["Spotify Connect", "TV Radio", "", undefined]) {
    const entities = [{
      entity_id: "media_player.living_room",
      state: "playing",
      attributes: { source, media_title: "Nightswimming" }
    }];
    expect(houseSnapshot({ now: NOW, entities }).nowPlayingActive, `source ${JSON.stringify(source)}`).toBe(true);
  }
});

test("an unconfigured player that is playing is deliberately ignored", () => {
  // Which player speaks for the house stays a config decision, not a scan.
  const entities = [{
    entity_id: "media_player.someone_elses_phone",
    state: "playing",
    attributes: { media_title: "Whatever" }
  }];
  expect(houseSnapshot({ now: NOW, entities }).nowPlayingActive).toBe(false);
});

/* ── Injection seams ──────────────────────────────────────────────────────── */

test("insight is injected rather than imported, keeping the briefing graph out", () => {
  const insight = { id: "x", text: "The bins go out tonight", score: 60 };
  expect(houseSnapshot({ now: NOW, insight }).insight).toBe(insight);
  expect(houseSnapshot({ now: NOW }).insight).toBeNull();
});

test("a failed refresh leaves the last known good value standing", async () => {
  stubFetch({ "/api/weather/now": { now: { condition: { label: "Severe storm" }, temp_c: 24 } } });
  await refreshHouseCache();
  expect(houseSnapshot({ now: NOW }).weatherCondition).toBe("Severe storm");

  // Every upstream now fails. A momentary outage must not blank the queue —
  // a stale reading beats a lie, the same rule the substrate follows.
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => null });
  await refreshHouseCache();
  expect(houseSnapshot({ now: NOW }).weatherCondition).toBe("Severe storm");
});

/* ═══ THE ROOMS THAT ARE PLAYING ════════════════════════════════════════════
   Owner's report, 2026-08-23: "only 1 displays". Reproduced on the live house
   the same hour with two Plex streams running — the wall named the Apple TV and
   gave no sign the piano room existed.

   The cause was three independent `return`s, and the fix is a SECOND reader
   rather than a rewrite of the two above: `nowPlayingFrom` and `plexFrom` feed
   the incumbent's hero card and the shipped, default-on attention candidates,
   so changing them would change the flag-off build. The first test here is the
   one that guards that.
─────────────────────────────────────────────────────────────────────────── */

/** Two Sonos zones, one in each configured group, both playing. */
function twoRooms() {
  return [
    {
      entity_id: "media_player.living_room",
      state: "playing",
      attributes: {
        media_title: "High Potential",
        media_artist: "ABC",
        media_content_type: "tvshow",
        group_members: ["media_player.living_room"]
      }
    },
    {
      entity_id: "media_player.piano_room",
      state: "playing",
      attributes: {
        media_title: "Main Theme",
        media_artist: "Grissini Project",
        media_album_name: "Metal Gear Solid 4",
        media_content_type: "music",
        media_position: 81,
        media_duration: 319,
        media_position_updated_at: "2026-08-23T00:00:00.000Z",
        group_members: ["media_player.piano_room"]
      }
    }
  ];
}

test("the single-answer readers are UNCHANGED by the rooms rebuild", () => {
  /* ⚠ THE FLAG-OFF GUARD. `nowPlayingFrom` still answers with exactly one
     thing, because the incumbent's hero card and the nowPlaying/plex candidates
     are default-on and shipped. If this ever returns two, the rebuild has
     reached into the surface it was supposed to leave alone. */
  const snap = houseSnapshot({ now: NOW, entities: twoRooms() });
  expect(snap.nowPlayingActive).toBe(true);
  expect(snap.nowPlayingTitle).toBe("High Potential");
  expect(snap.mediaRooms).toHaveLength(2);
});

test("both rooms are listed, in config order, each named by its room", () => {
  const snap = houseSnapshot({ now: NOW, entities: twoRooms() });
  expect(snap.mediaRooms.map((r) => r.room)).toEqual(["Lounge Room", "Piano Room"]);
  expect(snap.mediaRooms.map((r) => r.title)).toEqual(["High Potential", "Main Theme"]);
});

test("the kind decides the object the wall draws", () => {
  const snap = houseSnapshot({ now: NOW, entities: twoRooms() });
  // A record for music, a frame for anything else. They are not interchangeable.
  expect(snap.mediaRooms.map((r) => r.kind)).toEqual(["video", "music"]);
});

test("a music row carries the clock and the instant it was measured", () => {
  const snap = houseSnapshot({ now: NOW, entities: twoRooms() });
  const piano = snap.mediaRooms.find((r) => r.room === "Piano Room");
  expect(piano.position).toBe(81);
  expect(piano.duration).toBe(319);
  /* Without this the surface would need a timer. With it the whole progress
     display is one CSS animation with a negative delay. */
  expect(piano.readingAt).toBe(Date.parse("2026-08-23T00:00:00.000Z"));
  expect(piano.album).toBe("Metal Gear Solid 4");
});

/* ⚠ GROUPED ZONES PLAY THE SAME TRACK AND EVERY MEMBER REPORTS IT. Without the
   coordinator check the wall lists one song twice under two room names, which
   is a worse failure than the one this rebuild set out to fix — it invents a
   second thing happening in the house. */
test("grouped Sonos zones collapse to the coordinator's room", () => {
  const grouped = twoRooms().map((e) => ({
    ...e,
    attributes: {
      ...e.attributes,
      media_title: "Main Theme",
      group_members: ["media_player.piano_room", "media_player.living_room"]
    }
  }));

  const rooms = houseSnapshot({ now: NOW, entities: grouped }).mediaRooms;
  expect(rooms).toHaveLength(1);
  expect(rooms[0].room).toBe("Piano Room");
});

test("an ungrouped speaker reports only itself and is never treated as a follower", () => {
  const [, piano] = twoRooms();
  const rooms = houseSnapshot({ now: NOW, entities: [piano] }).mediaRooms;
  expect(rooms).toHaveLength(1);
  expect(rooms[0].room).toBe("Piano Room");
});

test("a Sonos carrying TV audio leaves its room silent without silencing the house", () => {
  const [lounge, piano] = twoRooms();
  lounge.attributes.source = "TV";
  const rooms = houseSnapshot({ now: NOW, entities: [lounge, piano] }).mediaRooms;
  /* The rule makes ONE PLAYER silent to this reader; it does not make the house
     silent. The piano room still speaks — and it is still in second place,
     because the order is the config's, not the survivors'. */
  expect(rooms.map((r) => r.room)).toEqual(["Piano Room"]);
});

test("a room with no speaker playing falls through to its Plex stream", async () => {
  __resetHouseCache();
  const [, piano] = twoRooms();
  const rooms = houseSnapshot({
    now: NOW,
    entities: [piano],
    plex: [{ title: "Practical Magic", type: "movie", year: 1998, room: "Lounge Room",
             thumb: "/library/1", position: 2033, duration: 6250 }]
  }).mediaRooms;

  expect(rooms.map((r) => r.room)).toEqual(["Lounge Room", "Piano Room"]);
  const lounge = rooms[0];
  expect(lounge.cell).toBe("plex");
  expect(lounge.title).toBe("Practical Magic");
  expect(lounge.meta).toBe("1998");
  /* ⚠ CARRIED, not folded into `kind`. A film's clock reads in hours and
     minutes and an episode's in minutes and seconds, and only the type can
     decide that — a duration threshold gets a feature-length episode wrong. */
  expect(lounge.contentType).toBe("movie");
});

test("a speaker beats a Plex stream in the same room", () => {
  const [, piano] = twoRooms();
  const rooms = houseSnapshot({
    now: NOW,
    entities: [piano],
    plex: [{ title: "Practical Magic", type: "movie", room: "Piano Room", thumb: "/t" }]
  }).mediaRooms;

  /* The precedence the two single-answer readers already document, applied per
     room instead of once globally: a media_player entity is the live state of a
     device in THIS house. */
  expect(rooms).toHaveLength(1);
  expect(rooms[0].cell).toBe("nowPlaying");
  expect(rooms[0].title).toBe("Main Theme");
});

/* ⚠ AN UNMAPPED CLIENT IS DROPPED, NEVER RENAMED. The eyebrow on this surface
   is always a real room in this house, so a stream on someone's phone at work
   must not claim to be one. The server resolves `room`; a null means it could
   not place the client, and null is a real answer. */
test("a Plex stream with no room is not shown at all", () => {
  const rooms = houseSnapshot({
    now: NOW,
    entities: [],
    plex: [{ title: "Something", type: "movie", room: null, thumb: "/t" }]
  }).mediaRooms;
  expect(rooms).toEqual([]);
});

test("a quiet house lists no rooms, and that is not an error", () => {
  expect(houseSnapshot({ now: NOW, entities: [] }).mediaRooms).toEqual([]);
});
