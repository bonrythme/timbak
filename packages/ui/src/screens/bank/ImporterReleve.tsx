import { HomeBackButton } from "../../components/HomeBackButton.js";
import { balanceGap, formatCents, formatIsoDate, MAX_BANK_FILE_BYTES, parseEuros, type BankAccountsDto, type BankImportsDto, type CsvMapping, type ImportCommitRequest, type ImportPreviewDto } from "@timbak/shared";
import { useEffect, useState, type ChangeEvent } from "react";
import { ApiError, errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Card } from "../../components/shadcn/card.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { RadioGroup, RadioOption } from "../../components/shadcn/radio-group.js";
import { BottomActions, Message, Question, StepScreen } from "../onboarding/common.js";
import { BankNav, type BankTab } from "./BankNav.js";
import { importButtonLabel, signedAmount, skippedSummary } from "./bank-label.js";

const selectClass = "min-h-12 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary";

function deviceToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Fichier → base64, par morceaux (un relevé fait jusqu'à 5 Mo). */
async function toBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Ligne d'un relevé PDF, modifiable avant l'import. */
interface PdfRow {
  key: number;
  operationOn: string;
  label: string;
  amount: string;
  direction: "ENTREE" | "SORTIE";
}

const centsText = (cents: number) => (Math.abs(cents) / 100).toFixed(2).replace(".", ",");
const toRows = (p: ImportPreviewDto): PdfRow[] =>
  p.lines.map((l, i) => ({ key: i, operationOn: l.operationOn, label: l.label, amount: centsText(l.amountCents), direction: l.amountCents > 0 ? "ENTREE" : "SORTIE" }));

/** Réglage proposé quand le fichier n'a pas pu être deviné : date, libellé, montant signé, sans solde. */
const DEFAULT_MAPPING: CsvMapping = { headerRow: 0, date: 0, label: 1, amount: { kind: "SIGNED", col: 2 }, balance: null };

/**
 * Importer un relevé (T2.4 étape 2) : compte, fichier de la banque (CSV, OFX ou PDF), aperçu des opérations
 * nouvelles et déjà connues. Rien n'est enregistré avant « Importer », puis 5 s de bandeau [Annuler].
 * Un relevé PDF qui ne tombe pas juste au centime reste modifiable et ne s'importe pas.
 */
export function ImporterReleve(props: {
  api: ApiClient;
  refreshKey: number;
  pendingWithdraw: readonly string[];
  onSchedule: (req: ImportCommitRequest) => void;
  onWithdraw: (importId: string) => void;
  onTab: (t: BankTab) => void;
  onBack: () => void;
}) {
  const [accounts, setAccounts] = useState<BankAccountsDto | null>(null);
  const [imports, setImports] = useState<BankImportsDto>([]);
  const [accountId, setAccountId] = useState("");
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("Compte pro");
  const [file, setFile] = useState<{ name: string; base64: string } | null>(null);
  const [preview, setPreview] = useState<ImportPreviewDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mapping, setMapping] = useState<CsvMapping | null>(null);
  const [editColumns, setEditColumns] = useState(false);
  const [balanceText, setBalanceText] = useState("");
  const [rows, setRows] = useState<PdfRow[]>([]);
  const [inputKey, setInputKey] = useState(0);

  useEffect(() => {
    let alive = true;
    Promise.all([props.api.bankAccounts(), props.api.bankImports()]).then(
      ([a, i]) => {
        if (!alive) return;
        setAccounts(a);
        setImports(i);
        setAccountId((cur) => (cur && a.accounts.some((x) => x.id === cur) ? cur : (a.accounts[0]?.id ?? "")));
        if (a.accounts.length === 0) setAdding(true);
      },
      (e) => alive && setError(errorMessage(e, "banque")),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.refreshKey]);

  function reset() {
    setFile(null);
    setPreview(null);
    setMapping(null);
    setEditColumns(false);
    setBalanceText("");
    setRows([]);
    setInputKey((k) => k + 1);
  }

  async function addAccount() {
    const name = newName.trim();
    if (!name) return setError("Donnez un nom au compte, par exemple « Compte pro ».");
    try {
      const { id } = await props.api.createBankAccount(name);
      const a = await props.api.bankAccounts();
      setAccounts(a);
      setAccountId(id);
      setAdding(false);
      setError(null);
    } catch (e) {
      setError(errorMessage(e, "banque"));
    }
  }

  async function runPreview(base64: string, m?: CsvMapping | null) {
    setLoading(true);
    setError(null);
    try {
      const p = await props.api.bankPreview(accountId, base64, m);
      setPreview(p);
      setRows(p.format === "PDF" ? toRows(p) : []);
      if (p.format === "CSV") {
        setMapping(p.csv?.mapping ?? DEFAULT_MAPPING);
        setEditColumns(!p.csv?.mapping);
      }
    } catch (e) {
      setPreview(null);
      setError(errorMessage(e, "banque"));
    } finally {
      setLoading(false);
    }
  }

  async function chooseFile(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.size > MAX_BANK_FILE_BYTES) {
      reset();
      return setError(errorMessage(new ApiError(413, "TROP_LONG"), "banque"));
    }
    const base64 = await toBase64(f);
    setFile({ name: f.name, base64 });
    setPreview(null);
    await runPreview(base64);
  }

  // Lignes à importer : celles du fichier, ou celles du tableau PDF corrigé (null si un montant est illisible).
  const pdfLines = rows.map((r) => {
    const c = parseEuros(r.amount);
    return c === null || c <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(r.operationOn) ? null : { operationOn: r.operationOn, label: r.label.trim() || "Sans libellé", amountCents: r.direction === "ENTREE" ? c : -c, bankRef: null };
  });
  const pdfValid = pdfLines.every((l) => l !== null);
  const lines = preview?.format === "PDF" ? pdfLines.filter((l) => l !== null) : (preview?.lines ?? []);
  const gap = preview?.pdf && pdfValid ? balanceGap({ openingCents: preview.pdf.openingCents, closingCents: preview.pdf.closingCents, lines }) : null;
  const needBalance = preview !== null && preview.format !== "PDF" && preview.balance === null;
  const typedBalance = needBalance ? parseSigned(balanceText) : null;
  const count = preview ? (preview.format === "PDF" ? Math.max(0, lines.length - preview.skipped.length) : preview.newCount) : 0;
  const ready = preview !== null && !loading && (preview.format !== "PDF" || (pdfValid && gap === 0)) && (!needBalance || typedBalance !== null) && !(preview.format === "CSV" && editColumns);
  const ins = lines.filter((l) => l.amountCents > 0).reduce((t, l) => t + l.amountCents, 0);
  const outs = lines.filter((l) => l.amountCents < 0).reduce((t, l) => t - l.amountCents, 0);

  function submit() {
    if (!preview || !ready) return;
    props.onSchedule({
      accountId,
      format: preview.format,
      lines,
      period: preview.period,
      balance: needBalance ? { cents: typedBalance!, on: deviceToday() } : preview.balance,
      pdf: preview.pdf ? { openingCents: preview.pdf.openingCents, closingCents: preview.pdf.closingCents } : null,
      mapping: preview.format === "CSV" ? mapping : null,
    });
    reset();
  }

  const update = (key: number, patch: Partial<PdfRow>) => setRows((list) => list.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const cols = preview?.csv ? Math.max(0, ...preview.csv.preview.map((r) => r.length)) : 0;
  const colOptions = Array.from({ length: cols }, (_, i) => ({ value: i, label: `Colonne ${i + 1}${preview?.csv?.preview[0]?.[i] ? ` (${preview.csv.preview[0][i]!.slice(0, 30)})` : ""}` }));
  const colSelect = (label: string, value: number, onChange: (v: number) => void) => (
    <Label className="flex flex-col gap-2">
      {label}
      <select className={selectClass} value={value} onChange={(e) => onChange(Number(e.target.value))}>
        {colOptions.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Label>
  );
  const pdfReading = accounts?.pdfReading ?? false;
  const accountName = (id: string) => accounts?.accounts.find((a) => a.id === id)?.name ?? "";

  return (
    <StepScreen step={null} title="Importer un relevé">
      <BankNav current="importer" onTab={props.onTab} />
      {error && <Message tone="warning">{error}</Message>}
      {accounts && accounts.accounts.length > 0 && (
        <Label className="flex flex-col gap-2">
          Compte
          <select
            className={selectClass}
            value={accountId}
            onChange={(e) => {
              setAccountId(e.target.value);
              reset();
            }}
          >
            {accounts.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
                {a.last4 ? ` (…${a.last4})` : ""}
              </option>
            ))}
          </select>
        </Label>
      )}
      {adding ? (
        <Card className="gap-3 p-4">
          <Label className="flex flex-col gap-2">
            Nom du compte
            <Input value={newName} onChange={(e) => setNewName(e.target.value)} />
          </Label>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => void addAccount()}>
              Ajouter ce compte
            </Button>
            {accounts && accounts.accounts.length > 0 && (
              <Button variant="link" onClick={() => setAdding(false)}>
                Laisser
              </Button>
            )}
          </div>
        </Card>
      ) : (
        <Button variant="link" className="self-start px-0" onClick={() => setAdding(true)}>
          + Ajouter un compte
        </Button>
      )}
      {accountId && (
        <Label className="flex flex-col gap-2">
          Fichier de votre banque ({pdfReading ? "CSV, OFX ou PDF" : "CSV ou OFX"})
          <Input key={inputKey} type="file" accept={pdfReading ? ".csv,.txt,.ofx,.qfx,.pdf" : ".csv,.txt,.ofx,.qfx"} onChange={(e) => void chooseFile(e)} />
        </Label>
      )}
      {loading && (
        <p role="status" className="text-base text-text-muted">
          {file?.name.toLowerCase().endsWith(".pdf") ? "Lecture du relevé…" : "Lecture du fichier…"}
        </p>
      )}

      {preview?.format === "CSV" && preview.csv && mapping && (
        <section aria-label="Colonnes du fichier" className="flex flex-col gap-3">
          {editColumns ? (
            <>
              <p className="text-base text-text-body">Aperçu des premières lignes. Dites à Timbak où se trouve chaque information.</p>
              <div className="overflow-x-auto">
                <table className="text-base text-text-body">
                  <tbody>
                    {preview.csv.preview.map((r, i) => (
                      <tr key={i}>
                        {r.map((c, j) => (
                          <td key={j} className={`border border-[var(--border-card)] px-2 py-1 ${i === 0 ? "font-semibold" : ""}`}>
                            {c}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {colSelect("Date", mapping.date, (v) => setMapping({ ...mapping, date: v }))}
              {colSelect("Libellé", mapping.label, (v) => setMapping({ ...mapping, label: v }))}
              <Question>Montant</Question>
              <RadioGroup
                value={mapping.amount.kind}
                onValueChange={(k) => setMapping({ ...mapping, amount: k === "SIGNED" ? { kind: "SIGNED", col: 2 } : { kind: "SPLIT", debit: 2, credit: Math.min(3, Math.max(0, cols - 1)) } })}
                aria-label="Montant"
              >
                <RadioOption value="SIGNED" label="Une colonne, avec un signe moins pour les sorties" />
                <RadioOption value="SPLIT" label="Deux colonnes : sorties et entrées" />
              </RadioGroup>
              {mapping.amount.kind === "SIGNED"
                ? colSelect("Colonne du montant", mapping.amount.col, (v) => setMapping({ ...mapping, amount: { kind: "SIGNED", col: v } }))
                : (() => {
                    const a = mapping.amount;
                    return (
                      <>
                        {colSelect("Colonne des sorties", a.debit, (v) => setMapping({ ...mapping, amount: { ...a, debit: v } }))}
                        {colSelect("Colonne des entrées", a.credit, (v) => setMapping({ ...mapping, amount: { ...a, credit: v } }))}
                      </>
                    );
                  })()}
              <Label className="flex flex-col gap-2">
                Solde
                <select className={selectClass} value={mapping.balance ?? ""} onChange={(e) => setMapping({ ...mapping, balance: e.target.value === "" ? null : Number(e.target.value) })}>
                  <option value="">Absent du fichier</option>
                  {colOptions.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </Label>
              <p className="text-base text-text-muted">Timbak retient ces réglages pour ce compte.</p>
              <Button variant="secondary" className="self-start" onClick={() => file && void runPreview(file.base64, mapping)}>
                Appliquer ces colonnes
              </Button>
            </>
          ) : (
            <Button variant="link" className="self-start px-0" onClick={() => setEditColumns(true)}>
              Régler les colonnes du fichier
            </Button>
          )}
        </section>
      )}

      {preview && !(preview.format === "CSV" && editColumns) && (
        <section aria-label="Aperçu" className="flex flex-col gap-3">
          {preview.period && (
            <p className="text-base text-text-body">
              Relevé du <span className="amount">{formatIsoDate(preview.period.start)}</span> au <span className="amount">{formatIsoDate(preview.period.end)}</span> · {accountName(accountId)}
            </p>
          )}
          {preview.errors.length > 0 && preview.format !== "PDF" && (
            <Message tone="pending">
              {preview.errors.length === 1 ? "1 ligne du fichier n'a pas pu être lue" : `${preview.errors.length} lignes du fichier n'ont pas pu être lues`} : vérifiez les colonnes.
            </Message>
          )}
          {preview.skipped.length > 0 && <p className="text-base text-text-muted">{skippedSummary(preview.skipped)}</p>}

          {preview.pdf && (
            <>
              <ul className="flex flex-col gap-1 text-base text-text-body" aria-label="Contrôle du relevé">
                <li className="flex justify-between gap-3">
                  <span>Solde au {preview.period ? formatIsoDate(preview.period.start) : "début"}</span>
                  <span className="amount">{formatCents(preview.pdf.openingCents)}</span>
                </li>
                <li className="flex justify-between gap-3">
                  <span>Entrées</span>
                  <span className="amount">{formatCents(ins)}</span>
                </li>
                <li className="flex justify-between gap-3">
                  <span>Sorties</span>
                  <span className="amount">{formatCents(outs)}</span>
                </li>
                <li className="flex justify-between gap-3 font-semibold text-text-primary">
                  <span>Solde au {preview.period ? formatIsoDate(preview.period.end) : "fin"}</span>
                  <span className="amount">{formatCents(preview.pdf.closingCents)}</span>
                </li>
              </ul>
              {gap === 0 ? (
                <p role="status" className="text-base text-status-success">
                  ✓ Le relevé tombe juste.
                </p>
              ) : (
                <Message tone="pending">
                  {gap === null ? (
                    "Un montant est mal écrit : corrigez-le pour refaire le contrôle."
                  ) : (
                    <>
                      Le relevé lu ne tombe pas juste : écart de <span className="amount">{formatCents(Math.abs(gap))}</span>. Vérifiez les lignes ci-dessous, ou importez plutôt le fichier CSV de votre banque.
                    </>
                  )}
                </Message>
              )}
              {preview.errors.length > 0 && <p className="text-base text-text-muted">{preview.errors.length === 1 ? "1 opération n'a pas pu être lue." : `${preview.errors.length} opérations n'ont pas pu être lues.`} Ajoutez-la à la main si elle manque.</p>}
              <ul className="flex flex-col gap-3" aria-label="Opérations lues">
                {rows.map((r) => (
                  <li key={r.key}>
                    <Card className="gap-2 p-3">
                      <div className="flex flex-wrap gap-2">
                        <Input aria-label="Date" type="date" className="amount w-auto" value={r.operationOn} onChange={(e) => update(r.key, { operationOn: e.target.value })} />
                        <Input aria-label="Montant (€)" inputMode="decimal" className="amount w-32" value={r.amount} onChange={(e) => update(r.key, { amount: e.target.value })} />
                        <select aria-label="Sens" className={`${selectClass} w-auto`} value={r.direction} onChange={(e) => update(r.key, { direction: e.target.value as PdfRow["direction"] })}>
                          <option value="ENTREE">Entrée</option>
                          <option value="SORTIE">Sortie</option>
                        </select>
                      </div>
                      <Input aria-label="Libellé" value={r.label} onChange={(e) => update(r.key, { label: e.target.value })} />
                      <Button variant="link" className="self-start px-0" onClick={() => setRows((list) => list.filter((x) => x.key !== r.key))}>
                        Retirer cette ligne
                      </Button>
                    </Card>
                  </li>
                ))}
              </ul>
              <Button
                variant="link"
                className="self-start px-0"
                onClick={() => setRows((list) => [...list, { key: Math.max(-1, ...list.map((x) => x.key)) + 1, operationOn: preview.period?.end ?? deviceToday(), label: "", amount: "", direction: "SORTIE" }])}
              >
                + Ajouter une ligne oubliée
              </Button>
            </>
          )}

          {preview.format !== "PDF" && preview.lines.length > 0 && (
            <ul className="flex flex-col gap-1" aria-label="Opérations lues">
              {preview.lines.slice(0, 8).map((l, i) => (
                <li key={i} className="flex justify-between gap-3 text-base text-text-body">
                  <span className="min-w-0 truncate">
                    <span className="amount">{formatIsoDate(l.operationOn)}</span> {l.label}
                  </span>
                  <span className="amount whitespace-nowrap">{signedAmount(l.amountCents)}</span>
                </li>
              ))}
              {preview.lines.length > 8 && <li className="text-base text-text-muted">… et {preview.lines.length - 8} autres</li>}
            </ul>
          )}

          {needBalance && (
            <Label className="flex flex-col gap-2">
              Solde affiché par votre banque aujourd'hui (€)
              <Input inputMode="decimal" className="amount" value={balanceText} placeholder="4 231,18" onChange={(e) => setBalanceText(e.target.value)} />
            </Label>
          )}
          {preview.balance && preview.format !== "PDF" && (
            <p className="text-base text-text-body">
              Solde au <span className="amount">{formatIsoDate(preview.balance.on)}</span> : <span className="amount">{formatCents(preview.balance.cents)}</span>
            </p>
          )}
        </section>
      )}

      {imports.length > 0 && (
        <section aria-label="Relevés importés" className="flex flex-col gap-2">
          <p className="text-base font-semibold text-text-primary">Relevés importés</p>
          {imports.map((i) => {
            const pending = props.pendingWithdraw.includes(i.id);
            return (
              <Card key={i.id} className="gap-1 p-3">
                <p className="text-base text-text-body">
                  {accountName(i.accountId)} · du <span className="amount">{formatIsoDate(i.periodStart)}</span> au <span className="amount">{formatIsoDate(i.periodEnd)}</span> ·{" "}
                  {i.lineCount === 1 ? "1 opération" : `${i.lineCount} opérations`}
                </p>
                <Button variant="link" className="self-start px-0" disabled={pending} onClick={() => props.onWithdraw(i.id)}>
                  {pending ? "Retrait en cours…" : "Retirer cet import"}
                </Button>
              </Card>
            );
          })}
        </section>
      )}

      <BottomActions>
        {preview && (
          <Button disabled={!ready} onClick={submit}>
            {importButtonLabel(count)}
          </Button>
        )}
        <HomeBackButton onClick={props.onBack}>
          Retour à l'accueil
        </HomeBackButton>
      </BottomActions>
    </StepScreen>
  );
}

/** Solde saisi, positif ou négatif : « 4 231,18 » ou « -120 ». */
function parseSigned(text: string): number | null {
  const t = text.trim();
  const neg = /^[-−]/.test(t);
  const c = parseEuros(neg ? t.slice(1).trim() : t);
  return c === null ? null : neg ? -c : c;
}
