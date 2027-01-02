# Voice response times

Two times per spoken request, kept in the daily record (`data/daily/daily.jsonl`, `voice.responseTime`).
Built in the server and the page only. The microphone program is not involved and its log is never read.

| Name | From | To | Quality |
|---|---|---|---|
| `stopToText` | the person stops talking | their words reach the server | always `estimated` |
| `textToSound` | the words reach the server | the answer starts to play | `measured`, or `partial` if the server was down for part of the day |

## How each is taken

**`stopToText`.** Nothing tells the server when someone stopped talking. It knows when the last loudness frame
arrived, which is when recording ended, and adds the usual wait before that, `END_WAIT_MS` (480 ms). The wait really
varies from about 0.4 s to 2 s, so **one value can be more than a second short**. Read a day's pattern, not one request.

**`textToSound`.** The server numbers each request. The page attaches to the exact audio of its own answer and reports
that number on the audio's `playing` event (`answerAudio()` in `src/v3/core/voice.js`, `POST /api/voice/answer`).
Only the two places an answer is spoken from are attached, so the doorbell, timers, the briefing, arrivals and a
video's own sound cannot be counted. `POST /api/voice/speaking` is not used: it is true for all of them.

## What is counted

| What happened | Recorded as |
|---|---|
| An answer was spoken | a time, and one of `fast`, `medium`, `slow` |
| Answered on screen or by an action, or the voice was unreachable and the canned excuse played | `noSpokenAnswer`, never a time of 0 |
| A newer request replaced it | nothing: neither time is kept |
| The page never reported within 90 s (reloaded, or its voice is off) | `notKnown` |
| Made while the page is marked as under test | nothing |

Bands, in `VOICE_BANDS`: `stopToText` fast under 1 s, slow from 2 s; `textToSound` fast under 1 s, slow from 3 s.
`typicalMs` (the median) and `slowestMs` sit beside the counts. With no requests both are `null`.

## Privacy

Durations only: no words, no speaker, no time of day, no list of requests in the permanent record. Until the day's row
is written its durations wait in `state.json`, sorted so that their order is lost, and go within three days.

`GET /api/voice/timing` (kiosk only) gives the last 20 requests' durations, for checking against a recording. It is
held in memory and a restart clears it.

## Undo

Revert the change. `DAILY_RECORD=0` stops anything being stored.
