import { cleanSignaturePixels, SIGNATURE_MAX_BYTES } from "@timbak/shared";

const MAX = { w: 2000, h: 1000 };
const MIN = { w: 50, h: 20 };
const PHOTO_MAX_WIDTH = 1600;

type Clean = NonNullable<ReturnType<typeof cleanSignaturePixels>>;

function canvasOf(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

function toBlob(c: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error("image"))), "image/png"));
}

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/**
 * Image nettoyée → PNG accepté par le serveur : dans les dimensions permises, 200 Ko au plus
 * (réduit pas à pas si besoin). Renvoie aussi une adresse locale pour l'aperçu.
 */
export async function encodeSignature(clean: Clean): Promise<{ base64: string; previewUrl: string } | null> {
  const src = canvasOf(clean.width, clean.height);
  src.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(clean.rgba), clean.width, clean.height), 0, 0);
  let scale = Math.min(1, MAX.w / clean.width, MAX.h / clean.height);
  for (let attempt = 0; attempt < 8; attempt++) {
    const w = Math.round(clean.width * scale);
    const h = Math.round(clean.height * scale);
    const out = canvasOf(Math.max(w, MIN.w), Math.max(h, MIN.h));
    out.getContext("2d")!.drawImage(src, Math.floor((out.width - w) / 2), Math.floor((out.height - h) / 2), w, h);
    const blob = await toBlob(out);
    if (blob.size <= SIGNATURE_MAX_BYTES) return { base64: await toBase64(blob), previewUrl: URL.createObjectURL(blob) };
    scale *= 0.75;
  }
  return null;
}

/** Signature dessinée : fond déjà transparent, on recadre seulement. */
export function cleanDrawing(data: ImageData): Clean | null {
  return cleanSignaturePixels(data.data, data.width, data.height);
}

/** Photo d'une signature sur papier : nettoyée sur l'appareil, elle n'est jamais envoyée telle quelle. */
export async function cleanPhoto(file: File): Promise<Clean | null> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, PHOTO_MAX_WIDTH / img.naturalWidth);
    const c = canvasOf(Math.max(1, Math.round(img.naturalWidth * scale)), Math.max(1, Math.round(img.naturalHeight * scale)));
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const d = ctx.getImageData(0, 0, c.width, c.height);
    return cleanSignaturePixels(d.data, d.width, d.height);
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}
