/**
 * Demande au navigateur intégré de ne pas vider les brouillons et les prises en attente quand la place manque
 * (T4.3 1c, ADR-049). Une seule fois au lancement ; un refus ne change rien (l'alerte 24 h du Mode Terrain reste).
 */
export async function requestPersistentStorage(nav: { storage?: { persist?: () => Promise<boolean> } } = globalThis.navigator ?? {}): Promise<boolean> {
  try {
    return (await nav.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}
