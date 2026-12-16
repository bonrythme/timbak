import { createHash } from "node:crypto";
import { leaderSignatures, organizations, organizationTaxSettings, type Db } from "@timbak/db";
import type { DbHandle } from "@timbak/db";
import { eq } from "drizzle-orm";
import { expect } from "vitest";
import { createFakeEInvoicePlatform, type FakeEInvoicePlatform } from "../providers/einvoice.js";
import { testServer } from "../test-support.js";
import { createMemoryEinvoiceQueue } from "./bull-einvoice.js";

/* Tests de l'étape 3b (ADR-033) : entreprise prête à facturer, branchée au faux fournisseur, client pro. */

export const KEY = Buffer.alloc(32, 9);
export const START = new Date("2026-12-14T10:00:00Z");
export const TODAY = "2026-12-14";
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6300010000000500010d0a2db40000000049454e44ae426082", "hex");
export function outgoingServer(db: Db, platform: FakeEInvoicePlatform = createFakeEInvoicePlatform(), extra: { exportMaxBytes?: number; exportStore?: import("../server.js").ServerDeps["exportStore"]; agenda?: import("../server.js").ServerDeps["agenda"]; calendarEnqueue?: import("../server.js").ServerDeps["calendarEnqueue"] } = {}) {
  const queue = createMemoryEinvoiceQueue();
  return Object.assign(testServer(db, START, { einvoice: { platform, tokenKey: KEY, dailyActivations: 10_000, queue }, ...extra }), { queue, platform });
}
export type OutT = ReturnType<typeof outgoingServer>;
export const req = (t: OutT, method: "GET" | "POST" | "PUT" | "DELETE", url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });

let sirenSeq = 600_000_000 + Math.floor(Math.random() * 300_000) * 1000;
function newSiret(): string {
  for (;;) {
    const siren = String(++sirenSeq);
    for (let n = 0; n < 100_000; n++) {
      const s = siren + String(n).padStart(5, "0");
      const sum = [...s].reverse().reduce((acc, c, i) => {
        let d = Number(c) * (i % 2 ? 2 : 1);
        if (d > 9) d -= 9;
        return acc + d;
      }, 0);
      if (sum % 10 === 0) return s;
    }
  }
}
const settings = { paymentDays: 30, latePenaltyText: "Pénalités de retard : trois fois le taux d'intérêt légal", discountText: "néant", vatNumber: null, vatNumberConfirmed: false, shareCapitalCents: null, registration: null, vatOnDebits: false, approvedCenter: false };

/** Dirigeant prêt à facturer, branché à la plateforme (faux fournisseur), avec un client pro au SIREN donné. */
export async function readyOrg(t: OutT, owner: DbHandle, o: { connect?: boolean; clientSiren?: string | null } = {}) {
  const email = `envoi-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  await t.server.inject({ method: "POST", url: "/auth/signup", payload: { organizationName: "Nom provisoire", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", payload: { email, code } })).json().token as string;
  const me = (await req(t, "GET", "/me", token)).json();
  const orgId = me.organization.id as string;
  const userId = me.user.id as string;
  const siret = newSiret();
  await owner.db.update(organizations).set({ legalName: "PLOMBERIE DU LAGON", addressLine1: "12 RUE DES LILAS", postalCode: "97400", city: "SAINT-DENIS", legalFormCode: "1000", siret, identitySource: "SIRENE" }).where(eq(organizations.id, orgId));
  await owner.db.insert(organizationTaxSettings).values({ organizationId: orgId, territory: "FR_METRO", isMicro: true, microActivity: "SERVICES_BIC", cfpCategory: "ARTISAN", vlOption: false, activityStart: "2020-01-01", chargesVat: "NO", declarationPeriod: "MENSUELLE", confirmedRates: [], confirmedBy: userId });
  await owner.db.insert(leaderSignatures).values({ organizationId: orgId, userId, imagePng: PNG, source: "DRAWN", sha256: createHash("sha256").update(PNG).digest("hex") });
  expect((await req(t, "PUT", "/invoice-settings", token, settings)).statusCode).toBe(200);
  if (o.connect !== false) {
    const url = new URL((await req(t, "POST", "/einvoice/activation", token)).json().url as string);
    expect((await t.server.inject({ method: "GET", url: url.pathname + url.search, remoteAddress: `10.1.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` })).statusCode).toBe(200);
  }
  const clientSiren = o.clientSiren === undefined ? "404833048" : o.clientSiren;
  const client = (
    await req(t, "POST", "/clients", token, { name: "Garage Rivière", email: "contact@riviere.re", phone: null, addressLine1: "3 rue du Port", addressLine2: null, postalCode: "97420", city: "Le Port", kind: clientSiren ? "PROFESSIONNEL" : "PARTICULIER", siren: clientSiren })
  ).json();
  return { token, orgId, userId, siren: siret.slice(0, 9), clientId: client.id as string };
}
export async function draftInvoice(t: OutT, token: string, clientId: string) {
  const d = (
    await req(t, "POST", "/invoices", token, {
      clientId,
      site: null,
      operationDate: TODAY,
      purchaseOrder: null,
      paymentDays: 30,
      note: null,
      lines: [{ catalogItemId: null, label: "Pose", unit: "HEURE", qtyMilli: 2_000, unitPriceCents: 4_500, vatCategory: "NORMAL", nature: "SERVICE" }],
    })
  ).json();
  expect(d.issueBlockers).toEqual([]);
  return d as { id: string; updatedAt: string; totalTtcCents: number };
}
export const seenOf = (d: { updatedAt: string; totalTtcCents: number }) => ({ updatedAt: d.updatedAt, totalTtcCents: d.totalTtcCents });
