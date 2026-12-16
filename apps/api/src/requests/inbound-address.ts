import { createHash, randomInt } from "node:crypto";

/*
 * Adresse de transfert (T4.1 étape 2, ADR-045) : `demandes-<20 caractères>@<INBOUND_DOMAIN>`. Le jeton est tiré au
 * hasard dans un alphabet sans caractères ambigus ; la base n'en garde que l'empreinte (et une copie chiffrée pour
 * le réafficher au dirigeant). Une sous-adresse (`+…`) est refusée : l'adresse est exacte ou elle n'est rien.
 */
export const INBOUND_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";
export const INBOUND_TOKEN_LENGTH = 20;

export function newInboundToken(): string {
  let t = "";
  for (let i = 0; i < INBOUND_TOKEN_LENGTH; i++) t += INBOUND_ALPHABET[randomInt(INBOUND_ALPHABET.length)];
  return t;
}

export const inboundAddress = (token: string, domain: string) => `demandes-${token}@${domain}`;

export const inboundTokenHash = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

/** Jeton d'une adresse reçue, ou null si elle n'est pas exactement une adresse de transfert de ce domaine. */
export function inboundTokenOf(address: string, domain: string): string | null {
  const a = address.trim().toLowerCase();
  const at = a.lastIndexOf("@");
  if (at < 0 || a.slice(at + 1) !== domain.toLowerCase()) return null;
  const m = /^demandes-([a-z0-9]+)$/.exec(a.slice(0, at));
  if (!m || m[1]!.length !== INBOUND_TOKEN_LENGTH) return null;
  for (const c of m[1]!) if (!INBOUND_ALPHABET.includes(c)) return null;
  return m[1]!;
}
