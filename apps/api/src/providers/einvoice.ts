import { createHash } from "node:crypto";
import type { B2cPaymentBody, B2cTransactionBody } from "@timbak/shared";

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
  /** Motif officiel et note d'un refus ou d'un rejet, quand la plateforme les donne (étape 3b). */
  reasonCode?: string;
  note?: string;
}
/** Une de nos factures déposées, relue pour trancher un dépôt incertain (étape 3b, ADR-033). */
export interface OutgoingInvoice {
  id: number;
  externalId: string | null;
  createdAt: string;
}
export interface PaymentToReport {
  amountCents: number;
  /** Date d'encaissement (AAAA-MM-JJ). */
  paidOn: string;
}
export type Validation = { ok: true } | { ok: false; messages: string[] };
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
  /** Le client a une ligne active dans l'annuaire officiel : la facture peut lui être déposée. */
  directoryActive(t: PlatformTokens, siren: string): Promise<boolean | PlatformError>;
  /** Vérification à blanc : rien n'est déposé. `ok: false` = la plateforme refuserait cette facture. */
  validate(t: PlatformTokens, en: unknown, pdf: Uint8Array): Promise<Validation | PlatformError>;
  /** Fichier officiel (PDF + données) à déposer, fabriqué par la plateforme à partir de notre PDF. */
  convert(t: PlatformTokens, en: unknown, pdf: Uint8Array): Promise<{ bytes: Uint8Array } | PlatformError>;
  /** Dépôt. `INCERTAIN` : a pu être pris en compte, se tranche en relisant `listOutgoing` (jamais redéposé tel quel). */
  send(t: PlatformTokens, file: Uint8Array, externalId: string): Promise<{ id: number } | PlatformError>;
  /** `lastId` : plus grand identifiant de la page, ligne illisible comprise. */
  listOutgoing(t: PlatformTokens, afterId: number | null, limit: number): Promise<{ invoices: OutgoingInvoice[]; hasAfter: boolean; lastId: number | null } | PlatformError>;
  /** Statut « Encaissée » d'une de nos factures déposées. `INCERTAIN` : a pu partir. */
  reportPayment(t: PlatformTokens, platformInvoiceId: number, p: PaymentToReport): Promise<{ ok: true; eventId: number } | PlatformError>;
  /* Étape 3c (ADR-034) : déclarations des ventes aux particuliers et de leurs encaissements. */
  /** Rythme de transmission de l'entreprise (régime de TVA, option sur les débits). */
  setVatRegime(t: PlatformTokens, p: { vatRegime: VatRegime; hasVatOnDebits: boolean }): Promise<{ ok: true } | PlatformError>;
  /** Totaux par jour. `INCERTAIN` : a pu être enregistré, se tranche en relisant `listB2cTransactions`. */
  postB2cTransactions(t: PlatformTokens, body: B2cTransactionBody[]): Promise<{ ids: number[] } | ReportFailure>;
  /** Encaissements par jour. `INCERTAIN` : idem avec `listB2cPayments`. */
  postB2cPayments(t: PlatformTokens, body: B2cPaymentBody[]): Promise<{ ids: number[] } | ReportFailure>;
  /** Derniers totaux enregistrés, du plus récent au plus ancien. */
  listB2cTransactions(t: PlatformTokens, limit: number): Promise<ReportedTransaction[] | PlatformError>;
  listB2cPayments(t: PlatformTokens, limit: number): Promise<ReportedPayment[] | PlatformError>;
  /** Transmissions faites par la plateforme à l'administration, en ordre croissant. */
  listEreportings(t: PlatformTokens, afterId: number | null, limit: number): Promise<{ items: PlatformReporting[]; hasMore: boolean; lastId: number | null } | PlatformError>;
}

export type VatRegime = "monthly" | "quarterly" | "vat_exemption";
/** Refus d'un envoi : le message de la plateforme, quand il y en a un, est gardé pour l'écran « Mes déclarations ». */
export type ReportFailure = PlatformError | { error: "REFUSE"; message: string };
export interface ReportedTransaction {
  id: number;
  date: string;
  category: string;
  htCents: number;
  vatCents: number;
  subtotals: { vatBp: number; htCents: number; vatCents: number }[];
}
export interface ReportedPayment {
  id: number;
  date: string;
  subtotals: { vatBp: number; amountCents: number }[];
}
export interface PlatformReporting {
  id: number;
  kind: "transaction" | "payment";
  start: string;
  end: string;
  /** Dernier statut connu (`ppf:ereporting`, `-ack`, `-ack-error`, `-rejected`, `-response-ok`). */
  status: string;
  at: string;
}

/** Texte décimal de la plateforme (« -500.0 », « 20 », « 302.20 ») → centièmes entiers ; null si mal formé. */
export function decimalToCents(v: string): number | null {
  const m = /^(-?)(\d{1,12})(?:\.(\d{1,2}))?$/.exec(v.trim());
  if (!m) return null;
  const cents = Number(m[2]) * 100 + Number((m[3] ?? "").padEnd(2, "0"));
  return m[1] === "-" ? -cents || 0 : cents;
}

/** Plus longue référence à nous acceptée par la plateforme à côté d'un dépôt. */
export const MAX_EXTERNAL_ID = 64;
/** Plus gros fichier officiel déposé (même borne que la base). */
export const MAX_SENT_FILE_BYTES = 10 * 1024 * 1024;

/**
 * Adresse électronique de facturation d'une entreprise. Production : son SIREN. Bac à sable : `315143296_<numéro>`
 * (doc SuperPDP, « Adresse électronique de facturation », 14/12/2026).
 */
export function electronicAddress(env: "SANDBOX" | "PRODUCTION", siren: string): string {
  return env === "PRODUCTION" ? siren : `315143296_${siren}`;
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
  addEvent(invoiceId: number, code: string, at?: string, detail?: { reasonCode?: string; note?: string }): number;
  /** `applied` : pour `send`, le dépôt est gardé malgré l'erreur rendue (réponse perdue). */
  failNext(method: FakeMethod, error: PlatformError["error"], o?: { applied?: boolean }): void;
  /** La prochaine vérification à blanc rend ces messages. */
  rejectNext(messages: string[]): void;
  /** SIREN absents (ou inactifs) de l'annuaire officiel ; tous les autres y sont actifs. */
  readonly inactiveSirens: Set<string>;
  readonly deposits: { id: number; externalId: string; siren: string; bytes: Uint8Array }[];
  readonly payments: { invoiceId: number; amountCents: number; paidOn: string }[];
  verification: Verification;
  owner: DirectoryOwner;
  readonly registered: string[];
  readonly sent: StatusToSend[];
  /** Étape 3c : ce que le faux a reçu, par SIREN. */
  readonly vatRegimes: Map<string, { vatRegime: VatRegime; hasVatOnDebits: boolean }>;
  readonly b2cTransactions: { id: number; siren: string; body: B2cTransactionBody }[];
  readonly b2cPayments: { id: number; siren: string; body: B2cPaymentBody }[];
  /** Transmission faite « par la plateforme » (statut au choix, par exemple `ppf:ereporting-rejected`). */
  addEreporting(siren: string, r: { kind: "transaction" | "payment"; start: string; end: string; status: string }): number;
}

/**
 * Faux fournisseur, sans réseau. Le code d'autorisation porte le SIREN et le défi PKCE (`fake.<siren>.<défi>`) et
 * les jetons portent le SIREN et une génération : un autre processus (tâche de fond) peut ainsi les reconnaître.
 * Par défaut, un jeton de renouvellement ne sert qu'une fois dans ce processus (comme la rotation réelle) ;
 * `demo: true` (mode `fake` du serveur, plusieurs processus) accepte tout jeton bien formé et sert à chaque
 * entreprise (SIREN) ses deux factures de démonstration, datées au moment où elles sont lues pour la première fois ;
 * les statuts d'une entreprise ne touchent jamais les factures d'une autre.
 */
/**
 * Clients de démonstration (mode `fake` seulement) pour vérifier les parcours à l'écran : annuaire en panne,
 * client absent de l'annuaire, client qui refuse la facture (« le taux de TVA est faux »).
 */
export const DEMO_CLIENTS = { offline: "900000001", outside: "910000009", refuses: "920000007" } as const;

export function createFakeEInvoicePlatform(opts: { demo?: boolean } = {}): FakeEInvoicePlatform {
  const demo = opts.demo === true;
  const invoices: IncomingInvoice[] = [];
  const events: PlatformEvent[] = [];
  /** Démonstration : factures et statuts propres à chaque SIREN (identifiants uniques dans tout le faux). */
  const demoStores = new Map<string, { invoices: IncomingInvoice[]; events: PlatformEvent[] }>();
  let nextInvoiceId = 1;
  const failures = new Map<FakeMethod, { error: PlatformError["error"]; applied: boolean }>();
  let rejection: string[] | null = null;
  const outgoing: (OutgoingInvoice & { siren: string })[] = [];
  const liveRefresh = new Set<string>();
  const calls = Object.fromEntries(
    (
      [
        "exchangeCode", "refresh", "revoke", "session", "company", "directoryOwner", "registerDirectory", "listIncoming", "file", "listEvents", "sendStatus",
        "directoryActive", "validate", "convert", "send", "listOutgoing", "reportPayment", "setVatRegime", "postB2cTransactions", "postB2cPayments",
        "listB2cTransactions", "listB2cPayments", "listEreportings",
      ] as const
    ).map((m) => [m, 0]),
  ) as Record<FakeMethod, number>;
  let nextEventId = 1;
  let generation = 0;

  const failure = (m: FakeMethod) => {
    calls[m]++;
    const e = failures.get(m);
    if (e) failures.delete(m);
    return e ?? null;
  };
  const fail = (m: FakeMethod): PlatformError | null => {
    const e = failure(m);
    return e ? { error: e.error } : null;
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
  const addEvent = (invoiceId: number, code: string, at = new Date().toISOString(), into = events, detail: { reasonCode?: string; note?: string } = {}) => {
    const id = nextEventId++;
    into.push({ id, invoiceId, code, at, ...(detail.reasonCode ? { reasonCode: detail.reasonCode } : {}), ...(detail.note ? { note: detail.note } : {}) });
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

  const ereportings: (PlatformReporting & { siren: string })[] = [];
  /** Envoi de déclarations : `applied` garde l'envoi malgré l'erreur rendue (réponse perdue). */
  async function postReport<B>(m: FakeMethod, t: PlatformTokens, body: B[], into: { id: number; siren: string; body: B }[]): Promise<{ ids: number[] } | ReportFailure> {
    const e = failure(m);
    const siren = sirenOf(t);
    if (!e && !siren) return { error: "NON_AUTORISE" };
    if (!e || e.applied) {
      const ids = body.map((b) => {
        const id = nextInvoiceId++;
        into.push({ id, siren: siren ?? "", body: b });
        return id;
      });
      if (!e) return { ids };
    }
    return { error: e!.error };
  }

  const platform: FakeEInvoicePlatform = {
    env: "SANDBOX",
    vatRegimes: new Map(),
    b2cTransactions: [],
    b2cPayments: [],
    addEreporting: (siren, r) => {
      const id = nextEventId++;
      ereportings.push({ id, siren, ...r, at: new Date().toISOString() });
      return id;
    },
    calls,
    verification: "VERIFIEE",
    owner: "AUCUNE",
    registered: [],
    sent: [],
    addIncoming: (en, createdAt) => addIncoming(en, createdAt),
    inactiveSirens: new Set<string>(),
    deposits: [],
    payments: [],
    addEvent: (invoiceId, code, at, detail) => addEvent(invoiceId, code, at, events, detail),
    failNext: (m, e, o) => failures.set(m, { error: e, applied: o?.applied === true }),
    rejectNext: (messages) => {
      rejection = messages;
    },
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
    async directoryActive(t, siren) {
      const f = fail("directoryActive");
      if (f) return f;
      if (!sirenOf(t)) return { error: "NON_AUTORISE" };
      if (demo && siren === DEMO_CLIENTS.offline) return { error: "INDISPONIBLE" };
      if (demo && siren === DEMO_CLIENTS.outside) return false;
      return !platform.inactiveSirens.has(siren);
    },
    async validate(t) {
      const f = fail("validate");
      if (f) return f;
      if (!sirenOf(t)) return { error: "NON_AUTORISE" };
      const r = rejection;
      rejection = null;
      return r ? { ok: false, messages: r } : { ok: true };
    },
    async convert(t, en, pdf) {
      const f = fail("convert");
      if (f) return f;
      if (!sirenOf(t)) return { error: "NON_AUTORISE" };
      // Fichier « officiel » factice : notre PDF suivi des données, pour que les tests voient ce qui a été déposé.
      return { bytes: new Uint8Array([...pdf, ...new TextEncoder().encode(`\n%donnees ${JSON.stringify(en)}`)]) };
    },
    async send(t, file, externalId) {
      const e = failure("send");
      const siren = sirenOf(t);
      if (!e && !siren) return { error: "NON_AUTORISE" };
      if (!e || e.applied) {
        const id = nextInvoiceId++;
        outgoing.push({ id, externalId, createdAt: new Date().toISOString(), siren: siren ?? "" });
        platform.deposits.push({ id, externalId, siren: siren ?? "", bytes: file });
        if (demo && siren && new TextDecoder().decode(file).includes(`_${DEMO_CLIENTS.refuses}`)) {
          const into = storeOf(siren).events;
          addEvent(id, "fr:202", undefined, into);
          addEvent(id, "fr:210", undefined, into, { reasonCode: "TX_TVA_ERR", note: "Le taux devait être de 10 %." });
        }
        if (!e) return { id };
      }
      return { error: e!.error };
    },
    async listOutgoing(t, afterId, limit) {
      const f = fail("listOutgoing");
      if (f) return f;
      const siren = sirenOf(t);
      if (!siren) return { error: "NON_AUTORISE" };
      const { items, hasAfter } = page(outgoing.filter((o) => o.siren === siren), afterId, limit);
      return { invoices: items.map(({ id, externalId, createdAt }) => ({ id, externalId, createdAt })), hasAfter, lastId: items.at(-1)?.id ?? null };
    },
    async setVatRegime(t, p) {
      const f = fail("setVatRegime");
      if (f) return f;
      const siren = sirenOf(t);
      if (!siren) return { error: "NON_AUTORISE" };
      platform.vatRegimes.set(siren, { ...p });
      return { ok: true };
    },
    postB2cTransactions: (t, body) => postReport("postB2cTransactions", t, body, platform.b2cTransactions),
    postB2cPayments: (t, body) => postReport("postB2cPayments", t, body, platform.b2cPayments),
    async listB2cTransactions(t, limit) {
      const f = fail("listB2cTransactions");
      if (f) return f;
      const siren = sirenOf(t);
      if (!siren) return { error: "NON_AUTORISE" };
      return platform.b2cTransactions
        .filter((x) => x.siren === siren)
        .reverse()
        .slice(0, limit)
        .map(({ id, body: b }) => ({
          id,
          date: b.date,
          category: b.category_code,
          htCents: decimalToCents(b.tax_exclusive_amount)!,
          vatCents: decimalToCents(b.tax_total)!,
          subtotals: b.tax_subtotals.map((s) => ({ vatBp: decimalToCents(s.tax_percent)!, htCents: decimalToCents(s.taxable_amount)!, vatCents: decimalToCents(s.tax_total)! })),
        }));
    },
    async listB2cPayments(t, limit) {
      const f = fail("listB2cPayments");
      if (f) return f;
      const siren = sirenOf(t);
      if (!siren) return { error: "NON_AUTORISE" };
      return platform.b2cPayments
        .filter((x) => x.siren === siren)
        .reverse()
        .slice(0, limit)
        .map(({ id, body: b }) => ({ id, date: b.date, subtotals: b.subtotals.map((s) => ({ vatBp: decimalToCents(s.tax_percent)!, amountCents: decimalToCents(s.amount)! })) }));
    },
    async listEreportings(t, afterId, limit) {
      const f = fail("listEreportings");
      if (f) return f;
      const siren = sirenOf(t);
      if (!siren) return { error: "NON_AUTORISE" };
      const { items, hasAfter } = page(ereportings.filter((r) => r.siren === siren), afterId, limit);
      return { items: items.map(({ siren: _s, ...r }) => r), hasMore: hasAfter, lastId: items.at(-1)?.id ?? null };
    },
    async reportPayment(t, platformInvoiceId, p) {
      const f = fail("reportPayment");
      if (f) return f;
      const siren = sirenOf(t);
      if (!siren) return { error: "NON_AUTORISE" };
      platform.payments.push({ invoiceId: platformInvoiceId, amountCents: p.amountCents, paidOn: p.paidOn });
      return { ok: true, eventId: addEvent(platformInvoiceId, "fr:212", undefined, storeOf(siren).events) };
    },
  };
  return platform;
}
