import { HomeBackButton } from "../../components/HomeBackButton.js";
import { categoryLabel, formatCents, formatPercentBp, mulDivRound, type ActivityInsight, type AnalyticsDto, type ExpenseCategory } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Card } from "../../components/shadcn/card.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import * as L from "./analytics-label.js";
import { useLayout } from "../../shell/layout.js";

type Period = AnalyticsDto["figures"]["period"];
type Figures = AnalyticsDto["figures"];

const selectClass = "min-h-12 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary";
const rowClass = "flex items-baseline justify-between gap-3 text-base text-text-body";
const pad = (n: number) => String(n).padStart(2, "0");
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const keyOf = (p: Period) => `${p.start}|${p.end}`;
const SEVERITY: Record<ActivityInsight["severity"], string> = { ok: "text-status-success", attention: "text-status-pending", alert: "text-status-pending" };

const NO_EXPENSE_FIGURES: Figures["expenses"] = { hasSources: false, byCategory: [], directCents: 0, totalCents: 0, afterDirectCents: 0, afterAllCents: 0, toClassify: { count: 0, cents: 0 }, vatUnknownCents: 0 };

function isEmpty(f: Figures): boolean {
  return f.sold.htCents === 0 && f.cashedTtcCents === 0 && f.clients.rows.length === 0 && f.items.rows.length === 0 && f.quotes.signed === 0 && f.expenses.totalCents === 0 && f.expenses.toClassify.count === 0;
}

/**
 * Analyse d'activité (T2.6 étape 1, ADR-036) : dirigeant seul. Chiffres calculés par le serveur au centime, 3 cartes,
 * 3 tableaux, alertes en ambre, export, et « Analyser mon mois » au clic seulement (aucun appel au chargement).
 */
export function Analyse(props: { api: ApiClient; canDownload: boolean; isMicro: boolean; onLedger?: () => void; onCatalog?: () => void; onExpenses?: () => void; onBack: () => void }) {
  const shell = useLayout() === "shell";
  const today = localToday();
  const [kind, setKind] = useState<Period["kind"]>("MOIS");
  const choices = kind === "MOIS" ? L.monthChoices(today) : L.quarterChoices(today);
  const [period, setPeriod] = useState<Period>(choices[0]!);
  const [data, setData] = useState<AnalyticsDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [insights, setInsights] = useState<{ list: ActivityInsight[] | null; stale: boolean; message: string | null }>({ list: null, stale: false, message: null });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    setData(null);
    setInsights({ list: null, stale: false, message: null });
    Promise.all([props.api.analytics(period.start, period.end), props.api.analyticsInsights(period.start, period.end)]).then(
      ([d, i]) => {
        if (!alive) return;
        setData(d);
        setInsights({ list: i.insights, stale: i.stale, message: null });
        setError(null);
      },
      (e) => alive && setError(errorMessage(e)),
    );
    return () => {
      alive = false;
    };
  }, [props.api, period.start, period.end]);

  async function analyse() {
    setBusy(true);
    try {
      const r = await props.api.analyzeMonth(period.start, period.end);
      setInsights(r.status === "OK" ? { list: r.insights ?? [], stale: false, message: null } : { list: insights.list, stale: insights.stale, message: L.insightsMessage(r.status) });
    } catch {
      setInsights({ ...insights, message: L.insightsMessage("INDISPONIBLE") });
    } finally {
      setBusy(false);
    }
  }

  async function download(format: "pdf" | "csv") {
    try {
      const b = await props.api.analyticsExport(format, period.start, period.end);
      if (!b) return setError("Export introuvable.");
      const url = URL.createObjectURL(new Blob([b], { type: format === "pdf" ? "application/pdf" : "text/csv" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `analyse-activite-${period.start.slice(0, 7)}.${format}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const f = data?.figures ?? null;
  const prof = data?.profile ?? null;
  const empty = f ? isEmpty(f) : false;
  const vat = prof?.chargesVat ?? true;
  const x: Figures["expenses"] = f?.expenses ?? NO_EXPENSE_FIGURES;
  return (
    <StepScreen step={null} title="Analyse d'activité" wide>
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Période"
          className={selectClass}
          value={keyOf(period)}
          onChange={(e) => setPeriod(choices.find((c) => keyOf(c) === e.target.value) ?? choices[0]!)}
        >
          {choices.map((c, i) => (
            <option key={keyOf(c)} value={keyOf(c)}>
              {L.periodTitle(c, i === 0)}
            </option>
          ))}
        </select>
        <Button
          variant="secondary"
          onClick={() => {
            const next = kind === "MOIS" ? "TRIMESTRE" : "MOIS";
            setKind(next);
            setPeriod((next === "MOIS" ? L.monthChoices(today) : L.quarterChoices(today))[0]!);
          }}
        >
          {kind === "MOIS" ? "Voir par trimestre" : "Voir par mois"}
        </Button>
      </div>
      {error && <Message tone="warning">{error}</Message>}
      {!f && !error && <p className="text-base text-text-muted">Chargement…</p>}
      {f && empty && <p className="text-base text-text-body">{L.EMPTY}</p>}
      {f && !empty && (
        <>
          <div data-summary className={shell ? "grid grid-cols-2 gap-4" : "grid gap-3 md:grid-cols-3"}>
            <Card className="flex flex-col gap-1 p-4">
              <p className="text-base text-text-muted">{L.soldTitle(vat)}</p>
              <p className="amount text-xl font-semibold text-text-primary">{formatCents(f.sold.htCents)}</p>
              {L.changeLabel(f.sold.change, f.sold.comparison) && <p className="amount text-base text-text-body">{L.changeLabel(f.sold.change, f.sold.comparison)}</p>}
              <p className="text-base text-text-muted">
                {L.cashedTitle(vat)} : <span className="amount">{formatCents(f.cashedTtcCents)}</span>
              </p>
            </Card>
            <Card className="flex flex-col gap-1 p-4">
              <p className="text-base text-text-muted">Après vos frais</p>
              {x.hasSources ? (
                <>
                  <p className={rowClass}>
                    <span>{L.AFTER_DIRECT}</span>
                    <span className="amount whitespace-nowrap font-semibold text-text-primary">{formatCents(x.afterDirectCents)}</span>
                  </p>
                  <p className={rowClass}>
                    <span>{L.AFTER_ALL}</span>
                    <span className="amount whitespace-nowrap font-semibold text-text-primary">{formatCents(x.afterAllCents)}</span>
                  </p>
                  {x.toClassify.count > 0 && <p className="text-base text-text-muted">{L.PROVISIONAL}</p>}
                  {x.toClassify.count > 0 && (
                    <p className="amount text-base text-status-pending">
                      {L.toClassifyLabel(x.toClassify)}{" "}
                      {props.onExpenses && (
                        <Button variant="link" className="px-0" onClick={props.onExpenses}>
                          Mes frais
                        </Button>
                      )}
                    </p>
                  )}
                </>
              ) : (
                <p className="text-base text-text-body">
                  {L.NO_EXPENSES}{" "}
                  {props.onExpenses && (
                    <Button variant="link" className="px-0" onClick={props.onExpenses}>
                      Mes frais
                    </Button>
                  )}
                </p>
              )}
            </Card>
            <Card className={`flex flex-col gap-1 p-4 ${shell ? "col-span-2" : ""}`}>
              <p className="text-base text-text-muted">Ce qui vous rapporte le plus</p>
              {f.items.top ? (
                <>
                  <p className="text-base font-semibold text-text-primary">{f.items.top.label}</p>
                  {f.items.top.marginCents !== null ? (
                    <p className="amount text-base text-text-body">{formatCents(f.items.top.marginCents)} de marge</p>
                  ) : (
                    <p className="text-base text-text-body">{L.ADD_PURCHASE_PRICES}</p>
                  )}
                </>
              ) : (
                <p className="text-base text-text-body">—</p>
              )}
            </Card>
          </div>
          <p className="amount text-base text-text-body">
            {L.quotesLabel(f.quotes)} · {L.delayLabel(f.collection.avgDays, f.collection.count)}
          </p>
          {x.hasSources && x.vatUnknownCents > 0 && <p className="amount text-base text-text-muted">{L.vatUnknownLabel(x.vatUnknownCents)}</p>}
          {f.dropAlert && <p className="text-base font-semibold text-status-pending">{L.DROP}</p>}

          <section aria-label="Vos meilleurs clients" className="flex flex-col gap-1">
            <h2 className="text-lg font-semibold text-text-primary">Vos meilleurs clients</h2>
            {f.clients.concentrationAlert && f.clients.top3ShareBp !== null && (
              <p className="text-base text-status-pending">
                {L.CONCENTRATION} <span className="amount">({L.topShareLabel(f.clients.rows.length + (f.clients.others?.count ?? 0), f.clients.top3ShareBp)})</span>.
              </p>
            )}
            {f.clients.rows.map((c) => (
              <p key={c.key} className={rowClass}>
                <span>{c.name}</span>
                <span className="amount whitespace-nowrap">
                  {formatCents(c.htCents)}
                  {f.sold.htCents > 0 && <span className="ml-3 text-text-muted">{formatPercentBp(mulDivRound(c.htCents, 10_000, f.sold.htCents))}</span>}
                </span>
              </p>
            ))}
            {f.clients.others && (
              <p className={rowClass}>
                <span>Autres ({f.clients.others.count})</span>
                <span className="amount">{formatCents(f.clients.others.htCents)}</span>
              </p>
            )}
            {f.clients.withoutInvoiceHtCents !== 0 && (
              <p className={rowClass}>
                <span>{L.WITHOUT_INVOICE}</span>
                <span className="amount">{formatCents(f.clients.withoutInvoiceHtCents)}</span>
              </p>
            )}
          </section>

          <section aria-label="Ce qui vous rapporte le plus" className="flex flex-col gap-1">
            <h2 className="text-lg font-semibold text-text-primary">Ce qui vous rapporte le plus</h2>
            {f.items.rows.map((r) => (
              <div key={r.key} className="flex flex-col">
                <p className={rowClass}>
                  <span>{r.label}</span>
                  <span className="amount whitespace-nowrap">{formatCents(r.salesCents)}</span>
                </p>
                <p className="flex justify-between gap-3 text-base text-text-muted">
                  <span>{r.missing ? L.missingLabel(r.missing) : r.estimated ? "estimée au prix d'achat actuel" : ""}</span>
                  {r.marginCents !== null && (
                    <span className="amount whitespace-nowrap">
                      marge {formatCents(r.marginCents)}
                      {r.coveredCents > 0 && ` · ${formatPercentBp(mulDivRound(r.marginCents, 10_000, r.coveredCents))}`}
                    </span>
                  )}
                </p>
              </div>
            ))}
            <p className={`${rowClass} font-semibold text-text-primary`}>
              <span>Marge connue</span>
              <span className="amount">
                {formatCents(f.items.marginCents)}
                {f.items.marginRateBp !== null && ` · ${formatPercentBp(f.items.marginRateBp)}`}
              </span>
            </p>
            {f.items.coverageBp !== null && <p className="text-base text-text-muted">{L.coverageLabel(f.items.coverageBp)}</p>}
            {L.estimatedLabel(f.items.estimatedBp) && <p className="text-base text-text-muted">{L.estimatedLabel(f.items.estimatedBp)}</p>}
            {(f.items.coverageBp ?? 0) < 10_000 && (
              <p className="text-base text-text-body">
                {L.ADD_PURCHASE_PRICES}{" "}
                {props.onCatalog && (
                  <Button variant="link" className="px-0" onClick={props.onCatalog}>
                    Mon catalogue
                  </Button>
                )}
              </p>
            )}
            <p className="text-base text-text-muted">
              Biens : <span className="amount">{formatCents(f.items.byNature.BIEN.salesCents)}</span> · Prestations : <span className="amount">{formatCents(f.items.byNature.SERVICE.salesCents)}</span>
            </p>
            {f.items.differsFromSold && (
              <p className="text-base text-text-muted">
                {L.DIFFERS_NOTE} {L.DEPOSITS_NOTE}
              </p>
            )}
          </section>

          {x.hasSources && (
            <section aria-label="Vos frais par catégorie" className="flex flex-col gap-1">
              <h2 className="text-lg font-semibold text-text-primary">Vos frais par catégorie</h2>
              {x.byCategory.length === 0 && <p className="text-base text-text-body">Aucun frais classé sur cette période.</p>}
              {x.byCategory.map((c) => (
                <p key={c.category} className={rowClass}>
                  <span>
                    {categoryLabel(c.category as ExpenseCategory)}
                    {c.rising && <span className="ml-2 text-status-pending">{L.RISING}</span>}
                  </span>
                  <span className="amount whitespace-nowrap">
                    {formatCents(c.cents)}
                    {c.changeBp !== null && <span className={`ml-3 ${c.rising ? "text-status-pending" : "text-text-muted"}`}>{`${c.changeBp > 0 ? "+" : ""}${formatPercentBp(c.changeBp)}`}</span>}
                  </span>
                </p>
              ))}
              <p className={`${rowClass} font-semibold text-text-primary`}>
                <span>Tous vos frais</span>
                <span className="amount">{formatCents(x.totalCents)}</span>
              </p>
              <p className="text-base text-text-muted">Évolution : par rapport aux 3 mois d'avant, seulement pour un mois terminé et entièrement classé.</p>
            </section>
          )}

          <section aria-label="Mois par mois" className={`flex w-full flex-col gap-1 ${shell ? "rounded-[16px] border border-line-subtle bg-chrome-surface p-5" : ""}`}>
            <h2 className="text-lg font-semibold text-text-primary">Mois par mois</h2>
            <p className={`grid ${x.hasSources ? "grid-cols-3 md:grid-cols-6" : "grid-cols-4"} gap-2 text-base text-text-muted ${shell ? "border-b border-line-subtle pb-2" : ""}`}>
              <span>Mois</span>
              <span className="text-right">Vendu</span>
              <span className={`text-right ${x.hasSources ? "hidden md:block" : ""}`}>Encaissé</span>
              {x.hasSources && <span className="hidden text-right md:block">Frais</span>}
              {x.hasSources && <span className="text-right">{L.AFTER_ALL}</span>}
              <span className={`text-right ${x.hasSources ? "hidden md:block" : ""}`}>Marge connue</span>
            </p>
            {[...f.months].reverse().map((m) => (
              <p key={m.period.start} className={`amount grid ${x.hasSources ? "grid-cols-3 md:grid-cols-6" : "grid-cols-4"} gap-2 text-base text-text-body`}>
                <span>{L.periodTitle(m.period, false)}</span>
                <span className="text-right">{formatCents(m.soldHtCents)}</span>
                <span className={`text-right ${x.hasSources ? "hidden md:block" : ""}`}>{formatCents(m.cashedTtcCents)}</span>
                {x.hasSources && <span className="hidden text-right md:block">{formatCents(m.expensesCents)}</span>}
                {x.hasSources && (
                  <span className="text-right">
                    {formatCents(m.afterAllCents)}
                    {m.incomplete && <span className="block text-text-muted">à compléter</span>}
                  </span>
                )}
                <span className={`text-right ${x.hasSources ? "hidden md:block" : ""}`}>{formatCents(m.marginCents)}</span>
              </p>
            ))}
          </section>

          <section aria-label="Constats" className="flex flex-col gap-2">
            {insights.stale && <p className="text-base text-status-pending">{L.STALE}</p>}
            {insights.list?.map((c, i) => (
              <Card key={i} className="flex flex-col gap-1 p-4">
                <p className={`text-base font-semibold ${SEVERITY[c.severity]}`}>{c.title}</p>
                <p className="text-base text-text-body">{c.observation}</p>
                {c.suggestedAction && <p className="text-base text-text-muted">{c.suggestedAction}</p>}
              </Card>
            ))}
            {insights.message && <Message tone="info">{insights.message}</Message>}
            {insights.list && <p className="text-base text-text-muted">{L.DISCLAIMER}</p>}
          </section>
        </>
      )}
      {f && (
        <div className="flex flex-col gap-1">
          {(props.canDownload || (shell && props.isMicro && props.onLedger)) && (
            <div data-links className={`flex flex-wrap items-center ${shell ? "gap-x-6 gap-y-1" : "gap-2"}`}>
              {props.canDownload && (
                <>
                  <span className="text-base text-text-body">{L.exportLabel(prof?.hasAccountant ?? false)} :</span>
                  <Button variant="link" className={shell ? "px-0" : undefined} onClick={() => void download("pdf")}>
                    PDF
                  </Button>
                  <Button variant="link" className={shell ? "px-0" : undefined} onClick={() => void download("csv")}>
                    Tableur
                  </Button>
                </>
              )}
              {shell && props.isMicro && props.onLedger && (
                <Button variant="link" className="px-0" onClick={props.onLedger}>
                  Voir mon livre des recettes
                </Button>
              )}
            </div>
          )}
          {prof && !prof.hasAccountant && <p className="text-base text-text-muted">{L.KEEP_PROOFS}</p>}
          {/* Téléphone et fenêtre étroite : même ordre qu'avant. */}
          {!shell && props.isMicro && props.onLedger && (
            <Button variant="link" className="self-start px-0" onClick={props.onLedger}>
              Voir mon livre des recettes
            </Button>
          )}
          <p className="text-base text-text-muted">{L.SOURCE_NOTE}</p>
        </div>
      )}
      <BottomActions>
        {f && !empty && (
          <Button onClick={() => void analyse()} disabled={busy}>
            {busy ? "Analyse en cours…" : L.analyseButton(period.kind)}
          </Button>
        )}
        <HomeBackButton onClick={props.onBack}>
          Retour à l'accueil
        </HomeBackButton>
      </BottomActions>
    </StepScreen>
  );
}
