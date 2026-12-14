import { getConnection, withOrgContext, type Db } from "@timbak/db";
import { buildEnInvoice, einvoiceRoute, type EinvoiceRoute, type FrozenInvoice } from "@timbak/shared";
import { electronicAddress, type EInvoicePlatform, type PlatformError, type PlatformTokens } from "../providers/einvoice.js";
import { markUnauthorized, readTokens, type EinvoiceDeps } from "./tokens.js";

/*
 * Envoi électronique (T2.4 étape 3b, ADR-033) : par où part une facture, et données officielles depuis sa copie
 * figée. Aucun appel à la plateforme ne se fait sous une transaction de facture (jamais sous le verrou du compteur ni
 * du stock) : l'annuaire est lu avant, la vérification à blanc après l'annulation de la transaction d'essai.
 */

export interface RouteDecision {
  route: EinvoiceRoute;
  /** Présents seulement si la plateforme est branchée et active. */
  connSiren: string | null;
  env: "SANDBOX" | "PRODUCTION";
  tokens: PlatformTokens | null;
}

export interface OutgoingDeps extends EinvoiceDeps {
  platform: EInvoicePlatform;
}

/** Route d'une facture pour ce client : lecture de l'annuaire hors transaction ; panne → « à vérifier ». */
export async function decideRoute(
  deps: { db: Db; platform: EInvoicePlatform | null; tokenKey: Buffer; now: () => Date },
  orgId: string,
  client: { kind: "PARTICULIER" | "PROFESSIONNEL" | null; siren: string | null },
): Promise<RouteDecision> {
  const conn = await withOrgContext(deps.db, { orgId, role: "SYSTEM" }, (tx) => getConnection(tx));
  const env = conn?.env ?? deps.platform?.env ?? "SANDBOX";
  const base = einvoiceRoute({ connection: deps.platform && conn ? conn.state : null, clientKind: client.kind, clientSiren: client.siren, directoryActive: true });
  if (base !== "PLATEFORME" || !deps.platform || !conn) return { route: "EMAIL", connSiren: null, env, tokens: null };
  const tdeps: OutgoingDeps = { db: deps.db, platform: deps.platform, tokenKey: deps.tokenKey, now: deps.now };
  const tokens = await readTokens(tdeps, orgId);
  if ("error" in tokens) return { route: "A_VERIFIER", connSiren: conn.siren, env, tokens: null };
  const active = await deps.platform.directoryActive(tokens, client.siren!);
  if (typeof active === "object" && active.error === "NON_AUTORISE") await markUnauthorized(tdeps, orgId, tokens);
  return {
    route: einvoiceRoute({ connection: conn.state, clientKind: client.kind, clientSiren: client.siren, directoryActive: typeof active === "boolean" ? active : null }),
    connSiren: conn.siren,
    env,
    tokens,
  };
}

/** Données officielles d'une facture figée (adresses : SIREN en production, adresses de test sur le bac à sable). */
export function enInvoiceOf(frozen: FrozenInvoice, env: "SANDBOX" | "PRODUCTION", sellerSiren: string, number = frozen.number): unknown {
  return buildEnInvoice(frozen, { number, addresses: { seller: electronicAddress(env, sellerSiren), buyer: electronicAddress(env, frozen.client.siren ?? "") } });
}

export const isPlatformError = (v: unknown): v is PlatformError => typeof v === "object" && v !== null && "error" in v;
