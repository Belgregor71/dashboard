/* The weather line on the Memory Journey (features.v3JourneySky): the temperature now,
   today's top, and what today will do. The plane's sky line (archive.js skyLine) went
   with the plane on 2026-11-08. */

import { weekIcon } from "../subjects/forecast.js";

/* Older than this the line comes down: the feed is re-read every 5-10 minutes, and a
   temperature from this morning is a wrong number, not an old one. */
export const SKY_MAX_AGE_MS = 30 * 60_000;

// "Feels like" is said only when it is well above the real temperature.
const FEELS_GAP_C = 3;

const reading = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);

/** Today in a word or two. weekIcon decides, so this line and the week's drawing agree. */
export function dayWords(day) {
  const kind = weekIcon(day);
  if (!kind) return null;
  const code = day.condition.code;
  if (kind === "storm") return code > 95 ? "storms, hail" : "storms";
  if (kind === "cloud") return "cloudy";
  if (kind === "sun") return "sunny";
  if (kind === "rain" && code < 51) return "rain likely";
  return day.condition.label?.toLowerCase() ?? null;
}

/**
 * @param {object|null} weather the /api/weather/now payload
 * @returns {string|null} e.g. "24°, feels 29° · top of 33° · drizzle"; each part only if it is known
 */
export function journeySkyLine(weather) {
  const parts = [];
  const temp = reading(weather?.now?.temp_c);
  const feels = reading(weather?.now?.feels_like_c);
  if (temp !== null) {
    parts.push(feels !== null && feels - temp >= FEELS_GAP_C ? `${temp}°, feels ${feels}°` : `${temp}° now`);
  }
  // A day already past its forecast top never reads "34° now · top of 33°".
  const high = reading(weather?.day?.high_c);
  if (high !== null) parts.push(`top of ${Math.max(high, temp ?? high)}°`);
  const words = dayWords(weather?.day);
  if (words) parts.push(words);
  return parts.length ? parts.join(" · ") : null;
}
