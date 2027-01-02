import { test, expect } from "@playwright/test";
import { worthReconnecting, noteReconnect, newlyGivenUp } from "../server/services/recoveryService.js";

/* A driver that reconnects is not a camera that came back. In December 2026 the self-heal
   could reconnect for ever, logging "ok" each time, while a camera stayed silent. */

const MIN = 60_000;
const SIX_HOURS = 6 * 60 * MIN;
const silentFor = (id, silentMs) => ({ id, label: id, level: "error", silentMs });
const ids = (cameras) => cameras.map((c) => c.id);

test("a camera no reconnect has brought back is left alone after three tries", () => {
  const tries = new Map();
  let now = Date.parse("2027-01-02T00:00:00Z");
  const since = now - 40 * 60 * MIN;
  for (let i = 0; i < 3; i += 1) {
    const cameras = [silentFor("shed", now - since)];
    expect(ids(worthReconnecting(cameras, tries, now)), `try ${i + 1}`).toEqual(["shed"]);
    noteReconnect(cameras, tries, now);
    now += SIX_HOURS;
  }
  expect(worthReconnecting([silentFor("shed", now - since)], tries, now)).toEqual([]);
});

test("a camera that has given up does not stop the repair of one that has not", () => {
  const now = Date.now();
  const tries = new Map([["shed", { count: 3, at: now - SIX_HOURS }]]);
  const cameras = [silentFor("shed", 40 * 60 * MIN), silentFor("doorbell", 20 * 60 * MIN)];
  expect(ids(worthReconnecting(cameras, tries, now))).toEqual(["doorbell"]);
});

test("giving up is said once, and only after the last reconnect has had its six hours", () => {
  const now = Date.now();
  const cameras = [silentFor("shed", 40 * 60 * MIN)];
  const tries = new Map();
  for (let i = 0; i < 3; i += 1) noteReconnect(cameras, tries, now);
  expect(newlyGivenUp(cameras, tries, now + 10 * MIN)).toEqual([]);
  expect(ids(newlyGivenUp(cameras, tries, now + SIX_HOURS))).toEqual(["shed"]);
  expect(newlyGivenUp(cameras, tries, now + 2 * SIX_HOURS)).toEqual([]);
});

test("a camera that moved after its last reconnect gets its tries back", () => {
  const now = Date.now();
  const tries = new Map([["shed", { count: 3, at: now - 48 * 60 * MIN }]]);
  expect(ids(worthReconnecting([silentFor("shed", 5 * 60 * MIN)], tries, now))).toEqual(["shed"]);
  expect(tries.has("shed")).toBe(false);
});
