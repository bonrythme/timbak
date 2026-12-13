import {
  createCatalogItem,
  getCatalogItem,
  listCatalog,
  listStockMovements,
  organizationTaxSettings,
  recordStockMovement,
  setCatalogItemArchived,
  updateCatalogItem,
  withOrgContext,
  type CatalogRow,
  type Db,
  type OrgContext,
  type Role,
  type Tx,
} from "@timbak/db";
import {
  catalogItemAdminDtoSchema,
  catalogItemInputSchema,
  catalogItemUpdateSchema,
  findRate,
  parseQuantity,
  receptionInputSchema,
  recountInputSchema,
  sellable,
  stockMovementDtoSchema,
  stockStatus,
  VAT_CATEGORIES,
  vatCategoriesDtoSchema,
  type CatalogItemAdminDto,
  type StockMovementKind,
  type Territory,
} from "@timbak/shared";
import { desc } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { authOf, type AuthContext } from "../auth/plugin.js";
import { loadRates, todayInParis } from "./tax-data.js";

/**
 * Catalogue et stock (T2.1, ADR-025). Dirigeant uniquement ; la base le garantit aussi (RLS entreprise + rôle).
 * Toute quantité est convertie et tout écart calculé par `@timbak/shared` (règle 4) ; jamais par l'écran.
 */
const ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });
const idParams = z.object({ id: z.uuid() });
const listQuery = z.object({ archived: z.enum(["0", "1"]).optional() });

export interface CatalogDeps {
  db: Db;
  now: () => Date;
}

export function toAdminDto(r: CatalogRow): CatalogItemAdminDto {
  const { level, ...rest } = r;
  return catalogItemAdminDtoSchema.parse({
    ...rest,
    stock: level ? { ...level, sellableMilli: sellable(level), ...stockStatus(level) } : null,
  });
}

const STATUS_OF = { INTROUVABLE: 404, NOM_EN_DOUBLE: 409, TYPE_FIGE: 409, CATALOGUE_PLEIN: 409 } as const;

/** Territoire confirmé (métropole tant que rien n'est confirmé) et catégories de TVA qui y ont un taux aujourd'hui. */
async function vatContext(tx: Tx, today: string) {
  const [settings] = await tx
    .select({ territory: organizationTaxSettings.territory, chargesVat: organizationTaxSettings.chargesVat })
    .from(organizationTaxSettings)
    .orderBy(desc(organizationTaxSettings.confirmedAt))
    .limit(1);
  const territory: Territory = settings?.territory ?? "FR_METRO";
  const rates = await loadRates(tx, territory, today);
  const options = VAT_CATEGORIES.flatMap((category) => {
    const r = findRate(rates, { tax: "TVA", territory, activityType: category, period: "ALL", date: today });
    return r && r.rateBp !== null ? [{ category, rateBp: r.rateBp, label: r.label }] : [];
  });
  return { settings, options };
}

export function catalogRoutes(app: FastifyInstance, deps: CatalogDeps): void {
  const run = <T>(auth: AuthContext, fn: Parameters<typeof withOrgContext<T>>[2]) => withOrgContext<T>(deps.db, ctxOf(auth), fn);
  const itemId = (params: unknown, reply: FastifyReply): string | null => {
    const p = idParams.safeParse(params);
    if (!p.success) {
      void reply.code(404).send({ error: "INTROUVABLE" });
      return null;
    }
    return p.data.id;
  };

  app.get("/catalog", { config: ADMIN_ONLY }, async (request, reply) => {
    const q = listQuery.safeParse(request.query);
    if (!q.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const rows = await run(authOf(request), (tx) => listCatalog(tx, { archived: q.data.archived === "1" }));
    return { items: rows.map(toAdminDto) };
  });

  app.get("/catalog/vat-categories", { config: ADMIN_ONLY }, async (request) => {
    const today = todayInParis(deps.now());
    return run(authOf(request), async (tx) => {
      const { settings, options } = await vatContext(tx, today);
      return vatCategoriesDtoSchema.parse({ confirmed: Boolean(settings), chargesVat: settings ? settings.chargesVat === "YES" : true, options });
    });
  });

  app.post("/catalog", { config: ADMIN_ONLY }, async (request, reply) => {
    const parsed = catalogItemInputSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const auth = authOf(request);
    const out = await run(auth, async (tx) => {
      if (!(await vatContext(tx, todayInParis(deps.now()))).options.some((o) => o.category === parsed.data.vatCategory)) return { error: "TVA_INDISPONIBLE" } as const;
      const r = await createCatalogItem(tx, parsed.data, auth.userId);
      return "error" in r ? r : await getCatalogItem(tx, r.id);
    });
    if (!out) throw new Error("fiche créée introuvable");
    if ("error" in out) return reply.code(out.error === "TVA_INDISPONIBLE" ? 400 : 409).send(out);
    return reply.code(201).send(toAdminDto(out));
  });

  app.put("/catalog/:id", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = itemId(request.params, reply);
    if (!id) return reply;
    const parsed = catalogItemUpdateSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
    const out = await run(authOf(request), async (tx) => {
      // Une fiche ancienne garde sa catégorie même si elle a disparu ; une nouvelle catégorie doit exister aujourd'hui.
      const before = await getCatalogItem(tx, id);
      if (before && before.vatCategory !== parsed.data.vatCategory && !(await vatContext(tx, todayInParis(deps.now()))).options.some((o) => o.category === parsed.data.vatCategory)) return "TVA_INDISPONIBLE" as const;
      const r = await updateCatalogItem(tx, id, parsed.data);
      return r === "OK" ? await getCatalogItem(tx, id) : r;
    });
    if (out === "TVA_INDISPONIBLE") return reply.code(400).send({ error: out });
    if (typeof out === "string") return reply.code(STATUS_OF[out]).send({ error: out });
    return toAdminDto(out!);
  });

  for (const [path, archived] of [["archive", true], ["restore", false]] as const) {
    app.post(`/catalog/:id/${path}`, { config: ADMIN_ONLY }, async (request, reply) => {
      const id = itemId(request.params, reply);
      if (!id) return reply;
      const out = await run(authOf(request), async (tx) => {
        const r = await setCatalogItemArchived(tx, id, archived);
        return r === "OK" ? await getCatalogItem(tx, id) : r;
      });
      if (typeof out === "string") return reply.code(STATUS_OF[out]).send({ error: out });
      return toAdminDto(out!);
    });
  }

  const movementRoute = (path: "reception" | "recount", kind: StockMovementKind) =>
    app.post(`/catalog/:id/${path}`, { config: ADMIN_ONLY }, async (request, reply) => {
      const id = itemId(request.params, reply);
      if (!id) return reply;
      const parsed = (path === "reception" ? receptionInputSchema : recountInputSchema).safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: "DONNEES_INVALIDES" });
      const text = "quantity" in parsed.data ? parsed.data.quantity : parsed.data.counted;
      const out = await run(authOf(request), async (tx) => {
        const item = await getCatalogItem(tx, id);
        if (!item) return { status: 404, error: "INTROUVABLE" } as const;
        if (item.kind !== "ARTICLE") return { status: 400, error: "PAS_UN_ARTICLE" } as const;
        if (item.archived) return { status: 409, error: "ARTICLE_RETIRE" } as const;
        const qty = parseQuantity(text, item.unit);
        if (typeof qty !== "number") return { status: 400, error: qty.error } as const;
        const r = await recordStockMovement(tx, { itemId: id, kind, qtyMilli: qty, note: parsed.data.note ?? null });
        if ("error" in r) return { status: r.error === "INTROUVABLE" ? 404 : 400, error: r.error } as const;
        return { item: await getCatalogItem(tx, id) };
      });
      if ("status" in out) return reply.code(out.status).send({ error: out.error });
      return toAdminDto(out.item!);
    });
  movementRoute("reception", "RECEPTION");
  movementRoute("recount", "RECOMPTE");

  app.get("/catalog/:id/movements", { config: ADMIN_ONLY }, async (request, reply) => {
    const id = itemId(request.params, reply);
    if (!id) return reply;
    const out = await run(authOf(request), async (tx) => ((await getCatalogItem(tx, id)) ? await listStockMovements(tx, id, 20) : null));
    if (!out) return reply.code(404).send({ error: "INTROUVABLE" });
    return { movements: out.map((m) => stockMovementDtoSchema.parse({ ...m, at: m.at.toISOString() })) };
  });
}
