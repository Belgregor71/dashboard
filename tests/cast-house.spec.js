import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { buildBriefPayload } from "../src/js/modules/aiBriefing.js";

/* The house AI on the two lanes where a model writes its words: the briefing and
   an answer. Real routes, a fake model that keeps the persona it was sent. The
   personas here are invented: the real one is private. */

const PERSONA = { duo: "PAIR-PERSONA", house: "HOUSE-PERSONA" };
const TRUE_LINE = "Laksa at 6 tonight.";
const INVENTED = "The bins went out at 8:41.";
const listen = (handler) => new Promise((resolve) => {
  const server = http.createServer(handler).listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
});

test.describe("the house AI, through the real routes", () => {
  let model; let app; let dir; let said; let system; const before = {};

  test.beforeAll(async () => {
    model = await listen(async (req, res) => {
      let body = "";
      for await (const part of req) body += part;
      const asked = JSON.parse(body);
      system = JSON.stringify(asked.system);
      const message = (content) => ({
        id: "m", type: "message", role: "assistant", model: "fake", content, stop_reason: "end_turn", stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 }
      });
      if (!asked.stream) {
        res.setHeader("content-type", "application/json");
        return res.end(JSON.stringify(message([{ type: "text", text: said }])));
      }
      res.setHeader("content-type", "text/event-stream");
      const send = (event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      send({ type: "message_start", message: message([]) });
      send({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      send({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: said } });
      send({ type: "content_block_stop", index: 0 });
      send({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
      send({ type: "message_stop" });
      return res.end();
    });
    dir = mkdtempSync(path.join(os.tmpdir(), "cast-house-"));
    writeFileSync(path.join(dir, "persona.txt"), PERSONA.duo);
    writeFileSync(path.join(dir, "persona-house.txt"), PERSONA.house);
    const set = {
      ANTHROPIC_API_KEY: "fake", ANTHROPIC_BASE_URL: model.url, CAST_DIR: dir, HOUSE_CAST_ENABLED: "1",
      VOICE_MEMORY_ENABLED: "0", VOICE_TOOLS_ENABLED: "0", BRIEF_LOG_FILE: path.join(dir, "brief.jsonl")
    };
    for (const key of Object.keys(set)) before[key] = process.env[key];
    Object.assign(process.env, set);
    // Fresh copies: each module keeps its model client, and that keeps its address.
    const { default: voice } = await import("../server/routes/voice.js?house");
    const { default: ai } = await import("../server/routes/ai.js?house");
    app = await listen(express().use(express.json()).use(voice).use(ai));
  });
  test.afterAll(async () => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    for (const each of [app, model]) {
      each?.server.closeAllConnections();
      each?.server.close();
    }
    rmSync(dir, { recursive: true, force: true });
  });

  const post = (route, body) => fetch(`${app.url}${route}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
  const FACTS = { type: "evening", time: "Monday evening, 6:00 pm", events: "Tonight: Meal: Laksa at 6:00 pm" };

  test("a briefing is written by its own persona, checked, and marked for its voice", async () => {
    said = `${TRUE_LINE}\n${INVENTED}\nTry to contain yourselves.`;
    const { summary } = await (await post("/api/ai/brief", { ...FACTS, cast: "house" })).json();
    expect(summary).toBe(`House: ${TRUE_LINE}\nHouse: Try to contain yourselves.`);
    expect(system).toContain(PERSONA.house);
    expect(system).not.toContain(PERSONA.duo);
  });

  test("the pair's briefing still comes from the pair", async () => {
    said = `Kath: ${TRUE_LINE}\nKim: ${INVENTED}`;
    const { summary } = await (await post("/api/ai/brief", { ...FACTS, cast: true })).json();
    expect(summary).toBe(`Kath: ${TRUE_LINE}`);
    expect(system).toContain(PERSONA.duo);
    expect(system).not.toContain(PERSONA.house);
  });

  test("a streamed answer goes out in the house's voice, without the invented part", async () => {
    said = "Nothing on tonight, as far as I can tell. The bins went out at 8:41 this morning, for the record. ";
    const body = await (await post("/api/voice/converse", { text: "what's on", stream: true, cast: "house" })).text();
    const chunks = [...body.matchAll(/event: chunk\ndata: (.*)/g)].map((m) => JSON.parse(m[1]));
    expect(chunks).toEqual([{ text: "Nothing on tonight, as far as I can tell.", speaker: "house" }]);
    expect(system).toContain(PERSONA.house);
    expect(system).not.toContain(PERSONA.duo);
  });

  test("so does one that is not streamed", async () => {
    said = `Nothing on tonight. ${INVENTED}`;
    const { reply } = await (await post("/api/voice/converse", { text: "what's on", cast: "house" })).json();
    expect(reply).toBe("Nothing on tonight.");
  });
});

test.describe("who the page asks to write the briefing", () => {
  const CTX = { type: "evening", generatedAt: new Date("2026-07-06T18:00:00"), news: [], chores: [], people: [], calendar: { today: [], tomorrow: [] } };
  const ask = (features) => {
    const had = globalThis.window;
    globalThis.window = { CONFIG: { features } };
    try { return buildBriefPayload(CTX); } finally {
      if (had === undefined) delete globalThis.window; else globalThis.window = had;
    }
  };

  test("the flag picks the cast, and with the cast off nobody is named", () => {
    const today = new Date();
    const memorial = (today.getMonth() === 3 && today.getDate() === 25) || (today.getMonth() === 10 && today.getDate() === 11);
    test.skip(memorial, "the cast stands down today, by design");
    expect(ask({ v3CastVoice: true, v3HouseAiVoice: true }).cast).toBe("house");
    expect(ask({ v3CastVoice: true }).cast).toBe(true);
    expect(ask({ v3HouseAiVoice: true })).not.toHaveProperty("cast");
  });
});
