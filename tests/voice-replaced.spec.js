import http from "node:http";
import express from "express";
import { test, expect } from "@playwright/test";

/* Latest wins, the server half. The page hangs up when a newer request replaces the one
   the house voice is thinking about, and a light that voice then decides to switch must
   stay as it is. A fake model and a fake house, because the suite's own server has neither. */

const listen = (handler) => new Promise((resolve) => {
  const server = http.createServer(handler).listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
});

for (const stream of [false, true]) {
  test(`a request the page gave up on switches nothing (${stream ? "streamed" : "plain"})`, async () => {
    let asked = 0;
    let release;
    const switched = [];
    const message = (content, stop_reason) => ({
      id: "m", type: "message", role: "assistant", model: "fake", content, stop_reason, stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 }
    });
    const light = { type: "tool_use", id: "t1", name: "set_switch", input: { entity_id: "switch.patio_light", state: "on" } };
    const model = await listen(async (_req, res) => {
      asked += 1;
      const first = asked % 2 === 1;
      if (first) await new Promise((resolve) => { release = resolve; });
      const block = first ? light : { type: "text", text: "Done." };
      const stop = first ? "tool_use" : "end_turn";
      if (!stream) {
        res.setHeader("content-type", "application/json");
        return res.end(JSON.stringify(message([block], stop)));
      }
      res.setHeader("content-type", "text/event-stream");
      const send = (event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      send({ type: "message_start", message: message([], null) });
      send({ type: "content_block_start", index: 0, content_block: first ? { ...light, input: {} } : { type: "text", text: "" } });
      send({ type: "content_block_delta", index: 0, delta: first
        ? { type: "input_json_delta", partial_json: JSON.stringify(light.input) } : { type: "text_delta", text: "Done." } });
      send({ type: "content_block_stop", index: 0 });
      send({ type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } });
      send({ type: "message_stop" });
      return res.end();
    });
    const house = await listen((req, res) => {
      switched.push(req.url);
      res.setHeader("content-type", "application/json");
      res.end("[]");
    });

    const set = { ANTHROPIC_API_KEY: "fake", ANTHROPIC_BASE_URL: model.url, HA_HOST: house.url, HA_TOKEN: "fake", VOICE_TOOLS_ENABLED: "1", VOICE_MEMORY_ENABLED: "0" };
    const before = Object.fromEntries(Object.keys(set).map((key) => [key, process.env[key]]));
    Object.assign(process.env, set);
    let app;
    try {
      // A fresh copy per test: the module keeps its model client, and that keeps its address.
      const { default: router } = await import(`../server/routes/voice.js?replaced=${stream}`);
      app = await listen(express().use(express.json()).use(router));
      const ask = (signal) => fetch(`${app.url}/api/voice/converse`, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal,
        body: JSON.stringify({ text: "patio light on", stream })
      }).then((res) => res.text());

      const page = new AbortController();
      const gaveUp = ask(page.signal).catch((err) => err.name);
      await expect.poll(() => asked).toBe(1);
      page.abort();
      expect(await gaveUp).toBe("AbortError");
      await new Promise((resolve) => setTimeout(resolve, 200));
      release();
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(switched).toEqual([]);
      expect(asked, "it went back to the model").toBe(1);

      // The control: the same request, waited for, does switch it.
      asked = 0;
      release = null;
      const waited = ask();
      await expect.poll(() => typeof release).toBe("function");
      release();
      expect(await waited).toContain("Done.");
      expect(switched).toEqual(["/api/services/switch/turn_on"]);
    } finally {
      for (const [key, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      for (const each of [app, model, house]) {
        each?.server.closeAllConnections();
        each?.server.close();
      }
    }
  });
}
