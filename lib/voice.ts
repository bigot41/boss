/**
 * Read aloud: Cartesia on Together. Sonic 3 is the newest Cartesia model
 * served serverless (Sonic 3.5 is listed, but only on dedicated endpoints;
 * checked 2026-10-09). Swap the id here when that changes.
 */
export const TTS_URL = "https://api.together.xyz/v1/audio/speech";
export const TTS_MODEL = "cartesia/sonic-3";
/** "Marian - Poised Narrator": even and unhurried, made for long reading. */
export const TTS_VOICE = "26403c37-80c1-4a1a-8692-540551ca2ae5";
/** One request's worth of text. Paragraphs past this are split at sentence ends. */
export const TTS_MAX_CHARS = 1200;

/* ---------------- Local add-on: free voices on OpenRouter ---------------- */

export const OR_TTS_URL = "https://openrouter.ai/api/v1/audio/speech";
/** Fish Audio free models, newest first; the next is tried when one is busy. */
export const FISH_MODELS = ["fish-audio/s3-pro:free", "fish-audio/s2.1-pro-free:free"];
/** Fish returns ~80 kbps MP3; 3,600 chars (~4 min, ~2.4 MB) stays under OpenRouter's 4K limit and Vercel's 4.5 MB cap. */
export const FISH_MAX_CHARS = 3600;
export const HEYGEN_MODEL = "heygen/heygen-voice-1-turbo:free";
/** HeyGen answers raw 44.1 kHz audio; short passages keep each clip under Vercel's 4.5 MB reply limit. */
export const HEYGEN_MAX_CHARS = 500;

export type VoiceChoice = { engine: "audiobook" | "edge" | "fish" | "heygen" | "browser"; id: string; label: string };

/** Pre-recorded audiobook synced to Google Drive via scripts/sync-audiobook.py (falls back to Edge for unaligned passages). */
export const AUDIOBOOK_VOICE: VoiceChoice = { engine: "audiobook", id: "own", label: "My audiobook" };

/** Microsoft Edge online neural voices (lib/edge-tts.ts): free, no daily limit, exact word sync, works on phone and laptop. */
export const EDGE_VOICES: VoiceChoice[] = [
  { engine: "edge", id: "en-GB-RyanNeural", label: "Ryan, calm British" },
  { engine: "edge", id: "en-US-AndrewNeural", label: "Andrew, warm narrator" },
  { engine: "edge", id: "en-US-BrianMultilingualNeural", label: "Brian, natural fiction" },
  { engine: "edge", id: "en-GB-SoniaNeural", label: "Sonia, British (female)" },
  { engine: "edge", id: "en-US-EmmaMultilingualNeural", label: "Emma, warm (female)" },
  { engine: "edge", id: "en-US-AvaMultilingualNeural", label: "Ava, expressive (female)" },
  { engine: "edge", id: "en-GB-ThomasNeural", label: "Thomas, British narrator" },
  { engine: "edge", id: "en-US-ChristopherNeural", label: "Christopher, deep US" },
  { engine: "edge", id: "en-US-GuyNeural", label: "Guy, steady US" },
];

/** Narration voices from Fish Audio's public library (original voices, no celebrity clones). "" = Fish's default. */
export const FISH_VOICES: VoiceChoice[] = [
  { engine: "fish", id: "", label: "Fish default" },
  { engine: "fish", id: "bf4a01bacf1b43b188c2c13ebdc77166", label: "Marcus, deep narrator" },
  { engine: "fish", id: "747b05c0add940baa95270cf68c0cc2e", label: "Stellan, clear and natural" },
  { engine: "fish", id: "bf322df2096a46f18c579d0baa36f41d", label: "Adrian, steady and slow" },
  { engine: "fish", id: "536d3a5e000945adb7038665781a4aca", label: "Ethan, explainer" },
  { engine: "fish", id: "beb44e5fac1e4b33a15dfcdcc2a9421d", label: "Historian, calm British" },
  { engine: "fish", id: "e686ae649ee44f219a108aacba206c1a", label: "Storyteller, calm male" },
  { engine: "fish", id: "c299fd48dfa44913b7bd36e33d86db4a", label: "Carlisle, warm storyteller" },
  { engine: "fish", id: "f6a19fe5ab494e1fa51bb1476d583a44", label: "Abby, audiobook (US)" },
  { engine: "fish", id: "8906b5268cae414fb9b8d3da6e84413d", label: "Measured storyteller (female)" },
  { engine: "fish", id: "b347db033a6549378b48d00acb0d06cd", label: "Selene, soft and calm" },
  { engine: "fish", id: "933563129e564b19a115bedd57b7406a", label: "Sarah, soft" },
];

export const HEYGEN_VOICES: VoiceChoice[] = ["nadine", "tabitha", "noelle", "meredith", "sabrina", "bram", "gareth", "lucian", "weston", "vincent"].map((id) => ({
  engine: "heygen" as const,
  id,
  label: id[0].toUpperCase() + id.slice(1),
}));

export const DEFAULT_VOICE: VoiceChoice = EDGE_VOICES[0];
export const isServerVoice = (v: VoiceChoice) => v.engine === "edge" || v.engine === "fish" || v.engine === "heygen";
