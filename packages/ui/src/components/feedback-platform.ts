import type { FeedbackPlatform } from "@timbak/shared";

/**
 * Appareil du pilote, pour le contexte d'un retour : l'application installée (Tauri sur ordinateur, Capacitor sur
 * téléphone) donne son système ; un simple navigateur donne « Web ». Lu dans l'agent du navigateur, sans dépendance.
 */
export function feedbackPlatform(ua: string, native: boolean, touch = false): FeedbackPlatform {
  if (!native) return "Web";
  if (/Android/i.test(ua)) return "Android";
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && touch)) return "iOS";
  if (/Windows/i.test(ua)) return "Windows";
  if (/Mac OS X|Macintosh/i.test(ua)) return "Mac";
  if (/Linux/i.test(ua)) return "Linux";
  return "Web";
}

/** L'application tourne-t-elle dans Tauri ou Capacitor (et non dans un navigateur) ? */
export function isNativeShell(w: unknown): boolean {
  if (typeof w !== "object" || w === null) return false;
  const x = w as { __TAURI_INTERNALS__?: unknown; Capacitor?: { isNativePlatform?: () => boolean } };
  return x.__TAURI_INTERNALS__ !== undefined || x.Capacitor?.isNativePlatform?.() === true;
}
