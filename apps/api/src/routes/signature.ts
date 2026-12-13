import { createHash } from "node:crypto";
import { leaderSignatures, organizations, withOrgContext, type Db, type OrgContext, type Role } from "@timbak/db";
import { checkSignaturePng, saveSignatureRequestSchema, signatureInfoSchema, stampSvg } from "@timbak/shared";
import { eq, isNull } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { authOf, type AuthContext } from "../auth/plugin.js";
import { markCompletedIfDone } from "./onboarding.js";

/**
 * Signature du dirigeant et tampon (T1.1 étape 2, ADR-016, ADR-021). Dirigeant uniquement ; la base le garantit
 * aussi (RLS entreprise + rôle). Ici, on enregistre et on affiche seulement : aucune apposition (T2.2).
 */
const ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export interface SignatureDeps {
  db: Db;
  now: () => Date;
}

function privateHeaders(reply: FastifyReply): FastifyReply {
  return reply.header("x-content-type-options", "nosniff").header("cache-control", "private, no-store");
}

export function signatureRoutes(app: FastifyInstance, deps: SignatureDeps): void {
  app.put("/company/signature", { config: ADMIN_ONLY }, async (request, reply) => {
    const parsed = saveSignatureRequestSchema.safeParse(request.body);
    if (!parsed.success || parsed.data.imagePngBase64.length % 4 !== 0 || !BASE64.test(parsed.data.imagePngBase64)) {
      return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    }
    const image = Buffer.from(parsed.data.imagePngBase64, "base64");
    if (!checkSignaturePng(image).ok) return reply.code(400).send({ error: "IMAGE_REFUSEE" });
    const auth = authOf(request);
    const now = deps.now();
    const sha256 = createHash("sha256").update(image).digest("hex");
    const saved = await withOrgContext(deps.db, ctxOf(auth), async (tx) => {
      // Verrou sur l'entreprise : deux envois simultanés passent l'un après l'autre.
      await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, auth.orgId)).for("update");
      await tx.update(leaderSignatures).set({ replacedAt: now }).where(isNull(leaderSignatures.replacedAt));
      const [row] = await tx
        .insert(leaderSignatures)
        .values({ organizationId: auth.orgId, userId: auth.userId, imagePng: image, source: parsed.data.source, sha256, createdAt: now })
        .returning({ source: leaderSignatures.source, createdAt: leaderSignatures.createdAt });
      await markCompletedIfDone(tx, auth.orgId, now);
      return row!;
    });
    return signatureInfoSchema.parse({ source: saved.source, createdAt: saved.createdAt.toISOString() });
  });

  app.get("/company/signature", { config: ADMIN_ONLY }, async (request, reply) => {
    const auth = authOf(request);
    const [row] = await withOrgContext(deps.db, ctxOf(auth), (tx) =>
      tx.select({ imagePng: leaderSignatures.imagePng }).from(leaderSignatures).where(isNull(leaderSignatures.replacedAt)),
    );
    if (!row) return reply.code(404).send({ error: "AUCUNE_SIGNATURE" });
    return privateHeaders(reply).type("image/png").send(Buffer.from(row.imagePng));
  });

  app.get("/company/stamp", { config: ADMIN_ONLY }, async (request, reply) => {
    const auth = authOf(request);
    const [org] = await withOrgContext(deps.db, ctxOf(auth), (tx) => tx.select().from(organizations).where(eq(organizations.id, auth.orgId)));
    if (!org || !org.identityConfirmedAt || !org.legalName || !org.addressLine1 || !org.postalCode || !org.city) {
      return reply.code(409).send({ error: "IDENTITE_MANQUANTE" });
    }
    const svg = stampSvg({ legalName: org.legalName, addressLine1: org.addressLine1, addressLine2: org.addressLine2, postalCode: org.postalCode, city: org.city, siret: org.siret });
    return privateHeaders(reply)
      .header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'")
      .type("image/svg+xml; charset=utf-8")
      .send(svg);
  });
}
