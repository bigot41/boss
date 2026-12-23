import type { ModelKey } from "./models";
import { native } from "./native";

/** Highlighter colours. */
export type Marker = "yellow" | "green" | "blue" | "pink";
export const MARKERS: { key: Marker; label: string; color: string }[] = [
  { key: "yellow", label: "Yellow", color: "#f2c438" },
  { key: "green", label: "Green", color: "#7cc66f" },
  { key: "blue", label: "Blue", color: "#6aa8f0" },
  { key: "pink", label: "Pink", color: "#f084ac" },
];

/** Reading faces. Literata and Atkinson load only when picked. */
export const FACES: { key: Settings["face"]; label: string; css: string }[] = [
  { key: "serif", label: "Serif", css: "var(--font-serif)" },
  { key: "book", label: "Book", css: "var(--font-book)" },
  { key: "sans", label: "Sans", css: "var(--font-sans)" },
  { key: "legible", label: "Legible", css: "var(--font-legible)" },
];

/** Everything a reader can tune. Applied to <html> as data attributes and CSS variables. */
export type Settings = {
  theme: "auto" | "paper" | "sepia" | "snow" | "night" | "ink";
  pen: "vermilion" | "cobalt" | "moss" | "graphite";
  face: "serif" | "book" | "sans" | "legible";
  size: number;
  leading: "tight" | "normal" | "loose";
  width: "narrow" | "normal" | "wide";
  align: "left" | "justify";
  paras: "spaced" | "indented";
  marker: Marker;
  length: "short" | "normal" | "long";
  model: ModelKey;
  /**
   * Let answers look things up on the web: the model gets a search tool and decides when to use it.
   * On by default. (It replaced "web", an opt-in toggle, so older saved settings start on.)
   */
  search: boolean;
  numbers: boolean;
  rail: boolean;
  /** Read aloud. Off by default: when on, a listen button joins the reader's top bar. */
  listen: boolean;
  /** Speak short one-line summaries for cropped tables/charts/scans during read-aloud. Off by default (skipped). */
  announceVisuals?: boolean;
  /** What the player, the resume card and the current book on Home are coloured by. */
  playerColor?: "book" | "theme";
  /** Which look these were saved under: see withNewLook. */
  look?: number;
};

export const DEFAULT_SETTINGS: Settings = {
  theme: "auto",
  pen: "cobalt",
  face: "serif",
  size: 20,
  leading: "normal",
  width: "normal",
  align: "left",
  paras: "spaced",
  marker: "yellow",
  length: "normal",
  model: "flash",
  search: true,
  numbers: false,
  rail: true,
  listen: true,
  announceVisuals: false,
  playerColor: "book",
};

/** Swatch colours for the settings panel. The real palettes live in globals.css. */
export const THEMES: { key: Settings["theme"]; label: string; bg: string; fg: string; dark: boolean }[] = [
  { key: "auto", label: "Auto", bg: "#f6f7fb", fg: "#0b0e17", dark: false },
  { key: "paper", label: "Day", bg: "#f6f7fb", fg: "#0b0e17", dark: false },
  { key: "sepia", label: "Sepia", bg: "#f1e6cf", fg: "#33281b", dark: false },
  { key: "snow", label: "White", bg: "#ffffff", fg: "#0f1115", dark: false },
  { key: "night", label: "Night", bg: "#0b0f1c", fg: "#e8ecf8", dark: true },
  { key: "ink", label: "Black", bg: "#050607", fg: "#e6e8eb", dark: true },
];

export const PENS: { key: Settings["pen"]; label: string; light: string; dark: string }[] = [
  { key: "cobalt", label: "Cobalt", light: "#1f3fe0", dark: "#8fa5ff" },
  { key: "vermilion", label: "Vermilion", light: "#c1401b", dark: "#ef7a50" },
  { key: "moss", label: "Moss", light: "#3b7a3d", dark: "#8fc68c" },
  { key: "graphite", label: "Graphite", light: "#4b4a47", dark: "#cfc9bd" },
];

export const LEADING: Record<Settings["leading"], number> = { tight: 1.5, normal: 1.64, loose: 1.82 };
export const MEASURE: Record<Settings["width"], number> = { narrow: 28, normal: 32, wide: 37 };
export const LENGTH_WORDS: Record<Settings["length"], number> = { short: 50, normal: 90, long: 180 };

export const SETTINGS_KEY = "gloss:settings";

/** Vermilion was the pen everyone started with, so a saved one from before the new look moves to cobalt, once. */
export const withNewLook = (s: Partial<Settings>): Partial<Settings> => (s.look ? s : { ...s, look: 2, pen: !s.pen || s.pen === "vermilion" ? "cobalt" : s.pen });

export function resolveTheme(theme: Settings["theme"]): Exclude<Settings["theme"], "auto"> {
  if (theme !== "auto") return theme;
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches ? "night" : "paper";
}

/** Each theme's --bg: the window / status-bar colour (meta theme-color) follows the chosen theme. */
export const THEME_COLOR: Record<Exclude<Settings["theme"], "auto">, string> = {
  paper: "#f6f7fb",
  sepia: "#f1e6cf",
  snow: "#ffffff",
  night: "#0b0f1c",
  ink: "#050607",
};

export function applySettings(s: Settings) {
  const el = document.documentElement;
  const theme = resolveTheme(s.theme);
  el.dataset.theme = theme;
  const metas = document.querySelectorAll('meta[name="theme-color"]');
  if (metas.length) metas.forEach((m) => m.setAttribute("content", THEME_COLOR[theme]));
  else {
    const m = document.createElement("meta");
    m.name = "theme-color";
    m.content = THEME_COLOR[theme];
    document.head.appendChild(m);
  }
  void native()?.look?.({ color: THEME_COLOR[theme], dark: theme === "night" || theme === "ink", auto: s.theme === "auto" }).catch(() => {});
  el.dataset.pen = s.pen;
  el.dataset.face = s.face;
  el.dataset.align = s.align;
  el.dataset.paras = s.paras;
  el.style.setProperty("--read-size", `${s.size}px`);
  el.style.setProperty("--leading", String(LEADING[s.leading]));
  el.style.setProperty("--measure-k", String(MEASURE[s.width]));
}

/**
 * The same thing as applySettings, as an inline script for <head>, so the
 * first paint already has the reader's theme, pen and type. Kept in sync by hand.
 */
export const BOOT_SCRIPT = `try{var s=JSON.parse(localStorage.getItem("${SETTINGS_KEY}")||"{}"),e=document.documentElement,t=s.theme||"auto";if(t==="auto")t=matchMedia("(prefers-color-scheme: dark)").matches?"night":"paper";e.dataset.theme=t;var C=${JSON.stringify(THEME_COLOR)},ms=document.querySelectorAll('meta[name="theme-color"]');if(!ms.length){var mm=document.createElement("meta");mm.name="theme-color";document.head.appendChild(mm);ms=[mm]}for(var i=0;i<ms.length;i++)ms[i].setAttribute("content",C[t]||C.paper);e.dataset.pen=s.look?s.pen||"cobalt":!s.pen||s.pen==="vermilion"?"cobalt":s.pen;e.dataset.face=s.face||"serif";e.dataset.align=s.align||"left";e.dataset.paras=s.paras||"spaced";if(s.size)e.style.setProperty("--read-size",s.size+"px");var L={tight:1.5,normal:1.64,loose:1.82},M={narrow:28,normal:32,wide:37};if(s.leading)e.style.setProperty("--leading",L[s.leading]);if(s.width)e.style.setProperty("--measure-k",M[s.width])}catch(x){}`;
