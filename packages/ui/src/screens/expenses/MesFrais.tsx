import {
  categoryLabel,
  COUNTED_CATEGORIES,
  formatBasisPoints,
  formatCents,
  formatIsoDate,
  NOT_EXPENSE_REASONS,
  notExpenseReasonLabel,
  parseEuros,
  type ClassifyInput,
  type ExpenseCategory,
  type ExpenseRegisterDto,
  type ExpenseRowDto,
  type NotExpenseReason,
} from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Card } from "../../components/shadcn/card.js";
import { Input } from "../../components/shadcn/input.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { monthChoices, periodTitle } from "../analytics/analytics-label.js";
import * as L from "./expenses-label.js";

type Period = ExpenseRegisterDto["period"];
type Row = ExpenseRowDto;
type VatMode = "FACTURE" | "TAUX" | "MONTANT" | "SANS_TVA" | "NON_RECUPERABLE" | "INCONNUE";

const selectClass = "min-h-12 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary";
const pad = (n: number) => String(n).padStart(2, "0");
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const keyOf = (p: Period) => `${p.start}|${p.end}`;

/** Choix de TVA d'une ligne, codé « TAUX:2000 », « MONTANT », « SANS_TVA »… (vide : pas encore choisi). */
function vatKey(v: Row["vat"]): string {
  if (!v || v.mode === null) return "";
  return v.mode === "TAUX" ? `TAUX:${v.rateBp}` : v.mode;
}

interface Draft {
  category: ExpenseCategory | "";
  notReason: NotExpenseReason | "";
  vat: string;
  vatAmount: string;
  ttc: string;
  ht: string;
}

function initialDraft(r: Row): Draft {
  const s = r.suggestion;
  const category = r.category ?? s?.category ?? "";
  const vat = r.category ? vatKey(r.vat) : s?.vat ? vatKey(s.vat) : r.source === "RECUE" && !r.needsAmounts ? "FACTURE" : "";
  const amount = r.category ? r.vat : s?.vat;
  return {
    category,
    notReason: r.notReason ?? s?.notReason ?? "",
    vat,
    vatAmount: amount?.mode === "MONTANT" && amount.cents !== null ? formatCents(amount.cents).replace(/[^\d,]/g, "") : "",
    ttc: "",
    ht: "",
  };
}

/** Fiche envoyée au serveur, ou un message si un choix manque (aucun calcul : montants lus tels quels). */
function toInput(r: Row, d: Draft, chargesVat: boolean, suggestedBy: ClassifyInput["suggestedBy"]): ClassifyInput | string {
  if (!d.category) return "Choisissez une catégorie.";
  if (d.category === "PAS_UN_FRAIS") {
    if (!d.notReason) return "Dites pourquoi ce n'est pas un frais.";
    return { category: "PAS_UN_FRAIS", notReason: d.notReason, vat: null, amounts: null, suggestedBy };
  }
  let amounts: ClassifyInput["amounts"] = null;
  if (r.needsAmounts) {
    const ttc = parseEuros(d.ttc);
    const ht = d.ht.trim() === "" ? null : parseEuros(d.ht);
    if (ttc === null || (d.ht.trim() !== "" && ht === null)) return "Indiquez le montant payé (par exemple 240,00).";
    amounts = { ttcCents: ttc, htCents: ht };
  }
  let vat: ClassifyInput["vat"] = null;
  if (chargesVat) {
    if (!d.vat) return "Choisissez la TVA (ou « je ne sais pas »).";
    if (d.vat.startsWith("TAUX:")) vat = { mode: "TAUX", rateBp: Number(d.vat.slice(5)) };
    else if (d.vat === "MONTANT") {
      const cents = parseEuros(d.vatAmount);
      if (cents === null) return "Indiquez le montant de TVA écrit sur le ticket.";
      vat = { mode: "MONTANT", cents };
    } else vat = { mode: d.vat as Exclude<VatMode, "TAUX" | "MONTANT"> };
  }
  return { category: d.category, notReason: null, vat, amounts, suggestedBy };
}

function VatChoices(props: { row: Row; value: string; onChange: (v: string) => void }) {
  const r = props.row;
  const options: { value: string; label: string }[] =
    r.source === "RECUE"
      ? [
          { value: "FACTURE", label: "TVA de la facture" },
          { value: "NON_RECUPERABLE", label: "TVA non récupérable" },
        ]
      : [
          ...r.vatRates.map((bp) => ({ value: `TAUX:${bp}`, label: `TVA ${formatBasisPoints(bp)}` })),
          { value: "MONTANT", label: "Montant de TVA du ticket" },
          { value: "SANS_TVA", label: "Pas de TVA" },
          { value: "NON_RECUPERABLE", label: "TVA non récupérable" },
          { value: "INCONNUE", label: "Je ne sais pas" },
        ];
  return (
    <select aria-label="TVA" className={selectClass} value={props.value} onChange={(e) => props.onChange(e.target.value)}>
      <option value="">TVA : choisir</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function Editor(props: { row: Row; chargesVat: boolean; busy: boolean; onSave: (input: ClassifyInput) => void; onCancel?: () => void }) {
  const r = props.row;
  const [d, setD] = useState<Draft>(() => initialDraft(r));
  const [problem, setProblem] = useState<string | null>(null);
  const counted = d.category !== "" && d.category !== "PAS_UN_FRAIS";
  const by: ClassifyInput["suggestedBy"] = r.suggestion && d.category === r.suggestion.category ? r.suggestion.by : "AUCUN";
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Catégorie" className={selectClass} value={d.category} onChange={(e) => setD({ ...d, category: e.target.value as ExpenseCategory | "" })}>
          <option value="">Catégorie : choisir</option>
          {COUNTED_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {categoryLabel(c)}
            </option>
          ))}
          <option value="PAS_UN_FRAIS">{categoryLabel("PAS_UN_FRAIS")}</option>
        </select>
        {d.category === "PAS_UN_FRAIS" && (
          <select aria-label="Pourquoi" className={selectClass} value={d.notReason} onChange={(e) => setD({ ...d, notReason: e.target.value as NotExpenseReason | "" })}>
            <option value="">Pourquoi : choisir</option>
            {NOT_EXPENSE_REASONS.map((x) => (
              <option key={x} value={x}>
                {notExpenseReasonLabel(x)}
              </option>
            ))}
          </select>
        )}
        {counted && props.chargesVat && <VatChoices row={r} value={d.vat} onChange={(vat) => setD({ ...d, vat })} />}
        {counted && props.chargesVat && d.vat === "MONTANT" && (
          <Input aria-label="TVA du ticket (€)" inputMode="decimal" className="w-32" value={d.vatAmount} onChange={(e) => setD({ ...d, vatAmount: e.target.value })} placeholder="TVA en €" />
        )}
        {counted && r.needsAmounts && (
          <>
            <Input aria-label="Montant payé (€)" inputMode="decimal" className="w-36" value={d.ttc} onChange={(e) => setD({ ...d, ttc: e.target.value })} placeholder="Payé en €" />
            {props.chargesVat && <Input aria-label="dont hors TVA (€)" inputMode="decimal" className="w-36" value={d.ht} onChange={(e) => setD({ ...d, ht: e.target.value })} placeholder="Hors TVA (facultatif)" />}
          </>
        )}
      </div>
      {r.suggestion && d.category === r.suggestion.category && <p className="text-base text-text-muted">{L.suggestionNote(r.suggestion.by)}</p>}
      {problem && <Message tone="warning">{problem}</Message>}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          disabled={props.busy}
          onClick={() => {
            const input = toInput(r, d, props.chargesVat, by);
            if (typeof input === "string") return setProblem(input);
            setProblem(null);
            props.onSave(input);
          }}
        >
          Valider
        </Button>
        {props.onCancel && (
          <Button variant="link" onClick={props.onCancel}>
            Retour
          </Button>
        )}
      </div>
    </div>
  );
}

function amountOf(r: Row): string {
  if (r.ttcCents === null) return "montant à saisir";
  return formatCents(r.source === "BANQUE" ? Math.abs(r.ttcCents) : r.ttcCents);
}

/**
 * « Mes frais » (T2.6 étape 2, ADR-037) : dirigeant seul. Classement en 1 clic, propositions du code (même fournisseur,
 * même libellé), lien sortie ↔ document. Aucun calcul ici : montants comptés et totaux viennent du serveur.
 */
export function MesFrais(props: {
  api: ApiClient;
  refreshKey: number;
  canDownload: boolean;
  /** Factures reçues dont un « payée » part dans 5 s. */
  pendingPaid: readonly string[];
  onPaid: (receivedId: string, paidOn: string) => void;
  onAdd: (chargesVat: boolean, vatRates: number[]) => void;
  onBack: () => void;
}) {
  const choices = monthChoices(localToday());
  const [period, setPeriod] = useState<Period>(choices[0]!);
  const [tab, setTab] = useState<"todo" | "done">("todo");
  const [data, setData] = useState<ExpenseRegisterDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let alive = true;
    props.api.expenses(period.start, period.end).then(
      (d) => {
        if (!alive) return;
        setData(d);
        setError(null);
      },
      (e) => alive && setError(errorMessage(e, "frais")),
    );
    return () => {
      alive = false;
    };
  }, [props.api, period.start, period.end, reload, props.refreshKey]);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
      setError(null);
      setEditing(null);
      setReload((n) => n + 1);
    } catch (e) {
      setError(errorMessage(e, "frais"));
    } finally {
      setBusy(false);
    }
  }

  const rows = data?.rows ?? [];
  const chargesVat = data?.profile.chargesVat ?? false;
  const docsToClassify = new Set(rows.filter((r) => r.status === "A_CLASSER" && r.source !== "BANQUE").map((r) => r.key));
  // Une sortie proposée au lien se range sous son document tant que celui-ci est à classer.
  const todo = rows.filter((r) => r.status === "A_CLASSER" && !(r.underDoc && docsToClassify.has(r.underDoc)));
  const done = rows.filter((r) => r.status !== "A_CLASSER");
  const safe = todo.filter((r) => r.suggestion?.safe);
  const save = (r: Row, input: ClassifyInput) => act(() => props.api.classifyExpense(r.source, r.id, input));
  const validateSafe = () =>
    act(async () => {
      for (const r of safe) {
        const s = r.suggestion!;
        const vat = !chargesVat || s.category === "PAS_UN_FRAIS" ? null : s.vat;
        await props.api.classifyExpense(r.source, r.id, {
          category: s.category,
          notReason: s.notReason,
          vat: vat && vat.mode ? (vat.mode === "TAUX" ? { mode: "TAUX", rateBp: vat.rateBp! } : vat.mode === "MONTANT" ? { mode: "MONTANT", cents: vat.cents! } : { mode: vat.mode }) : null,
          amounts: null,
          suggestedBy: s.by,
        });
      }
    });

  async function download() {
    try {
      const b = await props.api.expensesExport(period.start, period.end);
      if (!b) return setError("Export introuvable.");
      const url = URL.createObjectURL(new Blob([b], { type: "text/csv" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `mes-frais-${period.start.slice(0, 7)}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(errorMessage(e, "frais"));
    }
  }

  const head = (r: Row) => (
    <div className="flex flex-wrap items-baseline justify-between gap-2 text-base">
      <span className="text-text-body">
        <span className="amount mr-2 text-text-muted">{formatIsoDate(r.on).slice(0, 5)}</span>
        {L.sourceLabel(r)}
      </span>
      <span className="amount whitespace-nowrap text-text-primary">{amountOf(r)}</span>
    </div>
  );

  const docOf = (key: string) => rows.find((d) => d.key === key) ?? null;
  const proposal = (r: Row) =>
    r.underDoc && docOf(r.underDoc) ? (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="amount text-base text-text-muted">↳ {L.underDocLabel(docOf(r.underDoc)!)}</p>
        <Button variant="secondary" disabled={busy} onClick={() => void act(() => props.api.linkExpense({ bankLineId: r.id, doc: { source: r.underDoc!.split(":")[0] as "RECUE" | "SAISIE", id: r.underDoc!.split(":")[1]! } }))}>
          {L.SAME_PAYMENT}
        </Button>
      </div>
    ) : r.linkProposal && (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="amount text-base text-text-muted">↳ {L.proposalLabel(r.linkProposal)}</p>
        <Button variant="secondary" disabled={busy} onClick={() => void act(() => props.api.linkExpense({ bankLineId: r.linkProposal!.bankLineId, doc: { source: r.source as "RECUE" | "SAISIE", id: r.id } }))}>
          {L.SAME_PAYMENT}
        </Button>
      </div>
    );

  return (
    <StepScreen step={null} title="Mes frais">
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Période" className={selectClass} value={keyOf(period)} onChange={(e) => setPeriod(choices.find((c) => keyOf(c) === e.target.value) ?? choices[0]!)}>
          {choices.map((c, i) => (
            <option key={keyOf(c)} value={keyOf(c)}>
              {periodTitle(c, i === 0)}
            </option>
          ))}
        </select>
      </div>
      {error && <Message tone="warning">{error}</Message>}
      {!data && !error && <p className="text-base text-text-muted">Chargement…</p>}
      {data && rows.length === 0 && <p className="text-base text-text-body">{L.EMPTY}</p>}
      {data && rows.length > 0 && (
        <>
          <div role="tablist" className="flex flex-wrap gap-2">
            <Button role="tab" aria-selected={tab === "todo"} variant="secondary" className={tab === "todo" ? "border-2 border-text-primary font-semibold" : ""} onClick={() => setTab("todo")}>
              <span className="amount">{L.toClassifyTab(data.summary.toClassify)}</span>
            </Button>
            <Button role="tab" aria-selected={tab === "done"} variant="secondary" className={tab === "done" ? "border-2 border-text-primary font-semibold" : ""} onClick={() => setTab("done")}>
              {L.classifiedTab(done.length)}
            </Button>
          </div>

          {tab === "todo" && (
            <section aria-label="À classer" className="flex flex-col gap-3">
              {todo.length === 0 && <p className="text-base text-status-success">{L.ALL_CLASSIFIED}</p>}
              {safe.length > 0 && (
                <Button variant="secondary" disabled={busy} onClick={() => void validateSafe()}>
                  {L.safeButton(safe.length)}
                </Button>
              )}
              {todo.map((r) => (
                <Card key={r.key} className="flex flex-col gap-2 p-4" data-testid="frais-a-classer">
                  {head(r)}
                  {proposal(r)}
                  <Editor row={r} chargesVat={chargesVat} busy={busy} onSave={(i) => void save(r, i)} />
                </Card>
              ))}
              <p className="text-base text-text-muted">{L.NOT_EXPENSE_HELP}</p>
            </section>
          )}

          {tab === "done" && (
            <section aria-label="Classés" className="flex flex-col gap-3">
              {done.map((r) => (
                <Card key={r.key} className="flex flex-col gap-2 p-4" data-testid="frais-classe">
                  {head(r)}
                  {proposal(r)}
                  {editing === r.key ? (
                    <Editor row={r} chargesVat={chargesVat} busy={busy} onSave={(i) => void save(r, i)} onCancel={() => setEditing(null)} />
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-base text-text-body">
                        {r.status === "AUTO"
                          ? `${categoryLabel("PAS_UN_FRAIS")} (déjà pointé dans Ma banque)`
                          : r.category === "PAS_UN_FRAIS"
                            ? `${categoryLabel("PAS_UN_FRAIS")}${r.notReason ? ` · ${notExpenseReasonLabel(r.notReason)}` : ""}`
                            : `${r.category ? categoryLabel(r.category) : ""}${chargesVat && L.vatLabel(r.vat) ? ` · ${L.vatLabel(r.vat)}` : ""}`}
                        {r.vatUnknown && chargesVat && <span className="ml-2 text-status-pending">{L.VAT_UNKNOWN}</span>}
                      </p>
                      {r.countedCents !== null && r.category !== "PAS_UN_FRAIS" && <span className="amount whitespace-nowrap text-base text-text-muted">compté {formatCents(r.countedCents)}</span>}
                    </div>
                  )}
                  {editing !== r.key && (
                    <div className="flex flex-wrap gap-2">
                      {r.status !== "AUTO" && (
                        <Button variant="link" onClick={() => setEditing(r.key)}>
                          Reclasser
                        </Button>
                      )}
                      {r.linkedBankLineId && (
                        <Button variant="link" disabled={busy} onClick={() => void act(() => props.api.unlinkExpense(r.linkedBankLineId!))}>
                          {L.UNLINK}
                        </Button>
                      )}
                      {r.source === "SAISIE" && !r.linkedBankLineId && (
                        <Button variant="link" disabled={busy} onClick={() => void act(() => props.api.deleteExpense(r.id))}>
                          Supprimer
                        </Button>
                      )}
                      {r.source === "RECUE" && r.linkedBankOn && (r.receivedState === "A_REGARDER" || r.receivedState === "VALIDEE" || r.receivedState === "ANCIENNE") && !props.pendingPaid.includes(r.id) && (
                        <Button variant="secondary" onClick={() => props.onPaid(r.id, r.linkedBankOn!)}>
                          {L.paidButton(r.linkedBankOn)}
                        </Button>
                      )}
                    </div>
                  )}
                </Card>
              ))}
            </section>
          )}
        </>
      )}
      <BottomActions>
        <Button onClick={() => props.onAdd(chargesVat, data?.profile.vatRates ?? [])}>
          {L.ADD}
        </Button>
        {props.canDownload && data && (
          <Button variant="secondary" onClick={() => void download()}>
            Télécharger le tableur
          </Button>
        )}
        <Button variant="secondary" onClick={props.onBack}>
          Retour
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
