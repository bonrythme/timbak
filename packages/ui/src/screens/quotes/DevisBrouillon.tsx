import {
  formatBasisPoints,
  formatCents,
  formatQtyNumber,
  lineTotalCents,
  parseEuros,
  parseQuantity,
  quoteTotals,
  QUOTE_LIMITS,
  STOCK_UNITS,
  UNIT_LABELS,
  type CatalogItemAdminDto,
  type ClientDto,
  type QuoteDetailDto,
  type QuoteDraftInput,
  type StockUnit,
  type VatCategoriesDto,
  type VatCategory,
} from "@timbak/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { localDraftNotice, saveLocalDraft } from "../../offline/drafts.js";
import { readThrough, useOnline, type OfflineSession } from "../../offline/session.js";
import { OfflineFull, type LocalDraft } from "../../offline/store.js";
import { Button } from "../../components/shadcn/button.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { priceInput, stockLabel, TONE_CLASS } from "../catalog/stock-label.js";
import { BottomActions, Message, Question, StepScreen } from "../onboarding/common.js";
import { ClientRapide } from "./ClientRapide.js";
import { DEPOSIT_CHOICES } from "./quote-label.js";

const selectClass = "min-h-12 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary";
const areaClass = "min-h-24 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4 text-base text-text-primary outline-none focus:border-accent-primary";

interface EditLine {
  key: string;
  catalogItemId: string | null;
  label: string;
  unit: StockUnit;
  qty: string;
  price: string;
  vatCategory: VatCategory;
}

type Parsed = { ok: true; qtyMilli: number; unitPriceCents: number } | { ok: false; error: string };

/** Lecture d'une ligne tapée : texte → entiers (aucun calcul à virgule). */
function parseLine(l: EditLine): Parsed {
  if (!l.label.trim()) return { ok: false, error: "Donnez une désignation." };
  const q = parseQuantity(l.qty, l.unit);
  if (typeof q !== "number") return { ok: false, error: q.error === "UNITE_ENTIERE" ? "Cette unité se compte en nombres entiers." : "Écrivez une quantité, par exemple 2 ou 1,5." };
  if (q < QUOTE_LIMITS.minQtyMilli) return { ok: false, error: "La quantité doit être plus grande que zéro." };
  const p = parseEuros(l.price);
  if (p === null) return { ok: false, error: "Écrivez le prix en euros, par exemple 90 ou 14,90." };
  if (p > QUOTE_LIMITS.maxUnitPriceCents) return { ok: false, error: "Un prix ne peut pas dépasser 1 000 000 €." };
  return { ok: true, qtyMilli: q, unitPriceCents: p };
}

type LineSource = Pick<QuoteDetailDto["lines"][number], "catalogItemId" | "label" | "unit" | "qtyMilli" | "unitPriceCents" | "vatCategory">;
const fromLines = (lines: LineSource[]): EditLine[] =>
  lines.map((l) => ({ key: crypto.randomUUID(), catalogItemId: l.catalogItemId, label: l.label, unit: l.unit, qty: formatQtyNumber(l.qtyMilli), price: priceInput(l.unitPriceCents), vatCategory: l.vatCategory }));

/**
 * Brouillon de devis (T2.2). Enregistré automatiquement (dernier enregistrement gagnant, ADR-008).
 * Les totaux affichés sont calculés par `quoteTotals` (`@timbak/shared`), le même code que le serveur (règle 4).
 * Un seul bouton principal : « Voir et signer ».
 */
/** Ce que la dictée a entendu (T2.2 étape 2) : montré à la première ouverture seulement, jamais conservé. */
export interface FromDictation {
  heard: string;
  unmatchedLines: number;
  clientHeard: string | null;
}

/** Mention ambre de l'écran : « Enregistré sur l'appareil… » est déjà dit par la ligne d'état, pas deux fois. */
function screenNotice(d: LocalDraft): string | null {
  const n = localDraftNotice(d);
  return n === "Enregistré sur l'appareil — sera envoyé au retour du réseau" ? null : n;
}

export function DevisBrouillon(props: {
  api: ApiClient;
  /** T3.2 : tout brouillon est écrit sur l'appareil puis synchronisé. */
  offline: OfflineSession;
  /** Version du serveur, si elle est connue (null : brouillon fait sur l'appareil, pas encore envoyé). */
  quote: QuoteDetailDto | null;
  /** Brouillon de l'appareil, s'il existe. */
  local: LocalDraft | null;
  fromDictation?: FromDictation | null;
  onPreview: (id: string) => void;
  onBack: () => void;
  /** Texte du retour quand le devis a été ouvert depuis un autre écran (« Retour à la demande »). */
  backLabel?: string | undefined;
  onDiscarded: () => void;
}) {
  const q0 = props.quote;
  const { offline } = props;
  const online = useOnline();
  // Saisie de départ : celle de l'appareil si elle n'est pas encore envoyée, sinon celle du serveur.
  const fromLocal = props.local !== null && (props.local.dirty || q0 === null);
  const start: QuoteDraftInput = fromLocal || !q0 ? props.local!.input : { clientId: q0.client?.id ?? null, site: q0.site, note: q0.note, validityDays: q0.validityDays, depositBp: q0.depositBp, lines: q0.lines };
  const localId = useRef(props.local?.localDraftId ?? q0?.localDraftId ?? crypto.randomUUID());
  const quoteIdRef = useRef<string | null>(props.local?.quoteId ?? q0?.id ?? null);
  const baseEditedAt = props.local ? props.local.baseEditedAt : (q0?.editedAt ?? null);
  const [notice, setNotice] = useState<string | null>(props.local ? screenNotice(props.local) : null);
  const [clients, setClients] = useState<ClientDto[]>(q0?.client ? [q0.client] : []);
  const [clientId, setClientId] = useState<string | null>(start.clientId);
  const [site, setSite] = useState(start.site ?? "");
  const [note, setNote] = useState(start.note ?? "");
  const [validity, setValidity] = useState(String(start.validityDays));
  const [depositBp, setDepositBp] = useState<number | null>(start.depositBp);
  const [lines, setLines] = useState<EditLine[]>(() => fromLines(start.lines));
  const [vatInfo, setVatInfo] = useState<VatCategoriesDto | null>(null);
  const [catalog, setCatalog] = useState<CatalogItemAdminDto[] | null>(null);
  const [picking, setPicking] = useState(false);
  const [search, setSearch] = useState("");
  const [newClient, setNewClient] = useState(false);
  const [saveState, setSaveState] = useState<"saved" | "saving" | "incomplete" | "error" | "local">(fromLocal ? "local" : "saved");
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [busy, setBusy] = useState(false);
  const dirty = useRef(false);
  const chain = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    // T3.2 : sans réseau, clients et taux gardés sur l'appareil.
    readThrough(offline, "clients", () => props.api.clients()).then(({ value: list }) => setClients((cur) => [...list, ...cur.filter((c) => !list.some((l) => l.id === c.id))]), () => undefined);
    readThrough(offline, "vat", () => props.api.vatCategories()).then(({ value }) => setVatInfo(value), () => setVatInfo(null));
  }, [props.api, offline]);

  const parsed = lines.map(parseLine);
  const validityDays = /^\d{1,3}$/.test(validity) ? Number(validity) : NaN;
  const validityOk = validityDays >= QUOTE_LIMITS.minValidityDays && validityDays <= QUOTE_LIMITS.maxValidityDays;
  const rates = useMemo(() => new Map((vatInfo?.options ?? []).map((o) => [o.category, o.rateBp])), [vatInfo]);
  const chargesVat = vatInfo?.chargesVat ?? q0?.chargesVat ?? true;

  /** Brouillon prêt à enregistrer, ou null tant qu'une ligne est incomplète. */
  function input(): QuoteDraftInput | null {
    if (!validityOk || parsed.some((p) => !p.ok)) return null;
    return {
      clientId,
      site: site.trim() || null,
      note: note.trim() || null,
      validityDays,
      depositBp,
      lines: lines.map((l, i) => {
        const p = parsed[i] as Extract<Parsed, { ok: true }>;
        return { catalogItemId: l.catalogItemId, label: l.label.trim(), unit: l.unit, qtyMilli: p.qtyMilli, unitPriceCents: p.unitPriceCents, vatCategory: l.vatCategory };
      }),
    };
  }

  /** Enregistre maintenant (les enregistrements partent l'un après l'autre, jamais en même temps). */
  function saveNow(): Promise<boolean> {
    const body = input();
    if (!body) {
      setSaveState("incomplete");
      return Promise.resolve(false);
    }
    dirty.current = false;
    setSaveState("saving");
    const p = chain.current.then(async () => {
      try {
        await saveLocalDraft(offline.store, { localDraftId: localId.current, quoteId: quoteIdRef.current, input: body, baseEditedAt }, Date.now());
      } catch (e) {
        setSaveState("error");
        setError(e instanceof OfflineFull ? "Trop de brouillons pas encore envoyés : retrouvez du réseau avant d'en faire d'autres." : "Ce brouillon n'a pas pu être gardé sur l'appareil.");
        return false;
      }
      offline.notify();
      // Un passage déjà en cours a pu partir avant cette saisie : un second passage l'envoie.
      for (let i = 0; i < 2; i++) {
        await offline.engine.run();
        const d = await offline.store.drafts.get(localId.current);
        if (!d || d.state !== "A_SYNCHRONISER" || d.attempts > 0) break;
      }
      return settle();
    });
    chain.current = p;
    return p;
  }

  /** Où en est le brouillon après le passage de synchronisation. */
  async function settle(): Promise<boolean> {
    let d = await offline.store.drafts.get(localId.current);
    if (!d) {
      // Version plus récente sur le serveur ou devis signé entre-temps : la saisie continue dans la copie.
      const copies = (await offline.store.drafts.list()).filter((x) => x.copyOf !== null && x.copyOf === quoteIdRef.current).sort((x, y) => y.editedAtLocal - x.editedAtLocal);
      d = copies[0] ?? null;
      if (!d) {
        setSaveState("error");
        return false;
      }
      localId.current = d.localDraftId;
    }
    quoteIdRef.current = d.quoteId;
    setNotice(screenNotice(d));
    if (d.state === "PAS_ENREGISTRE") {
      setSaveState("error");
      return false;
    }
    if (d.state === "SYNCHRONISE" && !d.dirty) {
      setSaveState((s) => (s === "saving" || s === "local" ? "saved" : s));
      setError(null);
      return true;
    }
    setSaveState("local");
    return false;
  }

  // Brouillon ouvert depuis l'appareil : un passage de synchronisation dit tout de suite où il en est.
  useEffect(() => {
    if (!props.local || !online) return;
    chain.current = chain.current.then(async () => {
      await offline.engine.run();
      return settle();
    });
  }, []);

  // Enregistrement automatique, 800 ms après la dernière frappe.
  useEffect(() => {
    if (!dirty.current) return;
    const t = setTimeout(() => void saveNow(), 800);
    return () => clearTimeout(t);
  }, [clientId, site, note, validity, depositBp, lines]);

  function touch<T>(set: (v: T) => void) {
    return (v: T) => {
      dirty.current = true;
      set(v);
    };
  }
  const updateLine = (key: string, patch: Partial<EditLine>) => touch(setLines)(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  function addFromCatalog(item: CatalogItemAdminDto) {
    touch(setLines)([...lines, { key: crypto.randomUUID(), catalogItemId: item.id, label: item.label, unit: item.unit, qty: "1", price: priceInput(item.unitPriceCents), vatCategory: item.vatCategory }]);
    setPicking(false);
    setSearch("");
  }

  function addFree() {
    const first = vatInfo?.options[0]?.category ?? "NORMAL";
    const vatCategory: VatCategory = vatInfo?.options.some((o) => o.category === "NORMAL") ? "NORMAL" : first;
    touch(setLines)([...lines, { key: crypto.randomUUID(), catalogItemId: null, label: "", unit: "FORFAIT", qty: "1", price: "", vatCategory }]);
  }

  async function openPicker() {
    setPicking(true);
    if (catalog === null) readThrough(offline, "catalog", () => props.api.catalog()).then(({ value }) => setCatalog(value), (e) => setError(errorMessage(e)));
  }

  // Totaux à l'écran : seulement si toutes les lignes sont lisibles et les taux connus.
  let totals: ReturnType<typeof quoteTotals> | null = null;
  let totalsNote: string | null = null;
  const vatKnown = !chargesVat || (vatInfo?.confirmed === true && lines.every((l) => rates.has(l.vatCategory)));
  if (parsed.every((p) => p.ok) && lines.length > 0) {
    try {
      totals = quoteTotals(
        parsed.map((p, i) => ({ qtyMilli: (p as Extract<Parsed, { ok: true }>).qtyMilli, unitPriceCents: (p as Extract<Parsed, { ok: true }>).unitPriceCents, vatBp: vatKnown && chargesVat ? (rates.get(lines[i]!.vatCategory) ?? 0) : 0 })),
        { chargesVat: chargesVat && vatKnown },
      );
    } catch {
      totalsNote = "Le total de ce devis est trop grand.";
    }
  }

  /** « Voir et signer » : en ligne seulement, sur la dernière version envoyée (ADR-007). */
  async function preview() {
    if (!online) return setError("Il faut du réseau pour signer.");
    setBusy(true);
    const ok = dirty.current || saveState !== "saved" ? await saveNow() : await chain.current.then(() => true);
    setBusy(false);
    if (ok && quoteIdRef.current) props.onPreview(quoteIdRef.current);
    else if (!input()) setError("Complétez ou retirez les lignes signalées.");
    else if (saveState === "local" || !online) setError("Il faut du réseau pour signer.");
  }

  /** Retour : la saisie est gardée sur l'appareil, même sans réseau. */
  async function back() {
    if (!input()) return setError("Complétez ou retirez les lignes signalées.");
    setBusy(true);
    if (dirty.current || saveState === "incomplete" || saveState === "error") await saveNow();
    else await chain.current;
    setBusy(false);
    props.onBack();
  }

  async function discard() {
    if (!online) return setError("Il faut du réseau pour abandonner un brouillon.");
    setBusy(true);
    try {
      await chain.current;
      await offline.engine.run();
      const d = await offline.store.drafts.get(localId.current);
      const id = d?.quoteId ?? quoteIdRef.current;
      if (id) await props.api.discardQuote(id);
      await offline.store.drafts.remove(localId.current);
      offline.notify();
      props.onDiscarded();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
      setConfirmDiscard(false);
    }
  }

  const shownCatalog = (catalog ?? []).filter((i) => {
    const s = search.trim().toLocaleLowerCase("fr");
    return !s || i.label.toLocaleLowerCase("fr").includes(s) || (i.reference ?? "").toLocaleLowerCase("fr").includes(s);
  });
  const saveText = { saved: "Brouillon enregistré.", saving: "Enregistrement…", incomplete: "À compléter avant d'enregistrer.", error: "Pas encore enregistré.", local: "Enregistré sur l'appareil — sera envoyé au retour du réseau." }[saveState];

  return (
    <StepScreen step={null} title={q0?.number ? `Devis ${q0.number}` : "Nouveau devis"}>
      <p role="status" className={`text-base ${saveState === "saved" ? "text-text-muted" : "text-status-pending"}`}>
        {saveText}
      </p>
      {offline.volatile && <Message tone="warning">Hors-ligne indisponible sur cet appareil : sans réseau, un brouillon n'est gardé que tant que l'application reste ouverte.</Message>}
      {notice && <p role="status" className="text-base text-status-pending">{notice}</p>}
      {error && <Message tone="warning">{error}</Message>}
      {props.fromDictation && (
        <section aria-label="Préparé depuis votre dictée" className="flex flex-col gap-2 rounded-[16px] border border-status-pending/40 p-4">
          <p className="text-base text-status-pending">Brouillon préparé depuis votre dictée. Vérifiez les quantités ; les prix viennent de votre catalogue.</p>
          {props.fromDictation.unmatchedLines > 0 && (
            <p className="text-base text-text-body">
              {props.fromDictation.unmatchedLines === 1 ? "1 ligne n'a pas été trouvée dans votre catalogue : son prix est à compléter." : `${props.fromDictation.unmatchedLines} lignes n'ont pas été trouvées dans votre catalogue : leur prix est à compléter.`}
            </p>
          )}
          {props.fromDictation.clientHeard && <p className="text-base text-text-body">Client entendu : « {props.fromDictation.clientHeard} ». Choisissez-le ou créez-le.</p>}
          <details className="text-base text-text-muted">
            <summary className="min-h-12 cursor-pointer py-3">Ce que Timbak a entendu</summary>
            <p className="whitespace-pre-wrap break-words text-text-body">{props.fromDictation.heard}</p>
          </details>
        </section>
      )}

      <section aria-label="Client et lieu" className="flex flex-col gap-3">
        <Label className="flex flex-col gap-2">
          Client
          <select aria-label="Client" className={selectClass} value={clientId ?? ""} onChange={(e) => touch(setClientId)(e.target.value || null)}>
            <option value="">Choisir un client</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Label>
        {newClient ? (
          <ClientRapide
            api={props.api}
            onCreated={(c) => {
              setClients([...clients, c]);
              touch(setClientId)(c.id);
              setNewClient(false);
            }}
            onCancel={() => setNewClient(false)}
          />
        ) : (
          <>
            <Button variant="link" onClick={() => setNewClient(true)} disabled={!online}>
              + Nouveau client
            </Button>
            {!online && <p className="text-base text-text-muted">Il faut du réseau pour créer un client.</p>}
          </>
        )}
        <Label className="flex flex-col gap-2">
          Lieu de l'intervention (facultatif)
          <textarea className={areaClass} value={site} maxLength={300} placeholder="Même adresse que le client" onChange={(e) => touch(setSite)(e.target.value)} />
        </Label>
      </section>

      <section aria-label="Lignes" className="flex flex-col gap-3">
        <Question>Ce que vous proposez</Question>
        {lines.length === 0 && <p className="text-base text-text-muted">Aucune ligne pour l'instant.</p>}
        <ol className="flex flex-col gap-3">
          {lines.map((l, i) => {
            const p = parsed[i]!;
            return (
              <li key={l.key} aria-label={`Ligne ${i + 1}`} className="flex flex-col gap-3 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4">
                <Label className="flex flex-col gap-2">
                  Désignation
                  <Input value={l.label} maxLength={200} onChange={(e) => updateLine(l.key, { label: e.target.value })} />
                </Label>
                {p.ok && p.unitPriceCents === 0 && <p className="text-base font-semibold text-status-pending">0 € — à vérifier</p>}
                <div className="grid grid-cols-2 gap-3">
                  <Label className="flex flex-col gap-2">
                    Quantité
                    <Input inputMode="decimal" className="amount" value={l.qty} onChange={(e) => updateLine(l.key, { qty: e.target.value })} />
                  </Label>
                  {l.catalogItemId ? (
                    <div className="flex flex-col gap-2 text-base text-text-body">
                      Unité
                      <span className="flex min-h-12 items-center">{UNIT_LABELS[l.unit].singular}</span>
                    </div>
                  ) : (
                    <Label className="flex flex-col gap-2">
                      Unité
                      <select className={selectClass} value={l.unit} onChange={(e) => updateLine(l.key, { unit: e.target.value as StockUnit })}>
                        {STOCK_UNITS.map((u) => (
                          <option key={u} value={u}>
                            {UNIT_LABELS[u].singular}
                          </option>
                        ))}
                      </select>
                    </Label>
                  )}
                  <Label className="flex flex-col gap-2">
                    Prix HT (€)
                    <Input inputMode="decimal" className="amount" value={l.price} onChange={(e) => updateLine(l.key, { price: e.target.value })} />
                  </Label>
                  {chargesVat && (
                    <Label className="col-span-2 flex flex-col gap-2">
                      TVA
                      <select className={selectClass} value={rates.has(l.vatCategory) || !vatInfo ? l.vatCategory : ""} onChange={(e) => updateLine(l.key, { vatCategory: e.target.value as VatCategory })}>
                        {vatInfo && !rates.has(l.vatCategory) && <option value="">Taux à choisir</option>}
                        {(vatInfo?.options ?? [{ category: l.vatCategory, rateBp: 0, label: "TVA" }]).map((o) => (
                          <option key={o.category} value={o.category}>
                            {vatInfo ? `${o.label} — ${formatBasisPoints(o.rateBp)}` : o.label}
                          </option>
                        ))}
                      </select>
                    </Label>
                  )}
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  {p.ok ? <span className="amount text-base text-text-body">Total HT {formatCents(lineTotalCents(p.qtyMilli, p.unitPriceCents))}</span> : <span className="text-base text-status-pending">{p.error}</span>}
                  <Button variant="link" className="w-auto" onClick={() => touch(setLines)(lines.filter((x) => x.key !== l.key))}>
                    Retirer
                  </Button>
                </div>
              </li>
            );
          })}
        </ol>
        {picking ? (
          <div className="flex flex-col gap-2 rounded-[16px] border border-[var(--border-card)] p-4" aria-label="Mon catalogue">
            <Input aria-label="Rechercher dans mon catalogue" placeholder="Rechercher…" value={search} onChange={(e) => setSearch(e.target.value)} autoFocus />
            {catalog !== null && catalog.length === 0 && <p className="text-base text-text-muted">Votre catalogue est vide. Ajoutez une ligne libre.</p>}
            <ul className="flex max-h-80 flex-col gap-2 overflow-y-auto">
              {shownCatalog.map((item) => {
                const s = item.stock ? stockLabel(item.stock, item.unit) : null;
                return (
                  <li key={item.id}>
                    <button type="button" onClick={() => addFromCatalog(item)} className="flex min-h-12 w-full flex-col gap-1 rounded-[16px] bg-chrome-surface px-4 py-2 text-left hover:bg-chrome-hover">
                      <span className="flex w-full items-baseline justify-between gap-3">
                        <span className="text-base text-text-primary">{item.label}</span>
                        <span className="amount whitespace-nowrap text-base text-text-body">{formatCents(item.unitPriceCents)} HT</span>
                      </span>
                      {s && <span className={`amount text-base ${TONE_CLASS[s.tone]}`}>{s.text}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
            <Button variant="link" onClick={() => setPicking(false)}>
              Fermer
            </Button>
          </div>
        ) : (
          lines.length < QUOTE_LIMITS.maxLines && (
            <div className="flex flex-col gap-1">
              <Button variant="secondary" onClick={() => void openPicker()}>
                + Ajouter depuis mon catalogue
              </Button>
              <Button variant="link" onClick={addFree}>
                + Ligne libre
              </Button>
            </div>
          )
        )}
      </section>

      <section aria-label="Totaux" className="flex flex-col gap-1 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4">
        {totalsNote && <Message tone="warning">{totalsNote}</Message>}
        <p className="amount flex justify-between text-base text-text-body">
          <span>Total HT</span>
          <span>{totals ? formatCents(totals.totalHtCents) : "—"}</span>
        </p>
        {chargesVat && vatKnown && totals?.byRate.map((r) => (
          <p key={r.vatBp} className="amount flex justify-between text-base text-text-body">
            <span>TVA {formatBasisPoints(r.vatBp)}</span>
            <span>{formatCents(r.vatCents)}</span>
          </p>
        ))}
        {chargesVat && vatKnown && (
          <p className="amount flex justify-between text-base font-semibold text-text-primary">
            <span>Total TTC</span>
            <span>{totals ? formatCents(totals.totalTtcCents) : "—"}</span>
          </p>
        )}
        {chargesVat && !vatKnown && <p className="text-base text-status-pending">La TVA s'affichera quand vos taux seront confirmés.</p>}
        {!chargesVat && <p className="text-base text-text-muted">TVA non applicable, article 293 B du CGI.</p>}
      </section>

      <section aria-label="Conditions" className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3">
          <Label className="flex flex-col gap-2">
            Validité (jours)
            <Input inputMode="numeric" className="amount" value={validity} onChange={(e) => touch(setValidity)(e.target.value)} />
          </Label>
          <Label className="flex flex-col gap-2">
            Acompte
            <select className={selectClass} value={depositBp ?? ""} onChange={(e) => touch(setDepositBp)(e.target.value ? Number(e.target.value) : null)}>
              {[...new Set<number | null>([...DEPOSIT_CHOICES, depositBp])].map((bp) => (
                <option key={bp ?? "aucun"} value={bp ?? ""}>
                  {bp === null ? "Aucun" : formatBasisPoints(bp)}
                </option>
              ))}
            </select>
          </Label>
        </div>
        {!validityOk && <p className="text-base text-status-pending">La validité va de 1 à 365 jours.</p>}
        <Label className="flex flex-col gap-2">
          Note pour le client (facultatif)
          <textarea className={areaClass} value={note} maxLength={1000} onChange={(e) => touch(setNote)(e.target.value)} />
        </Label>
      </section>

      <BottomActions>
        <Button onClick={() => void preview()} disabled={busy || !online}>
          Voir et signer
        </Button>
        {!online && <p className="text-base text-text-muted">Il faut du réseau pour signer.</p>}
        <Button variant="secondary" onClick={() => void back()} disabled={busy}>
          {props.backLabel ?? "Retour à mes devis"}
        </Button>
        {confirmDiscard ? (
          <div className="flex flex-col gap-1 rounded-[16px] border border-[var(--border-card)] p-4">
            <p className="text-base text-text-body">Supprimer ce brouillon ? Il ne pourra pas être retrouvé.</p>
            <Button variant="secondary" onClick={() => void discard()} disabled={busy}>
              Oui, supprimer
            </Button>
            <Button variant="link" onClick={() => setConfirmDiscard(false)}>
              Non, le garder
            </Button>
          </div>
        ) : (
          <Button variant="link" onClick={() => setConfirmDiscard(true)} disabled={!online}>
            Supprimer ce brouillon
          </Button>
        )}
      </BottomActions>
    </StepScreen>
  );
}
