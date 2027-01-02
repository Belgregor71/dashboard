import { test, expect } from "@playwright/test";
import { getBomWarnings, hailWarned } from "../src/js/services/weather/bom.js";
import { bomCandidate, bomWarningTier, loudestWarning } from "../src/js/services/candidateSources.js";
import { rankQueue, selectForMode, MODE } from "../src/js/services/attentionRank.js";

/* ── Not every BOM warning is a storm ─────────────────────────────────────────
   Every fixture below is the LIVE payload read off sensor.nudgee_warnings at
   2026-09-06 08:20 AEST, when a minor marine advisory for the whole of
   Queensland was hero on the wall at score 95 / interrupt, holding depth 1 with
   nobody in the room and a next-best candidate of 44.

   The regression these guard is not "the number went down". It is that the
   warning STOPS SURVIVING AN EMPTY ROOM — AMBIENT filters to interrupt-only, so
   the `interrupt` half is what actually clears the wall. A suite that asserted
   only the score would pass against a change that does nothing on the glass. */

const LIVE_MARINE_WARNING = {
  id: "QLD_MW013_IDQ20085",
  area_id: "QLD_MW013",
  type: "marine_wind_warning",
  title: "Marine Wind Warning for Queensland",
  short_title: "Marine Wind Warning",
  state: "QLD",
  warning_group_type: "minor",
  issue_time: "2026-09-05T17:00:00Z",
  expiry_time: "2026-09-06T00:00:00Z",
  phase: "renewal"
};

const SEVERE_LAND_WARNING = {
  id: "QLD_SEV_IDQ20031",
  area_id: "QLD_PW014",
  type: "severe_thunderstorm_warning",
  title: "Severe Thunderstorm Warning for Brisbane",
  state: "QLD",
  warning_group_type: "severe",
  expiry_time: "2026-09-06T09:00:00Z"
};

/** When the fixtures were current: before every expiry below. */
const READ_AT = new Date("2026-09-05T22:20:00Z");

const statesWith = (...warnings) => ({
  "sensor.nudgee_warnings": {
    entity_id: "sensor.nudgee_warnings",
    state: String(warnings.length),
    attributes: { friendly_name: "Nudgee Warnings", warnings }
  }
});

/* ── A warning past its own expiry is not a warning ──────────────────────── */

test("an expired warning is dropped, a current one beside it is kept", () => {
  const between = new Date("2026-09-06T05:00:00Z"); // marine expired at 00:00, land runs to 09:00
  const { summary, count, details } = getBomWarnings(statesWith(LIVE_MARINE_WARNING, SEVERE_LAND_WARNING), between);
  expect(summary).toBe("Severe Thunderstorm Warning for Brisbane");
  expect(count).toBe(1);
  expect(details.map((d) => d.type)).toEqual(["severe_thunderstorm_warning"]);
});

test("when every warning has expired the wall gets silence, not the sensor's count", () => {
  const after = new Date("2026-09-06T00:00:00Z");
  expect(getBomWarnings(statesWith(LIVE_MARINE_WARNING), after)).toMatchObject({ summary: "", count: 0, top: null });
});

test("a warning whose expiry cannot be read is kept", () => {
  for (const expiry_time of [undefined, null, "", "soon"]) {
    expect(getBomWarnings(statesWith({ ...SEVERE_LAND_WARNING, expiry_time })).summary, String(expiry_time))
      .toBe("Severe Thunderstorm Warning for Brisbane");
  }
});

/* ── The reader keeps what BOM said ──────────────────────────────────────── */

test("getBomWarnings preserves type, severity and area, not just the title", () => {
  const { summary, top, details } = getBomWarnings(statesWith(LIVE_MARINE_WARNING), READ_AT);

  expect(summary).toBe("Marine Wind Warning for Queensland");
  expect(details).toHaveLength(1);
  // Each field is asserted by VALUE. A shape-only check ("top is an object")
  // passes against a reader that carries the keys through empty.
  expect(top).toMatchObject({
    title: "Marine Wind Warning for Queensland",
    type: "marine_wind_warning",
    groupType: "minor",
    areaId: "QLD_MW013",
    state: "QLD"
  });
});

test("a string-form warning yields a summary but no detail — absence, not a guess", () => {
  // Some integrations publish bare strings. There is no severity to read, so
  // `top` must be null and the ladder must fall back to the old behaviour
  // rather than invent a tier from the wording of the title.
  const { summary, top, details } = getBomWarnings(statesWith("Flood Warning for the Brisbane River"), READ_AT);

  expect(summary).toBe("Flood Warning for the Brisbane River");
  expect(details).toEqual([]);
  expect(top).toBeNull();
});

test("`details` is not index-aligned with `messages` and `top` still finds the structured one", () => {
  const { messages, details, top } = getBomWarnings(statesWith("A bare string", LIVE_MARINE_WARNING), READ_AT);

  expect(messages).toHaveLength(2);
  expect(details).toHaveLength(1);
  expect(top.type).toBe("marine_wind_warning");
});

/* ── The ladder ───────────────────────────────────────────────────────────── */

test("the tier ladder reads BOM's own severity", () => {
  expect(bomWarningTier({ type: "severe_thunderstorm_warning", groupType: "severe" }))
    .toEqual({ score: 95, interrupt: true });
  expect(bomWarningTier({ type: "flood_warning", groupType: "moderate" }))
    .toEqual({ score: 75, interrupt: false });
  expect(bomWarningTier({ type: "flood_warning", groupType: "minor" }))
    .toEqual({ score: 45, interrupt: false });
});

test("a marine warning is demoted at EVERY severity — the house is not a boat", () => {
  // The one that matters: severe, and still demoted. A ladder that only checked
  // `groupType` would hand a severe marine warning the whole wall.
  expect(bomWarningTier({ type: "marine_wind_warning", groupType: "severe" }))
    .toEqual({ score: 45, interrupt: false });
  expect(bomWarningTier({ type: "marine_gale_warning", groupType: "moderate" }))
    .toEqual({ score: 45, interrupt: false });
});

test("unknown or absent severity keeps the interrupt default — absence is never 'safe'", () => {
  expect(bomWarningTier(null)).toEqual({ score: 95, interrupt: true });
  expect(bomWarningTier({ type: "some_new_bom_type", groupType: "" }))
    .toEqual({ score: 95, interrupt: true });
  expect(bomWarningTier({ type: "fire_danger", groupType: "catastrophic" }))
    .toEqual({ score: 95, interrupt: true });
});

/* ── The flag, in both directions ─────────────────────────────────────────── */

test("flag OFF: the live marine warning is byte-identical to before", () => {
  const { summary, top } = getBomWarnings(statesWith(LIVE_MARINE_WARNING), READ_AT);
  const c = bomCandidate({ bomWarning: summary, bomWarningDetail: top });

  expect(c.score).toBe(95);
  expect(c.interrupt).toBe(true);
  expect(c.text).toBe("Marine Wind Warning for Queensland");
});

test("flag ON: the live marine warning is demoted out of the interrupt band", () => {
  const { summary, top } = getBomWarnings(statesWith(LIVE_MARINE_WARNING), READ_AT);
  const c = bomCandidate({ bomWarning: summary, bomWarningDetail: top, bomSeverity: true });

  expect(c.score).toBe(45);
  expect(c.interrupt).toBe(false);
  // Still a candidate, and still says the same thing — this is a demotion, not
  // a suppression. It reads at the wall; it just no longer seizes it.
  expect(c.text).toBe("Marine Wind Warning for Queensland");
});

test("flag ON: a severe LAND warning still takes the wall", () => {
  const { summary, top } = getBomWarnings(statesWith(SEVERE_LAND_WARNING), READ_AT);
  const c = bomCandidate({ bomWarning: summary, bomWarningDetail: top, bomSeverity: true });

  expect(c.score).toBe(95);
  expect(c.interrupt).toBe(true);
});

/* ── What it actually does on the glass ───────────────────────────────────── */

const heroInAmbient = (candidate) => {
  const queue = rankQueue([candidate], new Date("2026-09-06T08:20:00+10:00"));
  return selectForMode(queue, MODE.AMBIENT, { now: new Date("2026-09-06T08:20:00+10:00") }).hero;
};

test("AMBIENT: the demoted marine warning no longer lights an empty room", () => {
  const { summary, top } = getBomWarnings(statesWith(LIVE_MARINE_WARNING), READ_AT);

  // Before: the only interrupt candidate in the house, so it won an empty room.
  const before = heroInAmbient(bomCandidate({ bomWarning: summary, bomWarningDetail: top }));
  expect(before, "flag-off must still reproduce the defect").not.toBeNull();
  expect(before.id).toBe("bom:Marine Wind Warning for Queensland");

  // After: AMBIENT filters to interrupt-only, so dropping `interrupt` is what
  // clears the wall. Demoting the SCORE alone would leave this assertion red.
  const after = heroInAmbient(
    bomCandidate({ bomWarning: summary, bomWarningDetail: top, bomSeverity: true })
  );
  expect(after).toBeNull();
});

test("AMBIENT: a severe land warning still breaks through with the flag on", () => {
  const { summary, top } = getBomWarnings(statesWith(SEVERE_LAND_WARNING), READ_AT);
  const hero = heroInAmbient(
    bomCandidate({ bomWarning: summary, bomWarningDetail: top, bomSeverity: true })
  );

  expect(hero, "a storm must still reach a wall nobody is standing at").not.toBeNull();
  expect(hero.text).toBe("Severe Thunderstorm Warning for Brisbane");
});

/* ── The add-on's v2 (2026-12-24): no warning_group_type, so the kind decides ─ */

const V2_STORM = {
  id: "IDQ21035", title: "Severe Thunderstorm Warning", sub_title: "Queensland", type: "severe_thunderstorm_warning",
  issue_type: "Update", phase: "update", severity_code: ["STD"], expiry_time: "2026-12-24T09:00:00Z"
};
const V2_SURF = { id: "IDQ20900", title: "Hazardous Surf Warning", type: "hazardous_surf_warning", phase: "alert" };

test("v2: with no severity sent, only the listed kinds are quietened", () => {
  const tier = (type) => bomWarningTier({ type, groupType: "" });
  for (const type of ["ocean_wind_warning", "hazardous_surf_warning", "sheep_graziers_warning", "bushwalkers_weather_alert", "frost_warning", "road_weather_alert"])
    expect(tier(type), type).toEqual({ score: 45, interrupt: false });
  for (const type of ["heatwave_warning", "flood_watch"]) expect(tier(type), type).toEqual({ score: 75, interrupt: false });
  for (const type of ["severe_thunderstorm_warning", "severe_weather_warning", "flood_warning", "fire_weather_warning", "tropical_cyclone_warning", "tsunami_warning", "coastal_hazard_warning", "WXX"])
    expect(tier(type), type).toEqual({ score: 95, interrupt: true });
  // BOM's own word still wins when it is sent.
  expect(bomWarningTier({ type: "frost_warning", groupType: "severe" })).toEqual({ score: 95, interrupt: true });
});

test("v2: a cancellation is not a warning: alone it leaves nothing, and it hides no live one", () => {
  // As the Bureau sent it on 2027-01-02, a day and a half before its expiry.
  const over = { id: "IDQ21013", type: "heatwave_warning", phase: "cancelled", title: "Cancellation of heatwave warning for Queensland", expiry_time: "2027-01-03T10:17:51Z" };
  const at = new Date("2027-01-02T05:00:00Z");
  expect(getBomWarnings(statesWith(over), at)).toMatchObject({ summary: "", count: 0, messages: [], details: [], top: null });
  const live = { ...V2_STORM, expiry_time: "2027-01-02T09:00:00Z" };
  for (const list of [[over, live], [live, over]])
    expect(getBomWarnings(statesWith(...list), at)).toMatchObject({ summary: "Severe Thunderstorm Warning", count: 1 });
  // The title alone is not enough to drop one.
  expect(getBomWarnings(statesWith({ ...over, phase: "update" }), at).count).toBe(1);
});

test("v2: one marked cancelled but still worded as a warning is quiet, and is not hidden", () => {
  const { top } = getBomWarnings(statesWith({ ...V2_STORM, phase: "cancelled" }), READ_AT);
  expect(top.title).toBe("Severe Thunderstorm Warning");
  expect(bomWarningTier(top)).toEqual({ score: 75, interrupt: false });
});

test("a storm listed after a surf warning is still the one named", () => {
  const { details } = getBomWarnings(statesWith(V2_SURF, V2_STORM), READ_AT);
  expect(details).toHaveLength(2);
  expect(loudestWarning(details).type).toBe("severe_thunderstorm_warning");
  expect(loudestWarning([])).toBeNull();
});

test("an unavailable warnings sensor is not a warning called 'unavailable'", () => {
  for (const state of ["unavailable", "unknown"])
    expect(getBomWarnings({ "sensor.nudgee_warnings": { entity_id: "sensor.nudgee_warnings", state, attributes: {} } }).summary).toBe("");
});

test("hail is warned of only by a live severe thunderstorm warning with the Bureau naming hail", () => {
  const now = new Date("2026-12-24T07:00:00Z");
  const big = { extended: "A thunderstorm likely, possibly severe with damaging winds, large hail and heavy rain." };
  const dry = { extended: "Partly cloudy." };
  const says = (w, outlook) => hailWarned(statesWith(...[w].flat()), outlook, now);
  expect(says(V2_STORM, big)).toBe(true);
  expect(says({ ...V2_STORM, phenomena_summary: ["Damaging winds", "Large hailstones"] }, dry)).toBe(true);
  expect(says(V2_STORM, dry)).toBe(false);
  expect(says(V2_SURF, big)).toBe(false);
  expect(says([], big)).toBe(false);
  expect(says({ ...V2_STORM, phase: "cancelled" }, big)).toBe(false);
  expect(says({ ...V2_STORM, expiry_time: "2026-12-24T06:59:00Z" }, big)).toBe(false);
  expect(hailWarned({}, big, now)).toBe(false);
});
