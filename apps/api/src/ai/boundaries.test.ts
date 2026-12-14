import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** Frontières des fournisseurs (CLAUDE.md §8 « un seul point d'entrée », ADR-015, ADR-023), vérifiées sur les sources. */
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) return [];
    return statSync(p).isDirectory() ? sources(p) : /\.(ts|tsx|mjs)$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name) ? [p] : [];
  });
}
const all = [...sources(join(ROOT, "apps")), ...sources(join(ROOT, "packages"))].map((p) => ({ path: relative(ROOT, p).replaceAll("\\", "/"), text: readFileSync(p, "utf8") }));

describe("frontières des fournisseurs de l'assistant", () => {
  it("seuls providers/mistral.ts et providers/gladia.ts contiennent les adresses d'API de Mistral et de Gladia", () => {
    const hits = all.filter((f) => /api(\.eu)?\.mistral\.ai|api\.gladia\.io/i.test(f.text)).map((f) => f.path);
    expect(hits.sort()).toEqual(["apps/api/src/providers/gladia.ts", "apps/api/src/providers/mistral.ts"]);
  });
  it("seul providers/superpdp.ts contient l'adresse de la plateforme officielle, et seul config.ts l'importe", () => {
    expect(all.filter((f) => /superpdp\.tech/i.test(f.text)).map((f) => f.path)).toEqual(["apps/api/src/providers/superpdp.ts"]);
    expect(all.filter((f) => /from\s+["'][^"']*providers\/superpdp(\.js)?["']/.test(f.text)).map((f) => f.path)).toEqual(["apps/api/src/config.ts"]);
  });
  it("aucun fichier de apps/api/src/ai/ n'importe Brevo, l'email ou un fournisseur concret", () => {
    for (const f of all.filter((x) => x.path.startsWith("apps/api/src/ai/"))) {
      expect({ file: f.path, bad: /from\s+["'][^"']*providers\/(brevo|email|mistral|gladia|sirene|einvoice|superpdp)/.test(f.text) }).toEqual({ file: f.path, bad: false });
    }
  });
  it("tool-handlers.ts n'importe ni @timbak/db ni un fournisseur", () => {
    const f = all.find((x) => x.path === "apps/api/src/ai/tool-handlers.ts")!;
    expect(f.text).not.toMatch(/from\s+["']@timbak\/db/);
    expect(f.text).not.toMatch(/from\s+["'][^"']*providers\//);
  });
  it("aucun écran ne connaît l'assistant côté fournisseur", () => {
    // La configuration Playwright lance l'API de développement avec l'assistant simulé : ce n'est pas un écran.
    const screens = all.filter((x) => (x.path.startsWith("packages/ui/") || x.path.startsWith("apps/desktop/") || x.path.startsWith("apps/mobile/")) && !x.path.endsWith("/playwright.config.ts"));
    expect(screens.length).toBeGreaterThan(10);
    for (const f of screens) {
      expect({ file: f.path, bad: /mistral|gladia/i.test(f.text) }).toEqual({ file: f.path, bad: false });
    }
  });
});

/** Signature et tampon du dirigeant : niveau 3, hors de portée de l'assistant (CLAUDE.md §6, ADR-016, ADR-026). */
describe("signature des devis hors de portée de l'assistant", () => {
  it("aucun fichier de l'assistant ne connaît la signature, le PDF ou les fonctions de devis", () => {
    for (const f of all.filter((x) => x.path.startsWith("apps/api/src/ai/") || x.path.startsWith("packages/shared/src/ai/"))) {
      expect({ file: f.path, bad: /signQuote|leaderSignatures|leader_signatures|buildQuotePdf|acceptQuote|quote-pdf/.test(f.text) }).toEqual({ file: f.path, bad: false });
    }
  });
  it("seul routes/quotes.ts appelle signQuote, et seul le module pdf/ importe la bibliothèque PDF", () => {
    expect(all.filter((f) => /\bsignQuote\(/.test(f.text) && !f.path.startsWith("packages/db/")).map((f) => f.path)).toEqual(["apps/api/src/routes/quotes.ts"]);
    const pdfLib = all.filter((f) => /from\s+["']@cantoo\/pdf-lib["']/.test(f.text)).map((f) => f.path);
    expect(pdfLib.length).toBeGreaterThan(0);
    for (const p of pdfLib) expect(p.startsWith("apps/api/src/pdf/")).toBe(true);
  });
});

/** Émission, avoir, correction et paiement : niveau 3, hors de portée de l'assistant (CLAUDE.md §6, ADR-028). */
describe("factures hors de portée de l'assistant", () => {
  const FORBIDDEN =
    /issueInvoice|issueCreditNote|correctInvoice|recordPayment|cancelPayment|prepareInvoiceEmail|INVOICE_EMAIL|buildInvoicePdf|invoice-pdf|invoice_payments|invoicePayments|draftDepositFromQuote|saveDepositDraft|deposit-invoice|invoice_deposit_deductions|invoiceDepositDeductions/;
  it("aucun fichier de l'assistant ne connaît l'émission, les avoirs ni les paiements", () => {
    const files = all.filter((x) => x.path.startsWith("apps/api/src/ai/") || x.path.startsWith("packages/shared/src/ai/"));
    expect(files.length).toBeGreaterThan(3);
    for (const f of files) expect({ file: f.path, bad: FORBIDDEN.test(f.text) }).toEqual({ file: f.path, bad: false });
  });
  it("seul routes/invoices.ts appelle l'émission, les avoirs, la correction et les paiements", () => {
    for (const fn of ["issueInvoice", "issueCreditNote", "correctInvoice", "recordPayment", "cancelPayment", "prepareInvoiceEmail", "draftDepositFromQuote", "saveDepositDraft"]) {
      const callers = all.filter((f) => f.path.startsWith("apps/api/") && new RegExp(`\\b${fn}\\(`).test(f.text)).map((f) => f.path);
      expect({ fn, callers }).toEqual({ fn, callers: ["apps/api/src/routes/invoices.ts"] });
    }
  });
});

describe("Mes chiffres hors de portée de l'assistant (T2.4, niveau 3)", () => {
  it("aucun fichier de l'assistant ne connaît le livre, les recettes ni « J'ai déclaré »", () => {
    const files = all.filter((x) => x.path.startsWith("apps/api/src/ai/") || x.path.startsWith("packages/shared/src/ai/"));
    for (const f of files) expect({ file: f.path, bad: /\b(addReceipt|cancelReceipt|recordDeclaration|\/micro\/)/.test(f.text) }).toEqual({ file: f.path, bad: false });
  });
  it("seul routes/micro.ts ajoute ou annule une recette et note une déclaration", () => {
    for (const fn of ["addReceipt", "cancelReceipt", "recordDeclaration"]) {
      const callers = all.filter((f) => f.path.startsWith("apps/api/") && new RegExp(`\\b${fn}\\(`).test(f.text)).map((f) => f.path);
      expect({ fn, callers }).toEqual({ fn, callers: ["apps/api/src/routes/micro.ts"] });
    }
  });
});

/** Ma banque (T2.4 étape 2, ADR-031) : aucun outil de l'assistant ne lit ni n'écrit la banque ; pointer reste un clic. */
describe("banque hors de portée de l'assistant", () => {
  const BANK = /matchLine|commitImport|withdrawImport|unmatch\(|markUrssafPaid|markVatPaidUntil|getAvailable|getToMatchView|listToMatch|bankMatches|bank_matches|bankLines|bank_lines|bankImports|bank_imports|\/bank\//;
  it("aucun fichier de l'assistant ne connaît la banque", () => {
    const files = all.filter((x) => x.path.startsWith("apps/api/src/ai/") || x.path.startsWith("packages/shared/src/ai/"));
    expect(files.length).toBeGreaterThan(3);
    for (const f of files) expect({ file: f.path, bad: BANK.test(f.text) }).toEqual({ file: f.path, bad: false });
  });
  it("seul routes/bank.ts appelle l'import, le pointage et le disponible", () => {
    for (const fn of ["commitImport", "withdrawImport", "matchLine", "unmatch", "markUrssafPaid", "markVatPaidUntil", "getAvailable"]) {
      const callers = all.filter((f) => f.path.startsWith("apps/api/") && new RegExp(`\\b${fn}\\(`).test(f.text)).map((f) => f.path);
      expect({ fn, callers }).toEqual({ fn, callers: ["apps/api/src/routes/bank.ts"] });
    }
  });
});

/** Envoi par la plateforme officielle (T2.4 étape 3b, ADR-033) : niveau 3, jamais un outil de l'assistant. */
describe("envoi par la plateforme hors de portée de l'assistant", () => {
  const SEND = /queueOutgoing|einvoice_outgoing|einvoiceOutgoing|reportPayment|einvoice_payment_reports|einvoicePaymentReports|einvoice-check|einvoice\/send|depositLocked|runOutgoing|scheduleDeposit/;
  it("aucun fichier de l'assistant ne connaît l'envoi, les statuts ni le signalement des paiements", () => {
    const files = all.filter((x) => x.path.startsWith("apps/api/src/ai/") || x.path.startsWith("packages/shared/src/ai/"));
    expect(files.length).toBeGreaterThan(3);
    for (const f of files) expect({ file: f.path, bad: SEND.test(f.text) }).toEqual({ file: f.path, bad: false });
  });
  it("seul routes/invoices.ts met un envoi en file, et seule la tâche d'envoi dépose", () => {
    const callers = (fn: string) => all.filter((f) => f.path.startsWith("apps/api/") && new RegExp(`\\b${fn}\\(`).test(f.text)).map((f) => f.path).sort();
    expect(callers("queueOutgoing")).toEqual(["apps/api/src/routes/invoices.ts"]);
    expect(callers("depositLocked")).toEqual(["apps/api/src/einvoice/send-job.ts", "apps/api/src/einvoice/sync.ts"]);
  });
});

/** Déclarations par la plateforme (T2.4 étape 3c, ADR-034) : niveau 3, jamais un outil ni un brouillon de l'assistant. */
describe("déclarations hors de portée de l'assistant", () => {
  const REPORTS = /runReports|retryReport|einvoice\/reports|einvoice_reports|einvoiceReports|einvoice_report_items|einvoiceReportItems|pendingReportItems|enqueueReports|b2c_transactions|b2c_payments|postB2c|setVatRegime|vat-period/;
  it("aucun fichier de l'assistant ne connaît les déclarations ni le rythme de TVA", () => {
    const files = all.filter((x) => x.path.startsWith("apps/api/src/ai/") || x.path.startsWith("packages/shared/src/ai/"));
    expect(files.length).toBeGreaterThan(3);
    for (const f of files) expect({ file: f.path, bad: REPORTS.test(f.text) }).toEqual({ file: f.path, bad: false });
  });
  it("seule la tâche de nuit envoie, seule la route [Réessayer] remet un envoi refusé en attente", () => {
    const callers = (fn: string) => all.filter((f) => f.path.startsWith("apps/api/") && new RegExp(`\\b${fn}\\(`).test(f.text)).map((f) => f.path).sort();
    expect(callers("runReports")).toEqual(["apps/api/src/einvoice/bull-einvoice.ts", "apps/api/src/einvoice/report-job.ts"]);
    expect(callers("retryReport")).toEqual(["apps/api/src/routes/einvoice.ts"]);
  });
});

/** Relances d'impayés (T2.5, ADR-035) : préparées par le passage horaire, jamais par l'assistant (zéro IA). */
describe("relances hors de portée de l'assistant", () => {
  const REMINDERS = /prepareReminders|runReminderPass|setRemindersStopped|withdrawStaleReminders|reminderCandidates|INVOICE_REMINDER|invoice_reminders|invoiceReminders|defaultReminderEmail|\/reminders/;
  it("aucun fichier de l'assistant ne connaît les relances", () => {
    const files = all.filter((x) => x.path.startsWith("apps/api/src/ai/") || x.path.startsWith("packages/shared/src/ai/"));
    expect(files.length).toBeGreaterThan(3);
    for (const f of files) expect({ file: f.path, bad: REMINDERS.test(f.text) }).toEqual({ file: f.path, bad: false });
  });
  it("seul le passage horaire prépare les relances", () => {
    const callers = (fn: string) => all.filter((f) => f.path.startsWith("apps/api/") && !f.path.endsWith(".test.ts") && new RegExp(`\\b${fn}\\(`).test(f.text)).map((f) => f.path).sort();
    expect(callers("prepareReminders")).toEqual(["apps/api/src/actions/reminder-job.ts"]);
    // Le script de développement des e2e (interdit en production) lance le même passage, jamais la préparation seule.
    expect(callers("runReminderPass")).toEqual(["apps/api/scripts/dev-relances.ts", "apps/api/src/actions/reminder-job.ts"]);
    // Arrêt / reprise : la route du dirigeant seulement.
    expect(callers("setRemindersStopped")).toEqual(["apps/api/src/routes/invoices.ts"]);
  });
});

describe("« Analyser mon mois » : lecture seule pour l'assistant (T2.6, ADR-036)", () => {
  it("la tâche n'a aucun outil et n'est pas essentielle", async () => {
    const { ACTIVITY_ANALYSIS } = await import("./tasks.js");
    expect(ACTIVITY_ANALYSIS.allowedTools).toEqual([]);
    expect(ACTIVITY_ANALYSIS.essential).toBe(false);
  });
  it("seul packages/db/src/insights.ts écrit les constats, seule la route de l'analyse l'appelle", () => {
    const writers = all.filter((f) => /insert\(activityInsights\)|insert into activity_insights/i.test(f.text)).map((f) => f.path);
    expect(writers).toEqual(["packages/db/src/insights.ts"]);
    const callers = all.filter((f) => f.path.startsWith("apps/") && /\b(beginInsightsAttempt|finishInsightsAttempt)\(/.test(f.text)).map((f) => f.path);
    expect(callers).toEqual(["apps/api/src/routes/analytics.ts"]);
    for (const f of all.filter((x) => x.path.startsWith("apps/api/src/ai/"))) expect({ file: f.path, bad: /\bactivityInsights\b|activity_insights|InsightsAttempt/.test(f.text) }).toEqual({ file: f.path, bad: false });
  });
});
