import type {
  ActivityInsight,
  FeedbackInput,
  ClassifyInput,
  DelayNoticeDto,
  HomeDto,
  ConservationNoticeDto,
  HomeFamily,
  EntryInput,
  ExpenseRegisterDto,
  ExpenseSource,
  LinkInput,
  AnalyticsDto,
  InsightsStatus,
  RemindersMissingEmail,
  AcceptResultDto,
  ActivationResponse,
  EinvoiceStatusDto,
  ReportsOverviewDto,
  ReceivedInvoiceDetailDto,
  ReceivedInvoiceListDto,
  StatusRequestBody,
  StatusRequestResponse,
  AvailableResponseDto,
  BankAccountsDto,
  BankImportsDto,
  CsvMapping,
  ImportCommitRequest,
  ImportPreviewDto,
  MatchChoiceDto,
  ToMatchListDto,
  DeclarationDtoOut,
  LedgerDtoOut,
  ReceiptInputDto,
  ThresholdsDtoOut,
  ClientDto,
  ClientInput,
  ClientOverviewDto,
  ClientSummary,
  OverviewSection,
  SearchResultDto,
  DictationResponse,
  CreditNoteRequest,
  DepositDraftInput,
  InvoiceDetailDto,
  InvoiceDraftInput,
  InvoiceEmailDraft,
  InvoiceListItemDto,
  InvoiceSettings,
  InvoiceSettingsDto,
  IssueRequest,
  PaymentRequest,
  QuoteDetailDto,
  QuoteDraftInput,
  QuoteEmailDraft,
  QuoteEmailRequest,
  QuoteEmailResponse,
  QuoteListItemDto,
  QuoteSettings,
  ActionList,
  CatalogItemAdminDto,
  CatalogItemInput,
  StockMovementDto,
  VatCategoriesDto,
  AiBudgetDto,
  CompanyIdentity,
  CompanyMemory,
  ConfirmedRate,
  LookupResponse,
  Me,
  MemoryProposalResponse,
  OnboardingState,
  PairingCodeResponse,
  PendingActionDto,
  SaveSignatureRequest,
  SessionResponse,
  SignatureInfo,
  TaxAnswers,
  TaxPreviewResponse,
  TeamMember,
  TradePack,
  AdminMissionDTO,
  AdminReportDTO,
  AgendaFeedView,
  CalendarSourceView,
  PlanningSettings,
  PlanningWeek,
  SuggestionDTO,
  FieldMissionDTO,
  FieldReportDTO,
  MissionDraft,
  MissionInput,
  MissionStatus,
  DocumentEmailDraft,
  DepotEmailDraft,
  DepotEmailRequest,
  FolderDto,
  FolderLinkDto,
  FolderListItemDto,
  FolderOpenRequest,
  PieceDecisionRequest,
  PieceItem,
  PieceListDto,
  PieceListWrite,
  DocumentEmailRequest,
  DocumentEmailResponse,
  DocumentSignRequest,
  ExternalDocumentDto,
  ExternalDocumentListItemDto,
  ClientRequestDetail,
  RequestReplyProposal,
  ClientRequestListItem,
  RequestContactInput,
} from "@timbak/shared";
import { clockOffsetMs } from "@timbak/shared";
import type { EinvoiceCheck } from "../screens/einvoice/outgoing-label.js";

export const TOKEN_KEY = "timbak.session";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** 429 : pause demandée par le serveur (`Retry-After`), en millisecondes (T3.2). */
    readonly retryAfterMs?: number,
  ) {
    super(code);
  }
}

const retryAfterOf = (res: Response): number | undefined => {
  const s = Number(res.headers.get("retry-after"));
  return Number.isFinite(s) && s > 0 ? s * 1000 : undefined;
};

export type TokenStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * Seul accès des écrans à l'API. Garde le jeton de session (ADR-019 : stockage simple de l'application
 * en T0.2), l'envoie dans `Authorization` et l'oublie dès que le serveur répond 401.
 */
export function createApiClient(baseUrl: string, storage: TokenStorage) {
  /** Écart d'horloge (serveur − appareil), retenu à chaque réponse qui porte l'heure du serveur (T3.2). */
  let offsetMs: number | null = null;
  const noteServerTime = (data: unknown) => {
    if (typeof data === "object" && data !== null && "serverTime" in data && typeof data.serverTime === "string") {
      const t = Date.parse(data.serverTime);
      if (!Number.isNaN(t)) offsetMs = clockOffsetMs(data.serverTime, Date.now());
    }
  };
  const unauthorized = new Set<() => void>();
  /**
   * 401 (revue I5, I6) : le jeton n'est oublié — et l'application prévenue, quel que soit l'écran — que s'il est
   * encore celui de la requête. Une vieille requête de la personne d'avant ne déconnecte jamais la suivante.
   */
  function expired(token: string | null) {
    if (!token || storage.getItem(TOKEN_KEY) !== token) return;
    storage.removeItem(TOKEN_KEY);
    unauthorized.forEach((f) => f());
  }
  /**
   * Requête avec délai d'attente (revue I7) : sans réponse, elle finit comme une coupure (statut 0) et ne bloque
   * jamais la file d'envoi. `signal` permet d'arrêter un envoi en cours (déconnexion, changement de personne).
   */
  async function send(url: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal): Promise<Response> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    const stop = () => ctl.abort();
    signal?.addEventListener("abort", stop);
    try {
      if (signal?.aborted) throw new Error("arrêté");
      return await fetch(url, { ...init, signal: ctl.signal });
    } catch {
      throw new ApiError(0, signal?.aborted ? "ARRETE" : "RESEAU");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    }
  }
  async function call<T>(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: object, opt: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<T> {
    const token = storage.getItem(TOKEN_KEY);
    const headers: Record<string, string> = {};
    if (body) headers["content-type"] = "application/json";
    if (token) headers["authorization"] = `Bearer ${token}`;
    // Délai large par défaut : certaines routes attendent l'assistant (dictée, analyse).
    const res = await send(`${baseUrl}${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) }, opt.timeoutMs ?? 120_000, opt.signal);
    if (res.status === 401) expired(token);
    if (res.status === 204) return undefined as T;
    const data: unknown = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = typeof data === "object" && data !== null && "error" in data ? String(data.error) : "ERREUR";
      throw new ApiError(res.status, code, res.status === 429 ? retryAfterOf(res) : undefined);
    }
    noteServerTime(data);
    return data as T;
  }

  /** Image servie par l'API (signature, tampon) : `null` si absente (404) ou pas encore possible (409). */
  async function blob(path: string, timeoutMs = 120_000): Promise<Blob | null> {
    const token = storage.getItem(TOKEN_KEY);
    const res = await send(`${baseUrl}${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }, timeoutMs);
    if (res.status === 404 || res.status === 409) return null;
    if (res.status === 401) expired(token);
    if (!res.ok) throw new ApiError(res.status, "ERREUR");
    return res.blob();
  }

  /** Envoie un PDF brut (import de factures, ADR-024). */
  async function postPdf<T>(path: string, pdf: Blob, extra: Record<string, string> = {}): Promise<T> {
    const token = storage.getItem(TOKEN_KEY);
    const res = await send(`${baseUrl}${path}`, { method: "POST", headers: { ...extra, "content-type": "application/pdf", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: pdf }, 300_000);
    if (res.status === 401) expired(token);
    const data: unknown = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, typeof data === "object" && data !== null && "error" in data ? String(data.error) : "ERREUR");
    return data as T;
  }

  /** Photo ou vocal envoyé en octets bruts (T3.1) ; l'id créé ici rend un renvoi sans doublon. */
  async function postMedia(path: string, body: Blob, headers: Record<string, string>, signal?: AbortSignal): Promise<FieldReportDTO> {
    const token = storage.getItem(TOKEN_KEY);
    const res = await send(`${baseUrl}${path}`, { method: "POST", headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body }, 60_000, signal);
    if (res.status === 401) expired(token);
    const data: unknown = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, typeof data === "object" && data !== null && "error" in data ? String(data.error) : "ERREUR", res.status === 429 ? retryAfterOf(res) : undefined);
    return data as FieldReportDTO;
  }

  const keep = (s: SessionResponse) => {
    storage.setItem(TOKEN_KEY, s.token);
  };

  return {
    hasSession: () => storage.getItem(TOKEN_KEY) !== null,
    /** Écart d'horloge connu (T3.2) ; null tant qu'aucune réponse ne l'a donné. */
    clockOffset: () => offsetMs,
    /** Prévenu à chaque 401 du jeton courant, quel que soit l'écran qui l'a reçu (revue I6). */
    onUnauthorized: (fn: () => void) => {
      unauthorized.add(fn);
      return () => void unauthorized.delete(fn);
    },
    signup: (organizationName: string, displayName: string, email: string) =>
      call<{ ok: true }>("POST", "/auth/signup", { organizationName, displayName, email }),
    requestCode: (email: string) => call<{ ok: true }>("POST", "/auth/login/request", { email }),
    verifyCode: async (email: string, code: string) => keep(await call<SessionResponse>("POST", "/auth/login/verify", { email, code })),
    pair: async (code: string) => keep(await call<SessionResponse>("POST", "/auth/pair", { code })),
    logout: async () => {
      try {
        await call<void>("POST", "/auth/logout", {}, { timeoutMs: 10_000 });
      } finally {
        storage.removeItem(TOKEN_KEY);
      }
    },
    me: () => call<Me>("GET", "/me", undefined, { timeoutMs: 20_000 }),
    /** « Faire un retour » des pilotes (18/12) : email à l'équipe Timbak ; le serveur ajoute le compte et l'entreprise. */
    sendFeedback: (input: FeedbackInput) => call<{ ok: true }>("POST", "/feedback", input, { timeoutMs: 30_000 }),
    team: () => call<TeamMember[]>("GET", "/team"),
    addFieldUser: (displayName: string) => call<PairingCodeResponse>("POST", "/team/field-users", { displayName }),
    newPairingCode: (userId: string) => call<PairingCodeResponse>("POST", `/team/${userId}/pairing-code`, {}),
    disable: (userId: string) => call<void>("POST", `/team/${userId}/disable`, {}),
    // Parcours d'inscription du dirigeant (T1.1).
    onboarding: () => call<OnboardingState>("GET", "/onboarding"),
    lookup: (siret: string) => call<LookupResponse>("GET", `/company/lookup?siret=${encodeURIComponent(siret)}`),
    saveIdentity: (identity: CompanyIdentity) => call<void>("PUT", "/company/identity", identity),
    saveTradePack: (tradePack: TradePack) => call<void>("PUT", "/company/trade-pack", { tradePack }),
    previewTaxes: (answers: TaxAnswers) => call<TaxPreviewResponse>("POST", "/company/tax-settings/preview", answers),
    confirmTaxes: (answers: TaxAnswers, rates: ConfirmedRate[]) => call<{ ok: true }>("POST", "/company/tax-settings", { answers, rates }),
    deferTaxes: () => call<void>("POST", "/onboarding/taxes/later", {}),
    saveAccountant: (hasAccountant: boolean) => call<void>("PUT", "/company/accountant", { hasAccountant }),
    saveMemory: (memory: CompanyMemory) => call<void>("PUT", "/company/memory", memory),
    deferMemory: () => call<void>("POST", "/onboarding/memory/later", {}),
    /** Proposition lue dans une ancienne facture : rien n'est enregistré (ADR-024). */
    proposeMemory: (pdf: Blob) => postPdf<MemoryProposalResponse>("/company/memory/proposal", pdf),
    saveSignature: (body: SaveSignatureRequest) => call<SignatureInfo>("PUT", "/company/signature", body),
    deferSignature: () => call<void>("POST", "/onboarding/signature/later", {}),
    signatureBlob: () => blob("/company/signature"),
    stampBlob: () => blob("/company/stamp"),
    // Actions à valider (T1.2) : dirigeant uniquement.
    actions: () => call<ActionList>("GET", "/actions"),
    aiBudget: () => call<AiBudgetDto>("GET", "/ai/budget"),
    action: (id: string) => call<PendingActionDto>("GET", `/actions/${id}`),
    approveAction: (id: string, payloadSha256: string) => call<{ executeAt: string }>("POST", `/actions/${id}/approve`, { payloadSha256 }),
    cancelAction: (id: string) => call<{ status: "PENDING_APPROVAL" }>("POST", `/actions/${id}/cancel`, {}),
    rejectAction: (id: string) => call<{ status: "REJECTED" }>("POST", `/actions/${id}/reject`, {}),
    adjustAction: (id: string, subject: string, text: string) => call<PendingActionDto>("PUT", `/actions/${id}`, { subject, text }),
    prepareAgain: (id: string) => call<{ id: string }>("POST", `/actions/${id}/prepare-again`, {}),
    // Catalogue et stock (T2.1) : dirigeant uniquement.
    catalog: async (archived = false) => (await call<{ items: CatalogItemAdminDto[] }>("GET", `/catalog${archived ? "?archived=1" : ""}`)).items,
    vatCategories: () => call<VatCategoriesDto>("GET", "/catalog/vat-categories"),
    createItem: (input: CatalogItemInput) => call<CatalogItemAdminDto>("POST", "/catalog", input),
    updateItem: (id: string, input: CatalogItemInput) => call<CatalogItemAdminDto>("PUT", `/catalog/${id}`, input),
    archiveItem: (id: string) => call<CatalogItemAdminDto>("POST", `/catalog/${id}/archive`, {}),
    restoreItem: (id: string) => call<CatalogItemAdminDto>("POST", `/catalog/${id}/restore`, {}),
    reception: (id: string, quantity: string, note?: string) => call<CatalogItemAdminDto>("POST", `/catalog/${id}/reception`, note ? { quantity, note } : { quantity }),
    recount: (id: string, counted: string, note?: string) => call<CatalogItemAdminDto>("POST", `/catalog/${id}/recount`, note ? { counted, note } : { counted }),
    movements: async (id: string) => (await call<{ movements: StockMovementDto[] }>("GET", `/catalog/${id}/movements`)).movements,
    // Clients et devis (T2.2) : dirigeant uniquement.
    // Missions (T3.1) : dirigeant.
    missions: (state: "OPEN" | "CLOSED") => call<AdminMissionDTO[]>("GET", `/missions?state=${state}`),
    mission: (id: string) => call<AdminMissionDTO>("GET", `/missions/${id}`),
    createMission: (input: MissionInput) => call<{ id: string }>("POST", "/missions", input),
    updateMission: (id: string, input: MissionInput) => call<AdminMissionDTO>("PUT", `/missions/${id}`, input),
    missionStatus: (id: string, to: MissionStatus) => call<AdminMissionDTO>("POST", `/missions/${id}/status`, { to }),
    missionDraft: (quoteId: string) => call<MissionDraft>("GET", `/quotes/${quoteId}/mission-draft`),
    missionReports: (id: string) => call<AdminReportDTO[]>("GET", `/missions/${id}/reports`),
    // T3.2 étape 2 : carte à valider sous un vocal, relance unique de la mise par écrit.
    /** L'action est celle que la carte affichait : « Marquer … » change le statut, « NOTER » jamais. */
    applySuggestion: (missionId: string, sid: string, action: "MARQUER_TERMINEE" | "MARQUER_COMMENCEE" | "NOTER") =>
      call<{ mission: AdminMissionDTO | null; suggestion: SuggestionDTO }>("POST", `/missions/${missionId}/suggestions/${sid}/apply`, { action }),
    dismissSuggestion: (missionId: string, sid: string) => call<SuggestionDTO>("POST", `/missions/${missionId}/suggestions/${sid}/dismiss`, {}),
    retryTranscript: (missionId: string, reportId: string) => call<{ status: "RELANCE" }>("POST", `/missions/${missionId}/reports/${reportId}/transcript/retry`, {}),
    /** Fichier d'une remontée ; null si absent ou effacé. */
    reportContent: (missionId: string, reportId: string) => blob(`/missions/${missionId}/reports/${reportId}/content`).catch((e: unknown) => (e instanceof ApiError && e.status === 410 ? null : Promise.reject(e))),
    // Planning (T4.1) : dirigeant.
    planningWeek: (start: string) => call<PlanningWeek>("GET", `/planning/week?start=${start}`),
    planningSettings: () => call<PlanningSettings>("GET", "/planning/settings"),
    savePlanningSettings: (s: PlanningSettings) => call<PlanningSettings>("PUT", "/planning/settings", s),
    calendars: () => call<CalendarSourceView[]>("GET", "/planning/calendars"),
    addCalendar: (url: string, label: string | null) => call<CalendarSourceView>("POST", "/planning/calendars", { url, label }),
    removeCalendar: (id: string) => call<void>("POST", `/planning/calendars/${id}/remove`, {}),
    refreshCalendar: (id: string) => call<{ ok: true }>("POST", `/planning/calendars/${id}/refresh`, {}),
    // Demandes entrantes (T4.1 étape 2, ADR-045).
    requests: (ignored = false) => call<ClientRequestListItem[]>("GET", `/requests?etat=${ignored ? "ignorees" : "actives"}`),
    requestsCount: () => call<{ nouvelles: number }>("GET", "/requests/count"),
    requestReply: (id: string) => call<RequestReplyProposal>("GET", `/requests/${id}/reply`),
    createRequestReply: (id: string, input: { subject: string; text: string; slotStartsAt: string | null }) => call<{ actionId: string; payloadSha256: string }>("POST", `/requests/${id}/reply`, input),
    requestReplyNext: (id: string, actionId: string) => call<RequestReplyProposal>("POST", `/requests/${id}/reply/next`, { actionId }),
    inboundAddress: () => call<InboundAddressView>("GET", "/requests/inbound"),
    renewInboundAddress: () => call<InboundAddressView>("POST", "/requests/inbound/renew", {}),
    revokeInboundAddress: () => call<InboundAddressView>("POST", "/requests/inbound/revoke", {}),
    setInboundSenders: (senders: string[]) => call<InboundAddressView>("PUT", "/requests/inbound/senders", { senders }),
    request: (id: string) => call<ClientRequestDetail>("GET", `/requests/${id}`),
    openRequest: (id: string) => call<ClientRequestDetail>("POST", `/requests/${id}/open`, {}),
    ignoreRequest: (id: string) => call<ClientRequestDetail>("POST", `/requests/${id}/ignore`, {}),
    reopenRequest: (id: string) => call<ClientRequestDetail>("POST", `/requests/${id}/reopen`, {}),
    saveRequestContact: (id: string, c: RequestContactInput) => call<ClientRequestDetail>("PUT", `/requests/${id}/contact`, c),
    requestClient: (id: string) => call<ClientRequestDetail>("POST", `/requests/${id}/client`, {}),
    requestQuote: (id: string) => call<{ quoteId: string }>("POST", `/requests/${id}/quote`, {}),
    // Accueil (T4.2, ADR-046) : faits du briefing et du radar, masquage, message de report.
    home: () => call<HomeDto>("GET", "/home"),
    conservation: () => call<ConservationNoticeDto[]>("GET", "/conservation"),
    hideHome: (family: HomeFamily, subjects: string[]) => call<void>("POST", "/home/hide", { family, subjects }),
    delayNotice: (missionId: string) => call<DelayNoticeDto>("POST", `/missions/${missionId}/delay-notice`, {}),
    readRequest: (id: string) => call<{ state: string }>("POST", `/requests/${id}/read`, {}),
    pasteRequest: (text: string) => call<{ id: string }>("POST", "/requests/paste", { text }),
    requestLink: () => call<RequestLinkView>("GET", "/requests/link"),
    renewRequestLink: () => call<RequestLinkView>("POST", "/requests/link/renew", {}),
    revokeRequestLink: () => call<RequestLinkView>("POST", "/requests/link/revoke", {}),
    agendaFeed: () => call<AgendaFeedView>("GET", "/agenda/feed"),
    renewAgendaFeed: () => call<AgendaFeedView>("POST", "/agenda/feed/renew", {}),
    revokeAgendaFeed: () => call<AgendaFeedView>("POST", "/agenda/feed/revoke", {}),
    setAgendaFeedTitles: (showTitles: boolean) => call<AgendaFeedView>("PUT", "/agenda/feed", { showTitles }),
    // Mode Terrain (T3.1) : salarié.
    fieldMissions: () => call<FieldMissionDTO[]>("GET", "/field/missions"),
    fieldMission: (id: string) => call<FieldMissionDTO>("GET", `/field/missions/${id}`),
    sendReport: (missionId: string, r: { id: string; blob: Blob; capturedAt: string; durationMs: number | null }, signal?: AbortSignal) =>
      postMedia(
        `/missions/${missionId}/reports`,
        r.blob,
        {
          "content-type": r.blob.type || "application/octet-stream",
          "x-report-id": r.id,
          "x-captured-at": r.capturedAt,
          ...(r.durationMs !== null ? { "x-duration-ms": String(r.durationMs) } : {}),
        },
        signal,
      ),
    clients: async (archived = false) => (await call<{ clients: ClientDto[] }>("GET", `/clients${archived ? "?archived=1" : ""}`)).clients,
    /** « Mes clients » (Classeur) : la liste et son résumé en un seul appel (pas un appel par client). */
    clientsWithSummary: (archived = false) => call<{ clients: ClientDto[]; summaries: ClientSummary[] }>("GET", `/clients?summary=1${archived ? "&archived=1" : ""}`),
    clientOverview: (id: string, section?: OverviewSection) => call<ClientOverviewDto>("GET", `/clients/${id}/overview${section ? `?section=${section}` : ""}`),
    archiveClient: (id: string) => call<ClientDto>("POST", `/clients/${id}/archive`, {}),
    restoreClient: (id: string) => call<ClientDto>("POST", `/clients/${id}/restore`, {}),
    anonymizeClient: (id: string) => call<ClientDto>("POST", `/clients/${id}/anonymize`, {}),
    search: (q: string, signal?: AbortSignal) => call<SearchResultDto>("GET", `/search?q=${encodeURIComponent(q)}`, undefined, { timeoutMs: 20_000, ...(signal ? { signal } : {}) }),
    /** « Pour mon comptable » : jusqu'à 300 Mo, 5 minutes au plus ; 413 trop gros, 429 export déjà en cours. */
    exportAccountant: (period: { month: string } | { year: number }, withFolders: boolean) =>
      blob(`/exports/accountant.zip?${"month" in period ? `month=${period.month}` : `year=${period.year}`}${withFolders ? "&folders=1" : ""}`, 300_000),
    createClient: (input: ClientInput) => call<ClientDto>("POST", "/clients", input),
    updateClient: (id: string, input: ClientInput) => call<ClientDto>("PUT", `/clients/${id}`, input),
    quoteSettings: () => call<QuoteSettings>("GET", "/quote-settings"),
    saveQuoteSettings: (settings: QuoteSettings) => call<QuoteSettings>("PUT", "/quote-settings", settings),
    quotes: async () => (await call<{ quotes: QuoteListItemDto[] }>("GET", "/quotes")).quotes,
    quote: (id: string) => call<QuoteDetailDto>("GET", `/quotes/${id}`),
    createQuote: (input: QuoteDraftInput) => call<QuoteDetailDto>("POST", "/quotes", input),
    saveQuote: (id: string, input: QuoteDraftInput) => call<QuoteDetailDto>("PUT", `/quotes/${id}`, input),
    /** Brouillon fait sur l'appareil (T3.2) : création idempotente, ou enregistrement avec garde de version. */
    syncQuote: (d: { localDraftId: string; quoteId: string | null; input: QuoteDraftInput; baseEditedAt: string | null }, editedAt: string, signal?: AbortSignal) =>
      d.quoteId
        ? call<QuoteDetailDto>("PUT", `/quotes/${d.quoteId}`, { ...d.input, editedAt, baseEditedAt: d.baseEditedAt }, { timeoutMs: 30_000, ...(signal ? { signal } : {}) })
        : call<QuoteDetailDto>("POST", "/quotes", { ...d.input, localDraftId: d.localDraftId, editedAt, baseEditedAt: d.baseEditedAt }, { timeoutMs: 30_000, ...(signal ? { signal } : {}) }),
    discardQuote: (id: string) => call<void>("POST", `/quotes/${id}/discard`, {}),
    /** Signature et tampon apposés par le serveur, à la demande du dirigeant connecté (niveau 3 : jamais l'assistant). */
    signAndStamp: (id: string, seen: { updatedAt: string; totalTtcCents: number }) => call<QuoteDetailDto>("POST", `/quotes/${id}/sign`, seen),
    acceptQuote: (id: string) => call<AcceptResultDto>("POST", `/quotes/${id}/accept`, {}),
    refuseQuote: (id: string) => call<QuoteDetailDto>("POST", `/quotes/${id}/refuse`, {}),
    cancelQuote: (id: string) => call<QuoteDetailDto>("POST", `/quotes/${id}/cancel`, {}),
    correctQuote: (id: string) => call<QuoteDetailDto>("POST", `/quotes/${id}/correct`, {}),
    quotePdf: (id: string) => blob(`/quotes/${id}/pdf`),
    // Envoi au client (T2.2 étape 2) : préparé ici, parti seulement après `approveAction` puis 5 s.
    // Dossiers administratifs (T3.3 étape 2, dirigeant seul) : le lien et ses envois passent par les actions à valider.
    pieceLists: () => call<PieceListDto[]>("GET", "/piece-lists"),
    createPieceList: (w: PieceListWrite) => call<{ id: string }>("POST", "/piece-lists", w),
    updatePieceList: (id: string, w: PieceListWrite) => call<{ ok: true }>("PUT", `/piece-lists/${id}`, w),
    archivePieceList: (id: string) => call<{ ok: true }>("POST", `/piece-lists/${id}/archive`, {}),
    folders: (archived = false, clientId?: string, missionId?: string) =>
      call<FolderListItemDto[]>("GET", `/folders?archived=${archived ? "1" : "0"}${clientId ? `&clientId=${clientId}` : ""}${missionId ? `&missionId=${missionId}` : ""}`),
    fileReportToFolder: (missionId: string, reportId: string, pieceId: string) => call<{ fileId: string }>("POST", `/missions/${missionId}/reports/${reportId}/file-to-folder`, { pieceId }),
    folder: (id: string) => call<FolderDto>("GET", `/folders/${id}`),
    openFolder: (req: FolderOpenRequest) => call<FolderDto>("POST", "/folders", req),
    addFolderPiece: (id: string, item: PieceItem) => call<{ id: string }>("POST", `/folders/${id}/pieces`, item),
    removeFolderPiece: (id: string, pieceId: string) => call<{ ok: true }>("POST", `/folders/${id}/pieces/${pieceId}/remove`, {}),
    decidePiece: (id: string, pieceId: string, req: PieceDecisionRequest) => call<{ ok: true }>("POST", `/folders/${id}/pieces/${pieceId}/decision`, req),
    folderFile: (id: string, fileId: string) => blob(`/folders/${id}/files/${fileId}`),
    folderZip: (id: string) => blob(`/folders/${id}/zip`),
    signFolderFile: (id: string, fileId: string) => call<{ documentId: string }>("POST", `/folders/${id}/files/${fileId}/sign`, {}),
    recheckFolderFile: (id: string, fileId: string) => call<{ ok: true }>("POST", `/folders/${id}/files/${fileId}/recheck`, {}),
    eraseFolderFile: (id: string, fileId: string) => call<{ ok: true }>("POST", `/folders/${id}/files/${fileId}/erase`, {}),
    archiveFolder: (id: string) => call<{ ok: true }>("POST", `/folders/${id}/archive`, {}),
    newFolderLink: (id: string) => call<{ expiresAt: string }>("POST", `/folders/${id}/link`, {}),
    revokeFolderLink: (id: string) => call<{ ok: true }>("POST", `/folders/${id}/link/revoke`, {}),
    folderLink: (id: string) => call<FolderLinkDto>("GET", `/folders/${id}/link`),
    depotEmailDraft: (id: string) => call<DepotEmailDraft>("GET", `/folders/${id}/email-draft`),
    prepareDepotEmail: (id: string, req: DepotEmailRequest) => call<{ actionId: string; payloadSha256: string }>("POST", `/folders/${id}/email`, req),
    // Documents importés à signer (T3.3) : la pose de la signature ne part qu'après le bandeau de 5 s de l'écran.
    importDocument: (pdf: Blob, title: string, clientId: string | null) =>
      postPdf<ExternalDocumentDto>("/documents", pdf, { "x-document-title": encodeURIComponent(title), ...(clientId ? { "x-client-id": clientId } : {}) }),
    documents: (archived = false, q = "") => call<ExternalDocumentListItemDto[]>("GET", `/documents?archived=${archived ? "1" : "0"}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ""}`),
    document: (id: string) => call<ExternalDocumentDto>("GET", `/documents/${id}`),
    documentFile: (id: string, seq: number) => blob(`/documents/${id}/versions/${seq}/file`),
    signDocument: (id: string, req: DocumentSignRequest) => call<{ seq: number; sha256: string; folder?: string }>("POST", `/documents/${id}/sign`, req),
    archiveDocument: (id: string) => call<void>("POST", `/documents/${id}/archive`, {}),
    documentEmailDraft: (id: string) => call<DocumentEmailDraft>("GET", `/documents/${id}/email-draft`),
    prepareDocumentEmail: (id: string, req: DocumentEmailRequest) => call<DocumentEmailResponse>("POST", `/documents/${id}/email`, req),
    quoteEmailDraft: (id: string) => call<QuoteEmailDraft>("GET", `/quotes/${id}/email-draft`),
    prepareQuoteEmail: (id: string, req: QuoteEmailRequest) => call<QuoteEmailResponse>("POST", `/quotes/${id}/email`, req),
    // Dictée d'un devis (T2.2 étape 2) : crée un brouillon, rien ne part.
    // Factures et avoirs (T2.3, ADR-028) : dirigeant seulement.
    invoiceSettings: () => call<InvoiceSettingsDto>("GET", "/invoice-settings"),
    saveInvoiceSettings: (settings: InvoiceSettings) => call<InvoiceSettingsDto>("PUT", "/invoice-settings", settings),
    setCounterStart: (lastNumber: number) => call<InvoiceSettingsDto>("POST", "/invoice-settings/counter-start", { lastNumber }),
    invoices: async () => (await call<{ invoices: InvoiceListItemDto[] }>("GET", "/invoices")).invoices,
    invoice: (id: string) => call<InvoiceDetailDto>("GET", `/invoices/${id}`),
    /** Relances d'impayés (T2.5) : « Ne plus relancer cette facture » / « Reprendre les relances ». */
    setRemindersStopped: (id: string, stopped: boolean) => call<void>("PUT", `/invoices/${id}/reminders`, { stopped }),
    /** Relances dues qui attendent l'adresse email du client (carte d'accueil). */
    remindersMissingEmail: () => call<RemindersMissingEmail>("GET", "/reminders/missing-email"),
    createInvoice: (input: InvoiceDraftInput) => call<InvoiceDetailDto>("POST", "/invoices", input),
    invoiceFromQuote: (quoteId: string) => call<InvoiceDetailDto>("POST", `/quotes/${quoteId}/invoice`, {}),
    saveInvoice: (id: string, input: InvoiceDraftInput) => call<InvoiceDetailDto>("PUT", `/invoices/${id}`, input),
    /** Facture d'acompte (T2.3 étape 2) : brouillon sur un devis accepté, puis son mode (prévu, pourcentage, montant). */
    depositFromQuote: (quoteId: string) => call<InvoiceDetailDto>("POST", `/quotes/${quoteId}/deposit-invoice`, {}),
    saveDeposit: (id: string, input: DepositDraftInput) => call<InvoiceDetailDto>("PUT", `/invoices/${id}`, input),
    discardInvoice: (id: string) => call<void>("POST", `/invoices/${id}/discard`, {}),
    issueInvoice: (id: string, seen: IssueRequest) => call<InvoiceDetailDto>("POST", `/invoices/${id}/issue`, seen),
    creditNote: (id: string, req: CreditNoteRequest) => call<InvoiceDetailDto>("POST", `/invoices/${id}/credit-notes`, req),
    correctInvoice: (id: string) => call<InvoiceDetailDto>("POST", `/invoices/${id}/correct`, {}),
    recordPayment: (id: string, req: PaymentRequest) => call<InvoiceDetailDto>("POST", `/invoices/${id}/payments`, req),
    cancelPayment: (id: string, paymentId: string) => call<InvoiceDetailDto>("POST", `/invoices/${id}/payments/${paymentId}/cancel`, {}),
    invoicePdf: (id: string) => blob(`/invoices/${id}/pdf`),
    /** Envoi par la plateforme officielle (T2.4 étape 3b) : vérification à blanc avant « Émettre », puis envoi à la main. */
    einvoiceCheck: (id: string, seen: IssueRequest) => call<EinvoiceCheck>("POST", `/invoices/${id}/einvoice-check`, seen),
    einvoiceSend: (id: string) => call<{ ok: true }>("POST", `/invoices/${id}/einvoice/send`, {}),

    /** Analyse d'activité (T2.6, dirigeant seul) : chiffres calculés par le serveur, export, constats au clic. */
    analytics: (from: string, to: string) => call<AnalyticsDto>("GET", `/analytics?from=${from}&to=${to}`),
    analyticsExport: (format: "pdf" | "csv", from: string, to: string) => blob(`/analytics/export.${format}?from=${from}&to=${to}`),
    expenses: (from: string, to: string) => call<ExpenseRegisterDto>("GET", `/expenses?from=${from}&to=${to}`),
    addExpense: (body: EntryInput) => call<{ id: string }>("POST", "/expenses/entries", body),
    deleteExpense: (id: string) => call<void>("DELETE", `/expenses/entries/${id}`),
    classifyExpense: (source: ExpenseSource, id: string, body: ClassifyInput) => call<{ ok: true }>("PUT", `/expenses/${source}/${id}/classification`, body),
    linkExpense: (body: LinkInput) => call<{ ok: true }>("POST", "/expenses/links", body),
    unlinkExpense: (bankLineId: string) => call<void>("DELETE", `/expenses/links/${bankLineId}`),
    expensesExport: (from: string, to: string) => blob(`/analytics/export-frais.csv?from=${from}&to=${to}`),
    analyticsInsights: (from: string, to: string) => call<{ insights: ActivityInsight[] | null; stale: boolean }>("GET", `/analytics/insights?from=${from}&to=${to}`),
    analyzeMonth: (from: string, to: string) => call<{ status: InsightsStatus; insights?: ActivityInsight[] }>("POST", "/analytics/insights", { from, to }),
    /** Mes chiffres (T2.4) : livre des recettes, déclaration URSSAF, seuils. */
    microLedger: (year?: number) => call<LedgerDtoOut>("GET", `/micro/receipts${year ? `?year=${year}` : ""}`),
    addReceipt: (input: ReceiptInputDto) => call<{ id: string }>("POST", "/micro/receipts", input),
    cancelReceipt: (id: string) => call<void>("POST", `/micro/receipts/${id}/cancel`, {}),
    ledgerExport: (format: "pdf" | "csv", year: number) => blob(`/micro/receipts/export.${format}?year=${year}`),
    microDeclaration: (periodStart?: string) => call<DeclarationDtoOut>("GET", `/micro/declaration${periodStart ? `?period=${periodStart}` : ""}`),
    declare: (periodStart: string) => call<DeclarationDtoOut>("POST", "/micro/declarations", { periodStart }),
    microThresholds: (year?: number) => call<ThresholdsDtoOut>("GET", `/micro/thresholds${year ? `?year=${year}` : ""}`),
    // Ma banque (T2.4 étape 2) : le fichier est envoyé en base64 pour l'aperçu, rien n'est gardé avant « Importer ».
    bankAccounts: () => call<BankAccountsDto>("GET", "/bank/accounts"),
    createBankAccount: (name: string) => call<{ id: string }>("POST", "/bank/accounts", { name, last4: null }),
    bankPreview: (accountId: string, fileBase64: string, mapping?: CsvMapping | null) =>
      call<ImportPreviewDto>("POST", "/bank/imports/preview", { accountId, fileBase64, ...(mapping !== undefined ? { mapping } : {}) }),
    bankImport: (req: ImportCommitRequest) => call<{ importId: string; added: number; skipped: number }>("POST", "/bank/imports", req),
    bankImports: () => call<BankImportsDto>("GET", "/bank/imports"),
    withdrawBankImport: (id: string) => call<void>("POST", `/bank/imports/${id}/withdraw`, {}),
    bankToMatch: () => call<ToMatchListDto>("GET", "/bank/to-match"),
    matchBankLine: (lineId: string, choice: MatchChoiceDto) => call<{ matchId: string }>("POST", `/bank/lines/${lineId}/match`, choice),
    unmatchBank: (matchId: string) => call<void>("POST", `/bank/matches/${matchId}/cancel`, {}),
    urssafPaid: (declarationId: string) => call<{ matchId: string }>("POST", "/bank/urssaf-paid", { declarationId }),
    vatPaid: (paidUntil: string) => call<{ matchId: string }>("POST", "/bank/vat-paid", { paidUntil }),
    bankAvailable: () => call<AvailableResponseDto>("GET", "/bank/available"),
    // Factures électroniques (T2.4 étape 3a) : activation, factures reçues, statuts envoyés 5 s après le clic.
    einvoiceStatus: () => call<EinvoiceStatusDto>("GET", "/einvoice/status"),
    einvoiceActivate: () => call<ActivationResponse>("POST", "/einvoice/activation", {}),
    einvoiceDirectory: () => call<void>("POST", "/einvoice/directory", {}),
    // « Mes déclarations » (T2.4 étape 3c).
    einvoiceReports: () => call<ReportsOverviewDto>("GET", "/einvoice/reports"),
    retryReport: (id: string) => call<void>("POST", `/einvoice/reports/${id}/retry`, {}),
    setVatPeriod: (vatPeriod: "MENSUELLE" | "TRIMESTRIELLE") => call<void>("PUT", "/settings/vat-period", { vatPeriod }),
    einvoiceRefresh: () => call<{ ok: true }>("POST", "/einvoice/refresh", {}),
    einvoiceDisconnect: () => call<void>("POST", "/einvoice/disconnect", {}),
    receivedInvoices: () => call<ReceivedInvoiceListDto>("GET", "/received-invoices"),
    receivedInvoice: (id: string) => call<ReceivedInvoiceDetailDto>("GET", `/received-invoices/${id}`),
    receivedInvoicePdf: (id: string) => blob(`/received-invoices/${id}/pdf`),
    sendReceivedStatus: (id: string, body: StatusRequestBody) => call<StatusRequestResponse>("POST", `/received-invoices/${id}/status`, body),
    cancelReceivedStatus: (id: string) => call<void>("POST", `/received-invoices/${id}/status/cancel`, {}),
    unblockReceivedStatus: (id: string) => call<void>("POST", `/received-invoices/${id}/status/unblock`, {}),
    invoiceEmailDraft: (id: string) => call<InvoiceEmailDraft>("GET", `/invoices/${id}/email-draft`),
    prepareInvoiceEmail: (id: string, req: QuoteEmailRequest) => call<QuoteEmailResponse>("POST", `/invoices/${id}/email`, req),

    dictateText: (text: string, suggestionId?: string) => call<DictationResponse>("POST", "/quotes/dictation", suggestionId ? { text, suggestionId } : { text }),
    dictateAudio: async (audio: Blob, seconds: number, suggestionId?: string): Promise<DictationResponse> => {
      const token = storage.getItem(TOKEN_KEY);
      let res: Response;
      try {
        res = await fetch(`${baseUrl}/quotes/dictation/audio${suggestionId ? `?suggestionId=${encodeURIComponent(suggestionId)}` : ""}`, {
          method: "POST",
          headers: { "content-type": audio.type || "audio/webm", "x-audio-seconds": String(seconds), ...(token ? { authorization: `Bearer ${token}` } : {}) },
          body: audio,
        });
      } catch {
        throw new ApiError(0, "RESEAU");
      }
      if (res.status === 401 && token) storage.removeItem(TOKEN_KEY);
      const data: unknown = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, typeof data === "object" && data !== null && "error" in data ? String(data.error) : "ERREUR");
      return data as DictationResponse;
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

/** Devis (T2.2) : un message précis par refus du serveur. */
const QUOTE_MESSAGES: Record<string, string> = {
  CLIENT_INTROUVABLE: "Ce client n'existe plus. Choisissez-en un autre.",
  ARTICLE_INTROUVABLE: "Un article de ce devis n'existe plus dans votre catalogue.",
  TOTAL_TROP_GRAND: "Le total de ce devis est trop grand.",
  PAS_UN_BROUILLON: "Ce devis est déjà signé : il ne se modifie plus.",
  CORRECTION: "Ce brouillon corrige un devis signé : il ne peut pas être supprimé.",
  STATUT_INCOMPATIBLE: "Ce n'est plus possible pour ce devis. Rechargez la liste.",
  STOCK_HORS_BORNES: "Quantité trop grande pour votre stock : l'accord n'a pas été enregistré.",
  DEVIS_CHANGE: "Le devis a changé depuis cet aperçu (modification ou nouveau taux). Relisez-le avant de signer : rien n'a été signé.",
  SIGNATURE_MANQUANTE: "Enregistrez d'abord votre signature.",
  TAUX_A_CONFIRMER: "Confirmez d'abord vos taux.",
  TVA_INDISPONIBLE: "Un taux de TVA de ce devis n'existe pas dans votre territoire.",
  SANS_CLIENT: "Choisissez d'abord le client.",
  CLIENT_ANONYMISE: "Ce client a été anonymisé : sa fiche ne change plus et rien ne lui est envoyé.",
  SANS_LIGNE: "Ajoutez au moins une ligne.",
  IDENTITE_MANQUANTE: "Complétez d'abord les informations de votre entreprise.",
  PAS_ENVOYABLE: "Seul un devis signé peut être envoyé au client.",
  ENVOI_EN_COURS: "Un envoi de ce devis est déjà en cours. Attendez qu'il soit parti.",
  FACTURE_EXISTE: "Ce devis a une facture : il ne s'annule plus. Faites plutôt un avoir sur la facture.",
  DICTEE_INCOMPRISE: "Timbak n'a pas compris. Réessayez en citant les articles de votre catalogue.",
  DICTEE_EN_PAUSE: "La dictée est en pause jusqu'au mois prochain. Vous pouvez créer votre devis à la main.",
  DICTEE_INDISPONIBLE: "La dictée n'est pas disponible pour l'instant. Vous pouvez créer votre devis à la main.",
  TROP_LONG: "Enregistrement trop long : 5 minutes au plus.",
  PAS_UN_AUDIO: "Cet enregistrement n'a pas pu être lu. Réessayez.",
};

/** Factures (T2.3) : mêmes codes que les devis pour certains, avec des mots de facture. */
const INVOICE_MESSAGES: Record<string, string> = {
  PAS_UN_BROUILLON: "Cette facture est déjà émise : elle ne se modifie plus. Une correction passe par un avoir.",
  FACTURE_CHANGEE: "La facture a changé depuis cet aperçu (modification ou nouveau taux). Relisez-la : rien n'a été émis.",
  PAS_UNE_FACTURE_EMISE: "Ce n'est possible que sur une facture émise.",
  QUANTITE_TROP_GRANDE: "Quantité trop grande : on ne peut pas reprendre plus que ce qui reste sur la facture.",
  RIEN_A_CREDITER: "Tout est déjà repris par des avoirs sur cette facture.",
  DEVIS_DEJA_FACTURE: "Ce devis a déjà une facture en cours.",
  SOLDE_DEJA_EMIS: "La facture de solde de ce devis est déjà émise : plus d'acompte possible.",
  ACOMPTE_TROP_GRAND: "Cet acompte dépasse ce qui reste à demander sur le devis.",
  ACOMPTE_NON_PREVU: "Le devis ne prévoit pas d'acompte : choisissez un pourcentage ou un montant.",
  ACOMPTES_SUPERIEURS: "Les acomptes déjà facturés dépassent le montant des travaux : rien n'a été émis.",
  ACOMPTE_DEJA_DEDUIT: "Cet acompte est déjà déduit d'une facture de solde. Faites d'abord un avoir sur la facture de solde.",
  AVOIR_TOTAL_SEULEMENT: "Une facture d'acompte s'annule en entier : choisissez « Toute la facture ».",
  DEVIS_PAS_ACCEPTE: "Seul un devis accepté par le client peut être facturé.",
  NUMEROTATION_DEJA_COMMENCEE: "La numérotation de cette année a déjà commencé : le numéro de départ ne se change plus.",
  TOTAL_TROP_GRAND: "Le total de cette facture est trop grand.",
  ARTICLE_INTROUVABLE: "Un article de cette facture n'existe plus dans votre catalogue.",
  PAIEMENT_INTROUVABLE: "Ce paiement est introuvable.",
  PAIEMENT_DEJA_ANNULE: "Ce paiement est déjà annulé.",
  REMBOURSEMENT_A_ANNULER: "Ce paiement a été remboursé au client : annulez d'abord le remboursement dans « Mes recettes ».",
  POINTE_SUR_RELEVE: "Ce paiement est pointé sur votre relevé : annulez d'abord son pointage dans « Ma banque ».",
  STOCK_HORS_BORNES: "Quantité trop grande pour votre stock : rien n'a été émis.",
  CLIENT_INCOMPLET: "Complétez d'abord la fiche du client (adresse, particulier ou professionnel).",
  TVA_NUMERO_MANQUANT: "Ajoutez d'abord votre numéro de TVA dans les réglages des factures.",
  CAPITAL_MANQUANT: "Ajoutez d'abord le capital de votre société dans les réglages des factures.",
  TAUX_NON_CONFIRMES: "Confirmez d'abord vos taux de TVA.",
  AUCUNE_LIGNE: "Ajoutez au moins une ligne.",
  DATE_TRAVAUX_INVALIDE: "La date des travaux ou de la vente ne peut être ni dans le futur, ni il y a plus d'un an.",
  PAS_ENVOYABLE: "Seule une facture ou un avoir émis peut être envoyé au client.",
  ENVOI_EN_COURS: "Un envoi de cette facture est déjà en cours. Attendez qu'il soit parti.",
  NON_BRANCHEE: "Activez d'abord la réception et l'envoi par la plateforme officielle (« Factures reçues »).",
  CLIENT_HORS_ANNUAIRE: "Ce client ne reçoit pas encore par la plateforme : envoyez-la par email.",
  DEJA_DEPOSEE: "Cette facture est déjà partie par la plateforme.",
  FACTURE_ANNULEE: "Cette facture est annulée par un avoir : elle ne part pas par la plateforme.",
  EN_COURS: "Un envoi par la plateforme est déjà en cours pour cette facture.",
};

const MICRO_MESSAGES: Record<string, string> = {
  TAUX_REQUIS: "Choisissez le taux de TVA de cette recette.",
  TAUX_NON_CONFIRME: "Ce taux de TVA ne fait pas partie de vos taux confirmés.",
  TAUX_INTERDIT: "Vous ne facturez pas la TVA : pas de taux à choisir.",
  DATE_FUTURE: "La date ne peut pas être dans le futur.",
  DEJA_ANNULEE: "Cette écriture est déjà annulée.",
  DEJA_DECLAREE: "Cette période est déjà notée comme déclarée.",
  PERIODE_NON_TERMINEE: "Vous pourrez déclarer cette période une fois qu'elle sera terminée.",
  TAUX_MANQUANT: "Un taux manque pour cette période : vérifiez vos taux.",
  REGLAGES_INCOMPLETS: "Dites-nous d'abord à quel rythme vous déclarez à l'URSSAF.",
  REMBOURSEMENT_TROP_GRAND: "Ce remboursement dépasse ce que le client a payé.",
  PAS_MICRO: "Cet écran est réservé aux micro-entreprises.",
};

/** Missions et Mode Terrain (T3.1). */
const MISSION_MESSAGES: Record<string, string> = {
  FERMEE: "Cette fiche est close : rouvrez-la pour la modifier.",
  TRANSITION_INTERDITE: "Ce changement n'est plus possible : la fiche a changé entre-temps.",
  SALARIE_INVALIDE: "Un des salariés choisis n'est plus actif. Rechargez la liste.",
  LIEN_INVALIDE: "Ce client ou ce devis est introuvable.",
  TROP_GROS: "Fichier trop lourd.",
  TROP_LONG: "Vocal trop long : 2 minutes au plus.",
  PHOTO_TROP_GRANDE: "Photo trop grande.",
  FICHIER_INVALIDE: "Ce fichier n'a pas pu être envoyé.",
  TROP_D_ENVOIS: "Trop d'envois d'un coup, réessayez dans un moment.",
  DEJA_DECIDEE: "Cette carte a déjà été traitée. La fiche est à jour.",
  STATUT_IMPOSSIBLE: "Ce changement n'est plus possible : la fiche a changé entre-temps.",
  DEJA_RELANCE: "Un nouvel essai a déjà été demandé pour ce vocal.",
  PAS_EN_ECHEC: "Ce vocal est déjà en cours ou mis par écrit.",
};

/** Ma banque (T2.4 étape 2) : un message par refus, sans mot technique. */
const BANK_MESSAGES: Record<string, string> = {
  TROP_DE_LIGNES: "Ce fichier contient plus de 5000 opérations : exportez une période plus courte, par exemple un mois.",
  TROP_LONG: "Relevé trop long : 10 pages et 5 Mo au plus. Importez un mois à la fois, ou le fichier CSV de votre banque.",
  PAS_UN_PDF: "Ce fichier n'a pas pu être ouvert. Choisissez le fichier de votre banque (CSV, OFX ou PDF).",
  PAS_UN_RELEVE: "Ce fichier ne ressemble pas à un relevé de compte.",
  PLUSIEURS_COMPTES: "Ce fichier contient plusieurs comptes : exportez-en un seul à la fois.",
  ILLISIBLE: "Ce relevé n'a pas pu être lu. Essayez le fichier CSV de votre banque.",
  INDISPONIBLE: "La lecture des relevés PDF n'est pas disponible pour l'instant. Importez le fichier CSV de votre banque.",
  BUDGET: "La lecture des relevés PDF est en pause jusqu'au mois prochain. Le fichier CSV de votre banque reste possible.",
  PLAFOND: "La lecture des relevés PDF est en pause jusqu'au mois prochain. Le fichier CSV de votre banque reste possible.",
  RIEN_A_IMPORTER: "Rien de nouveau dans ce fichier : tout est déjà importé.",
  RELEVE_PAS_JUSTE: "Le relevé ne tombe pas juste : vérifiez les lignes avant d'importer.",
  HORS_PERIODE: "Une opération est en dehors de la période du relevé, ou dans le futur.",
  AUCUNE_LIGNE: "Aucune opération lue dans ce fichier.",
  DATE_FUTURE: "La date ne peut pas être dans le futur.",
  LIGNES_POINTEES: "Une opération de ce relevé est déjà pointée : annulez d'abord son pointage.",
  LIGNES_RELIEES: "Une opération de ce relevé est reliée à un de vos frais : déliez-la d'abord dans Mes frais.",
  DEJA_RETIRE: "Ce relevé est déjà retiré.",
  DEJA_POINTEE: "Cette opération est déjà pointée.",
  MAUVAIS_SENS: "Ce choix ne correspond pas au sens de l'opération (entrée ou sortie).",
  FACTURE_INTROUVABLE: "Cette facture n'est plus à payer.",
  MONTANT_INVALIDE: "Montant trop grand : il dépasse le reste à payer ou l'opération.",
  PAIEMENT_INTROUVABLE: "Ce paiement n'existe plus.",
  PAIEMENT_DEJA_POINTE: "Ce paiement est déjà relié à une autre opération.",
  MONTANT_DIFFERENT: "Le paiement noté n'a pas le même montant que l'opération.",
  DECLARATION_INTROUVABLE: "Cette période n'est pas notée comme déclarée.",
  DECLARATION_DEJA_PAYEE: "Cette période est déjà notée payée.",
  RECETTE_REFUSEE: "Cette recette ne peut pas être ajoutée sans facture.",
  DEJA_ANNULE: "Ce pointage est déjà annulé.",
  REMBOURSEMENT_A_ANNULER: "Ce paiement a été remboursé au client : annulez d'abord le remboursement dans « Mes recettes ».",
};

/** Mes frais (T2.6 étape 2) : un message par refus, sans mot technique. */
const EXPENSE_MESSAGES: Record<string, string> = {
  INTROUVABLE: "Ce frais n'existe plus. Rechargez la liste.",
  DEJA_POINTEE: "Cette opération est déjà pointée dans Ma banque : elle n'est pas un frais.",
  TVA_REQUISE: "Choisissez la TVA de ce frais (ou « je ne sais pas »).",
  TVA_INVALIDE: "Ce choix de TVA ne convient pas à ce frais.",
  TAUX_INCONNU: "Ce taux de TVA n'existe pas à cette date dans votre territoire. Choisissez-en un autre.",
  MONTANTS_REQUIS: "Cette facture n'a pas pu être lue : indiquez son montant payé.",
  MONTANTS_INTERDITS: "Le montant de cette facture est déjà connu.",
  DEJA_RELIEE: "Ce paiement est déjà relié à un autre frais.",
  MONTANTS_DIFFERENTS: "Les deux montants ne sont pas les mêmes : ce n'est pas le même paiement.",
  AVOIR: "Un avoir ne se relie pas à une sortie d'argent.",
  RELIEE: "Ce frais est relié à une sortie bancaire : déliez-le d'abord.",
};

/** Factures reçues (T2.4 étape 3a) : un message par refus, sans mot technique. */
const EINVOICE_MESSAGES: Record<string, string> = {
  PAS_REFUSE: "Cette déclaration est déjà repartie.",
  FRANCHISE_TVA: "Vous ne facturez pas la TVA : rien à préciser.",
  TAUX_A_CONFIRMER: "Confirmez d'abord vos taux.",
  DEJA_ACTIVE_AILLEURS: "Cette entreprise est déjà activée dans Timbak, sur un autre compte. Contactez-nous si ce n'est pas vous.",
  ACTIVATION_EN_COURS: "Une activation est déjà en cours : terminez-la dans la page ouverte, ou réessayez dans 10 minutes.",
  TROP_D_ESSAIS: "Trop d'essais aujourd'hui. Réessayez demain.",
  PLAFOND_DU_JOUR: "Trop d'activations aujourd'hui chez Timbak. Réessayez demain.",
  DEJA_ACTIVE: "Vos factures électroniques sont déjà activées.",
  SIRET_A_COMPLETER: "Vérifiez d'abord le SIRET de votre entreprise.",
  SIRET_CHANGE: "Le SIRET de votre entreprise a changé depuis l'activation. Contactez-nous pour brancher le nouveau.",
  EMAIL_A_CONFIRMER: "Confirmez d'abord votre adresse email.",
  INDISPONIBLE: "Les factures électroniques ne sont pas disponibles pour l'instant.",
  TROP_TOT: "Déjà actualisé il y a moins d'une minute.",
  AUCUN_BRANCHEMENT: "Activez d'abord vos factures électroniques.",
  A_RECONNECTER: "Votre accès à la plateforme officielle a expiré : reconnectez-vous.",
  PLATEFORME_INDISPONIBLE: "La plateforme officielle ne répond pas. Réessayez dans quelques minutes.",
  OCCUPE: "Une actualisation est en cours. Réessayez dans un instant.",
  FILE_INDISPONIBLE: "Timbak ne peut pas envoyer pour l'instant : rien n'est parti. Réessayez dans un instant.",
  EN_COURS: "Un envoi est déjà en cours pour cette facture.",
  NON_PERMIS: "Ce n'est plus possible pour cette facture. Rechargez la liste.",
  TROP_TARD: "Trop tard, c'est déjà parti.",
};

/** Planning (T4.1) : un message par refus, sans mot technique. */
const PLANNING_MESSAGES: Record<string, string> = {
  ADRESSE_REFUSEE: "Cette adresse n'est pas une adresse d'agenda Google ou Outlook. Copiez l'adresse secrète donnée par votre agenda.",
  TROP_D_AGENDAS: "Vous avez déjà 3 agendas. Retirez-en un pour en ajouter un autre.",
  TROP_TOT: "Déjà actualisé il y a moins d'une minute.",
  INTROUVABLE: "Cet agenda a déjà été retiré. Rechargez la page.",
};

/** Lien de demande du dirigeant (T4.1 étape 2). */
/** Adresse de transfert des emails (T4.1 PR 2b) : `address` null = pas encore créée ou coupée. */
export interface InboundAddressView {
  available: boolean;
  address: string | null;
  senders: string[];
}

export interface RequestLinkView {
  available: boolean;
  active: boolean;
  url: string | null;
}

/** Message simple pour le dirigeant ou le salarié, sans jargon. */
export function errorMessage(error: unknown, context: "connexion" | "acces" | "general" | "facture" | "chiffres" | "banque" | "recues" | "frais" | "missions" | "planning" = "general"): string {
  if (!(error instanceof ApiError)) return "Une erreur est survenue. Réessayez.";
  if (error.code === "ACCES_SUSPENDU") return "Accès suspendu.";
  if (context === "planning" && PLANNING_MESSAGES[error.code]) return PLANNING_MESSAGES[error.code]!;
  if (context === "missions" && MISSION_MESSAGES[error.code]) return MISSION_MESSAGES[error.code]!;
  if (context === "frais" && EXPENSE_MESSAGES[error.code]) return EXPENSE_MESSAGES[error.code]!;
  if (context === "recues" && EINVOICE_MESSAGES[error.code]) return EINVOICE_MESSAGES[error.code]!;
  if (context === "banque" && BANK_MESSAGES[error.code]) return BANK_MESSAGES[error.code]!;
  if (context === "facture" && INVOICE_MESSAGES[error.code]) return INVOICE_MESSAGES[error.code]!;
  if (context === "chiffres" && MICRO_MESSAGES[error.code]) return MICRO_MESSAGES[error.code]!;
  if (error.status === 0) return "Impossible de joindre Timbak. Vérifiez votre connexion internet.";
  if (error.status === 429 && error.code !== "DICTEE_EN_PAUSE") return "Trop d'essais. Réessayez dans un quart d'heure.";
  if (error.status === 401 && context === "connexion") return "Le code n'est pas bon ou a expiré. Demandez-en un nouveau.";
  if (error.status === 401 && context === "acces")
    return "Ce code d'accès n'est pas bon ou a expiré. Demandez-en un nouveau à votre responsable.";
  if (error.code === "UNITE_ENTIERE") return "Cette unité se compte en nombres entiers.";
  if (error.code === "TVA_INDISPONIBLE") return "Ce taux de TVA n'existe pas dans votre territoire. Choisissez-en un autre.";
  if (error.code === "CATALOGUE_PLEIN") return "Votre catalogue compte déjà 500 fiches. Retirez-en une pour en ajouter.";
  if (error.code === "ARTICLE_RETIRE") return "Cet article a été retiré du catalogue : rien n'a été enregistré.";
  if (error.code === "SOLDE_HORS_BORNES") return "Quantité trop grande : rien n'a été enregistré.";
  const quote = QUOTE_MESSAGES[error.code];
  if (quote) return quote;
  if (error.status === 400) return "Vérifiez les informations saisies.";
  if (error.code === "NOM_EN_DOUBLE") return "Ce nom existe déjà dans votre catalogue.";
  if (error.code === "TYPE_FIGE") return "Cet article a déjà du stock enregistré : son type et son unité ne changent plus.";
  if (error.status === 404) return "Introuvable. Il a peut-être été retiré.";
  if (error.status === 409) return "Les taux viennent de changer. Vérifiez la nouvelle liste avant de confirmer.";
  return "Une erreur est survenue. Réessayez.";
}
