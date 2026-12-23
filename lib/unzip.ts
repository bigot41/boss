/**
 * Zero-dependency ZIP reader for EPUB and DOCX imports.
 * Uses the browser/runtime's native DecompressionStream("deflate-raw").
 */

export type ZipEntry = {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  offset: number;
};

export function zipEntries(buf: Uint8Array, label = "archive"): Map<string, ZipEntry> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error(`That ${label} looks damaged (not a zip file).`);
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  const out = new Map<string, ZipEntry>();
  for (let n = 0; n < count && p + 46 <= buf.length && dv.getUint32(p, true) === 0x02014b50; n++) {
    const method = dv.getUint16(p + 10, true);
    const compressedSize = dv.getUint32(p + 20, true);
    const uncompressedSize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const rawName = dec.decode(buf.subarray(p + 46, p + 46 + nameLen)).replace(/\\/g, "/");
    if (local + 30 <= buf.length) {
      const offset = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      out.set(rawName, { name: rawName, method, compressedSize, uncompressedSize, offset });
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

export async function readZipBytes(buf: Uint8Array, e: ZipEntry, label = "archive"): Promise<Uint8Array> {
  const raw = buf.slice(e.offset, e.offset + e.compressedSize);
  if (e.method === 0) return raw;
  if (e.method !== 8) throw new Error(`That ${label} uses a compression Boss can't read.`);
  const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

export async function readZipText(buf: Uint8Array, e: ZipEntry, label = "archive"): Promise<string> {
  const bytes = await readZipBytes(buf, e, label);
  return new TextDecoder().decode(bytes);
}

/** Resolve a relative zip href against the folder containing `from`. */
export function resolveZipPath(from: string, href: string): string {
  const cleanHref = href.split("#")[0].replace(/\\/g, "/");
  let decoded = cleanHref;
  try {
    decoded = decodeURIComponent(cleanHref);
  } catch {
    decoded = cleanHref;
  }
  const parts = decoded.startsWith("/") ? [] : from.replace(/\\/g, "/").split("/").slice(0, -1);
  for (const seg of decoded.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}
