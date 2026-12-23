import { randomBytes, randomUUID } from "node:crypto";
import WebSocket from "ws";

/**
 * Microsoft Edge Read Aloud (Neural TTS) client using the v2 Sec-MS-GEC token.
 * Produces 24 kHz 48 kbps MP3 audio and exact WordBoundary timestamps with no API key.
 */

const BASE_URL = "speech.platform.bing.com/consumer/speech/synthesize/readaloud";
const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const WSS_URL = `wss://${BASE_URL}/edge/v1?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}`;
const CHROMIUM_FULL_VERSION = "143.0.3650.75";
const CHROMIUM_MAJOR_VERSION = CHROMIUM_FULL_VERSION.split(".")[0];
const SEC_MS_GEC_VERSION = `2-${CHROMIUM_FULL_VERSION}`;

const WIN_EPOCH = 11644473600;
const TICKS_PER_SECOND = 10_000_000;

const SHA256_INITIAL = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
] as const;

const SHA256_STATE = [
  0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a,
  0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2,
] as const;

const SHA256_SCHEDULE = [
  0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba,
  0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6,
  0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33,
  0xd258b060, 0x72766564,
] as const;

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
] as const;

const SHA256_ADJUSTMENT = 0xc9dc06a7;
const SHA256_BLOCK_K = [...SHA256_K.slice(0, 14), SHA256_ADJUSTMENT, ...SHA256_K.slice(15)];
const SHA256_SIGMA0_ADJ = 0x059c0b80;
const SHA256_SIGMA1_ADJ = 0x000b92c0;

const CS64_COEFFS: readonly [number, number][] = [
  [0xe82e91b1, 0xb32700d0],
  [0x44de24c6, 0x88dff51d],
  [0x3beb65bc, 0x29514038],
  [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5],
  [0x314ef5d5, 0x26e55f3c],
  [0xe92491b1, 0x607801c6],
  [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da],
  [0xda79fa60, 0x207cc464],
  [0xbed20560, 0x3c3c74f3],
  [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1],
  [0xcb49e3c6, 0xc5626167],
];

const CS64_FACTOR = 0x82893933;
const CS64_ADJ0 = 0xf2f90b1a;
const CS64_ADJ1 = 0x0b1a0000;

const mul = (a: number, b: number) => Math.imul(a, b) >>> 0;
const add = (a: number, b: number) => (a + b) >>> 0;
const rotr = (x: number, n: number) => ((x >>> n) | (x << (32 - n))) >>> 0;
const rol16 = (x: number) => ((x << 16) | (x >>> 16)) >>> 0;
const sigma0 = (x: number) => (rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3)) >>> 0;
const sigma1 = (x: number) => (rotr(x, 17) ^ rotr(x, 19) ^ (x >>> 10)) >>> 0;
const Sigma0 = (x: number) => (rotr(x, 2) ^ rotr(x, 13) ^ rotr(x, 22)) >>> 0;
const Sigma1 = (x: number) => (rotr(x, 6) ^ rotr(x, 11) ^ rotr(x, 25)) >>> 0;

function expandSchedule(words: number[], from = 16) {
  for (let i = from; i < 64; i++) {
    words[i] = (sigma1(words[i - 2]) + words[i - 7] + sigma0(words[i - 15]) + words[i - 16]) >>> 0;
  }
}

function sha256Rounds(state: readonly number[], words: number[], firstRound = 0): number[] {
  let [a, b, c, d, e, f, g, h] = state;
  const K = firstRound === 14 ? SHA256_BLOCK_K : SHA256_K;
  for (let i = firstRound; i < 64; i++) {
    const ch = (g ^ (e & (f ^ g))) >>> 0;
    const maj = ((a & b) | (c & (a | b))) >>> 0;
    const t1 = (h + Sigma1(e) + ch + K[i] + words[i]) >>> 0;
    const t2 = (Sigma0(a) + maj) >>> 0;
    h = g;
    g = f;
    f = e;
    e = (d + t1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) >>> 0;
  }
  return [a, b, c, d, e, f, g, h];
}

function sha256Init(data: Uint8Array): number[] {
  const words = new Array<number>(64).fill(0);
  words[14] = ((data[0] << 16) | (data[1] << 8) | data[2]) >>> 0;
  words[15] = ((data[3] << 24) | (data[4] << 16) | (data[5] << 8) | data[6]) >>> 0;
  for (let i = 16; i < 30; i++) {
    let v: number = SHA256_SCHEDULE[i - 16];
    if (i - 2 >= 14) v = add(v, i === 16 ? (sigma1(words[i - 2]) ^ SHA256_SIGMA1_ADJ) >>> 0 : sigma1(words[i - 2]));
    if (i - 7 >= 14) v = add(v, words[i - 7]);
    if (i - 15 >= 14) v = add(v, i === 29 ? (sigma0(words[i - 15]) ^ SHA256_SIGMA0_ADJ) >>> 0 : sigma0(words[i - 15]));
    words[i] = v;
  }
  words[30] = (sigma1(words[28]) + words[23] + sigma0(words[15]) + words[14] + SHA256_ADJUSTMENT - SHA256_K[14]) >>> 0;
  expandSchedule(words, 31);
  const working = sha256Rounds(SHA256_STATE, words, 14);
  return SHA256_INITIAL.map((x, i) => add(x, working[i]));
}

function sha256Digest(data: Uint8Array): Buffer {
  const length = 57 + data.length;
  const tail = data.subarray(7);
  const padZeros = (((55 - length) % 64) + 64) % 64;
  const padded = Buffer.alloc(tail.length + 1 + padZeros + 8);
  padded.set(tail, 0);
  padded[tail.length] = 0x80;
  padded.writeBigUInt64BE(BigInt(length) * 8n, padded.length - 8);

  let state = sha256Init(data);
  for (let off = 0; off < padded.length; off += 64) {
    const words = new Array<number>(64);
    for (let i = 0; i < 16; i++) words[i] = padded.readUInt32BE(off + i * 4);
    expandSchedule(words);
    const working = sha256Rounds(state, words);
    state = state.map((x, i) => add(x, working[i]));
  }
  const out = Buffer.alloc(32);
  for (let i = 0; i < 8; i++) out.writeUInt32BE(state[i], i * 4);
  return out;
}

function wordsLe4Even(data: Uint8Array): number[] {
  const pad = (4 - (data.length % 4)) % 4;
  const buf = Buffer.alloc(data.length + pad);
  buf.set(data, 0);
  const words: number[] = [];
  for (let i = 0; i < buf.length; i += 4) words.push(buf.readUInt32LE(i));
  if (words.length % 2 === 1) words.push(0);
  return words;
}

function cs64Digest(data: Uint8Array, digest: Buffer): [number, number] {
  const keyA = (digest.readUInt32LE(0) | 1) >>> 0;
  const keyB = (digest.readUInt32LE(4) | 1) >>> 0;
  const f0 = mul(keyA, CS64_FACTOR);
  const f1 = mul(keyB, CS64_FACTOR);

  const terms: number[] = [];
  const offsets: number[] = [];
  for (let i = 0; i < CS64_COEFFS.length; i++) {
    terms.push(mul(CS64_COEFFS[i][0], i % 2 === 0 ? f0 : f1));
    offsets.push(CS64_COEFFS[i][1]);
  }
  const prefixed = Buffer.alloc(data.length + 1);
  prefixed[0] = 0;
  prefixed.set(data, 1);
  const words = wordsLe4Even(prefixed);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    let term = mul(w, i % 2 === 0 ? keyA : keyB);
    let offset = mul(rol16(w), i % 2 === 0 ? 0xef0569fb : 0xc31713db);
    if (i === 0) {
      term = add(term, mul(CS64_ADJ0, f0));
      offset = add(offset, CS64_ADJ1);
    }
    terms.push(term);
    offsets.push(offset);
  }

  let swapAcc = 0;
  let swapLast = 0;
  let state = 0;
  let acc = 0;
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i];
    const y = terms[i + 1];
    let t = rol16(add(offsets[i], x));
    let q = mul(t, 0x76f50f34);
    swapAcc = add(swapAcc, add(mul(rol16(q), 0xc3efea97), q));
    t = rol16(add(offsets[i + 1], y));
    q = mul(t, 0x1881ce3c);
    swapLast = add(mul(rol16(q), 0x35bd1ec9), q);
    swapAcc = add(swapAcc, swapLast);

    state = add(mul(state, keyA), x);
    state = mul(rol16(state), 0xcf98b111);
    state = mul(rol16(state), 0x87085b9f);
    state = mul(rol16(state), 0x12ceb96d);
    state = mul(rol16(state), 0x257e1d83);
    acc = add(acc, state);
    t = add(mul(state, keyB), y);
    t = mul(rol16(t), 0xa27416f5);
    t = mul(rol16(t), 0xd38396ff);
    state = mul(rol16(mul(rol16(t), 0x7c932b89)), 0xbfa49f69);
    acc = add(acc, state);
  }
  return [(swapLast ^ state) >>> 0, (swapAcc ^ acc) >>> 0];
}

let clockSkewSeconds = 0;

export function generateSecMsGec(): string {
  let ticks = Math.floor(Date.now() / 1000 + clockSkewSeconds) + WIN_EPOCH;
  ticks -= ticks % 300;
  const input = Buffer.from(`${BigInt(ticks) * BigInt(TICKS_PER_SECOND)}${TRUSTED_CLIENT_TOKEN}`, "ascii");
  const digest = sha256Digest(input);
  const [c0, c1] = cs64Digest(input, digest);
  const cs = Buffer.alloc(8);
  cs.writeUInt32LE(c0, 0);
  cs.writeUInt32LE(c1, 4);
  return `${cs.toString("hex").toUpperCase()}-${digest.toString("hex").toUpperCase()}`;
}

function escapeXml(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function ssmlVoice(voice: string): { lang: string; name: string } {
  const short = /^([a-z]{2,3}-[A-Z]{2})-(.+)$/.exec(voice);
  if (short) return { lang: short[1], name: `Microsoft Server Speech Text to Speech Voice (${short[1]}, ${short[2]})` };
  const full = /\(([a-z]{2,3}-[A-Z]{2}),\s*([^)]+)\)/.exec(voice);
  if (full) return { lang: full[1], name: voice };
  return { lang: "en-US", name: voice };
}

export type EdgeWord = { text: string; start: number };
export type EdgeAudio = { bytes: Uint8Array<ArrayBuffer>; words: EdgeWord[] };

function speakOnce(text: string, voice: string, signal?: AbortSignal): Promise<EdgeAudio> {
  return new Promise((resolve, reject) => {
    const connId = randomUUID().replace(/-/g, "");
    const reqId = randomUUID().replace(/-/g, "");
    const muid = randomBytes(16).toString("hex").toUpperCase();
    const url = `${WSS_URL}&Sec-MS-GEC=${generateSecMsGec()}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}&ConnectionId=${connId}`;

    const ws = new WebSocket(url, {
      headers: {
        Pragma: "no-cache",
        "Cache-Control": "no-cache",
        Origin: "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
        "User-Agent": `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36 Edg/${CHROMIUM_MAJOR_VERSION}.0.0.0`,
        "Accept-Encoding": "gzip, deflate, br, zstd",
        "Accept-Language": "en-US,en;q=0.9",
        Cookie: `muid=${muid};`,
      },
      handshakeTimeout: 15_000,
    });

    const audioChunks: Buffer[] = [];
    const words: EdgeWord[] = [];
    let settled = false;

    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      try {
        ws.close();
      } catch {}
      if (err) return reject(err);
      if (!audioChunks.length) return reject(new Error("Edge voice sent back no audio."));
      const joined = Buffer.concat(audioChunks);
      const ab = new ArrayBuffer(joined.byteLength);
      const bytes = new Uint8Array(ab);
      bytes.set(joined);
      resolve({ bytes, words });
    };

    const onAbort = () => done(new DOMException("Aborted", "AbortError"));
    if (signal?.aborted) return onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });

    ws.on("unexpected-response", (_req, res) => {
      const serverDate = res.headers.date;
      if (res.statusCode === 403 && serverDate) {
        const parsed = Date.parse(serverDate);
        if (Number.isFinite(parsed)) clockSkewSeconds += parsed / 1000 - (Date.now() / 1000 + clockSkewSeconds);
      }
      const err = new Error(`Edge voice answered ${res.statusCode ?? "error"}.`) as Error & { status?: number };
      err.status = res.statusCode;
      done(err);
    });

    ws.on("error", (err) => done(err instanceof Error ? err : new Error(String(err))));
    ws.on("close", () => {
      if (!settled) done(audioChunks.length ? undefined : new Error("Edge voice connection closed early."));
    });

    ws.on("open", () => {
      const ts = new Date().toUTCString();
      const cfg =
        `X-Timestamp:${ts}\r\n` +
        "Content-Type:application/json; charset=utf-8\r\n" +
        "Path:speech.config\r\n\r\n" +
        JSON.stringify({
          context: {
            synthesis: {
              audio: {
                metadataoptions: { sentenceBoundaryEnabled: "false", wordBoundaryEnabled: "true" },
                outputFormat: "audio-24khz-48kbitrate-mono-mp3",
              },
            },
          },
        });
      ws.send(cfg);

      const v = ssmlVoice(voice);
      const ssml =
        `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${v.lang}'>` +
        `<voice name='${v.name}'><prosody pitch='+0Hz' rate='+0%' volume='+0%'>${escapeXml(text)}</prosody></voice></speak>`;
      const msg =
        `X-RequestId:${reqId}\r\n` +
        "Content-Type:application/ssml+xml\r\n" +
        `X-Timestamp:${ts}Z\r\n` +
        "Path:ssml\r\n\r\n" +
        ssml;
      ws.send(msg);
    });

    ws.on("message", (data: WebSocket.RawData, isBinary: boolean) => {
      const buf = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
      if (isBinary) {
        if (buf.length < 2) return;
        const headerLen = buf.readUInt16BE(0);
        const header = buf.subarray(2, 2 + headerLen).toString("utf-8");
        if (header.includes("Path:audio")) {
          const body = buf.subarray(2 + headerLen);
          if (body.length) audioChunks.push(body);
        }
        return;
      }
      const str = buf.toString("utf-8");
      const sep = str.indexOf("\r\n\r\n");
      const header = sep >= 0 ? str.slice(0, sep) : str;
      const body = sep >= 0 ? str.slice(sep + 4) : "";
      if (header.includes("Path:turn.end")) {
        done();
        return;
      }
      if (header.includes("Path:audio.metadata") && body) {
        try {
          const parsed = JSON.parse(body) as {
            Metadata?: Array<{ Type?: string; Data?: { Offset?: number; text?: { Text?: string } } }>;
          };
          for (const m of parsed.Metadata ?? []) {
            if (m.Type === "WordBoundary" && typeof m.Data?.Offset === "number" && m.Data.text?.Text) {
              words.push({ text: m.Data.text.Text, start: m.Data.Offset / TICKS_PER_SECOND });
            }
          }
        } catch {}
      }
    });
  });
}

/** Speak one passage with Microsoft Edge's online neural voice (retries once on transient close or 403 clock skew). */
export async function edgeSpeak(text: string, voice: string, signal?: AbortSignal): Promise<EdgeAudio> {
  try {
    return await speakOnce(text, voice, signal);
  } catch (e) {
    if (!signal?.aborted && !(e instanceof DOMException && e.name === "AbortError")) {
      return speakOnce(text, voice, signal);
    }
    throw e;
  }
}

/** Optional official Azure Speech F0 fallback (500k free chars/month) when AZURE_SPEECH_KEY + AZURE_SPEECH_REGION are set. */
export async function azureSpeak(text: string, voice: string, key: string, region: string, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  const v = ssmlVoice(voice);
  const ssml =
    `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${v.lang}'>` +
    `<voice name='${voice}'>${escapeXml(text)}</voice></speak>`;
  const res = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: "POST",
    signal,
    headers: {
      "Ocp-Apim-Subscription-Key": key,
      "Content-Type": "application/ssml+xml",
      "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3",
      "User-Agent": "Gloss",
    },
    body: ssml,
  });
  if (!res.ok) throw new Error(`Azure voice answered ${res.status}.`);
  return new Uint8Array(await res.arrayBuffer());
}
