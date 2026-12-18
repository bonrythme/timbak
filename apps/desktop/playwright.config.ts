import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

const executablePath = process.env["PLAYWRIGHT_CHROMIUM_PATH"];
/** Boîte d'envoi de développement : l'API y écrit les codes au lieu d'envoyer des emails. */
export const OUTBOX = join(tmpdir(), "timbak-e2e-outbox.jsonl");

// Prérequis : PostgreSQL lancé, `pnpm db:dev-roles` et `pnpm db:migrate` faits.
export default defineConfig({
  testDir: "./e2e",
  // Lancé à part, sur l'application construite (playwright.csp.config.ts).
  testIgnore: "csp.spec.ts",
  use: {
    baseURL: "http://localhost:1420",
    ...devices["Desktop Chrome"],
    // Micro simulé (dictée d'un devis, T2.2 étape 2) : un son de test, sans fenêtre d'autorisation.
    launchOptions: {
      ...(executablePath ? { executablePath } : {}),
      // Sans locale UTF-8 (conteneurs), Chromium refuse les noms de fichiers accentués (« signé.pdf » devient « download »).
      env: { ...process.env, LANG: process.env["LANG"] || "C.UTF-8" },
      args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] },
  },
  webServer: [
    {
      // API + worker des actions validées (T1.2) ; Redis local requis (docker compose ou redis-server).
      command: "pnpm --filter @timbak/api exec tsx src/worker.ts & pnpm --filter @timbak/api exec tsx src/index.ts",
      url: "http://localhost:3000/health",
      reuseExistingServer: !process.env["CI"],
      env: {
        APP_DATABASE_URL: process.env["APP_DATABASE_URL"] ?? "postgres://timbak_app:timbak_app@localhost:5432/timbak",
        AUTH_SECRET: "dev-uniquement-changer-en-production-32c",
        APP_ORIGINS: "http://localhost:1420,http://localhost:1421,http://localhost:5174",
        EMAIL_MODE: "console",
        SIRENE_MODE: "fake",
        // Assistant simulé (développement) : lecteur de documents de l'import de factures (ADR-024).
        MISTRAL_MODE: "fake",
        // Plateforme officielle simulée (factures reçues, T2.4 étape 3a) : inscription et factures de démonstration.
        SUPERPDP_MODE: "fake",
        // Base de développement partagée avec les tests d'intégration : le plafond global du jour ne bloque pas les e2e.
        SUPERPDP_DAILY_ACTIVATIONS: "9999",
        // Transcription simulée (dictée d'un devis) : renvoie toujours « Transcription simulée. ».
        GLADIA_MODE: "fake",
        REDIS_URL: process.env["REDIS_URL"] ?? "redis://localhost:6379",
        DEV_EMAIL_OUTBOX: OUTBOX,
        // « Faire un retour » des pilotes : adresse de test (les envois restent dans la boîte de développement).
        FEEDBACK_TO_EMAIL: "retours@timbak.test",
        PORT: "3000",
        // Les tests qui créent leur compte par l'API envoient leur propre adresse : le plafond d'essais par adresse reste celui de la production.
        TRUST_PROXY: "1",
        // Page de dépôt des clients (T3.3 étape 2) : servie par l'API, lien signé par un secret de développement.
        DEPOT_PUBLIC_URL: "http://localhost:3000",
        DEPOT_LINK_SECRET: "dev-uniquement-secret-des-liens-de-depot-32o",
        // Lien de demande des clients (T4.1 étape 2, ADR-045) : même adresse que la page de dépôt, secret distinct.
        REQUEST_LINK_SECRET: "dev-uniquement-secret-des-liens-de-demande-32o",
        // Adresse de transfert (T4.1 PR 2b) : réception Brevo simulée par un appel avec ce jeton de développement.
        INBOUND_DOMAIN: "demandes.timbak.test",
        INBOUND_ADDRESS_KEY: "ZGV2LXVuaXF1ZW1lbnQtY2xlLWFkcmVzc2UtMzJvY3Q=",
        BREVO_INBOUND_TOKEN: "dev-uniquement-jeton-brevo-entrant-32o",
        // Planning (T4.1) : agenda simulé (un rendez-vous demain 10 h–11 h), aucune sortie réseau.
        CALENDAR_MODE: "fake",
      },
    },
    {
      command: "pnpm dev",
      url: "http://localhost:1420",
      reuseExistingServer: !process.env["CI"],
    },
  ],
});
