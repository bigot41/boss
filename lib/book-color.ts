/**
 * Every book wears one of ten inks: the one nearest its painted cover, or one picked by its id until it has one.
 * Text on each is at least 4.5:1, small type included (scripts/book-color.test.mjs).
 */
export type Ink = { name: string; bg: string; fg: string };

const DARK = "#0b0e17";
const LIGHT = "#ffffff";
export const INKS: Ink[] = [
  { name: "cobalt", bg: "#1f3fe0", fg: LIGHT },
  { name: "vermilion", bg: "#ff5533", fg: DARK },
  { name: "marigold", bg: "#ffb81f", fg: DARK },
  { name: "green", bg: "#0a6b3d", fg: LIGHT },
  { name: "pink", bg: "#ff94c2", fg: DARK },
  { name: "sky", bg: "#79c3ff", fg: DARK },
  { name: "plum", bg: "#5a1c6b", fg: LIGHT },
  { name: "teal", bg: "#005e66", fg: LIGHT },
  { name: "lime", bg: "#c3e02b", fg: DARK },
  { name: "crimson", bg: "#a8112f", fg: LIGHT },
];

type RGB = [number, number, number];
const rgbOf = (hex: string): RGB => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const linear = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** OKLab: distances in it match how different two colours look. */
function oklab(rgb: RGB): RGB {
  const [r, g, b] = rgb.map(linear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
}
const LABS = INKS.map((i) => oklab(rgbOf(i.bg)));

/** The ink nearest a picture: its pixels vote, the vivid ones loudest. Null when it is all greys. */
export function inkOf(pixels: Uint8ClampedArray | number[]): number | null {
  const votes = INKS.map(() => 0);
  for (let i = 0; i < pixels.length; i += 4) {
    const [L, a, b] = oklab([pixels[i], pixels[i + 1], pixels[i + 2]]);
    const c = Math.hypot(a, b);
    if (c < 0.04) continue;
    let best = 0;
    let near = Infinity;
    LABS.forEach(([l2, a2, b2], k) => {
      // Hue decides, lightness breaks ties: painted covers are far duller than the inks.
      const c2 = Math.hypot(a2, b2);
      const d = Math.hypot(a / c - a2 / c2, b / c - b2 / c2) + Math.abs(L - l2) * 0.6;
      if (d < near) [near, best] = [d, k];
    });
    votes[best] += c * c;
  }
  const top = Math.max(...votes);
  return top > 0 ? votes.indexOf(top) : null;
}

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h ^ (h >>> 15)) >>> 0;
}

/* What has been measured, by book id and the cover it came from. Remade from the covers if it is ever lost. */
const KEY = "gloss:inks";
let measured: Record<string, number> | null = null;
const watching = new Set<() => void>();

function all() {
  if (measured) return measured;
  if (typeof localStorage === "undefined") return {};
  try {
    measured = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, number>;
  } catch {
    measured = {};
  }
  return measured;
}

export const inkIndex = (id: string) => all()[id] ?? hash(id) % INKS.length;
export const inkFor = (id: string): Ink => INKS[inkIndex(id)] ?? INKS[0];
export const watchInks = (fn: () => void) => (watching.add(fn), () => void watching.delete(fn));

/** Reads a cover once it is on screen. A picture from another site can't be read: the book keeps the ink it has. */
export function measureInk(id: string, img: HTMLImageElement) {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 20;
    canvas.height = 30;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(img, 0, 0, 20, 30);
    const ink = inkOf(ctx.getImageData(0, 0, 20, 30).data);
    if (ink === null || all()[id] === ink) return;
    measured = { ...all(), [id]: ink };
    watching.forEach((fn) => fn());
    localStorage.setItem(KEY, JSON.stringify(measured));
  } catch {
    /* unreadable or full: keep the ink it has */
  }
}
