/*
 * Réduction de la photo sur le téléphone (T3.1, garde-fou 3 de Nicolas) : plus grand côté 1 600 px, JPEG 0,8 ; si le
 * fichier dépasse encore 450 Ko, 0,7, puis 1 280 px. Le dessin dans un canevas retire aussi les informations cachées
 * de la photo (position, modèle du téléphone). Jamais plus de 1,5 Mo envoyé. Aucune dépendance.
 */
export const PHOTO_TARGET_BYTES = 450 * 1024;
export const PHOTO_MAX_BYTES = 1_572_864;
export const PHOTO_ATTEMPTS: readonly { side: number; quality: number }[] = [
  { side: 1600, quality: 0.8 },
  { side: 1600, quality: 0.7 },
  { side: 1280, quality: 0.7 },
  { side: 1024, quality: 0.6 },
];

export function fitWithin(width: number, height: number, side: number): { width: number; height: number } {
  const k = Math.min(1, side / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

/**
 * Choix parmi les essais déjà faits (tailles en octets, dans l'ordre) : le premier sous 450 Ko ; une fois tous les
 * essais faits, le plus léger sous 1,5 Mo ; null si aucun ; undefined s'il faut faire l'essai suivant.
 */
export function pickAttempt(sizes: readonly number[]): number | null | undefined {
  const ok = sizes.findIndex((s) => s <= PHOTO_TARGET_BYTES);
  if (ok >= 0) return ok;
  if (sizes.length < PHOTO_ATTEMPTS.length) return undefined;
  let best: number | null = null;
  sizes.forEach((s, i) => {
    if (s <= PHOTO_MAX_BYTES && (best === null || s < sizes[best]!)) best = i;
  });
  return best;
}

async function decode(file: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === "function") {
    // Orientation de l'appareil photo appliquée au décodage.
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
  }
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.src = url;
  await img.decode();
  return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
}

/** Photo prête à envoyer (JPEG), ou null si elle reste trop lourde. */
export async function resizePhoto(file: Blob): Promise<Blob | null> {
  const img = await decode(file);
  try {
    const blobs: Blob[] = [];
    for (const a of PHOTO_ATTEMPTS) {
      const { width, height } = fitWithin(img.width, img.height, a.side);
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(img.source, 0, 0, width, height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", a.quality));
      if (!blob) return null;
      blobs.push(blob);
      const pick = pickAttempt(blobs.map((b) => b.size));
      if (pick === null) return null;
      if (pick !== undefined) return blobs[pick]!;
    }
    return null;
  } finally {
    img.close();
  }
}
