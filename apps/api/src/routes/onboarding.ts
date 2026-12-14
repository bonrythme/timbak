import { companyMemory, leaderSignatures, organizations, organizationTaxSettings, withOrgContext, type Db, type OrgContext, type Role, type Tx } from "@timbak/db";
import {
  accountantRequestSchema,
  companyIdentitySchema,
  companyMemorySchema,
  confirmedRateSchema,
  isCorsica,
  lookupResponseSchema,
  ONBOARDING_STEPS,
  onboardingStateSchema,
  sameRates,
  selectRates,
  siretQuerySchema,
  suggestTerritory,
  suggestTradePack,
  storedTaxAnswersSchema,
  taxAnswersSchema,
  taxConfirmRequestSchema,
  taxPreviewResponseSchema,
  tradePackRequestSchema,
  vatPeriodRequestSchema,
  type CompanyIdentity,
  type LookupResponse,
  type OnboardingState,
  type OnboardingStep,
  type TaxAnswers,
} from "@timbak/shared";
import { desc, eq, isNull, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { authOf, type AuthContext } from "../auth/plugin.js";
import { createRateLimiter } from "../auth/rate-limit.js";
import type { CompanyDirectory } from "../providers/sirene.js";
import { loadRates, todayInParis } from "./tax-data.js";

const ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const BAD_INPUT = { error: "DONNEES_INVALIDES" } as const;
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });

export interface OnboardingDeps {
  db: Db;
  directory: CompanyDirectory;
  now: () => Date;
  /** Import de factures disponible (lecteur de documents configuré et servi en Europe, ADR-024). */
  memoryImport: boolean;
}

type OrgRow = typeof organizations.$inferSelect;
type TaxRow = typeof organizationTaxSettings.$inferSelect;

function identityOf(o: OrgRow): CompanyIdentity | null {
  if (!o.identityConfirmedAt) return null;
  return {
    siret: o.siret,
    legalName: o.legalName!,
    addressLine1: o.addressLine1!,
    addressLine2: o.addressLine2,
    postalCode: o.postalCode!,
    city: o.city!,
    legalFormCode: o.legalFormCode!,
    nafCode: o.nafCode,
    nafNomenclature: o.nafNomenclature,
    source: o.identitySource!,
  };
}

function answersOf(t: TaxRow): TaxAnswers {
  return storedTaxAnswersSchema.parse({
    territory: t.territory,
    isMicro: t.isMicro,
    microActivity: t.microActivity,
    cfpCategory: t.cfpCategory,
    vlOption: t.vlOption,
    activityStart: t.activityStart,
    chargesVat: t.chargesVat,
    declarationPeriod: t.declarationPeriod,
    secondMicroActivity: t.secondMicroActivity,
  });
}

interface Snapshot {
  org: OrgRow;
  taxes: TaxRow | null;
  memory: (typeof companyMemory.$inferSelect) | null;
  signature: { source: "DRAWN" | "PHOTO"; createdAt: Date } | null;
}

/** La dernière confirmation fait foi (tri sur `confirmed_at`) : une nouvelle ligne passe toujours après la précédente. */
const after = (prev: Date | undefined, now: Date): Date => (prev && prev.getTime() >= now.getTime() ? new Date(prev.getTime() + 1) : now);

async function snapshot(tx: Tx, orgId: string): Promise<Snapshot> {
  const [org] = await tx.select().from(organizations).where(eq(organizations.id, orgId));
  if (!org) throw new Error("entreprise introuvable dans son propre contexte");
  const [taxes] = await tx.select().from(organizationTaxSettings).orderBy(desc(organizationTaxSettings.confirmedAt)).limit(1);
  const [memory] = await tx.select().from(companyMemory);
  // Lisible seulement en contexte dirigeant (RLS) ; l'image n'est jamais lue ici.
  const [signature] = await tx
    .select({ source: leaderSignatures.source, createdAt: leaderSignatures.createdAt })
    .from(leaderSignatures)
    .where(isNull(leaderSignatures.replacedAt));
  return { org, taxes: taxes ?? null, memory: memory ?? null, signature: signature ?? null };
}

function stepsDone(s: Snapshot): Record<OnboardingStep, boolean> {
  return {
    IDENTITY: s.org.identityConfirmedAt !== null,
    TRADE_PACK: s.org.tradePack !== null,
    TAXES: s.taxes !== null || s.org.taxesDeferredAt !== null,
    ACCOUNTANT: s.org.hasAccountant !== null,
    MEMORY: s.memory !== null || s.org.memoryDeferredAt !== null,
    SIGNATURE: s.signature !== null || s.org.signatureDeferredAt !== null,
  };
}

/** Pose la date de fin du parcours la première fois que toutes les étapes sont faites. */
export async function markCompletedIfDone(tx: Tx, orgId: string, now: Date): Promise<void> {
  const s = await snapshot(tx, orgId);
  const done = stepsDone(s);
  if (s.org.onboardingCompletedAt === null && ONBOARDING_STEPS.every((step) => done[step])) {
    await tx.update(organizations).set({ onboardingCompletedAt: now }).where(eq(organizations.id, orgId));
  }
}

export function onboardingRoutes(app: FastifyInstance, deps: OnboardingDeps): void {
  // En plus de la limite de l'INSEE (30 par minute, tous clients confondus).
  const lookupLimiter = createRateLimiter({ max: 10, windowMs: 15 * 60_000, now: () => deps.now().getTime() });

  /** Exécute une écriture du parcours dans le contexte de l'entreprise, puis met à jour la fin du parcours. */
  async function write(auth: AuthContext, fn: (tx: Tx, now: Date) => Promise<void>): Promise<void> {
    const now = deps.now();
    await withOrgContext(deps.db, ctxOf(auth), async (tx) => {
      await fn(tx, now);
      await markCompletedIfDone(tx, auth.orgId, now);
    });
  }

  function parse<T>(schema: z.ZodType<T>, value: unknown, reply: FastifyReply): T | null {
    const r = schema.safeParse(value);
    if (!r.success) {
      void reply.code(400).send(BAD_INPUT);
      return null;
    }
    return r.data;
  }

  app.get("/onboarding", { config: ADMIN_ONLY }, async (request) => {
    const auth = authOf(request);
    const today = todayInParis(deps.now());
    const state = await withOrgContext(deps.db, ctxOf(auth), async (tx): Promise<OnboardingState> => {
      const s = await snapshot(tx, auth.orgId);
      const done = stepsDone(s);
      const nextStep = ONBOARDING_STEPS.find((step) => !done[step]) ?? null;
      let taxes: OnboardingState["taxes"] = null;
      let taxesStale = false;
      if (s.taxes) {
        const answers = answersOf(s.taxes);
        const rates = z.array(confirmedRateSchema).parse(s.taxes.confirmedRates);
        taxes = { answers, rates, confirmedAt: s.taxes.confirmedAt.toISOString() };
        const current = selectRates(await loadRates(tx, answers.territory, today), answers, today);
        taxesStale = current.status !== "OK" || !sameRates(rates, current.rates);
      }
      return {
        completed: nextStep === null,
        nextStep,
        identity: identityOf(s.org),
        tradePack: s.org.tradePack,
        taxes,
        taxesStale,
        taxesIncomplete: s.taxes !== null && s.taxes.isMicro && s.taxes.declarationPeriod === null,
        vatPeriod: s.taxes?.vatPeriod ?? null,
        vatPeriodMissing: s.taxes !== null && s.taxes.chargesVat === "YES" && s.taxes.vatPeriod === null,
        hasAccountant: s.org.hasAccountant,
        memory: s.memory ? companyMemorySchema.parse(s.memory.data) : null,
        memoryImport: deps.memoryImport,
        signature: s.signature ? { source: s.signature.source, createdAt: s.signature.createdAt.toISOString() } : null,
      };
    });
    return onboardingStateSchema.parse(state);
  });

  app.get("/company/lookup", { config: ADMIN_ONLY }, async (request, reply) => {
    const query = parse(siretQuerySchema, request.query, reply);
    if (!query) return reply;
    const auth = authOf(request);
    if (!lookupLimiter.hit(auth.orgId)) return reply.code(429).send({ error: "TROP_D_ESSAIS" });
    const r = await deps.directory.lookup(query.siret);
    const body: LookupResponse =
      !("identity" in r)
        ? { status: r.status, identity: null, suggestedTerritory: null, suggestedActivityStart: null, suggestedTradePack: null }
        : {
            status: r.status,
            identity: r.identity,
            suggestedTerritory: r.identity.postalCode ? suggestTerritory(r.identity.postalCode) : null,
            suggestedActivityStart: r.activityStart,
            suggestedTradePack: r.identity.nafCode && r.identity.nafNomenclature ? suggestTradePack(r.identity.nafNomenclature, r.identity.nafCode) : null,
          };
    // Une réponse inattendue de l'annuaire ne bloque jamais : le dirigeant passe à la saisie manuelle.
    const checked = lookupResponseSchema.safeParse(body);
    if (checked.success) return checked.data;
    request.log.warn("annuaire : réponse hors format, saisie manuelle proposée");
    return { status: "UNAVAILABLE", identity: null, suggestedTerritory: null, suggestedActivityStart: null, suggestedTradePack: null } satisfies LookupResponse;
  });

  app.put("/company/identity", { config: ADMIN_ONLY }, async (request, reply) => {
    const i = parse(companyIdentitySchema, request.body, reply);
    if (!i) return reply;
    const auth = authOf(request);
    await write(auth, (tx, now) =>
      tx
        .update(organizations)
        .set({
          name: i.legalName,
          siret: i.siret,
          legalName: i.legalName,
          addressLine1: i.addressLine1,
          addressLine2: i.addressLine2,
          postalCode: i.postalCode,
          city: i.city,
          legalFormCode: i.legalFormCode,
          nafCode: i.nafCode,
          nafNomenclature: i.nafNomenclature,
          identitySource: i.source,
          identityConfirmedAt: now,
        })
        .where(eq(organizations.id, auth.orgId))
        .then(() => undefined),
    );
    return reply.code(204).send();
  });

  app.put("/company/trade-pack", { config: ADMIN_ONLY }, async (request, reply) => {
    const body = parse(tradePackRequestSchema, request.body, reply);
    if (!body) return reply;
    const auth = authOf(request);
    await write(auth, (tx) => tx.update(organizations).set({ tradePack: body.tradePack }).where(eq(organizations.id, auth.orgId)).then(() => undefined));
    return reply.code(204).send();
  });

  /** Taux qui s'appliquent aux réponses, à la date du jour, avec l'indication Corse d'après l'adresse enregistrée. */
  async function computePreview(tx: Tx, orgId: string, answers: TaxAnswers) {
    const today = todayInParis(deps.now());
    const [org] = await tx.select({ postalCode: organizations.postalCode }).from(organizations).where(eq(organizations.id, orgId));
    const selection = selectRates(await loadRates(tx, answers.territory, today), answers, today);
    return { selection, isCorsica: org?.postalCode ? isCorsica(org.postalCode) : false };
  }

  app.post("/company/tax-settings/preview", { config: ADMIN_ONLY }, async (request, reply) => {
    const answers = parse(taxAnswersSchema, request.body, reply);
    if (!answers) return reply;
    const auth = authOf(request);
    const { selection, isCorsica: corsica } = await withOrgContext(deps.db, ctxOf(auth), (tx) => computePreview(tx, auth.orgId, answers));
    return taxPreviewResponseSchema.parse({ ...selection, isCorsica: corsica });
  });

  app.post("/company/tax-settings", { config: ADMIN_ONLY }, async (request, reply) => {
    const body = parse(taxConfirmRequestSchema, request.body, reply);
    if (!body) return reply;
    const auth = authOf(request);
    const now = deps.now();
    const outcome = await withOrgContext(deps.db, ctxOf(auth), async (tx) => {
      const { selection } = await computePreview(tx, auth.orgId, body.answers);
      if (selection.status !== "OK") return "IMPOSSIBLE" as const;
      // Le dirigeant confirme exactement ce qu'il a vu : si la liste a changé depuis l'aperçu, on refuse.
      if (!sameRates(selection.rates, body.rates)) return "CHANGED" as const;
      const a = body.answers;
      // 3c : le rythme de TVA déjà donné est gardé tant que l'entreprise facture la TVA (rien à redemander).
      const [prev] = await tx.select({ vatPeriod: organizationTaxSettings.vatPeriod, confirmedAt: organizationTaxSettings.confirmedAt }).from(organizationTaxSettings).orderBy(desc(organizationTaxSettings.confirmedAt)).limit(1);
      await tx.insert(organizationTaxSettings).values({
        organizationId: auth.orgId,
        territory: a.territory,
        isMicro: a.isMicro,
        microActivity: a.microActivity,
        cfpCategory: a.cfpCategory,
        vlOption: a.vlOption,
        activityStart: a.activityStart,
        declarationPeriod: a.declarationPeriod,
        secondMicroActivity: a.secondMicroActivity,
        chargesVat: a.chargesVat === "YES" ? "YES" : "NO",
        vatPeriod: a.chargesVat === "YES" ? (prev?.vatPeriod ?? null) : null,
        // Taux recalculés par le serveur, jamais ceux envoyés par l'écran.
        confirmedRates: selection.rates,
        confirmedBy: auth.userId,
        confirmedAt: after(prev?.confirmedAt, now),
      });
      await markCompletedIfDone(tx, auth.orgId, now);
      return "OK" as const;
    });
    if (outcome === "IMPOSSIBLE") return reply.code(422).send({ error: "CONFIRMATION_IMPOSSIBLE" });
    if (outcome === "CHANGED") return reply.code(409).send({ error: "TAUX_CHANGES" });
    return reply.code(201).send({ ok: true });
  });

  /**
   * T2.4 3c : rythme de la TVA. Les confirmations sont en ajout seulement : une nouvelle ligne recopie la dernière
   * confirmation avec le rythme donné (même taux, même réponses), qui devient le réglage en vigueur.
   */
  app.put("/settings/vat-period", { config: ADMIN_ONLY }, async (request, reply) => {
    const body = parse(vatPeriodRequestSchema, request.body, reply);
    if (!body) return reply;
    const auth = authOf(request);
    const now = deps.now();
    const outcome = await withOrgContext(deps.db, ctxOf(auth), async (tx) => {
      const [last] = await tx.select().from(organizationTaxSettings).orderBy(desc(organizationTaxSettings.confirmedAt)).limit(1);
      if (!last) return "TAUX_A_CONFIRMER" as const;
      if (last.chargesVat !== "YES") return "FRANCHISE_TVA" as const;
      if (last.vatPeriod === body.vatPeriod) return "OK" as const;
      const { id: _id, confirmedAt: _at, confirmedBy: _by, ...rest } = last;
      await tx.insert(organizationTaxSettings).values({ ...rest, vatPeriod: body.vatPeriod, confirmedBy: auth.userId, confirmedAt: after(last.confirmedAt, now) });
      return "OK" as const;
    });
    if (outcome !== "OK") return reply.code(409).send({ error: outcome });
    return reply.code(204).send();
  });

  app.post("/onboarding/taxes/later", { config: ADMIN_ONLY }, async (request, reply) => {
    const auth = authOf(request);
    await write(auth, (tx, now) =>
      tx.update(organizations).set({ taxesDeferredAt: sql`coalesce(${organizations.taxesDeferredAt}, ${now.toISOString()}::timestamptz)` }).where(eq(organizations.id, auth.orgId)).then(() => undefined),
    );
    return reply.code(204).send();
  });

  app.put("/company/accountant", { config: ADMIN_ONLY }, async (request, reply) => {
    const body = parse(accountantRequestSchema, request.body, reply);
    if (!body) return reply;
    const auth = authOf(request);
    await write(auth, (tx) => tx.update(organizations).set({ hasAccountant: body.hasAccountant }).where(eq(organizations.id, auth.orgId)).then(() => undefined));
    return reply.code(204).send();
  });

  app.put("/company/memory", { config: ADMIN_ONLY }, async (request, reply) => {
    const data = parse(companyMemorySchema, request.body, reply);
    if (!data) return reply;
    const auth = authOf(request);
    await write(auth, (tx, now) =>
      tx
        .insert(companyMemory)
        .values({ organizationId: auth.orgId, data, updatedBy: auth.userId, updatedAt: now })
        .onConflictDoUpdate({ target: companyMemory.organizationId, set: { data, updatedBy: auth.userId, updatedAt: now } })
        .then(() => undefined),
    );
    return reply.code(204).send();
  });

  app.post("/onboarding/memory/later", { config: ADMIN_ONLY }, async (request, reply) => {
    const auth = authOf(request);
    await write(auth, (tx, now) =>
      tx.update(organizations).set({ memoryDeferredAt: sql`coalesce(${organizations.memoryDeferredAt}, ${now.toISOString()}::timestamptz)` }).where(eq(organizations.id, auth.orgId)).then(() => undefined),
    );
    return reply.code(204).send();
  });

  app.post("/onboarding/signature/later", { config: ADMIN_ONLY }, async (request, reply) => {
    const auth = authOf(request);
    await write(auth, (tx, now) =>
      tx.update(organizations).set({ signatureDeferredAt: sql`coalesce(${organizations.signatureDeferredAt}, ${now.toISOString()}::timestamptz)` }).where(eq(organizations.id, auth.orgId)).then(() => undefined),
    );
    return reply.code(204).send();
  });
}
