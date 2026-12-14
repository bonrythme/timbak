export { createDb, type DbHandle } from "./client.js";
export { withOrgContext, type Db, type ContextRole, type OrgContext, type Role, type Tx } from "./org-context.js";
export * from "./schema/index.js";
export {
  createSession,
  redeemPairingCode,
  requestLoginCode,
  resolveSession,
  signup,
  verifyLoginCode,
  type Identity,
  type ResolvedSession,
} from "./auth-store.js";
export * from "./pending-actions.js";
export { countActiveFieldUsers, listAiUsageSince, recordAiUsage, type AiUsageInput, type AiUsageRow } from "./ai-usage.js";
export {
  createCatalogItem,
  getCatalogItem,
  issueStock,
  listCatalog,
  listStockMovements,
  recordStockMovement,
  releaseStock,
  reserveStock,
  searchStockArticles,
  setCatalogItemArchived,
  updateCatalogItem,
  type CatalogRow,
  type RecordMovementError,
  type StockMovementRow,
  type StockSource,
} from "./catalog.js";
export {
  acceptQuote,
  cancelQuote,
  correctQuote,
  createClient,
  createDraft,
  deleteDraft,
  getClient,
  getQuote,
  getQuotePdf,
  getQuoteSettings,
  orgTerritory,
  orgToday,
  listClients,
  listQuotes,
  lockOrder,
  lastQuoteEmail,
  putQuoteSettings,
  recordQuoteEmailed,
  QuoteStockError,
  refuseQuote,
  saveDraft,
  setClientArchived,
  signQuote,
  updateClient,
  vatContext,
  type DraftError,
  type FollowUpError,
  type SignDeps,
  type SignError,
  type VatContext,
} from "./quotes.js";
export { getQuoteEmailDraft, prepareQuoteEmail, type QuoteEmailError } from "./quote-email.js";
export {
  correctInvoice,
  createInvoiceDraft,
  deleteInvoiceDraft,
  draftFromQuote,
  getInvoice,
  getInvoicePdf,
  InvoiceStockError,
  issueBlockers,
  issueCreditNote,
  issueInvoice,
  listInvoices,
  liveInvoiceForQuote,
  lockInvoice,
  saveInvoiceDraft,
  type CreditError,
  type InvoiceDraftError,
  type IssueDeps,
  type IssueError,
} from "./invoices.js";
export { getInvoiceSettings, getInvoiceSettingsDto, putInvoiceSettings, setCounterStart } from "./invoice-settings.js";
export { cancelPayment, recordPayment, type PaymentError } from "./invoice-payments.js";
export { getInvoiceEmailDraft, prepareInvoiceEmail, recordInvoiceEmailed, type InvoiceEmailError } from "./invoice-email.js";
