import { createHash } from "node:crypto";

/**
 * Plateforme officielle de facture électronique, vue par le reste de Timbak (T2.4 étape 3a, ADR-032).
 * Interface neutre : seul `providers/superpdp.ts` connaît le fournisseur réel (CLAUDE.md §8). Aucune méthode ne
 * lève : chaque échec revient comme `PlatformError`, sans jamais reprendre un corps de réponse ni un jeton.
 */
export interface PlatformTokens {
  accessToken: string;
  /** À usage unique : la plateforme en rend un nouveau à chaque renouvellement (rotation OAuth 2.1). */
  refreshToken: string;
  accessExpiresAt: string;
}

/**
 * `NON_AUTORISE` : jeton ou accès refusé (reconnexion nécessaire). `INDISPONIBLE` : rien n'a été traité, on peut
 * réessayer plus tard. `REFUSE` : demande refusée telle quelle. `INCERTAIN` : un envoi a pu être pris en compte.
 */
export type PlatformError = { error: "NON_AUTORISE" | "INDISPONIBLE" | "REFUSE" | "INCERTAIN" };
export type DirectoryOwner = "AUCUNE" | "NOUS" | "AUTRE";
export type Verification = "VERIFIEE" | "EN_COURS" | "REFUSEE";
export type PlatformFileKind = "ORIGINAL" | "LISIBLE";
export interface IncomingInvoice {
  id: number;
  createdAt: string;
  /** Données de la facture telles que reçues (montants en texte décimal) : jamais interprétées hors du code de lecture. */
  en: unknown;
}
export interface PlatformEvent {
  id: number;
  invoiceId: number;
  code: string;
  at: string;
}
export interface StatusToSend {
  invoiceId: number;
  code: string;
  reasonCode?: string;
  note?: string;
  paidOn?: string;
}

export interface EInvoicePlatform {
  readonly env: "SANDBOX" | "PRODUCTION";
  /** Adresse où envoyer le dirigeant ; relative (commence par « / ») pour le faux fournisseur. */
  authorizeUrl(p: { state: string; codeChallenge: string; email: string; siren: string }): string;
  exchangeCode(code: string, codeVerifier: string): Promise<PlatformTokens | PlatformError>;
  refresh(t: PlatformTokens): Promise<PlatformTokens | PlatformError>;
  /** Au mieux : ne lève jamais (débranchement). */
  revoke(t: PlatformTokens): Promise<void>;
  session(t: PlatformTokens): Promise<{ verification: Verification } | PlatformError>;
  company(t: PlatformTokens): Promise<{ id: number; siren: string } | PlatformError>;
  directoryOwner(t: PlatformTokens, siren: string): Promise<DirectoryOwner | PlatformError>;
  registerDirectory(t: PlatformTokens, siren: string, effectiveDate: string): Promise<{ ok: true } | PlatformError>;
  listIncoming(t: PlatformTokens, afterId: number | null, limit: number): Promise<{ invoices: IncomingInvoice[]; hasAfter: boolean } | PlatformError>;
  file(t: PlatformTokens, id: number, kind: PlatformFileKind): Promise<{ bytes: Uint8Array; mediaType: "application/pdf" | "application/xml" } | PlatformError>;
  /** `lastId` : plus grand identifiant de la page, ligne illisible comprise (le curseur avance au-delà). */
  listEvents(t: PlatformTokens, afterId: number | null, limit: number): Promise<{ events: PlatformEvent[]; hasAfter: boolean; lastId: number | null } | PlatformError>;
  sendStatus(t: PlatformTokens, p: StatusToSend): Promise<{ ok: true; eventId: number } | PlatformError>;
}

/** Plus gros fichier reçu accepté (même borne que la base). */
export const MAX_RECEIVED_FILE_BYTES = 10 * 1024 * 1024;

export const isPlatformError = (v: unknown): v is PlatformError => typeof v === "object" && v !== null && "error" in v;

/** PDF d'une page, valide, pour la démonstration et les tests (texte sans données réelles). */
export const DEMO_PDF = new TextEncoder().encode(
  [
    "%PDF-1.4",
    "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj",
    "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj",
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj",
    "4 0 obj<</Length 58>>stream",
    "BT /F1 18 Tf 72 760 Td (Facture fournisseur de demonstration) Tj ET",
    "endstream endobj",
    "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj",
    "trailer<</Root 1 0 R>>",
    "%%EOF",
  ].join("\n"),
);

/** Factures de démonstration du mode `fake` (fournisseurs fictifs, SIREN de test valides). */
function demoInvoices(): unknown[] {
  return [
    {
      number: "MS-2026-0412",
      issue_date: "2026-12-10",
      payment_due_date: "2027-01-09",
      type_code: 380,
      currency_code: "EUR",
      seller: { name: "Matériaux du Sud", legal_registration_identifier: { value: "732829320", scheme: "0002" } },
      totals: { total_without_vat: "1045.00", total_vat_amount: { value: "209.00", currency_code: "EUR" }, total_with_vat: "1254.00", amount_due_for_payment: "1254.00" },
      vat_break_down: [{ vat_category_code: "S", vat_category_rate: "20.00", vat_category_taxable_amount: "1045.00", vat_category_tax_amount: "209.00" }],
    },
    {
      number: "EL-88213",
      issue_date: "2026-12-11",
      payment_due_date: "2027-01-10",
      type_code: 380,
      currency_code: "EUR",
      seller: { name: "Électricité Pro Distribution", legal_registration_identifier: { value: "552100554", scheme: "0002" } },
      totals: { total_without_vat: "312.50", total_vat_amount: { value: "62.50", currency_code: "EUR" }, total_with_vat: "375.00", amount_due_for_payment: "375.00" },
      vat_break_down: [{ vat_category_code: "S", vat_category_rate: "20.00", vat_category_taxable_amount: "312.50", vat_category_tax_amount: "62.50" }],
    },
  ];
}

type FakeMethod = keyof Omit<EInvoicePlatform, "env" | "authorizeUrl">;

export interface FakeEInvoicePlatform extends EInvoicePlatform {
  readonly calls: Record<FakeMethod, number>;
  addIncoming(en: unknown, createdAt?: string): number;
  /** Statut posé « de l'extérieur » (fournisseur, autre outil). */
  addEvent(invoiceId: number, code: string, at?: string): number;
  failNext(method: FakeMethod, error: PlatformError["error"]): void;
  verification: Verification;
  owner: DirectoryOwner;
  readonly registered: string[];
  readonly sent: StatusToSend[];
}

/**
 * Faux fournisseur, sans réseau. Le code d'autorisation porte le SIREN et le défi PKCE (`fake.<siren>.<défi>`) et
 * les jetons portent le SIREN et une génération : un autre processus (tâche de fond) peut ainsi les reconnaître.
 * Par défaut, un jeton de renouvellement ne sert qu'une fois dans ce processus (comme la rotation réelle) ;
 * `demo: true` (mode `fake` du serveur, plusieurs processus) accepte tout jeton bien formé et sert à chaque
 * entreprise (SIREN) ses deux factures de démonstration, datées au moment où elles sont lues pour la première fois ;
 * les statuts d'une entreprise ne touchent jamais les factures d'une autre.
 */
export function createFakeEInvoicePlatform(opts: { demo?: boolean } = {}): FakeEInvoicePlatform {
  const demo = opts.demo === true;
  const invoices: IncomingInvoice[] = [];
  const events: PlatformEvent[] = [];
  /** Démonstration : factures et statuts propres à chaque SIREN (identifiants uniques dans tout le faux). */
  const demoStores = new Map<string, { invoices: IncomingInvoice[]; events: PlatformEvent[] }>();
  let nextInvoiceId = 1;
  const failures = new Map<FakeMethod, PlatformError["error"]>();
  const liveRefresh = new Set<string>();
  const calls = Object.fromEntries(
    (["exchangeCode", "refresh", "revoke", "session", "company", "directoryOwner", "registerDirectory", "listIncoming", "file", "listEvents", "sendStatus"] as const).map((m) => [m, 0]),
  ) as Record<FakeMethod, number>;
  let nextEventId = 1;
  let generation = 0;

  const fail = (m: FakeMethod): PlatformError | null => {
    calls[m]++;
    const e = failures.get(m);
    if (!e) return null;
    failures.delete(m);
    return { error: e };
  };
  const sirenOf = (t: PlatformTokens): string | null => /^fake-a\.(\d{9})\.\d+$/.exec(t.accessToken)?.[1] ?? null;
  const issue = (siren: string): PlatformTokens => {
    generation++;
    const refreshToken = `fake-r.${siren}.${generation}.${Math.random().toString(36).slice(2)}`;
    liveRefresh.add(refreshToken);
    return { accessToken: `fake-a.${siren}.${generation}`, refreshToken, accessExpiresAt: new Date(Date.now() + 30 * 60_000).toISOString() };
  };
  const addIncoming = (en: unknown, createdAt = new Date().toISOString(), into = invoices) => {
    const id = nextInvoiceId++;
    into.push({ id, createdAt, en });
    return id;
  };
  const addEvent = (invoiceId: number, code: string, at = new Date().toISOString(), into = events) => {
    const id = nextEventId++;
    into.push({ id, invoiceId, code, at });
    return id;
  };
  /** Factures et statuts vus par ce jeton : ceux de son SIREN en démonstration, la liste commune sinon. */
  const storeOf = (siren: string) => {
    if (!demo) return { invoices, events };
    let st = demoStores.get(siren);
    if (!st) {
      st = { invoices: [], events: [] };
      demoStores.set(siren, st);
      for (const en of demoInvoices()) addIncoming(en, undefined, st.invoices);
    }
    return st;
  };
  const page = <T extends { id: number }>(all: T[], afterId: number | null, limit: number) => {
    const rest = all.filter((x) => afterId === null || x.id > afterId);
    return { items: rest.slice(0, limit), hasAfter: rest.length > limit };
  };

  const platform: FakeEInvoicePlatform = {
    env: "SANDBOX",
    calls,
    verification: "VERIFIEE",
    owner: "AUCUNE",
    registered: [],
    sent: [],
    addIncoming: (en, createdAt) => addIncoming(en, createdAt),
    addEvent: (invoiceId, code, at) => addEvent(invoiceId, code, at),
    failNext: (m, e) => failures.set(m, e),
    authorizeUrl: ({ state, codeChallenge, siren }) => `/einvoice/callback?${new URLSearchParams({ code: `fake.${siren}.${codeChallenge}`, state })}`,
    async exchangeCode(code, verifier) {
      const f = fail("exchangeCode");
      if (f) return f;
      const m = /^fake\.(\d{9})\.([A-Za-z0-9_-]{43})$/.exec(code);
      if (!m || createHash("sha256").update(verifier).digest("base64url") !== m[2]) return { error: "NON_AUTORISE" };
      return issue(m[1]!);
    },
    async refresh(t) {
      const f = fail("refresh");
      if (f) return f;
      const m = /^fake-r\.(\d{9})\.\d+\.[a-z0-9]*$/.exec(t.refreshToken);
      if (!m || (!demo && !liveRefresh.delete(t.refreshToken))) return { error: "NON_AUTORISE" };
      return issue(m[1]!);
    },
    async revoke(t) {
      calls.revoke++;
      liveRefresh.delete(t.refreshToken);
    },
    async session(t) {
      return fail("session") ?? (sirenOf(t) ? { verification: platform.verification } : { error: "NON_AUTORISE" });
    },
    async company(t) {
      const f = fail("company");
      if (f) return f;
      const siren = sirenOf(t);
      return siren ? { id: Number(siren.slice(0, 6)) + 1, siren } : { error: "NON_AUTORISE" };
    },
    async directoryOwner(t, siren) {
      const f = fail("directoryOwner");
      if (f) return f;
      if (!sirenOf(t)) return { error: "NON_AUTORISE" };
      return platform.registered.includes(siren) ? "NOUS" : platform.owner;
    },
    async registerDirectory(t, siren) {
      const f = fail("registerDirectory");
      if (f) return f;
      if (!sirenOf(t)) return { error: "NON_AUTORISE" };
      platform.registered.push(siren);
      return { ok: true };
    },
    async listIncoming(t, afterId, limit) {
      const f = fail("listIncoming");
      if (f) return f;
      const siren = sirenOf(t);
      if (!siren) return { error: "NON_AUTORISE" };
      const { items, hasAfter } = page(storeOf(siren).invoices, afterId, limit);
      return { invoices: items, hasAfter };
    },
    async file(t, id) {
      const f = fail("file");
      if (f) return f;
      const siren = sirenOf(t);
      if (!siren) return { error: "NON_AUTORISE" };
      // Démonstration : la tâche de fond et l'API sont deux processus ; tout identifiant reçoit le PDF d'exemple.
      return demo || storeOf(siren).invoices.some((i) => i.id === id) ? { bytes: DEMO_PDF, mediaType: "application/pdf" } : { error: "REFUSE" };
    },
    async listEvents(t, afterId, limit) {
      const f = fail("listEvents");
      if (f) return f;
      const siren = sirenOf(t);
      if (!siren) return { error: "NON_AUTORISE" };
      const { items, hasAfter } = page(storeOf(siren).events, afterId, limit);
      return { events: items, hasAfter, lastId: items.at(-1)?.id ?? null };
    },
    async sendStatus(t, p) {
      const f = fail("sendStatus");
      if (f) return f;
      const siren = sirenOf(t);
      if (!siren) return { error: "NON_AUTORISE" };
      const st = storeOf(siren);
      if (!demo && !st.invoices.some((i) => i.id === p.invoiceId)) return { error: "REFUSE" };
      platform.sent.push(p);
      return { ok: true, eventId: addEvent(p.invoiceId, p.code, undefined, st.events) };
    },
  };
  return platform;
}
