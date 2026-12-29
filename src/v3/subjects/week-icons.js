/* The week's still drawings (features.v3WeekIcons), 96x96. Colours come from
   the .wx-* classes in compose.css, so they dim with the ink after dark.
   Not frozen lotties: stopped, their drizzle all but vanishes and their
   overcast still shows a sun. */

const CLOUD = "M28 62a15 15 0 0 1-1-30 21 21 0 0 1 40-4 17 17 0 0 1 2 34z";
const cloud = (cls, at) => `<path class="${cls}" transform="${at}" d="${CLOUD}"/>`;
const svg = (body) => `<svg viewBox="0 0 96 96" aria-hidden="true">${body}</svg>`;

export const WEEK_ICONS = {
  sun: svg('<g class="wx-sun"><circle cx="48" cy="48" r="17"/><path d="M48 9v9M48 78v9M9 48h9M78 48h9M20.4 20.4l6.4 6.4M69.2 69.2l6.4 6.4M20.4 75.6l6.4-6.4M69.2 26.8l6.4-6.4"/></g>'),
  partly: svg(`<g class="wx-sun"><circle cx="36" cy="34" r="15"/><path d="M36 4v6M6 34h6M14.8 12.8l4.2 4.2M57.2 12.8L53 17M14.8 55.2l4.2-4.2"/></g>${cloud("wx-cloud", "translate(8 22)")}`),
  cloud: svg(`${cloud("wx-dark", "translate(26 4) scale(0.8)")}${cloud("wx-cloud", "translate(-6 16)")}`),
  fog: svg(`${cloud("wx-cloud", "translate(0 -6)")}<path class="wx-line" d="M16 69h64M26 83h48"/>`),
  rain: svg(`${cloud("wx-cloud", "translate(0 -4)")}<path class="wx-drop" d="M31 69l-5 17M50 69l-5 17M69 69l-5 17"/>`),
  storm: svg(`${cloud("wx-dark", "translate(0 -4)")}<path class="wx-drop" d="M27 69l-5 17M74 69l-5 17"/><path class="wx-bolt" d="M52 46L36 70h11l-5 21 20-28H50l7-17z"/>`),
  snow: svg(`${cloud("wx-cloud", "translate(0 -4)")}<path class="wx-drop" d="M28 74h.01M48 70h.01M68 74h.01M38 87h.01M58 87h.01"/>`)
};
