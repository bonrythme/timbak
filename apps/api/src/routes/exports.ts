import { createHash } from "node:crypto";
import { PassThrough } from "node:stream";
import {
  exportFolderIds,
  exportPurchases,
  exportSales,
  getAnalytics,
  getFolder,
  listLedger,
  organizations,
  orgTerritory,
  PostgresFolderStore,
  readExportFile,
  withOrgContext,
  type Db,
  type ExportFileKind,
  type FolderStore,
  type OrgContext,
  type Tx,
} from "@timbak/db";
import {
  accountantZipPlan,
  exportPeriodRange,
  formatIsoDate,
  ledgerDtoSchema,
  parseExportPeriod,
  parsePeriod,
  reportKeys,
  TERRITORY_TIMEZONE,
  within,
  zipSize,
  type AccountantFacts,
  type ExportPeriod,
  type FileExt,
  type ReportKind,
  type Role,
} from "@timbak/shared";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authOf, type AuthContext } from "../auth/plugin.js";
import { folderZipPlan } from "../folders/zip-plan.js";
import { accountantReadmePdf, purchasesCsv, salesCsv } from "../pdf/accountant-export.js";
import { analyticsCsv, analyticsPdf, expensesCsv } from "../pdf/analytics-export.js";
import { ledgerCsv, ledgerPdf } from "../pdf/micro-export.js";
import { streamZip, type StreamEntry } from "../zip/store-zip.js";
import { zipDisposition } from "./folders.js";
import { todayFor } from "./tax-data.js";

/*
 * « Pour mon comptable » (Classeur, ADR-043) : ZIP du mois ou de l'année, dirigeant seul, en lecture seule (instantané :
 * une facture émise pendant l'export n'y entre pas à moitié). Taille vérifiée avant le premier octet (300 Mo), un export
 * à la fois par entreprise, verrou TOUJOURS libéré (`finally`), lecture arrêtée dès que le client ferme la connexion.
 * Pas de journal d'audit : export en lecture seule (accord de Nicolas, 15/12).
 */
const ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });
export const EXPORT_MAX_BYTES = 300 * 1024 * 1024;
export const EXPORT_MAX_MS = 300_000;
const query = z
  .object({ month: z.string().optional(), year: z.string().optional(), folders: z.enum(["0", "1"]).optional() })
  .strict();

/** Un export à la fois par entreprise (mémoire du processus ; l'API tourne en un seul processus en V1). */
export const exportLock = (() => {
  const held = new Set<string>();
  return {
    acquire: (orgId: string) => (held.has(orgId) ? false : (held.add(orgId), true)),
    release: (orgId: string) => void held.delete(orgId),
  };
})();

export interface ExportDeps {
  db: Db;
  now: () => Date;
  maxBytes?: number;
  store?: FolderStore;
}

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const extOf = (mediaType: string): FileExt =>
  mediaType === "application/pdf" ? "pdf" : mediaType.includes("xml") ? "xml" : mediaType === "image/jpeg" ? "jpg" : mediaType === "image/png" ? "png" : "bin";

type Source = { kind: ExportFileKind; id: string } | { kind: "FOLDER_FILE"; id: string } | { kind: "MEMORY"; data: Uint8Array };

export function exportRoutes(app: FastifyInstance, deps: ExportDeps): void {
  const store = deps.store ?? new PostgresFolderStore();
  const maxBytes = deps.maxBytes ?? EXPORT_MAX_BYTES;

  app.get("/exports/accountant.zip", { config: ADMIN_ONLY }, async (request, reply) => {
    const q = query.safeParse(request.query);
    const period = q.success ? parseExportPeriod({ month: q.data.month, year: q.data.year }) : null;
    if (!q.success || !period) return reply.code(400).send({ error: "PERIODE_INVALIDE" });
    const withFolders = q.data.folders === "1";
    const auth = authOf(request);
    if (!exportLock.acquire(auth.orgId)) return reply.code(429).send({ error: "EXPORT_EN_COURS" });

    const ctrl = new AbortController();
    const onClose = () => {
      if (!reply.raw.writableFinished) ctrl.abort();
    };
    reply.raw.on("close", onClose);
    // Un client qui ne lit plus ne garde pas le verrou ni la base indéfiniment : même délai que l'écran (5 minutes).
    const timer = setTimeout(() => ctrl.abort(), EXPORT_MAX_MS);
    let tooBig = false;
    try {
      await withOrgContext(
        deps.db,
        ctxOf(auth),
        async (tx) => {
          const at = deps.now();
          const prepared = await prepare(tx, auth.orgId, period, withFolders, at, ctrl.signal);
          if (zipSize(prepared.entries.map((e) => ({ path: e.name, size: e.size }))) > maxBytes) {
            tooBig = true; // réponse envoyée après la libération du verrou : un nouvel essai immédiat n'a pas de 429
            return;
          }
          const out = new PassThrough();
          out.on("error", () => {});
          void reply
            .header("x-content-type-options", "nosniff")
            .header("cache-control", "private, no-store")
            .header("content-disposition", zipDisposition(prepared.zipName))
            .type("application/zip")
            .send(out);
          const entries: StreamEntry[] = prepared.entries.map((e) => ({ name: e.name, date: at, read: () => readSource(tx, e.source) }));
          await streamZip(entries, out, prepared.timeZone, ctrl.signal);
        },
        { readOnly: true },
      );
    } catch (err) {
      if (ctrl.signal.aborted) request.log.info("export comptable interrompu par le client");
      else request.log.error({ err: err instanceof Error ? err.message : "inconnue" }, "export comptable impossible");
      if (!reply.sent) return reply.code(500).send({ error: "ERREUR" });
    } finally {
      clearTimeout(timer);
      reply.raw.off("close", onClose);
      exportLock.release(auth.orgId);
    }
    if (tooBig) return reply.code(413).send({ error: "TROP_GROS" });
    return reply;
  });

  async function readSource(tx: Tx, s: Source): Promise<Uint8Array> {
    if (s.kind === "MEMORY") return s.data;
    const b = s.kind === "FOLDER_FILE" ? await store.get(tx, s.id) : await readExportFile(tx, s.kind, s.id);
    if (!b) throw new Error("fichier disparu pendant l'export");
    return b;
  }

  /**
   * Tout ce qui part dans le ZIP, octets des pièces exclus (lus un par un à l'écriture). Première passe : chaque fichier
   * gardé est relu UN PAR UN et son empreinte comparée (rien n'est accumulé) ; écart = pièce absente, signalée.
   */
  async function prepare(tx: Tx, orgId: string, period: ExportPeriod, withFolders: boolean, at: Date, signal: AbortSignal) {
    const range = exportPeriodRange(period);
    const territory = await orgTerritory(tx);
    const timeZone = TERRITORY_TIMEZONE[territory];
    const today = await todayFor(tx, at);
    const [org] = await tx.select({ name: organizations.name, legalName: organizations.legalName, siret: organizations.siret }).from(organizations).where(eq(organizations.id, orgId));
    const company = { legalName: org?.legalName || org?.name || "", siret: org?.siret ?? null };
    const head = { company, period };
    const issues: string[] = [];
    const sameHash = async (kind: ExportFileKind, id: string, expected: string) => {
      if (signal.aborted) throw new Error("export interrompu");
      const b = await readExportFile(tx, kind, id);
      return b !== null && sha(b) === expected;
    };

    const sales = await exportSales(tx, range);
    const facts: AccountantFacts = { sales: [], purchases: [], reports: [], folders: [] };
    for (const s of sales) {
      if (!s.pdf) {
        issues.push(`Facture ${s.number} : pas de fichier gardé, elle n'est pas jointe (elle figure dans Ventes.csv). Contactez-nous.`);
        continue;
      }
      if (!(await sameHash("INVOICE_PDF", s.id, s.pdf.sha256))) {
        issues.push(`Facture ${s.number} : le fichier gardé a été modifié depuis son émission, il n'est pas joint (elle figure dans Ventes.csv). Contactez-nous.`);
        continue;
      }
      const e = s.einvoice && (await sameHash("EINVOICE_FILE", s.einvoice.id, s.einvoice.sha256)) ? s.einvoice : null;
      if (s.einvoice && !e) issues.push(`Facture ${s.number} : le fichier de la plateforme a été modifié depuis son dépôt, il n'est pas joint.`);
      facts.sales.push({ id: s.id, number: s.number, size: s.pdf.size, einvoice: e ? { id: e.id, size: e.size, ext: e.ext } : null });
    }

    const purchases = await exportPurchases(tx, range, timeZone);
    for (const p of purchases) {
      const label = `Facture reçue de ${p.supplier || "fournisseur inconnu"} du ${formatIsoDate(p.date)}`;
      let original = p.original;
      if (original && !(await sameHash("RECEIVED_FILE", original.id, original.sha256))) {
        issues.push(`${label} : le fichier a été modifié depuis sa réception, il n'est pas joint.`);
        original = null;
      } else if (!original) issues.push(`${label} : pas encore de fichier.`);
      const readable = original && extOf(original.mediaType) !== "pdf" && p.readable && (await sameHash("RECEIVED_READABLE", p.readable.id, p.readable.sha256)) ? p.readable : null;
      if ((p.currency ?? "EUR") !== "EUR") issues.push(`${label} : montant en ${p.currency}, laissé tel quel (pas converti en euros).`);
      facts.purchases.push({
        id: p.id,
        date: p.date,
        supplier: p.supplier,
        supplierNumber: p.number,
        file: original ? { id: original.id, size: original.size, ext: extOf(original.mediaType) } : null,
        readable: readable ? { id: readable.id, size: readable.size } : null,
      });
    }

    // Documents produits : tableurs, livre des recettes (micro) ou analyses, frais.
    const memory = new Map<string, Uint8Array>();
    const report = (kind: ReportKind, key: string, data: Uint8Array | string) => {
      const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
      memory.set(`${kind}:${key}`, bytes);
      facts.reports.push({ kind, key, size: bytes.length });
    };
    if (sales.length > 0) report("VENTES_CSV", "", salesCsv(head, sales.map((s) => ({ ...s, hasFile: facts.sales.some((f) => f.id === s.id) }))));
    if (purchases.length > 0) report("ACHATS_CSV", "", purchasesCsv(head, purchases.map((p) => ({ ...p, hasFile: facts.purchases.find((f) => f.id === p.id)?.file != null }))));
    const reportNames: string[] = [];
    const year = period.kind === "ANNEE" ? period.year : Number(period.month.slice(0, 4));
    const ledger = await listLedger(tx, year);
    // Période sans rien (ni vente, ni achat, ni recette au livre, ni frais) : le ZIP ne contient que le lisez-moi (§ 4.5).
    let active = sales.length > 0 || purchases.length > 0 || (!("error" in ledger) && ledger.rows.some((r) => r.date >= range.start && r.date <= range.end));
    const analyses: { key: string; e: Parameters<typeof analyticsCsv>[0] }[] = [];
    for (const k of reportKeys(period)) {
      const p = parsePeriod(k.from, k.to)!;
      const a = await getAnalytics(tx, p, today);
      if ("error" in ledger) {
        const e = { company, figures: a.figures, docs: a.facts.docs.filter((d) => within(d.issuedOn, p)), chargesVat: a.profile.chargesVat };
        if (e.docs.length > 0) active = true;
        analyses.push({ key: k.key, e });
      }
      const rows = (a.facts.expenses ?? []).filter((x) => within(x.on, p) && x.countedCents !== null && x.category !== "PAS_UN_FRAIS");
      if (rows.length > 0) {
        active = true;
        report("FRAIS_CSV", k.key, expensesCsv({ company, period: p, rows, chargesVat: a.profile.chargesVat }));
        reportNames.push(`Mes frais ${k.key}`);
      }
    }
    for (const { key: k, e } of active ? analyses : []) {
      report("ANALYSE_PDF", k, await analyticsPdf(e, at));
      report("ANALYSE_CSV", k, analyticsCsv(e));
      reportNames.push(`Analyse d'activité ${k}`);
    }
    if (active && !("error" in ledger)) {
      const dto = ledgerDtoSchema.parse(ledger);
      report("LIVRE_PDF", String(year), await ledgerPdf(dto, company, at));
      report("LIVRE_CSV", String(year), ledgerCsv(dto, company));
      reportNames.unshift(`Livre des recettes ${year} (année entière)`);
    }

    // Dossiers administratifs : seulement si demandés (case décochée par défaut), même contenu que « Télécharger le dossier ».
    let folderCount: number | null = null;
    if (withFolders) {
      const ids = await exportFolderIds(tx, range, timeZone);
      for (const id of ids) {
        const f = await getFolder(tx, id);
        if (!f) continue;
        const plan = folderZipPlan(f.pieces, f.title);
        const sizes = new Map(f.pieces.flatMap((p) => p.files.map((x) => [x.id, x.byteSize] as const)));
        facts.folders.push({ id, title: f.title, clientName: f.clientName, files: plan.files.map((x) => ({ id: x.fileId, name: x.name, size: sizes.get(x.fileId) ?? 0 })) });
      }
      folderCount = facts.folders.length;
    }

    const readme = await accountantReadmePdf({
      company,
      period,
      at,
      territory,
      counts: { sales: sales.length, salesWithFile: facts.sales.length, purchases: facts.purchases.length, purchasesWithFile: facts.purchases.filter((p) => p.file).length, folders: folderCount },
      reports: reportNames,
      issues,
    });
    const plan = accountantZipPlan(facts, { withFolders });
    const entries = plan.map((e): { name: string; size: number; source: Source } => {
      const s = e.source;
      if (s.kind === "README") return { name: e.path, size: readme.length, source: { kind: "MEMORY", data: readme } };
      if (s.kind === "REPORT") {
        const data = memory.get(`${s.report}:${s.key}`)!;
        return { name: e.path, size: data.length, source: { kind: "MEMORY", data } };
      }
      return { name: e.path, size: e.size, source: s };
    });
    const key = period.kind === "MOIS" ? period.month : String(period.year);
    return { entries, timeZone, zipName: `Timbak - ${company.legalName || "Mon entreprise"} - ${key}.zip` };
  }
}
