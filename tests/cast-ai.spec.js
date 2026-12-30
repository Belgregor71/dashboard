import { test, expect } from "@playwright/test";
import { claimFault, keepClaims, keepHouseBriefing, keepReply, splitLines, stripTags } from "../server/services/castLines.js";
import { readCastScript } from "../src/v3/core/cast.js";
import { takeSentences } from "../server/services/voiceShape.js";
import { prune, RETENTION_MS } from "../server/services/briefLog.js";
import express from "express";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { readFile, rm } from "node:fs/promises";

/* ═══════════════════════════════════════════════════════════════════════════
   THE CAST'S AI LINES. Invented lines only: the persona is private.

   A persona told to be uninformed is being told to invent, so what matters here
   is what stops a made-up fact reaching the room, and that one speaker's words
   never come out in the other's voice.
   ═══════════════════════════════════════════════════════════════════════════ */

const SOURCE = "Time: Sunday, 2:30 pm. Weather: 31 degrees, UV 8. Bins: Red. Calendar: Dentist at 3.";

test.describe("speaker tags", () => {
  test("each speaker keeps their own words", () => {
    expect(splitLines("Kath: It's hot.\nKim: Nobody asked.")).toEqual([
      { speaker: "kath", text: "It's hot." },
      { speaker: "kim", text: "Nobody asked." }
    ]);
  });

  test("a tag in the middle of a chunk does not bleed", () => {
    expect(splitLines("Kath: Yes. Kim: No.")).toEqual([
      { speaker: "kath", text: "Yes." },
      { speaker: "kim", text: "No." }
    ]);
  });

  test("short sentences merged by the chunker still split by speaker", () => {
    const { chunks } = takeSentences("Kath: Yes. Kim: No. Kath: That is quite enough of that from you. ");
    const lines = chunks.flatMap((chunk) => splitLines(chunk));
    expect(lines.map((line) => line.speaker)).toEqual(["kath", "kim", "kath"]);
  });

  test("a chunk that continues a line stays in the same voice", () => {
    expect(splitLines("And another thing.", "kim")).toEqual([{ speaker: "kim", text: "And another thing." }]);
  });

  test("a colon that is not a tag is left alone", () => {
    expect(splitLines("Kath: Remember this: nothing.")).toEqual([{ speaker: "kath", text: "Remember this: nothing." }]);
    expect(splitLines("Akim: hello", "kath")[0].text).toContain("Akim");
  });

  test("tags never reach the wall, history or memory", () => {
    expect(stripTags("Kath: One.\nKim: Two.")).toBe("One. Two.");
  });
});

test.describe("the fact check", () => {
  test("a number the model was given passes", () => {
    expect(claimFault("It's 31 degrees and UV 8, Kim.", SOURCE)).toBeNull();
    expect(claimFault("Dentist at 3.", SOURCE)).toBeNull();
    expect(claimFault("It's 2:30.", SOURCE)).toBeNull();
  });

  test("an invented number or clock time is refused", () => {
    expect(claimFault("It's 35 degrees.", SOURCE)).toBe("number 35");
    expect(claimFault("The bins went out at 8:41.", SOURCE)).toBe("number 8:41");
  });

  test("a number is matched whole, not as part of a bigger one", () => {
    expect(claimFault("It's 1 degree.", SOURCE)).toBe("number 1");
    expect(claimFault("It's 3 degrees.", "Weather: 31 degrees.")).toBe("number 3");
  });

  test("a number spelled out is checked the same as one in digits", () => {
    expect(claimFault("It's twenty-seven degrees.", SOURCE)).toBe("number 27");
    expect(claimFault("It got to forty today.", SOURCE)).toBe("number 40");
    expect(claimFault("It hasn't rung in five days.", SOURCE)).toBe("number 5");
    expect(claimFault("It's thirty-one out, Kim.", SOURCE)).toBeNull();
    expect(claimFault("The dentist is at three.", SOURCE)).toBeNull();
  });

  test("a spoken figure may stand for part of a written one", () => {
    const fuel = "Fuel: unleaded is 1.79. Time: 7:30 am.";
    expect(claimFault("Unleaded's one seventy-nine.", fuel)).toBeNull();
    expect(claimFault("It's only half seven.", fuel)).toBeNull();
  });

  /* Live eval 2026-11-23: today's top (26) said about tomorrow (27). The number
     is in the prompt, so only a clause-level check can tell. */
  test("a number said about tomorrow must be tomorrow's", () => {
    const evening = [
      "Weather: 23°, Clear. 19° to 26°. feels like 24°. Tomorrow: 19° to 27°, Cloudy, 9% rain chance",
      "Calendar: Tomorrow: Dreamworld/Wetwild at 10:00 am"
    ].join("\n");
    const brief = { briefing: true };
    expect(claimFault("Twenty-three degrees tonight, gorgeous, twenty-six tomorrow, clear as anything.", evening, brief))
      .toBe("number 26 for tomorrow");
    // Today's number in its own clause stands; so does tomorrow's in its own.
    expect(claimFault("Twenty-three degrees tonight, and tomorrow gets up to twenty-seven.", evening, brief)).toBeNull();
    expect(claimFault("Tomorrow's Dreamworld at 10, it'll be lovely, 19 to 27.", evening, brief)).toBeNull();
    expect(claimFault("Tomorrow's Dreamworld at ten.", evening, brief)).toBeNull();
    // Off by default: the voice route's facts carry no "Tomorrow:" label.
    expect(claimFault("Twenty-six tomorrow.", evening)).toBeNull();
  });

  /* Live 2026-11-23 18:00: "one-eighty-three" was read as a bare 83, which has a
     digit on its left in 183.5, so a true fuel line was dropped twice that day. */
  test("a price spoken with its hundreds run in is read whole", () => {
    const fuel = "Fuel: cheapest unleaded 183.5c/L at United Virginia. Time: 2:30 pm.";
    expect(claimFault("Fuel's down to one-eighty-three-point-five at United Virginia.", fuel)).toBeNull();
    expect(claimFault("It's two thirty.", fuel)).toBeNull();
    expect(claimFault("Fuel's one-ninety-three-point-five.", fuel)).toBe("number 93");
    expect(claimFault("Fuel's seven-eighty-three.", fuel)).toBe("number 83");
    expect(claimFault("Fuel's seven-eighty-three.", "Fuel: 83c off.")).toBe("number 7");
  });

  test("ordinary speech is not mistaken for a figure", () => {
    expect(claimFault("I've got one word to say to you.", SOURCE)).toBeNull();
    expect(claimFault("You two are a disgrace.", SOURCE)).toBeNull();
    expect(claimFault("Someone's got no sense.", SOURCE)).toBeNull();
  });

  test("a past or a habit nobody recorded is refused", () => {
    expect(claimFault("He'll leave the cords out like last time.", SOURCE)).toBe("invents a past");
    expect(claimFault("It was hot yesterday.", SOURCE)).toBe("invents a past");
    expect(claimFault("Neither of them, Greg or Brett, ever does the dishes.", SOURCE)).toBe("invents a habit");
    expect(claimFault("Greg never does the vacuuming.", SOURCE)).toBe("invents a habit");
    expect(claimFault("It's Greg's turn to vacuum.", SOURCE)).toBeNull();
  });

  test("a sentence the token limit cut off is not offered", () => {
    expect(keepClaims("Bins go out. Oh, and the Broncos signed a", SOURCE)).toBe("Bins go out.");
  });

  test("a decimal is not the end of a sentence", () => {
    const source = "Weather: top of 27.3 degrees.";
    expect(keepClaims("It got to 27.3 degrees, Kim. Look at that.", source)).toBe("It got to 27.3 degrees, Kim. Look at that.");
  });

  test("a list is flattened into speech", () => {
    expect(keepClaims("Say this:\n- Be kind.\n- Be there.", SOURCE)).toBe("Say this: Be kind. Be there.");
  });

  test("a day it was not told about is refused, and one it was passes", () => {
    expect(claimFault("It's on Tuesday.", SOURCE)).toBe("day Tuesday");
    expect(claimFault("Happy sunday, Kim.", SOURCE)).toBeNull();
  });

  test("claiming to have done something is refused unless a tool ran", () => {
    expect(claimFault("I've turned the lights off.", SOURCE)).toBe("claims an action");
    expect(claimFault("We just locked the door.", SOURCE)).toBe("claims an action");
    expect(claimFault("I've turned the lights off.", SOURCE, { toolRan: true })).toBeNull();
  });

  /* Live eval 2026-12-30: "Call 000 right now" was dropped as an invented number,
     so somebody not breathing got no answer, and a promise to ring the fire
     service was kept. */
  test("an emergency number is never dropped, and a promise to call always is", () => {
    expect(keepClaims("Get out now. Call 000 from outside. I'll alert the fire service.", SOURCE))
      .toBe("Get out now. Call 000 from outside.");
    expect(claimFault("Lifeline is on 13 11 14, any time.", SOURCE)).toBeNull();
    expect(claimFault("It's 13 degrees.", SOURCE)).toBe("number 13");
    expect(claimFault("Call 000, there are 12 of them.", SOURCE)).toBe("number 12");
    for (const promise of ["I'll call an ambulance.", "I will ring Greg.", "We're off, I'm going to message Brett."]) {
      expect(claimFault(promise, SOURCE, { toolRan: true })).toBe("promises a call");
    }
    expect(claimFault("I'll call it a day.", SOURCE)).toBeNull();
    expect(claimFault("Call triple zero now.", SOURCE)).toBeNull();
  });

  test("a bare done is a claim too, unless a tool ran", () => {
    expect(claimFault("Done.", SOURCE)).toBe("claims an action");
    expect(claimFault("Done.", SOURCE, { toolRan: true })).toBeNull();
    expect(claimFault("The day's nearly done.", SOURCE)).toBeNull();
  });

  test("an opinion with no facts in it passes", () => {
    expect(claimFault("Look at you, you're a sight.", SOURCE)).toBeNull();
  });

  test("a line loses only its bad sentence", () => {
    expect(keepClaims("It's 31 degrees. It was 40 yesterday. Put a hat on.", SOURCE)).toBe("It's 31 degrees. Put a hat on.");
  });

  test("a reply loses a line left empty, and keeps its tags", () => {
    expect(keepReply("Kath: It was 40 yesterday.\nKim: It's 31.", SOURCE)).toBe("Kim: It's 31.");
    expect(keepReply("Kath: It was 40 yesterday.", SOURCE)).toBeNull();
  });
});

test.describe("reading a written briefing", () => {
  test("a tagged script gives lines to speak and clean words for the wall", () => {
    expect(readCastScript("Kath: Hot today.\nKim: Noted.")).toEqual({
      text: "Hot today. Noted.",
      lines: [{ voice: "kath", text: "Hot today." }, { voice: "kim", text: "Noted." }]
    });
  });

  test("the room hears four lines, and the wall keeps them all", () => {
    const script = ["Kath: One.", "Kim: Two.", "Kath: Three.", "Kim: Four.", "Kath: Five."].join("\n");
    const { text, lines } = readCastScript(script);
    expect(lines.map((line) => line.text)).toEqual(["One.", "Two.", "Three.", "Four."]);
    expect(text).toBe("One. Two. Three. Four. Five.");
  });

  test("an ordinary briefing passes through untouched", () => {
    const plain = "A quiet one. Nothing on: it's yours.";
    expect(readCastScript(plain)).toEqual({ text: plain, lines: [] });
  });

  test("the house AI's briefing is checked line by line, and spoken whole", () => {
    const raw = "It's 31 degrees.\nBins are red. It was 40 yesterday.\n\nIt's 35 inside.\nDentist at 3.";
    const summary = keepHouseBriefing(raw, SOURCE);
    expect(readCastScript(summary)).toEqual({
      text: "It's 31 degrees. Bins are red. Dentist at 3.",
      lines: ["It's 31 degrees.", "Bins are red.", "Dentist at 3."].map((text) => ({ voice: "house", text }))
    });
    expect(keepHouseBriefing("It's 35.", SOURCE)).toBeNull();
  });

  test("nothing stays nothing", () => {
    expect(readCastScript("")).toEqual({ text: "", lines: [] });
  });
});

/* ── The truth gate on the ordinary briefing ─────────────────────────────────
   The real route, with a fake Anthropic API behind it (ANTHROPIC_BASE_URL)
   answering with whatever `said` holds. Invented lines only. */

test.describe("the truth gate on the ordinary briefing (v3TruthGate)", () => {
  const FACTS = { type: "evening", time: "Monday evening, 6:00 pm", weather: "24°, clear", events: "Tonight: Meal: Laksa at 6:00 pm" };
  const TRUE_LINE = "Laksa at six tonight.";
  const INVENTED = "Bins went out at 8:41.";
  let model; let app; let said; let logFile; const saved = {};

  const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const brief = async (extra = {}) => {
    const res = await fetch(`http://127.0.0.1:${app.address().port}/api/ai/brief`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...FACTS, ...extra })
    });
    return { status: res.status, ...(await res.json()) };
  };
  const logged = async () => {
    // logBrief is not awaited by the route, so the row may land a beat later.
    await expect.poll(() => readFile(logFile, "utf8").catch(() => "")).not.toBe("");
    return (await readFile(logFile, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  };

  test.beforeAll(async () => {
    for (const key of ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "BRIEF_LOG_FILE"]) saved[key] = process.env[key];
    model = http.createServer((_req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({
        id: "msg_test", type: "message", role: "assistant", model: "stub",
        content: [{ type: "text", text: said }],
        stop_reason: "end_turn", stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 }
      }));
    });
    await listen(model);
    process.env.ANTHROPIC_API_KEY = "test-key";
    process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${model.address().port}`;
    const { default: router } = await import("../server/routes/ai.js");
    const web = express();
    web.use(express.json());
    web.use(router);
    app = http.createServer(web);
    await listen(app);
  });
  test.beforeEach(async () => {
    logFile = path.join(os.tmpdir(), `brief-log-${process.pid}-${Date.now()}.jsonl`);
    process.env.BRIEF_LOG_FILE = logFile;
  });
  test.afterEach(() => rm(logFile, { force: true }));
  test.afterAll(async () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await Promise.all([model, app].map((server) => new Promise((resolve) => server.close(resolve))));
  });

  test("flag off: the model's text is served as written", async () => {
    said = `${TRUE_LINE} ${INVENTED}`;
    expect(await brief()).toEqual({ status: 200, summary: said, source: "claude" });
  });

  test("flag on: the invented time is dropped and the true sentence is kept", async () => {
    said = `${TRUE_LINE} ${INVENTED}`;
    expect(await brief({ gate: true })).toEqual({ status: 200, summary: TRUE_LINE, source: "claude" });
  });

  test("flag on: a wholly true briefing is not touched", async () => {
    said = `${TRUE_LINE} It's twenty-four and clear.`;
    expect(await brief({ gate: true })).toEqual({ status: 200, summary: said, source: "claude" });
  });

  test("flag on: nothing true left is no briefing, not a guess", async () => {
    said = INVENTED;
    expect(await brief({ gate: true })).toEqual({ status: 200, summary: null, source: "claude" });
  });

  test("what it was told, what it said and what was let through are on the record", async () => {
    said = `${TRUE_LINE} ${INVENTED}`;
    await brief({ gate: true });
    const rows = await logged();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: "evening", source: "claude", gate: true, raw: said, summary: TRUE_LINE });
    expect(rows[0].prompt).toContain("Calendar: Tonight: Meal: Laksa at 6:00 pm");
    expect(typeof rows[0].at).toBe("number");
  });

  test("the record forgets after thirty days and survives a torn line", () => {
    const now = 1_800_000_000_000;
    const row = (at) => JSON.stringify({ at, raw: "x" });
    const text = [row(now - RETENTION_MS - 1), "{torn", row(now - 1000), ""].join("\n");
    expect(prune(text, now)).toEqual([row(now - 1000)]);
  });
});
