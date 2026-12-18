import { HomeBackButton } from "../../components/HomeBackButton.js";
import { formatCents, formatIsoDate, type LedgerDtoOut } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { PAYMENT_METHOD_LABELS } from "../invoices/invoice-label.js";
import { MicroNav, type MicroTab } from "./MicroNav.js";

type Row = LedgerDtoOut["rows"][number];
const MONTHS = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];
const QUARTERS = ["1er trimestre", "2e trimestre", "3e trimestre", "4e trimestre"];

function piece(r: Row): string {
  const base = r.invoiceNumber ?? (r.source === "RECETTE" ? "Recette sans facture" : (r.reference ?? ""));
  const what = r.source === "REMBOURSEMENT" ? `Remboursement ${base}` : base;
  return r.cancelsId ? `${what} (annulation)` : what;
}

/**
 * Mes recettes (T2.4) : le livre des recettes de l'année, dans l'ordre des dates. Une annulation reste une ligne
 * négative. Un seul bouton principal : « Ajouter une recette sans facture » (pas quand l'entreprise facture la TVA).
 */
export function MesRecettes(props: {
  api: ApiClient;
  refreshKey: number;
  chargesVat: boolean;
  canDownload: boolean;
  /** Écritures dont l'annulation est en délai [Annuler]. */
  pendingCancel: string[];
  onAdd: () => void;
  onCancel: (row: Row) => void;
  onTab: (t: MicroTab) => void;
  onBack: () => void;
}) {
  const [year, setYear] = useState<number | null>(null);
  const [ledger, setLedger] = useState<LedgerDtoOut | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    props.api.microLedger(year ?? undefined).then(
      (l) => {
        if (!alive) return;
        setLedger(l);
        setError(null);
      },
      (e) => alive && setError(errorMessage(e, "chiffres")),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.refreshKey, year]);

  async function download(format: "pdf" | "csv") {
    if (!ledger) return;
    try {
      const b = await props.api.ledgerExport(format, ledger.year);
      if (!b) return setError("Export introuvable.");
      const url = URL.createObjectURL(new Blob([b], { type: format === "pdf" ? "application/pdf" : "text/csv" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `livre-des-recettes-${ledger.year}.${format}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(errorMessage(e, "chiffres"));
    }
  }

  const shown = ledger?.year ?? null;
  const months = (ledger?.months ?? []).map((m, i) => ({ ...m, label: MONTHS[i]! })).filter((m) => m.amountCents !== 0);
  return (
    <StepScreen step={null} title="Mes recettes">
      <MicroNav current="recettes" onTab={props.onTab} />
      {error && <Message tone="warning">{error}</Message>}
      {shown !== null && (
        <div className="flex items-center justify-between">
          <Button variant="link" onClick={() => setYear(shown - 1)}>
            ← {shown - 1}
          </Button>
          <p className="amount text-base font-semibold text-text-primary">{shown}</p>
          <Button variant="link" onClick={() => setYear(shown + 1)} disabled={shown >= new Date().getFullYear()}>
            {shown + 1} →
          </Button>
        </div>
      )}
      {ledger && ledger.rows.length === 0 && <p className="text-base text-text-body">Aucune recette en {ledger.year}. Les paiements notés sur vos factures s'ajoutent ici tout seuls.</p>}
      <ul className="flex flex-col gap-2" aria-label="Livre des recettes">
        {(ledger?.rows ?? []).map((r) => (
          <li key={r.id} className="flex flex-col gap-1 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 py-3">
            <span className="flex items-baseline justify-between gap-3">
              <span className="text-base text-text-primary">
                <span className="amount">{formatIsoDate(r.date)}</span> · {r.clientLabel ?? "Client de passage"}
              </span>
              <span className={`amount whitespace-nowrap text-base ${r.amountCents < 0 ? "text-text-muted" : "font-semibold text-text-primary"}`}>{formatCents(r.amountCents)}</span>
            </span>
            <span className="text-base text-text-muted">
              {piece(r)} · {PAYMENT_METHOD_LABELS[r.method]}
            </span>
            {r.cancellable && !props.pendingCancel.includes(r.id) && (
              <Button variant="link" className="self-start px-0" onClick={() => props.onCancel(r)}>
                Annuler cette écriture
              </Button>
            )}
          </li>
        ))}
      </ul>
      {ledger && ledger.rows.length > 0 && (
        <section aria-label="Totaux" className="flex flex-col gap-1">
          {months.map((m) => (
            <p key={m.key} className="flex justify-between text-base text-text-body">
              <span>{m.label}</span>
              <span className="amount">{formatCents(m.amountCents)}</span>
            </p>
          ))}
          {ledger.quarters.map((q, i) => (
            <p key={q.key} className="flex justify-between text-base font-semibold text-text-primary">
              <span>Total {QUARTERS[i]}</span>
              <span className="amount">{formatCents(q.amountCents)}</span>
            </p>
          ))}
          <p className="flex justify-between text-base font-semibold text-text-primary">
            <span>Total {ledger.year}</span>
            <span className="amount">{formatCents(ledger.total.amountCents)}</span>
          </p>
        </section>
      )}
      {ledger && props.canDownload && (
        <div className="flex gap-2">
          <Button variant="link" onClick={() => void download("pdf")}>
            Télécharger (PDF)
          </Button>
          <Button variant="link" onClick={() => void download("csv")}>
            Télécharger (tableur)
          </Button>
        </div>
      )}
      <BottomActions>
        {/* T2.4 3c : avec la TVA, le taux est demandé à la saisie (le livre retient le montant hors taxe). */}
        <Button onClick={props.onAdd}>Ajouter une recette sans facture</Button>
        <HomeBackButton onClick={props.onBack}>
          Retour à l'accueil
        </HomeBackButton>
      </BottomActions>
    </StepScreen>
  );
}
