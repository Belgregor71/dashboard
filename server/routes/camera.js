import express from "express";
import fetch from "node-fetch";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { CAMERA_CONFIG } from "../config/cameras.js";
import { normalizeBaseUrl } from "../config.js";
import { haPost } from "../ha/haRest.js";
import { fetchWithTimeout } from "../utils/fetch.js";
import { reportFailure, reportSuccess } from "../services/healthService.js";
import { readCaptions, captionStatus, laneSince, MAX_ROWS } from "../services/cameraCaptions.js";
import { recap } from "../services/awayRecap.js";
import { loopbackOnly } from "../middleware/security.js";

const router = express.Router();

const SNAPSHOT_TIMEOUT_MS = 6000;
const SNAPSHOT_RETRY_DELAY_MS = 300;
const SNAPSHOT_MAX_RETRIES = 1;
const SNAPSHOT_STALE_WINDOW_MS = 10 * 60 * 1000;

// Live streams: waiting for the eufy P2P stream to reach go2rtc takes a few
// seconds (battery cameras have to wake first), hence the generous timeout.
const LIVE_READY_TIMEOUT_MS = 20000;
const LIVE_READY_POLL_MS = 500;
// Grace period before stopping the P2P stream after the last viewer leaves,
// so a quick client reconnect doesn't tear down a freshly started stream.
const LIVE_STOP_GRACE_MS = 3000;
// After a stop, the eufy integration keeps its old feed to go2rtc open for 15 s and
// then takes down whatever is streaming, a new stream included. Measured 2026-12-30:
// 9 of 9 streams begun inside that window were cut, 66 of 67 outside it held.
const LIVE_RESTART_GAP_MS = 16000;
// HA answers a start only after it has also taken a still, well after video flows.
const LIVE_START_TIMEOUT_MS = 45000;

const snapshotCache = new Map();
const cameraStatusCache = new Map();
const liveViewers = new Map();
const liveStopTimers = new Map();
const liveOn = new Set();        // cameras we have asked to stream and not yet stopped
const liveStarts = new Map();    // camera id -> the start call still waiting on HA
const liveStops = new Map();     // camera id -> resolves once a new start is safe
const CAMERA_MAP = new Map(CAMERA_CONFIG.map((c) => [c.id, c]));

function resolveAbsoluteUrl(pathValue, baseUrl) {
  if (!pathValue) return null;
  if (/^https?:\/\//i.test(pathValue)) return pathValue;
  if (!baseUrl) return null;
  return new URL(pathValue, baseUrl).toString();
}

function getCameraConfig(id) { return CAMERA_MAP.get(id); }
function getCameraEntity(camera) { return camera?.cameraEntity || camera?.entity || null; }

function getCameraStatus(id) {
  const current = cameraStatusCache.get(id);
  if (current) return current;
  return {
    id,
    name: getCameraConfig(id)?.name || id,
    ok: false,
    sourceUsed: null,
    lastSuccessTs: null,
    lastErrorTs: null,
    lastErrorCode: null,
    lastErrorMsg: null
  };
}

function setCameraStatus(id, updates) {
  const next = { ...getCameraStatus(id), ...updates };
  cameraStatusCache.set(id, next);
  return next;
}

function buildGo2RtcUrl(pathValue) {
  return resolveAbsoluteUrl(pathValue, normalizeBaseUrl(process.env.GO2RTC_HOST));
}

function buildHaUrl(pathValue) {
  return resolveAbsoluteUrl(pathValue, normalizeBaseUrl(process.env.HA_HOST || process.env.HA_URL));
}

function resolveEventImageSource(camera) {
  if (camera.eventImagePath) return { type: "eventImage", url: buildHaUrl(camera.eventImagePath) };
  if (camera.eventImageEntity) {
    return {
      type: "eventImage",
      url: buildHaUrl(`/api/image_proxy/${encodeURIComponent(camera.eventImageEntity)}`)
    };
  }
  return null;
}

function resolveCameraProxySource(camera) {
  const entity = getCameraEntity(camera);
  if (!entity) return null;
  return {
    type: "cameraProxy",
    url: buildHaUrl(`/api/camera_proxy/${encodeURIComponent(entity)}`)
  };
}

function resolveLegacySnapshotSource(camera) {
  if (!camera.snapshotPath) return null;
  return { type: "legacySnapshot", url: buildHaUrl(camera.snapshotPath) };
}

function buildSnapshotSources(camera) {
  const sources = [];
  const eventSource = resolveEventImageSource(camera);
  const cameraSource = resolveCameraProxySource(camera);
  const legacySource = resolveLegacySnapshotSource(camera);

  if (camera.preferredSnapshot === "cameraProxy") {
    if (cameraSource) sources.push(cameraSource);
    if (eventSource) sources.push(eventSource);
  } else {
    if (eventSource) sources.push(eventSource);
    if (cameraSource) sources.push(cameraSource);
  }

  if (legacySource && !sources.some((s) => s.url === legacySource.url)) {
    sources.push(legacySource);
  }
  return sources;
}

function resolveStreamUrl(camera, streamType) {
  if (!camera) return null;
  const type = streamType || camera.streamType;
  const pathValue = camera.streamPaths?.[type] || camera.go2rtcPath;
  return buildGo2RtcUrl(pathValue);
}

function isAllowedUpstreamUrl(urlValue, allowedHost) {
  if (!urlValue || !allowedHost) return false;
  try {
    const url = new URL(urlValue);
    if (!["http:", "https:"].includes(url.protocol)) return false;
    return url.host === allowedHost;
  } catch { return false; }
}

function rewriteHlsPlaylist(playlist, cameraId, upstreamUrl) {
  const baseUrl = new URL(upstreamUrl);
  return playlist.split("\n").map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return line;
    const absolute = new URL(trimmed, baseUrl).toString();
    return `/api/camera/${cameraId}/stream?url=${encodeURIComponent(absolute)}`;
  }).join("\n");
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function shouldRetryStatus(status) {
  if (!status) return true;
  if (status >= 500) return true;
  if (status === 408) return true;
  return false;
}

function mapHaError(status, error) {
  if (status === 401 || status === 403) {
    return { status, code: "auth", message: "Home Assistant authentication failed" };
  }
  if (status === 404) return { status, code: "missing_entity", message: "Camera entity not found" };
  if (status >= 500) return { status, code: "ha_error", message: "Home Assistant error" };
  if (status === 408) return { status: 504, code: "timeout", message: "Home Assistant timeout" };
  if (error?.name === "AbortError") return { status: 504, code: "timeout", message: "Home Assistant timeout" };
  return {
    status: status || 502,
    code: "network",
    message: error?.message || "Home Assistant unreachable"
  };
}

async function fetchHaWithRetry(url, options = {}, { timeoutMs, retries, retryDelayMs } = {}) {
  let attempt = 0;
  let lastError;
  while (attempt <= retries) {
    try {
      const response = await fetchWithTimeout(url, options, timeoutMs);
      if (response.ok || !shouldRetryStatus(response.status) || attempt === retries) {
        return response;
      }
      lastError = new Error(`HA returned ${response.status}`);
    } catch (err) {
      lastError = err;
      if (attempt === retries) throw err;
    }
    attempt += 1;
    await sleep(retryDelayMs);
  }
  throw lastError;
}

async function fetchHaImage(url, { timeoutMs = SNAPSHOT_TIMEOUT_MS } = {}) {
  const token = process.env.HA_TOKEN;
  if (!token) {
    throw Object.assign(new Error("Home Assistant token missing"), { status: 500, code: "auth" });
  }
  return fetchHaWithRetry(
    url,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8"
      }
    },
    { timeoutMs, retries: SNAPSHOT_MAX_RETRIES, retryDelayMs: SNAPSHOT_RETRY_DELAY_MS }
  );
}

async function fetchCameraSnapshot(camera) {
  const sources = buildSnapshotSources(camera);
  if (!sources.length) {
    throw Object.assign(new Error("Snapshot source not configured"), {
      status: 500,
      code: "missing_config"
    });
  }

  let lastFailure = null;
  for (const source of sources) {
    try {
      const response = await fetchHaImage(source.url);
      if (!response.ok) {
        const mapped = mapHaError(response.status);
        lastFailure = { ...mapped, sourceUsed: source.type };
        if (source.type === "eventImage" && [401, 403, 404, 408].includes(response.status)) continue;
        if (!shouldRetryStatus(response.status) && response.status !== 404) break;
        continue;
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      const contentType = response.headers.get("content-type") || "image/jpeg";
      return { buffer, contentType, sourceUsed: source.type };
    } catch (err) {
      const mapped = mapHaError(err?.status, err);
      lastFailure = { ...mapped, sourceUsed: source.type };
      if (source.type === "eventImage" && ["auth", "timeout", "network"].includes(mapped.code)) continue;
      if (mapped.code === "auth") break;
    }
  }
  throw Object.assign(
    new Error(lastFailure?.message || "Camera snapshot failed"),
    lastFailure || {}
  );
}

/** The bytes `/api/camera/:id/snapshot` would serve, for the caption lane. */
export async function cameraSnapshotBuffer(id) {
  const camera = getCameraConfig(id);
  if (!camera) throw new Error(`unknown camera ${id}`);
  return (await fetchCameraSnapshot(camera)).buffer;
}

async function proxyFetchToResponse(upstream, res, options = {}) {
  res.status(upstream.status);
  const contentType = upstream.headers.get("content-type");
  if (contentType) res.set("Content-Type", contentType);
  if (options.cacheControl) res.set("Cache-Control", options.cacheControl);
  if (!upstream.ok) { res.send(await upstream.text()); return; }
  if (!upstream.body) { res.send(Buffer.from(await upstream.arrayBuffer())); return; }
  const stream = Readable.fromWeb(upstream.body);
  await pipeline(stream, res);
}

function setNoCacheHeaders(res) {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.set("Pragma", "no-cache");
  res.set("Expires", "0");
}

// --- Routes ---

router.get("/api/camera/:id/snapshot", async (req, res) => {
  const camera = getCameraConfig(req.params.id);
  if (!camera) { res.status(404).json({ error: "Camera not found" }); return; }
  if (!process.env.HA_TOKEN) { res.status(500).json({ error: "Home Assistant token missing" }); return; }

  const cameraId = camera.id;
  const now = Date.now();
  try {
    const snapshot = await fetchCameraSnapshot(camera);
    snapshotCache.set(cameraId, {
      buffer: snapshot.buffer,
      contentType: snapshot.contentType,
      ts: now
    });
    reportSuccess("cameras");
    setCameraStatus(cameraId, {
      ok: true,
      sourceUsed: snapshot.sourceUsed,
      lastSuccessTs: now,
      lastErrorTs: null,
      lastErrorCode: null,
      lastErrorMsg: null
    });
    setNoCacheHeaders(res);
    res.type(snapshot.contentType).send(snapshot.buffer);
  } catch (err) {
    const errorInfo = err?.code
      ? { status: err?.status || 500, code: err.code, message: err.message }
      : mapHaError(err?.status, err);
    const statusCode = errorInfo.status || 502;
    const cached = snapshotCache.get(cameraId);
    const canServeStale = cached && cached.ts && now - cached.ts <= SNAPSHOT_STALE_WINDOW_MS;

    reportFailure("cameras", `${cameraId}: ${errorInfo.message || errorInfo.code || "snapshot failed"}`);
    setCameraStatus(cameraId, {
      ok: false,
      sourceUsed: err?.sourceUsed || null,
      lastErrorTs: now,
      lastErrorCode: errorInfo.code,
      lastErrorMsg: errorInfo.message
    });

    if (canServeStale) {
      setNoCacheHeaders(res);
      res.set("X-Dashboard-Stale", "1");
      res.type(cached.contentType).send(cached.buffer);
      return;
    }

    console.error("Camera snapshot proxy error:", err);
    setNoCacheHeaders(res);
    res.status(statusCode).json({
      error: errorInfo.message || "Camera snapshot error",
      code: errorInfo.code || "snapshot_failed"
    });
  }
});

/* Camera captions, Phase 1 shadow (services/cameraCaptions.js). Read-only, and
   kiosk-only: the rows describe what the cameras saw around the house. */
router.get("/api/camera-captions", loopbackOnly("Camera captions"), async (req, res) => {
  const since = Number(req.query.since) || 0;
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 500);
  try {
    const rows = await readCaptions({ since, limit });
    res.set("Cache-Control", "no-store");
    res.json({ status: captionStatus(), rows });
  } catch (err) {
    res.status(500).json({ error: String(err?.message || err) });
  }
});

/* "While you were out" (services/awayRecap.js): the captions for the window the
   house was empty, as one line + one quote. 200 { recap: null } = nothing
   honest to say; the page shows no card. Kiosk-only, like the rows. */
router.get("/api/camera-captions/recap", loopbackOnly("Camera captions"), async (req, res) => {
  const since = Number(req.query.since);
  const until = Number(req.query.until) || Date.now();
  if (!Number.isFinite(since) || since <= 0 || until <= since) {
    res.status(400).json({ error: "since (ms) is required and must be before until" });
    return;
  }
  try {
    const rows = await readCaptions({ since, limit: MAX_ROWS });
    res.set("Cache-Control", "no-store");
    res.json({ recap: recap(rows, { since, until, laneSince: laneSince() }) });
  } catch (err) {
    res.status(500).json({ error: String(err?.message || err) });
  }
});

router.get("/api/camera/:id/stream", async (req, res) => {
  const camera = getCameraConfig(req.params.id);
  if (!camera) { res.status(404).json({ error: "Camera not found" }); return; }

  const upstreamUrl = req.query.url || resolveStreamUrl(camera, req.query.type);
  if (!upstreamUrl) { res.status(500).json({ error: "Stream source not configured" }); return; }

  if (req.query.url) {
    const go2rtcBase = normalizeBaseUrl(process.env.GO2RTC_HOST);
    const allowedHost = go2rtcBase ? new URL(go2rtcBase).host : null;
    if (!isAllowedUpstreamUrl(upstreamUrl, allowedHost)) {
      res.status(400).json({ error: "Disallowed stream host" });
      return;
    }
  }

  try {
    const upstream = await fetchWithTimeout(upstreamUrl);
    const contentType = upstream.headers.get("content-type") || "";
    const isHls =
      contentType.includes("application/vnd.apple.mpegurl") ||
      contentType.includes("application/x-mpegURL") ||
      upstreamUrl.toString().includes(".m3u8");

    if (upstream.ok && isHls) {
      const playlist = await upstream.text();
      res.set("Content-Type", contentType);
      res.set("Cache-Control", "no-store");
      res.send(rewriteHlsPlaylist(playlist, camera.id, upstreamUrl));
      return;
    }

    res.set("Cache-Control", "no-store");
    await proxyFetchToResponse(upstream, res);
  } catch (err) {
    console.error("Camera stream proxy error:", err);
    res.status(500).json({ error: "Camera stream error" });
  }
});

// --- Live P2P streams (eufy -> go2rtc -> fMP4) ---

async function isGo2rtcReceiving(serial) {
  const url = buildGo2RtcUrl(`/api/streams?src=${encodeURIComponent(serial)}`);
  if (!url) return false;
  try {
    const response = await fetchWithTimeout(url, {}, 3000);
    if (!response.ok) return false;
    const info = await response.json();
    const producers = Array.isArray(info?.producers) ? info.producers : [];
    // An idle stream keeps a producer entry with just a url. Bytes, not receivers:
    // those appear only once something else is watching, 3-10 s after the video does.
    return producers.some((p) => p?.bytes_recv > 0);
  } catch {
    return false;
  }
}

// The kiosk's Chromium fails to decode the H.264 fMP4 (zero frames, no error;
// broken hw-decode pipeline on the Pi), so the stream is transcoded to MJPEG
// by go2rtc's bundled ffmpeg and rendered by a plain <img>.
async function ensureMjpegStream(go2rtcBase, serial) {
  const name = `${serial}_mjpeg`;
  try {
    const existing = await fetchWithTimeout(
      `${go2rtcBase}/api/streams?src=${encodeURIComponent(name)}`,
      {},
      3000
    );
    if (existing.ok) return name;
  } catch { /* not registered yet */ }
  // Registration succeeds in memory even when go2rtc reports a config
  // persistence error (non-2xx), so the response is ignored.
  const src = encodeURIComponent(`ffmpeg:${serial}#video=mjpeg`);
  await fetchWithTimeout(
    `${go2rtcBase}/api/streams?name=${encodeURIComponent(name)}&src=${src}`,
    { method: "PUT" },
    3000
  ).catch(() => {});
  return name;
}

/* Not awaited by the route: the go2rtc poll decides when there is video. Skipped
   while our own stream is up, because HA answers a second start with a bare 500. */
async function startLivestream(camera) {
  if (liveStarts.has(camera.id)) return;
  const alreadyOn = liveOn.has(camera.id);
  liveOn.add(camera.id);
  if (alreadyOn && await isGo2rtcReceiving(camera.eufySerial)) return;
  if (!liveOn.has(camera.id) || liveStarts.has(camera.id)) return;
  const start = haPost("/api/services/eufy_security/start_p2p_livestream", {
    entity_id: getCameraEntity(camera)
  }, { timeoutMs: LIVE_START_TIMEOUT_MS })
    .catch((err) => console.warn(`Live stream start (${camera.id}):`, err.message))
    .then(() => { if (liveStarts.get(camera.id) === start) liveStarts.delete(camera.id); });
  liveStarts.set(camera.id, start);
}

function scheduleLivestreamStop(camera) {
  if (!liveOn.has(camera.id)) return;
  clearTimeout(liveStopTimers.get(camera.id));
  liveStopTimers.set(
    camera.id,
    setTimeout(() => {
      liveStopTimers.delete(camera.id);
      if ((liveViewers.get(camera.id) || 0) > 0) return;
      liveOn.delete(camera.id);
      liveStarts.delete(camera.id);
      liveStops.set(camera.id, haPost("/api/services/eufy_security/stop_p2p_livestream", {
        entity_id: getCameraEntity(camera)
      })
        .catch((err) => console.warn(`Live stream stop failed (${camera.id}):`, err.message))
        .then(() => sleep(LIVE_RESTART_GAP_MS)));
    }, LIVE_STOP_GRACE_MS)
  );
}

router.get("/api/camera/:id/live", async (req, res) => {
  const camera = getCameraConfig(req.params.id);
  if (!camera) { res.status(404).json({ error: "Camera not found" }); return; }

  const serial = camera.eufySerial;
  const go2rtcBase = normalizeBaseUrl(process.env.GO2RTC_HOST);
  if (!serial || !go2rtcBase) {
    res.status(404).json({ error: "Live stream not configured" });
    return;
  }

  liveViewers.set(camera.id, (liveViewers.get(camera.id) || 0) + 1);
  clearTimeout(liveStopTimers.get(camera.id));
  liveStopTimers.delete(camera.id);

  let upstreamBody = null;
  let clientGone = false;
  res.on("close", () => {
    clientGone = true;
    upstreamBody?.destroy();
    const remaining = Math.max(0, (liveViewers.get(camera.id) || 1) - 1);
    liveViewers.set(camera.id, remaining);
    if (remaining === 0) scheduleLivestreamStop(camera);
  });

  try {
    // The wall shows the still photo while this waits.
    await liveStops.get(camera.id);
    if (clientGone) return;
    startLivestream(camera);

    const deadline = Date.now() + LIVE_READY_TIMEOUT_MS;
    while (!(await isGo2rtcReceiving(serial))) {
      if (clientGone) return;
      if (Date.now() > deadline) {
        console.warn(`Live stream (${camera.id}): no video after ${LIVE_READY_TIMEOUT_MS} ms`);
        res.status(504).json({ error: "Live stream did not start" });
        return;
      }
      await sleep(LIVE_READY_POLL_MS);
    }
    if (clientGone) return;

    const mjpegName = await ensureMjpegStream(go2rtcBase, serial);
    // No timeout here: this is a long-lived live stream.
    const upstream = await fetch(`${go2rtcBase}/api/stream.mjpeg?src=${encodeURIComponent(mjpegName)}`);
    if (!upstream.ok || !upstream.body) {
      res.status(502).json({ error: "go2rtc stream error" });
      return;
    }
    upstreamBody = upstream.body;
    res.status(200);
    res.set("Content-Type", upstream.headers.get("content-type") || "multipart/x-mixed-replace");
    res.set("Cache-Control", "no-store");
    await pipeline(upstream.body, res);
  } catch (err) {
    if (!clientGone && err?.code !== "ERR_STREAM_PREMATURE_CLOSE") {
      console.error(`Camera live stream error (${camera.id}):`, err.message);
    }
    if (!res.headersSent) res.status(502).json({ error: "Camera live stream error" });
  }
});

export default router;
