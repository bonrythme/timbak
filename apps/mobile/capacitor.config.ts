import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Applications natives des pilotes (T4.3 1c, ADR-049) : l'application embarque ses fichiers (`dist`), aucune adresse
 * distante n'est chargée (`server.url` absent). Origines vues par l'API : `https://localhost` (Android, schéma par défaut
 * de Capacitor) et `capacitor://localhost` (iPhone) — à garder dans APP_ORIGINS (docs/ops-deploiement.md).
 */
const config: CapacitorConfig = {
  appId: "fr.timbak.mobile",
  appName: "Timbak",
  webDir: "dist",
  backgroundColor: "#0E0F11",
  android: { allowMixedContent: false },
};

export default config;
