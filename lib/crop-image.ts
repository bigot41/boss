"use client";

/**
 * Resize and JPEG-compress images/crops in the browser so tables, charts, diagrams,
 * and embedded book illustrations stay sharp while fitting inside the 4.5 MB sync budget.
 */

export type CropRect = { x: number; y: number; width: number; height: number };

async function blobToDataUrl(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) {
    binary += String.fromCharCode(...buf.subarray(i, i + chunk));
  }
  return `data:${blob.type || "image/jpeg"};base64,${btoa(binary)}`;
}

export async function canvasRegionToJpegDataUrl(
  source: HTMLCanvasElement | OffscreenCanvas | ImageBitmap,
  rect?: CropRect,
  opts: { maxWidth?: number; quality?: number } = {}
): Promise<string> {
  const srcW = source.width;
  const srcH = source.height;
  const sx = rect ? Math.max(0, Math.floor(rect.x)) : 0;
  const sy = rect ? Math.max(0, Math.floor(rect.y)) : 0;
  const sw = rect ? Math.min(srcW - sx, Math.max(1, Math.ceil(rect.width))) : srcW;
  const sh = rect ? Math.min(srcH - sy, Math.max(1, Math.ceil(rect.height))) : srcH;

  const maxWidth = opts.maxWidth ?? 880;
  const scale = sw > maxWidth ? maxWidth / sw : 1;
  const dw = Math.max(1, Math.round(sw * scale));
  const dh = Math.max(1, Math.round(sh * scale));
  const quality = opts.quality ?? 0.78;

  if (typeof OffscreenCanvas !== "undefined") {
    const out = new OffscreenCanvas(dw, dh);
    const ctx = out.getContext("2d");
    if (!ctx) throw new Error("Canvas context unavailable");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, dw, dh);
    ctx.drawImage(source as CanvasImageSource, sx, sy, sw, sh, 0, 0, dw, dh);
    const blob = await out.convertToBlob({ type: "image/jpeg", quality });
    return blobToDataUrl(blob);
  }

  const out = document.createElement("canvas");
  out.width = dw;
  out.height = dh;
  const ctx = out.getContext("2d");
  if (!ctx) throw new Error("Canvas context unavailable");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, dw, dh);
  ctx.drawImage(source as CanvasImageSource, sx, sy, sw, sh, 0, 0, dw, dh);
  return out.toDataURL("image/jpeg", quality);
}

export async function bytesToJpegDataUrl(
  bytes: Uint8Array,
  mime: string,
  opts: { maxWidth?: number; quality?: number; minSide?: number } = {}
): Promise<string | null> {
  if (typeof createImageBitmap !== "function") return null;
  let bitmap: ImageBitmap | null = null;
  try {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], { type: mime || "image/png" });
    bitmap = await createImageBitmap(blob);
    const minSide = opts.minSide ?? 36;
    // Skip tiny 16x16 bullet icons / decorative rules
    if (bitmap.width < minSide && bitmap.height < minSide) return null;
    return await canvasRegionToJpegDataUrl(bitmap, undefined, {
      maxWidth: opts.maxWidth ?? 860,
      quality: opts.quality ?? 0.76,
    });
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

export function guessImageMime(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  return "image/png";
}
