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

const fromDto = (q: QuoteDetailDto): EditLine[] =>
  q.lines.map((l) => ({ key: crypto.randomUUID(), catalogItemId: l.catalogItemId, label: l.label, unit: l.unit, qty: formatQtyNumber(l.qtyMilli), price: priceInput(l.unitPriceCents), vatCategory: l.vatCategory }));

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

export function DevisBrouillon(props: {
  api: ApiClient;
  quote: QuoteDetailDto;
  fromDictation?: FromDictation | null;
  onPreview: (id: string) => void;
  onBack: () => void;
  onDiscarded: () => void;
}) {
  const q0 = props.quote;
  const [clients, setClients] = useState<ClientDto[]>(q0.client ? [q0.client] : []);
  const [clientId, setClientId] = useState<string | null>(q0.client?.id ?? null);
  const [site, setSite] = useState(q0.site ?? "");
  const [note, setNote] = useState(q0.note ?? "");
  const [validity, setValidity] = useState(String(q0.validityDays));
  const [depositBp, setDepositBp] = useState<number | null>(q0.depositBp);
  const [lines, setLines] = useState<EditLine[]>(() => fromDto(q0));
  const [vatInfo, setVatInfo] = useState<VatCategoriesDto | null>(null);
  const [catalog, setCatalog] = useState<CatalogItemAdminDto[] | null>(null);
  const [picking, setPicking] = useState(false);
  const [search, setSearch] = useState("");
  const [newClient, setNewClient] = useState(false);
  const [saveState, setSaveState] = useState<"saved" | "saving" | "incomplete" | "error">("saved");
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [busy, setBusy] = useState(false);
  const dirty = useRef(false);
  const chain = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    props.api.clients().then((list) => setClients((cur) => [...list, ...cur.filter((c) => !list.some((l) => l.id === c.id))]), () => undefined);
    props.api.vatCategories().then(setVatInfo, () => setVatInfo(null));
  }, [props.api]);

  const parsed = lines.map(parseLine);
  const validityDays = /^\d{1,3}$/.test(validity) ? Number(validity) : NaN;
  const validityOk = validityDays >= QUOTE_LIMITS.minValidityDays && validityDays <= QUOTE_LIMITS.maxValidityDays;
  const rates = useMemo(() => new Map((vatInfo?.options ?? []).map((o) => [o.category, o.rateBp])), [vatInfo]);
  const chargesVat = vatInfo?.chargesVat ?? q0.chargesVat;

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
        await props.api.saveQuote(q0.id, body);
        setSaveState((s) => (s === "saving" ? "saved" : s));
        setError(null);
        return true;
      } catch (e) {
        setSaveState("error");
        setError(errorMessage(e));
        return false;
      }
    });
    chain.current = p;
    return p;
  }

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
    if (catalog === null) props.api.catalog().then(setCatalog, (e) => setError(errorMessage(e)));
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

  async function go(next: () => void) {
    setBusy(true);
    const ok = dirty.current || saveState !== "saved" ? await saveNow() : await chain.current.then(() => true);
    setBusy(false);
    if (ok) next();
    else if (!input()) setError("Complétez ou retirez les lignes signalées.");
  }

  async function discard() {
    setBusy(true);
    try {
      await chain.current;
      await props.api.discardQuote(q0.id);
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
  const saveText = { saved: "Brouillon enregistré.", saving: "Enregistrement…", incomplete: "À compléter avant d'enregistrer.", error: "Pas encore enregistré." }[saveState];

  return (
    <StepScreen step={null} title={q0.number ? `Devis ${q0.number}` : "Nouveau devis"}>
      <p role="status" className={`text-base ${saveState === "saved" ? "text-text-muted" : "text-status-pending"}`}>
        {saveText}
      </p>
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
          <Button variant="link" onClick={() => setNewClient(true)}>
            + Nouveau client
          </Button>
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
        <Button onClick={() => void go(() => props.onPreview(q0.id))} disabled={busy}>
          Voir et signer
        </Button>
        <Button variant="secondary" onClick={() => void go(props.onBack)} disabled={busy}>
          Retour à mes devis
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
          <Button variant="link" onClick={() => setConfirmDiscard(true)}>
            Supprimer ce brouillon
          </Button>
        )}
      </BottomActions>
    </StepScreen>
  );
}
