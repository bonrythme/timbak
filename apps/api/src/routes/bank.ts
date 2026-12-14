import {
  commitImport,
  countToMatch,
  createAccount,
  getAvailable,
  getToMatchView,
  listAccounts,
  listImports,
  markUrssafPaid,
  markVatPaidUntil,
  matchLine,
  previewImport,
  renameAccount,
  saveCsvMapping,
  unmatch,
  withdrawImport,
  withOrgContext,
  type Db,
  type OrgContext,
  type ParsedStatement,
  type Role,
  type Tx,
} from "@timbak/db";
import {
  availableSchema,
  balanceGap,
  bankAccountInputSchema,
  bankAccountsSchema,
  bankAccountUpdateSchema,
  bankImportsSchema,
  csvMappingSchema,
  decodeBankFile,
  importCommitRequestSchema,
  importPreviewRequestSchema,
  importPreviewSchema,
  matchChoiceSchema,
  MAX_BANK_FILE_BYTES,
  MAX_BANK_LINES,
  parseCsv,
  parseOfx,
  periodOf,
  toMatchListSchema,
  urssafPaidRequestSchema,
  vatPaidRequestSchema,
  type BankBalance,
  type BankPeriod,
  type CsvMapping,
  type ImportPreviewDto,
  type ParsedLine,
  type ParseError,
} from "@timbak/shared";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { meteredDocumentReader } from "../ai/metered.js";
import { BANK_STATEMENT_IMPORT } from "../ai/tasks.js";
import { authOf, type AuthContext } from "../auth/plugin.js";
import { readPdfStatement } from "../bank-pdf.js";
import type { DocumentReader } from "../providers/document-reader.js";
import { todayFor } from "./tax-data.js";

/**
 * Ma banque (T2.4 étape 2, ADR-031) : relevés importés, pointage en 1 clic, disponible net. Dirigeant seulement : le
 * salarié reçoit 403 et aucune donnée. Le fichier reçu n'est ni conservé ni journalisé ; le PDF passe par le module de
 * lecture de documents (compté au budget, tâche facultative). Rien n'est pointé sans clic du dirigeant.
 */
const ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });
const idParams = z.object({ id: z.uuid() });
/** JSON qui porte un fichier de 5 Mo en base64, plus un peu de place. */
const PREVIEW_BODY_LIMIT = Math.ceil((MAX_BANK_FILE_BYTES * 4) / 3) + 64 * 1024;
/** Import : jusqu'à 5000 opérations de 300 caractères (échappés en JSON), plus un peu de place. */
const COMMIT_BODY_LIMIT = MAX_BANK_LINES * 2_048 + 64 * 1024;

export interface BankDeps {
  db: Db;
  now: () => Date;
  reader: DocumentReader | null;
}

const STATUS: Record<string, number> = {
  INTROUVABLE: 404,
  TROP_LONG: 413,
  TROP_DE_LIGNES: 413,
  PAS_UN_PDF: 415,
  INDISPONIBLE: 503,
  DONNEES_INVALIDES: 400,
  DATE_FUTURE: 400,
  HORS_PERIODE: 400,
  AUCUNE_LIGNE: 400,
};
const fail = (reply: FastifyReply, error: string) => reply.code(STATUS[error] ?? 409).send({ error });
const bad = (reply: FastifyReply) => reply.code(400).send({ error: "DONNEES_INVALIDES" });

const PDF_MAGIC = Buffer.from("%PDF-", "latin1");
type Detected = "PDF" | "OFX" | "CSV";
function detect(bytes: Buffer, text: () => string): Detected {
  if (bytes.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)) return "PDF";
  return /OFXHEADER|<OFX>/i.test(text().slice(0, 4000)) ? "OFX" : "CSV";
}

export function bankRoutes(app: FastifyInstance, deps: BankDeps): void {
  const run = <T>(auth: AuthContext, fn: (tx: Tx) => Promise<T>) => withOrgContext<T>(deps.db, ctxOf(auth), fn);
  const today = (tx: Tx) => todayFor(tx, deps.now());

  // ---------------------------------------------------------------- Comptes

  app.get("/bank/accounts", { config: ADMIN_ONLY }, async (request) => {
    const accounts = await run(authOf(request), (tx) => listAccounts(tx));
    return bankAccountsSchema.parse({ accounts: accounts.map((a) => ({ ...a, csvMapping: csvMappingSchema.nullable().catch(null).parse(a.csvMapping ?? null) })), pdfReading: deps.reader !== null });
  });

  app.post("/bank/accounts", { config: ADMIN_ONLY }, async (request, reply) => {
    const body = bankAccountInputSchema.safeParse(request.body);
    if (!body.success) return bad(reply);
    const auth = authOf(request);
    const r = await run(auth, (tx) => createAccount(tx, body.data, auth.userId));
    return reply.code(201).send({ id: r.id });
  });

  app.put("/bank/accounts/:id", { config: ADMIN_ONLY }, async (request, reply) => {
    const p = idParams.safeParse(request.params);
    if (!p.success) return fail(reply, "INTROUVABLE");
    const body = bankAccountUpdateSchema.safeParse(request.body);
    if (!body.success) return bad(reply);
    const r = await run(authOf(request), async (tx) => {
      if (body.data.name !== undefined && (await renameAccount(tx, p.data.id, body.data.name)) === "INTROUVABLE") return "INTROUVABLE";
      if (body.data.csvMapping !== undefined && (await saveCsvMapping(tx, p.data.id, body.data.csvMapping)) === "INTROUVABLE") return "INTROUVABLE";
      return "OK";
    });
    return r === "OK" ? reply.code(204).send() : fail(reply, r);
  });

  // ---------------------------------------------------------------- Import

  app.post("/bank/imports/preview", { config: ADMIN_ONLY, bodyLimit: PREVIEW_BODY_LIMIT }, async (request, reply) => {
    const body = importPreviewRequestSchema.safeParse(request.body);
    if (!body.success) return bad(reply);
    const bytes = Buffer.from(body.data.fileBase64, "base64");
    if (bytes.length === 0) return bad(reply);
    if (bytes.length > MAX_BANK_FILE_BYTES) return fail(reply, "TROP_LONG");
    const auth = authOf(request);
    let text: string | null = null;
    const textOf = () => (text ??= decodeBankFile(bytes));
    const format = detect(bytes, textOf);

    let lines: ParsedLine[] = [];
    let errors: ParseError[] = [];
    let period: BankPeriod | null = null;
    let balance: BankBalance | null = null;
    let csv: ImportPreviewDto["csv"] = null;
    let pdf: ImportPreviewDto["pdf"] = null;

    if (format === "PDF") {
      const reader = deps.reader ? meteredDocumentReader({ db: deps.db, now: deps.now, reader: deps.reader, log: (event, fields) => request.log.warn(fields, event) }, { orgId: auth.orgId, task: BANK_STATEMENT_IMPORT }) : null;
      const s = await readPdfStatement(reader, bytes);
      request.log.info({ format, raison: "error" in s ? s.error : "OK" }, "relevé lu");
      if ("error" in s) return fail(reply, s.error);
      ({ lines, period } = s);
      errors = s.problems;
      balance = { cents: s.closingCents, on: s.period.end };
      pdf = { openingCents: s.openingCents, closingCents: s.closingCents, gapCents: balanceGap(s) };
    } else if (format === "OFX") {
      const o = parseOfx(textOf());
      if ("error" in o) return fail(reply, o.error);
      ({ lines, errors, balance } = o);
      period = o.period ?? periodOf(lines);
    } else {
      const accounts = await run(auth, (tx) => listAccounts(tx));
      const account = accounts.find((a) => a.id === body.data.accountId);
      if (!account) return fail(reply, "INTROUVABLE");
      const saved = csvMappingSchema.safeParse(account.csvMapping);
      const c = parseCsv(textOf(), body.data.mapping ?? (saved.success ? (saved.data as CsvMapping) : null));
      ({ lines, errors, balance, period } = c);
      csv = { preview: c.preview.map((r) => r.map((x) => x.slice(0, 200))), mapping: c.mapping };
    }

    // Au-delà, l'import serait refusé après le bandeau : on le dit dès l'aperçu.
    if (lines.length > MAX_BANK_LINES) return fail(reply, "TROP_DE_LIGNES");
    const preview = period
      ? await run(auth, (tx) => previewImport(tx, body.data.accountId, { format, lines, period: period!, balance }))
      : await run(auth, async (tx) => ((await listAccounts(tx)).some((a) => a.id === body.data.accountId) ? { add: [], skipped: [] } : { error: "INTROUVABLE" as const }));
    if ("error" in preview) return fail(reply, preview.error);
    return importPreviewSchema.parse({ format, lines, errors, period, balance, csv, pdf, newCount: preview.add.length, skipped: preview.skipped });
  });

  app.post("/bank/imports", { config: ADMIN_ONLY, bodyLimit: COMMIT_BODY_LIMIT }, async (request, reply) => {
    const body = importCommitRequestSchema.safeParse(request.body);
    if (!body.success) return bad(reply);
    const b = body.data;
    const auth = authOf(request);
    const r = await run(auth, async (tx) => {
      const day = await today(tx);
      if (b.balance && b.balance.on > day) return { error: "DATE_FUTURE" };
      let period: BankPeriod | null;
      let balance = b.balance;
      if (b.format === "PDF") {
        // Le serveur refait le contrôle : un relevé PDF qui ne tombe pas juste n'est jamais importé.
        if (!b.pdf || !b.period) return { error: "DONNEES_INVALIDES" };
        if (balanceGap({ openingCents: b.pdf.openingCents, closingCents: b.pdf.closingCents, lines: b.lines }) !== 0) return { error: "RELEVE_PAS_JUSTE" };
        period = b.period;
        balance = { cents: b.pdf.closingCents, on: b.period.end };
      } else if (b.format === "CSV") {
        // Les banques exportent souvent du plus récent au plus ancien : première et dernière date des opérations.
        period = periodOf(b.lines) ?? (b.balance ? { start: b.balance.on, end: b.balance.on } : null);
      } else {
        period = b.period ?? periodOf(b.lines);
      }
      if (!period) return { error: "AUCUNE_LIGNE" };
      if (period.start > period.end || period.end > day || b.lines.some((l) => l.operationOn < period.start || l.operationOn > period.end)) return { error: "HORS_PERIODE" };
      const parsed: ParsedStatement = { format: b.format, lines: b.lines, period, balance };
      const done = await commitImport(tx, b.accountId, parsed, auth.userId);
      if ("error" in done) return done;
      if (b.format === "CSV" && b.mapping) await saveCsvMapping(tx, b.accountId, b.mapping);
      return done;
    });
    return "error" in r ? fail(reply, r.error) : reply.code(201).send(r);
  });

  app.get("/bank/imports", { config: ADMIN_ONLY }, async (request) => bankImportsSchema.parse(await run(authOf(request), (tx) => listImports(tx))));

  app.post("/bank/imports/:id/withdraw", { config: ADMIN_ONLY }, async (request, reply) => {
    const p = idParams.safeParse(request.params);
    if (!p.success) return fail(reply, "INTROUVABLE");
    const auth = authOf(request);
    const r = await run(auth, (tx) => withdrawImport(tx, p.data.id, auth.userId));
    return r === "OK" ? reply.code(204).send() : fail(reply, r);
  });

  // ---------------------------------------------------------------- Pointage

  app.get("/bank/to-match", { config: ADMIN_ONLY }, async (request) => toMatchListSchema.parse(await run(authOf(request), (tx) => getToMatchView(tx))));

  app.post("/bank/lines/:id/match", { config: ADMIN_ONLY }, async (request, reply) => {
    const p = idParams.safeParse(request.params);
    if (!p.success) return fail(reply, "INTROUVABLE");
    const body = matchChoiceSchema.safeParse(request.body);
    if (!body.success) return bad(reply);
    const auth = authOf(request);
    const r = await run(auth, async (tx) => matchLine(tx, p.data.id, body.data, auth.userId, await today(tx)));
    return "error" in r ? fail(reply, r.error) : reply.code(201).send(r);
  });

  app.post("/bank/matches/:id/cancel", { config: ADMIN_ONLY }, async (request, reply) => {
    const p = idParams.safeParse(request.params);
    if (!p.success) return fail(reply, "INTROUVABLE");
    const auth = authOf(request);
    const r = await run(auth, (tx) => unmatch(tx, p.data.id, auth.userId));
    return r === "OK" ? reply.code(204).send() : fail(reply, r);
  });

  app.post("/bank/urssaf-paid", { config: ADMIN_ONLY }, async (request, reply) => {
    const body = urssafPaidRequestSchema.safeParse(request.body);
    if (!body.success) return bad(reply);
    const auth = authOf(request);
    const r = await run(auth, (tx) => markUrssafPaid(tx, body.data.declarationId, auth.userId));
    return "error" in r ? fail(reply, r.error === "DECLARATION_INTROUVABLE" ? "INTROUVABLE" : r.error) : reply.code(201).send(r);
  });

  app.post("/bank/vat-paid", { config: ADMIN_ONLY }, async (request, reply) => {
    const body = vatPaidRequestSchema.safeParse(request.body);
    if (!body.success) return bad(reply);
    const auth = authOf(request);
    const r = await run(auth, async (tx) => markVatPaidUntil(tx, body.data.paidUntil, auth.userId, await today(tx)));
    return "error" in r ? fail(reply, r.error) : reply.code(201).send(r);
  });

  // ---------------------------------------------------------------- Mon disponible

  app.get("/bank/available", { config: ADMIN_ONLY }, async (request) => {
    const r = await run(authOf(request), async (tx) => {
      const a = await getAvailable(tx, await today(tx));
      return { available: a.available, urssaf: a.urssaf, vat: a.vat, marks: a.marks, toMatchCount: await countToMatch(tx) };
    });
    return availableSchema.parse(r);
  });
}
