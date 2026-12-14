import { formatCents, type ReportsOverviewDto } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { periodStatusText, periodTitle, reportsHeadline, reviewText, VAT_PERIOD_OPTIONS, type ReportTone } from "./report-label.js";

const TONE_CLASS: Record<ReportTone, string> = { ok: "text-status-success", pending: "text-status-pending", muted: "text-text-muted", blocked: "text-status-warning" };

/**
 * Mes déclarations (T2.4 étape 3c, ADR-034) : ce que Timbak déclare chaque nuit pour le dirigeant (ventes aux
 * particuliers, encaissements), l'état des transmissions, ce qu'il faut regarder. Dirigeant seulement.
 * Déclarations = niveau 3 : l'assistant n'y touche jamais.
 */
export function MesDeclarations(props: { api: ApiClient; refreshKey: number; onOpenInvoice: (id: string) => void; onSettings: () => void; onBack: () => void }) {
  const [o, setO] = useState<ReportsOverviewDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [period, setPeriod] = useState<"MENSUELLE" | "TRIMESTRIELLE" | "">("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let alive = true;
    props.api.einvoiceReports().then(
      (x) => alive && setO(x),
      (e) => alive && setError(errorMessage(e, "recues")),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.refreshKey, reload]);

  async function act(run: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await run();
      setInfo(done);
      setReload((n) => n + 1);
    } catch (e) {
      setError(errorMessage(e, "recues"));
    } finally {
      setBusy(false);
    }
  }

  const head = o ? reportsHeadline(o) : null;
  const refused = o?.refusedReports ?? [];
  return (
    <StepScreen step={null} title="Mes déclarations">
      {error && <Message tone="warning">{error}</Message>}
      {info && <Message tone="info">{info}</Message>}
      {o && head && (
        <p className={`text-base font-semibold ${TONE_CLASS[head.tone]}`} aria-label="État">
          {head.text}
        </p>
      )}
      {o?.state === "RYTHME_TVA" && (
        <fieldset className="flex flex-col gap-3 border-0 p-0" disabled={busy}>
          <legend className="mb-2 text-base text-text-body">Vous déclarez votre TVA :</legend>
          {VAT_PERIOD_OPTIONS.map((opt) => (
            <label key={opt.value} className="flex min-h-12 items-center gap-3 rounded-xl border border-[var(--border-card)] px-4 text-base text-text-primary">
              <input type="radio" name="rythme-tva" className="h-5 w-5" checked={period === opt.value} onChange={() => setPeriod(opt.value)} />
              {opt.label}
            </label>
          ))}
        </fieldset>
      )}
      {o && o.periods.length > 0 && (
        <ul aria-label="Périodes" className="flex flex-col gap-2">
          {o.periods.map((p) => {
            const st = periodStatusText(p);
            return (
              <li key={p.start} className="flex flex-col gap-1 rounded-xl border border-[var(--border-card)] p-3">
                <span className="text-base font-semibold text-text-primary">{periodTitle(p)}</span>
                {p.status !== "TRANSMISE" && (
                  <>
                    <span className="flex justify-between gap-3 text-base text-text-body">
                      Ventes aux particuliers <span className="amount">{formatCents(p.salesCents)}</span>
                    </span>
                    <span className="flex justify-between gap-3 text-base text-text-body">
                      Encaissements <span className="amount">{formatCents(p.paymentsCents)}</span>
                    </span>
                  </>
                )}
                <span className={`text-base ${TONE_CLASS[st.tone]}`}>
                  {st.text}
                  {st.tone === "ok" && " ✓"}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {refused.length > 0 && (
        <section aria-label="Pas partie" className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold text-text-primary">Pas partie</h2>
          {refused.map((r) => (
            <p key={r.id} className="text-base text-text-body">
              La plateforme a répondu : « {r.failure} »
            </p>
          ))}
        </section>
      )}
      {o && o.toReview.length > 0 && (
        <section aria-label="À regarder" className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold text-text-primary">À regarder</h2>
          <ul className="flex flex-col gap-2">
            {o.toReview.map((r) => (
              <li key={r.invoiceId}>
                <button type="button" onClick={() => props.onOpenInvoice(r.invoiceId)} className="flex min-h-12 w-full flex-col rounded-xl border border-[var(--border-card)] p-3 text-left hover:bg-chrome-hover">
                  <span className="text-base font-semibold text-text-primary">Facture {r.number}</span>
                  <span className="text-base text-status-pending">{reviewText(r.reason)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <BottomActions>
        {o?.state === "RYTHME_TVA" && (
          <Button disabled={busy || period === ""} onClick={() => period && void act(() => props.api.setVatPeriod(period), "C'est noté.")}>
            Enregistrer
          </Button>
        )}
        {refused.length > 0 && (
          <Button disabled={busy} onClick={() => void act(() => Promise.all(refused.map((r) => props.api.retryReport(r.id))), "C'est reparti.")}>
            Réessayer
          </Button>
        )}
        {o?.state === "NON_BRANCHE" && <Button onClick={props.onSettings}>Activer mes factures électroniques</Button>}
        <Button variant="secondary" onClick={props.onBack}>
          Retour
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
