# CLAUDE.md

## Project: Kiosk Dashboard (GMKtec G11, migrated off a Raspberry Pi 4 on 2026-08-01)

### Definition of Done — read this before answering anything

**Verdict first.** For any feasibility or "should we do X" question, the first line is
one of **YES / NO / YES-BUT**, then one sentence of reasoning, and only then the detail.
A plan whose conclusion is buried in the middle has already failed — it cost a whole
session once, ending in "sorry i'm confused can this be done or not".

**Restate a multi-part request as a numbered checklist before touching code**, and
re-print that checklist at the end with `DONE` / `DEPLOYED` / `NOT DONE` per item and
nothing above it. Requests here routinely bundle 3-4 asks (feature + bug fix + deploy +
doc update) and **the misses happen at the seams**: three ambient-archive design
directions were asked for, one shipped, and the gap was found by the owner looking at
the live wall — not by anything in the session.

**A partially-completed request is never reported as complete.** Say which parts landed,
which are committed but not deployed, and which were not built at all. Scaling the work
down is the owner's call, not the session's.

**"Shipped" means verified on the live G11/kiosk, not green tests.** See "Verification &
Deployment". 1,937 green tests did not notice the briefing inventing an "8:41" that never
happened; a glance at the wall did.

### Release: a pull request the owner merges

**The owner's merge is the only way anything reaches the wall.** The G11 pulls `main`
within 5 minutes of a merge, so merging IS deploying.

- Work on a branch from `origin/main`, in its own worktree. Never commit to `main`, never
  push to it, never merge a pull request, and never turn on auto-merge. GitHub refuses the
  direct push; the merge button it cannot refuse, because Claude uses the owner's login, so
  that half is this rule.
- Pushing a branch or opening a pull request also needs the owner's go-ahead: the repo is
  PUBLIC. No camera faults, usage figures or household detail in a title, body or commit.
- The pull request says: why it is worth having, what was tested, stills for anything
  visible, the number it should move and when to check it, and how to undo it.
- Before asking for a merge, bring the branch up to date with `origin/main` and run the
  gates on that result. Two branches that each pass alone can still fail together.
- **Two approvals, not one:** merging ships a feature with its flag off; switching the flag
  on is a second pull request.
- After the merge, verify on the wall and report per item. 14 days later, record whether
  the number moved: keep, change or remove.
- Undo is a revert pull request, ready to merge, with the owner told at once.
- A scheduled run may read, report and prepare a branch for approved work. Nothing else.

### Push & pre-push gate

- Before any `git push`, check that no other Claude session or test run is using the test
  port (3210), and that the machine is not under heavy load (e.g. a game running). If it
  is, say so and wait rather than pushing into a likely gate failure. Do not retry the
  gate in a loop while another session holds 3210 — wait or ask.
- Run the full suite locally and confirm it is green BEFORE pushing; do not use the
  pre-push gate as the first full run.
- If a push fails, immediately report the exit code and the failing test/reason. Never
  stop silently or wait for the owner to say "try again".
- Check what the branch carries before pushing (`git log origin/main..HEAD`): only your
  own commits. Work left on a local `main` needs a branch and a pull request of its own.

### Architecture

- **One frontend: `src/v3/`.** The incumbent surface (`src/index.html`, `src/css/`, 62
  incumbent-only `src/js` modules) was **retired on 2026-10-03**
  (`docs/audit/INCUMBENT-RETIREMENT-2026-10-03.md`). Vite builds one entry,
  `dist/v3/index.html`; `/` serves it (`server/config.js`, `ROOT_ENTRY`), `/v3/` is the same
  file, and `/index.html` redirects to `/`.
- **`src/js/` is NOT legacy — it is V3's runtime library**: V3's import closure pulls 55
  files from it, plus `js/config.js` by script tag. The authority is the manifest in
  `tests/v3-closure.spec.js`. Everything left in `src/js/` is load-bearing.
- `server.js` mounts `server/routes/*.js` (34 route modules) under `/api`. Route order
  matters — see the measured comments in `server.js` around the static mounts.
- **`CLAUDE.md` and `.claude/skills/` have a gitignored agent-facing mirror** (`AGENTS.md`,
  `.agents/skills/` — the skills there cite the house rules by section name). Regenerate
  after editing either: `node scripts/mirror-agents.mjs` (`--check` verifies without
  writing). It is deliberately **not** a blanket find/replace — vendored skills and
  `$HOME`/URL paths are guarded; read the script header before widening the rule.

### Verification & Deployment

- This dashboard runs on a **GMKtec G11 mini PC** (AMD Ryzen Embedded R2514, Vega 8, 16 GB, Debian 13 + X11) driving a 32" landscape display. It ran on a Raspberry Pi 4 until 2026-08-01; that Pi was the warm rollback host until it was **retired on 2026-10-03** (off the network, not code-current) — the G11 is the only host, and there is no warm rollback: a bad deploy is undone by a revert + deploy (or, for a flag-gated change, by flipping its flag off). A fix is not complete until verified on the actual kiosk display / live environment — dev-session rendering is often unreliable (lottie icons, camera snapshots, TTS timing). Don't declare a fix done while it's still "pending kiosk retest".
- Deploys are pull-based: a pull request merged into `origin/main` triggers the kiosk's `dashboard-deploy.timer` (polls every 5 min; pulls, `npm run build`, restarts `dashboard.service`). After the owner has merged, skip the wait with `ssh pi-dashboard 'sudo systemctl start dashboard-deploy.service'` (oneshot — blocks until done). Use the `/deploy` skill for the full ship-and-verify loop.
- Access: **`ssh pi-dashboard` → the G11** (192.168.0.183, user `dashboard`, repo at `/home/dashboard/dashboard`). The alias name is **historical and deliberately unchanged** — keeping it means the deploy chain, all 7 skills and the pre-approved permissions need zero edits. The `pi4-rollback` alias (192.168.0.186) is **dead** — that host is retired and times out; don't probe it. Dashboard serves on port 3000 (systemd sets `PORT=3000`, and `.env.example:1` now agrees). Kiosk Chromium exposes CDP on 127.0.0.1:9222 (localhost only — run a node script on the kiosk host to reach it).
- **Host-specific gotchas on the G11:** `vcgencmd` does not exist — read `tempC` from `/api/system/metrics` (autodetects `k10temp`; `/sys/class/thermal/` is absent entirely). `nproc` is **8**, not 4, so every "% of the box" derived from `gpucpu.sh` changes denominator. `sudo` is narrowed to three passwordless systemctl commands; anything else needs a password. Baselines live in `docs/audit/HOST-BASELINES.md` (the Pi 4 section there is history only).
- **Visual changes: show stills before the wall.** For any new visual effect or diorama,
  capture stills/screenshots from the local build and show them to the owner BEFORE the
  live gate puts it on the wall (the Phase 3 height-map diorama went live during the gate
  and had to be redone). Live gate samples must exercise the new feature (e.g. serve the
  Europe pool for globe tests), not only the default content.
- **Clean up live probes.** Anything a probe injects into the production wall (fake
  arrivals, test cards) is cleared right after it runs, and the cleanup is confirmed off
  the box — a fake "S5d's home" card was once left on the wall. Run `window.__v3Probe()` in
  the page first, every ten minutes: it keeps our testing out of the household's numbers
  (`kiosk-eval`, `kiosk-drive` and `live-contrast` do it themselves).
- During long sessions, commit working progress to the branch in small checkpoints.
- **After a deploy, state per deliverable whether it is DEPLOYED or merely COMMITTED**, and back the "deployed" half with something read off the live box — a screenshot, a CDP eval, a `curl` against `/api/…`, the deployed short SHA. Run `/verify-live` to do this against the session's own checklist; `/verify-push` covers the kiosk mechanics (bundle reload, contrast over the real photo, health). A typeface once shipped while the redesign it was part of did not, and the session reported the whole request as done.
- **The CSP is ENFORCED on the G11** (`CSP_ENFORCE=1` in its `.env`, since 2026-09-13);
  the committed default stays report-only. If an asset, font or stream
  goes blank on the wall, read `curl -s localhost:3000/api/csp-report` on the box first
  (the first sighting of each violation is also in the journal as `[CSP]`). Rollback needs
  no deploy: delete the line, restart `dashboard.service`, hard-reload the kiosk.
- ⛔ **There is no surface rollback any more.** `V3_DEFAULT=0` used to put the incumbent
  back without a deploy; the incumbent was retired 2026-10-03, so the variable does
  nothing (the server logs a warning if it is still set). `root-surface.spec.js` pins
  what `/` serves.

### Feature Flags

- Ship new dashboard features flag-gated and default-off; the flag-off build should be
  byte-identical (or behaviorally identical) to before. Flip the default to on only after
  live Pi verification.
- Every flag must be cleanly reversible — flipping it off is the rollback path, so verify
  the off state still passes tests after the flip (flag flips have broken tests that
  assumed the old default).
- **A flip is its own mini-deploy, never a footnote to another change.** Run the suite in
  BOTH flag states, have the owner merge the flip, verify live, then prove the rollback
  without a second release: serve the page a `config.js` with the flag off (CDP `Fetch`
  intercept), confirm the wall recovers, and reload it back to normal. Use
  `/flag-flip <flagName>`; it runs `scripts/verify/flag-reversibility.mjs` for the suite
  half. This is the single most common place a session ends in a live defect: a flip has
  made the house invent a bin time, and a poisoned cache once blanked the whole wall.
  Record both the flip and the rollback proof in the session memory entry.
- Flags live in `src/js/config.js` under `features:` (122 flags), copied to
  `static/js/config.js` on every build. That file is **tracked and shipped in the
  public bundle** — never put a secret or an address in it.
- ⛔ **Every flag must be a lever on the wall.** `tests/flag-surface.spec.js` derives
  V3's import closure and goes red on any flag no module V3 loads reads — a dead
  lever is deleted, not kept. (History: 37 flags read only by the incumbent carried an
  `INERT-ON-V3` mark, and `/flag-flip` refused them; they were deleted with the
  incumbent on 2026-10-03, and the spec now also refuses the mark coming back.)

### Testing & Pre-Push Gate

- `npm test` runs the Playwright suite — 140 spec files in `tests/` (plus 1 in `tests/verify/`,
  which `npm test` ignores), spanning API
  contracts (`api.spec.js`), the V3 boot (`v3-boot.spec.js`), and per-feature specs.
  Browser specs need `npm run build` first. Test server runs on port 3210 with AI
  upstreams stubbed off (no API spend). Target one file when iterating:
  `npx playwright test tests/<name>.spec.js`.
- `.githooks/pre-push` runs 6 gates (~60s): a `TEMPORARILY FLIPPED` config abort,
  contract scan, build, `npm test`, known-defect pattern scan, contrast sweep.
  Flag reversibility is deliberately NOT here (too slow) — it runs in `/flag-flip`.
  Wire per clone: `git config core.hooksPath .githooks`. Never `--no-verify` unless asked.
- **Doc-only pushes take the fast path: `/doc-deploy`.** When every outgoing file is
  `docs/**` or a top-level `*.md`, the hook runs gate 0 only, and the G11's
  `update-dashboard.sh` pulls without a rebuild or a restart. The hook decides from the
  pushed range (a new branch is compared with `origin/main`), not the session: one code
  file and the full gates run. The rule lives in
  both files; change them together, and re-copy the script to the box (it is a copy).
- Contract-test philosophy: upstreams (HA, Sonarr, calendars) may be down on any machine,
  so tests assert known status sets + JSON shapes, never live data. When adding a server
  route, add its contract test in the same change.
- Root-cause test flakes rather than retrying them. Recurring causes: hooks registered
  after an async load completes (register before `await`), and time-of-day dependence
  (screensaver auto-engages after sunset; sunrise/briefing windows) — pin the clock
  (e.g. MIDDAY) in specs that assume the awake view.
- In a flake sweep, report EVERY observed error (e.g. ECONNRESET), including ones you
  judge out of scope — say why it is parked, never omit it.
- **A measuring script starts recording before the event**, and logs enough to explain an
  empty result. The Live Photo probe began sampling after the one burst had played.
- **A vacuous assertion is not a test.** An assertion that passes on an empty, absent or
  detached node can never fail, and three have shipped here: a 0-height box reports
  `top == bottom ==` the defect's own coordinate and satisfies every clearance check; a
  DocumentFragment returns 0 rects, which a *correct* guard reads as "no"; a `toContain`
  on an id passed twice against an injected defect. **Assert the node is there before
  asserting where it is**, and assert the text, not just the count.
- New-bug pattern the suite exists to catch: uncaught page errors on the kiosk. Note
  `.finally()` re-throws rejections on a fresh unhandled chain — use a two-handler
  `.then(fn, fn)` for cleanup on promises whose rejection is handled elsewhere.
- ⚠⚠ **A SCORED CANDIDATE LANE CAN SILENTLY REPLACE A SPEC'S OWN FIXTURE.** Any
  surface driven by the attention engine composes from the ranked queue, so an
  `announce()` at a high enough score outranks the candidates the test declared and
  the spec measures something it never wrote. Found 2026-09-02: health announced at
  score 72, so `v3-contrast.spec.js`'s `2-spread` surface had been measuring "The
  internet's down." — one short line — instead of its own wrapping fixture, which
  hid a dead legibility veil for a month. **If a result names text your fixture did
  not write, the fixture is not what is being measured.** Assert the text, not just
  the count.

### Long runs and background jobs

- Do not stop with a status report while a test suite or background job is still running;
  wait for it to finish and report the result.
- Full suite runs take ~12 minutes: run them with a long enough timeout rather than
  background watchers that hit time limits.
- After any session (including subagent work), kill stray processes you started (test
  servers, wrangler, preview servers) and confirm the test port is free.
- Verify subagent run reports yourself before relying on them.

### Model Routing — which brain does which job

Three models are available to this repo and they are not interchangeable. The
default is wrong in both directions: doing a grep sweep on Opus wastes the
weekly limit, and letting a cheap model decide a flag default risks the kiosk.

**Route by consequence, not by difficulty.** The question is not "is this hard",
it is "what happens if this is wrong".

| Lane | Model | Give it | Never give it |
|---|---|---|---|
| **Main session** | Opus 5 | Design, root-cause debugging, anything that changes a flag default, deploys, kiosk verification, any call that depends on the live environment | Bulk search, raw test output |
| **`scout` subagent** | Haiku | "Where does X live", "who calls Y", "is this flag reachable" | Any verdict that leads to a deletion |
| **`suite-triage` subagent** | Haiku | Running specs and reporting only the failures | Fixing the failures |
| **`Explore` (built-in)** | — | Broad sweeps across many directories and naming conventions | Reviewing or auditing what it found |
| **`/xreview` → local agent** | ⚠ **DISABLED** — `devstral-small-2505` | ~~A cold adversarial read of the outgoing diff~~ **Nothing.** 7/7 runs returned 0 tool calls; it never opened a file. Removed from `/deploy` 2026-08-30 | Any weight at all. A 0-tool-call run is not a review, it is speculation over diff text |
| **`scripts/xbulk.mjs` → LM Studio** | `gpt-oss-20b`, free and unlimited | **Matching**: "which lines say X" over test logs, `journalctl`, CDP dumps | **Judging**: "what counts as X". Measured 19/19 on the first, 14/19 on the second — it dropped an item stated in plain English |

**The rule that saves the most tokens:** a subagent's tool output never enters
this session's context — only its report does. So anything whose *output* is
large but whose *answer* is small belongs in a subagent, however trivial the
task. That is the whole trick. `npm test` and a repo-wide grep are the two
biggest offenders.

Corollary: **a long-running job is dead time this session should not spend building.**
While a suite run, an overnight remux, a VMAF ladder or a soak is in flight, hand the
*next* phase's exploration to a subagent ("trace the voice pipeline across files", "find
every consumer of the census flag") and keep the main thread on the running job and its
handover. Building the next phase inline while waiting is how a context limit was hit
mid-analysis. The subagent plans; it does not edit.

Corollary: **do not re-read what a subagent already reported.** Re-opening the
files to "check its work" spends exactly what delegating saved. If the report is
not trustworthy enough to act on, fix the agent's brief, not this turn.

**⚠⚠⚠ Cross-model review is DISABLED. Do not run `/xreview`, and do not add it
back to a workflow without re-measuring.** 7/7 runs made 0 tool calls, so every
finding was speculation over diff text. The evidence, the local-lane mechanics and
the Gemini/Codex notes live in `scripts/CLAUDE.md` (loaded when working under
`scripts/`).

**What replaces it: inject the defect.** No automatic substitute, which is the
honest position rather than a worse reviewer. The pre-push gates catch six
classes of breakage mechanically; the seventh — a change that is internally
consistent, passes its own tests, and is wrong — is caught here the way it has
actually been caught: **take each new test, inject the specific wrong answer it
names, and confirm the suite goes red.** That has twice exposed tests that were
green against a real defect because they never reached the code enforcing the
rule (the guard lived in a different function than the test assumed), and once a
cap test that could not tell a per-map cap from a union cap because it sent every
value to one key, and once a legibility veil that had NEVER fired because the
attribute driving it was measured on a detached node. It costs seconds and it
has a hit rate.

**Run it with the `/inject-defect` skill.** The loop is stateful and the
dangerous half is the RESTORE, not the injection — a mutated source file or a
stray `.bak` at the repo root is how this practice ships the very defect it
exists to catch, and this tree is shared with another session. The skill
establishes green first, injects, proves red, restores, and proves green again.

⚠ **Inject BOTH directions whenever the behaviour has an off state.** A veil
set unconditionally passes the "it veils when wrapped" test and dims every
screen the house composes. One direction is half a test.

`AGENTS.md` is the agent-facing mirror of this file, read by Gemini and Codex
(`.gemini/settings.json` sets `context.fileName`). **Regenerate it after editing
this file** — `node scripts/mirror-agents.mjs` — or any second model works from
stale house rules. Still required even with the review lane off: the mirror is
what `.agents/skills/` cites by section name.

**⚠⚠ Unload the local model before `npm test`.** Nothing in `/deploy` loads one
any more, but `scripts/xbulk.mjs` does and so does another session's work — so
`lms ps` before a suite run is still worth the second. A resident 12 GB model starves
the browser's GPU compositing and the suite has timing-sensitive browser specs —
`v3-archive.spec.js:420` allows 500ms for a transition. With gpt-oss-20b loaded
that spec failed **twice, reproducibly**, and passed 36/36 in isolation; with the
GPU free the suite went **1559/1559**. `lms unload --all`, or let the 30-minute
idle TTL do it. A red suite is not always the diff's fault.

### 24/7 Kiosk Memory Discipline

The page runs for weeks without a reload; slow leaks are the primary failure mode
(2026-07 audit: 709 zombie lottie wrappers, 230k detached DOM nodes, every TTS WAV
pinned in blob storage). Rules derived from the confirmed root causes:

- Never rely on `transitionend`/`animationend` for cleanup — they never fire while the
  element (or an ancestor) is `display:none`, which most views are most of the time.
  Always pair with a `setTimeout` fallback longer than the transition.
- Every `URL.createObjectURL` needs a revoke on **all** terminal paths (loaded, errored,
  interrupted, overwritten-before-consumed). Blob memory does not show in the JS heap.
- Per-event code paths (popups, view onEnter, refresh cycles) need symmetric teardown;
  init-once `setInterval`s at startup are fine. On-disk caches keyed by dynamic text
  (TTS, AI output) need pruning — briefing text is unique daily.
- Verify with measurements, not reasoning: use the `/kiosk-metrics` skill (CDP probes on
  the Pi, known-healthy baselines, trend method). After deploys, the kiosk still runs
  the old bundle until a CDP `Page.reload`.

### Camera / Motion Pipeline

When debugging camera/doorbell staleness, check config sources (preferredSnapshot, cameraProxy vs eventImage source) BEFORE guessing at trigger/registry code — the fresh-image source has been the root cause repeatedly.

### Environment & Deployment Gotchas

- Environment config is a frequent failure point: confirm `.env` vars (HA_HOST vs HA_URL, correct port, location coordinates) match the target Pi environment before deploying. The HA token in the Pi's `.env` is double-quoted — strip quotes when extracting.
- **Any process-matching over SSH is SELF-matching — this is broader than `pkill -f` and has
  now killed a session twice, the second time while deliberately avoiding `pkill`.** The
  pattern you are matching on is *in the command line of the very shell running the match*:
  `ssh host 'for p in $(ps -eo pid=); do grep -q myprofile /proc/$p/cmdline && kill $p; done'`
  finds its own `bash -c` and kills it (SSH exits 255). Moving the loop into a script file is
  **not** enough — the pattern is still `argv[1]`.
  - Safe recipe: exclude `$$` **and the whole ancestor chain** (walk field 4 of `/proc/$p/stat`
    up to PID 1), then match. Prefer targeting by port, PID file, or `pgrep -x <exact-binary>`
    over matching a command-line substring at all.
  - **Same trap in measurement form:** a "how many are left?" check that greps for the pattern
    counts *itself* and its subshell. A detector that matches itself reported 2 survivors when
    the true answer was 0 — verify with something the probe cannot be (a dead port, an absent
    profile dir), never with a count that includes the counter.

- **MCP for Home Assistant: use HA's OWN server, or none.** Measured 2026-09-06:
  `@modelcontextprotocol/server-homeassistant` and `@modelcontextprotocol/server-sqlite`
  **do not exist** (npm 404) — do not install a third-party package to reach HA, because
  the thing it would need is the long-lived token in `.env`, and this repo is public.
  HA ships its own MCP server (integration added in 2025.2) at **`/api/mcp`**,
  token-authenticated, exposing only what is exposed to Assist. It is **NOT enabled** on
  this instance — `/api/mcp` returned 404 while `/api/` returned 200 on 192.168.0.179.
  Enabling it is a config flow in the HA UI (Settings → Devices & Services), then:
  `claude mcp add --transport http homeassistant http://192.168.0.179:8123/api/mcp/assist --header "Authorization: Bearer <token>"`.
  Until then the dashboard's own `/api/ha/*` proxy routes are the typed lane that already
  exists — `curl` those rather than shelling into HA.
- **⚠⚠ NEVER WRITE A FILE WITH A HEREDOC — not locally, and not over SSH.** Use the
  Write/Edit tools for local files, and write-locally-then-`scp` for remote ones. Heredoc
  quoting has mangled docs and scripts repeatedly here: an apostrophe in a *comment* ends
  the outer `ssh host '...'` quote, and backticks and `$(...)` inside an unquoted heredoc
  are expanded by the shell before the file is ever written. Quote the delimiter
  (`<<'EOF'`) if a heredoc is genuinely unavoidable for *stdin to a program* — but not
  for producing file content. Same family as the `python -c` trap below: **the shell
  reads the string before the tool you meant to run ever sees it.**
- **⚠⚠ EDITING FILES THROUGH `python -c "..."` HAS DESTROYED A FILE HERE.** Three
  distinct failures, all silent, all on 2026-09-02:
  - **`open(path, "w")` TRUNCATES BEFORE IT ENCODES.** A `UnicodeEncodeError` on the
    write leaves the file EMPTY — the exception arrives after the data is gone. This
    emptied `MEMORY.md`. Always `data = s.encode("utf-8")` FIRST, then
    `open(path, "wb").write(data)`, so a bad character fails before anything is lost.
  - **Backticks and `$(...)` inside a double-quoted shell string are evaluated by
    bash**, so `` `to top` `` in a comment you are inserting silently becomes nothing
    (and prints "command not found"). Same family as the quoting traps above: the
    shell reads the string before the tool you meant to run ever sees it.
  - Emoji written as `\ud83d\udd11` escapes in a `python -c` string are lone
    surrogates and refuse to encode.
  - 🔑 **Write the script to the scratchpad and run it by path.** Inline `-c` is where
    all three come from. Back up before rewriting anything you cannot regenerate.
  - Repo files here are **CRLF** (`core.autocrlf=true`). Read/normalise/write-back or
    the whole file shows as changed. **Never `sed -i` a tracked file** (it rewrites line
    endings and breaks defect-injection needles) — use Edit.
- **PowerShell mangles test arguments** — quote them carefully or pass them through
  `npm test -- <args>`. Run screenshot and test scripts from the repo root.

### The Cast (Kath and Kim)

- Behind `v3CastVoice` (client), `HOUSE_CAST_ENABLED=1` (server) and `data/cast/` on
  the box. **`data/cast/` is gitignored and must stay that way:** the repo is public,
  and the script, the persona and the clone audio never enter it. Specs use invented
  lines only.
- Edit `data/cast/script.txt`, then `node scripts/cast-generate.mjs --push` with
  VoiceStudio open on Mandragon. Only changed lines render. `persona.txt` and
  `wall.txt` are copied by `scp`.
- The kiosk reaches the clones through `tools/voice-pc/tts_server.py` on 8880, which
  forwards `kath` and `kim` to VoiceStudio over loopback. Its desktop app hard-codes
  `--host 127.0.0.1`, so `OMNIVOICE_BIND_HOST` does nothing.
- **The house AI is a second cast in the same folder**, one voice (`house`), chosen by
  `v3HouseAiVoice` (default off = Kath and Kim) through `src/js/services/castAsk.js`. Its
  private files are `script-house.txt`, `persona-house.txt` and `wall-house.txt`; the
  generator renders both scripts. A cast is only ever offered its own lines (`castOf`).
- ⛔ `claimFault` in `server/services/castLines.js` is why the persona may be
  "uninformed": a number, day or action the model was not given is dropped before it
  is said. Do not weaken it to keep a joke. Unit tests could not find the spelled-out
  number hole; a live eval did. Re-run one after any persona change.

### UI / CSS Workflow

For CSS/UI work against a reference image: pin down the target spec first (exact colors, sizes, icon list), then use Playwright to screenshot and measure (getBoundingClientRect, computed styles) before claiming alignment is correct. Match daypart icons, dial shapes, theme colors, and font sizes explicitly.

### Root-Cause Discipline

In debugging sessions, state the root-cause hypothesis and the specific evidence (logs, config, live captures) that supports it before changing any code. Only patch once the cause is confirmed — first fixes aimed at guesses have repeatedly been reverted.

**Label an unconfirmed cause a HYPOTHESIS, in those words, until a live probe confirms
it.** The first diagnosis has been confidently wrong often enough to be the default
expectation: Home Assistant was reported "stopped" when it was actually swap-livelocked
and still holding its listen socket; a blank archive card was blamed on Immich; the
motion-divergence station/re-homing theory was falsified by walking the devices.

**Never write a hypothesis into a runbook, `docs/`, or a memory entry as fact.** The eufy
runbook had to be rewritten after live probes falsified what it asserted. If it has not
been probed, the sentence says so.

**A visual bug is fixed only when the state the owner reported is recreated and clean.**
Recreate it first (same card, headline length, photo and flags), see the fault, then show
the same state without it. The black background was declared fixed while a wrapped
headline's veil was still causing it. If it cannot be recreated, say so.

### Session Workflow — memory & handover

- **Open by reading the handover**, not by reading code: `MEMORY.md`'s "▶▶ Open" block
  names what is still owed, and the top entry is the current handover. Anything under a
  dated heading older than the top one is history, not a task list.
- **Close by writing it back.** Update the relevant memory entry (or add one) with: what
  shipped, **what is DEPLOYED vs merely COMMITTED**, open defects, and the exact next
  command to run. One file per fact, one index line in `MEMORY.md`.
- **Verify every number against the source before writing it down.** Counts quoted from a
  log estimate rather than the live DB/box have had to be corrected after the fact, and a
  stale count in a doc reads exactly like a true one. Doc counts drift silently — three
  in the architecture doc were stale at once.
- Long design arcs get a `docs/design/HANDOVER-*.md`; session state stays in memory.

Every new behaviour should pass a simple test: Does this make the next glance more useful, calmer, or more delightful?
