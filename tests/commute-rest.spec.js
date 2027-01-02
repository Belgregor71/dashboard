import { test, expect } from "@playwright/test";
import { EventEmitter } from "node:events";
import https from "node:https";
import { PassThrough } from "node:stream";
import express from "express";
import commuteRoutes from "../server/routes/commute.js";
import { getHealth } from "../server/services/healthService.js";

/* TomTom refused every route at the end of Oct, Nov and Dec 2026 and nothing said so: the store
   polls all night, and commute was not a health feed. The real route runs here in this process,
   against a fake TomTom, so no key or network is needed. */

const ADDRESS = "1 Invented Street";
const clock = (offsetMin) => new Date(Date.now() + offsetMin * 60_000).toTimeString().slice(0, 5);
const commuteFeed = () => getHealth().feeds.find((f) => f.id === "commute");

let server;
let asked;
let reply;
let realRequest;
let savedEnv;

test.beforeEach(async () => {
  savedEnv = { ...process.env };
  Object.assign(process.env, {
    TOMTOM_API_KEY: "test", COMMUTE_ORIGIN: ADDRESS, COMMUTE_GREG_DEST: ADDRESS, COMMUTE_BRETT_DEST: ""
  });
  asked = 0;
  realRequest = https.request;
  https.request = () => {
    asked += 1;
    const req = new EventEmitter();
    req.destroy = () => {};
    req.setTimeout = () => req;
    req.end = () => setImmediate(() => {
      const res = Object.assign(new PassThrough(), { statusCode: reply.status, statusMessage: "", headers: {}, rawHeaders: [] });
      req.emit("response", res);
      res.end(reply.body);
    });
    return req;
  };
  const app = express().use(commuteRoutes);
  server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
});

test.afterEach(async () => {
  https.request = realRequest;
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
  await new Promise((resolve) => server.close(resolve));
});

function panel({ off }) {
  process.env.DISPLAY_OFF_START = clock(off ? -60 : 60);
  process.env.DISPLAY_OFF_END = clock(off ? 60 : 180);
}

async function all() {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/commute/all`);
  expect(res.status).toBe(200);
  return res.json();
}

test("with the panel off TomTom is not asked, and the legs say they have no number", async () => {
  reply = { status: 403, body: "" };
  panel({ off: true });
  expect(await all()).toEqual({ legs: [{ id: "greg", label: "Greg", seconds: null, trafficDelaySeconds: null }] });
  expect(asked).toBe(0);
});

test("with the panel on TomTom is asked, and a refusal reaches the watchdog", async () => {
  reply = { status: 403, body: "" };
  panel({ off: false });
  expect((await all()).legs[0].seconds).toBeNull();
  expect(asked).toBeGreaterThan(0);
  expect(commuteFeed().lastError).toBe("HTTP 403");
});

test("a geocode failure quotes the address, and the health feed must not", async () => {
  reply = { status: 200, body: '{"results":[]}' };
  panel({ off: false });
  await all();
  expect(asked).toBeGreaterThan(0);
  expect(commuteFeed().lastError).toBe("no drive times");
  expect(JSON.stringify(getHealth())).not.toContain(ADDRESS);
});

test("a drive time clears the fault", async () => {
  reply = { status: 403, body: "" };
  panel({ off: false });
  await all();
  expect(commuteFeed().lastError).toBe("HTTP 403");
  reply = {
    status: 200,
    body: '{"results":[{"position":{"lat":1,"lon":1}}],"routes":[{"summary":{"travelTimeInSeconds":600}}]}'
  };
  expect((await all()).legs[0].seconds).toBe(600);
  expect(commuteFeed()).toMatchObject({ lastError: null, lastSuccessAt: expect.any(Number) });
});
