import { formatCents, type ClientDto, type ClientOverviewDto, type OverviewLine, type OverviewSection, type TradePack } from "@timbak/shared";
import { useEffect, useState } from "react";
import { ApiError, errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Card } from "../../components/shadcn/card.js";
import { TONE_CLASS } from "../catalog/stock-label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { Page } from "../../components/Page.js";
import { useLayout } from "../../shell/layout.js";
import { anonymizeRefusal, archiveConfirm, CLIENTS_TEXT, overviewLineText, pendingItems, sectionTitle } from "./clients-text.js";
import { frDateIn } from "../quotes/quote-label.js";
import { useOrgTimeZone } from "../../lib/org-time-zone.js";

/** Jour de l'anonymisation, à l'heure de l'appareil (« 16/12/2026 »). */
const addressOf = (c: ClientDto) => [c.addressLine1, c.addressLine2, [c.postalCode, c.city].filter(Boolean).join(" ")].filter(Boolean).join(", ");

/**
 * Fiche client (Classeur, ADR-043) : tout ce qui concerne ce client, 5 dernières lignes par section (« Tout voir »
 * déplie), totaux calculés par le serveur. [Nouveau devis] principal ; archiver = lien discret avec confirmation qui
 * liste ce qui reste en cours (les relances et les dossiers continuent).
 */
export function FicheClient(props: {
  api: ApiClient;
  id: string;
  pack: TradePack | null;
  refreshKey: number;
  onOpen: (section: OverviewSection, line: OverviewLine) => void;
  onEdit: (client: ClientDto) => void;
  onNewQuote: (client: ClientDto) => void;
  onDone: (text: string) => void;
  onBack: () => void;
}) {
  const tz = useOrgTimeZone();
  const layout = useLayout();
  const [o, setO] = useState<ClientOverviewDto | null>(null);
  const [full, setFull] = useState<Partial<Record<OverviewSection, OverviewLine[]>>>({});
  const [confirm, setConfirm] = useState<string[] | null>(null);
  const [confirmAnonymize, setConfirmAnonymize] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    props.api.clientOverview(props.id).then(
      (x) => {
        if (!alive) return;
        setO(x);
        setFull({});
      },
      (e: unknown) => alive && setError(errorMessage(e)),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.id, props.refreshKey, tick]);

  async function seeAll(key: OverviewSection) {
    try {
      const x = await props.api.clientOverview(props.id, key);
      setFull((f) => ({ ...f, [key]: x.sections.find((s) => s.key === key)?.lines ?? [] }));
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function askArchive() {
    if (!o) return;
    setBusy(true);
    setError(null);
    try {
      // Comptes complets (pas seulement les 5 lignes affichées).
      const lines = async (k: OverviewSection) => (o.sections.some((s) => s.key === k) ? ((await props.api.clientOverview(props.id, k)).sections[0]?.lines ?? []) : []);
      const [quotes, folders, missions] = await Promise.all([lines("QUOTES"), lines("FOLDERS"), lines("MISSIONS")]);
      setConfirm(
        pendingItems(
          {
            dueCount: o.totals.dueCount,
            waitingQuotes: quotes.filter((l) => l.state === "EN_ATTENTE").length,
            openFolders: folders.filter((l) => !l.archived).length,
            openMissions: missions.filter((l) => l.state === "A_FAIRE" || l.state === "COMMENCEE").length,
          },
          props.pack,
        ),
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function setArchived(archive: boolean) {
    setBusy(true);
    setError(null);
    try {
      await (archive ? props.api.archiveClient(props.id) : props.api.restoreClient(props.id));
      setConfirm(null);
      props.onDone(archive ? CLIENTS_TEXT.archivedDone : CLIENTS_TEXT.restored);
      setTick((n) => n + 1);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function anonymize() {
    setBusy(true);
    setError(null);
    try {
      await props.api.anonymizeClient(props.id);
      setConfirmAnonymize(false);
      props.onDone(CLIENTS_TEXT.anonymizedDone);
      setTick((n) => n + 1);
    } catch (e) {
      setConfirmAnonymize(false);
      setError((e instanceof ApiError && anonymizeRefusal(e.code, props.pack)) || errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (!o)
    return (
      <StepScreen step={null} title={CLIENTS_TEXT.listTitle}>
        {error ? <Message tone="warning">{error}</Message> : <p className="text-base text-text-muted" aria-busy="true" />}
        <BottomActions>
          <Button variant="secondary" onClick={props.onBack}>
            {CLIENTS_TEXT.back}
          </Button>
        </BottomActions>
      </StepScreen>
    );

  const c = o.client;
  const anonymized = c.anonymizedAt !== null;
  const contact = [c.email, c.phone, addressOf(c)].filter(Boolean).join(" · ");
  return (
    <Page
      title={c.name}
      wide
      primary={
        anonymized ? undefined : c.archived ? (
          <Button disabled={busy} onClick={() => void setArchived(false)}>
            {CLIENTS_TEXT.restore}
          </Button>
        ) : (
          <Button onClick={() => props.onNewQuote(c)}>{CLIENTS_TEXT.newQuote}</Button>
        )
      }
      aside={
        <>
          {c.archived && (
            <p role="status" className="rounded-[16px] border border-[var(--border-card)] px-4 py-3 text-base text-text-body">
              {c.anonymizedAt ? CLIENTS_TEXT.anonymizedOn(frDateIn(c.anonymizedAt, tz)) : CLIENTS_TEXT.archived}
            </p>
          )}
          {!anonymized && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-base text-text-body">{contact || " "}</p>
              <Button variant="secondary" className="w-auto" onClick={() => props.onEdit(c)}>
                {CLIENTS_TEXT.edit}
              </Button>
            </div>
          )}
          <div className={`grid grid-cols-1 gap-3 ${layout === "shell" ? "" : "md:grid-cols-2"}`}>
            <Card>
              <p className="text-base text-text-muted">{CLIENTS_TEXT.invoicedThisYear(o.totals.year)}</p>
              <p className="amount text-2xl font-semibold text-text-primary">{formatCents(o.totals.invoicedCents)}</p>
              <p className="text-base text-text-muted">{CLIENTS_TEXT.invoicedHelp}</p>
            </Card>
            <Card>
              <p className="text-base text-text-muted">{CLIENTS_TEXT.due}</p>
              <p className={`amount text-2xl font-semibold ${o.totals.dueCents > 0 ? "text-status-pending" : "text-text-primary"}`}>{formatCents(o.totals.dueCents)}</p>
              <p className="text-base text-text-muted">{CLIENTS_TEXT.dueHelp(o.totals.dueCount)}</p>
            </Card>
          </div>
        </>
      }
      actions={
        <>
          {!c.archived && confirm === null && (
            <Button variant="link" disabled={busy} onClick={() => void askArchive()}>
              {CLIENTS_TEXT.archive}
            </Button>
          )}
          {!anonymized && !confirmAnonymize && confirm === null && (
            <Button variant="link" className="text-text-muted" disabled={busy} onClick={() => setConfirmAnonymize(true)}>
              {CLIENTS_TEXT.anonymize}
            </Button>
          )}
          <Button variant="secondary" onClick={props.onBack}>
            {CLIENTS_TEXT.back}
          </Button>
        </>
      }
      notice={
        confirm !== null || confirmAnonymize ? (
          <>
            {confirm !== null && (
              <Card className="border-status-pending/40" role="alertdialog" aria-label={CLIENTS_TEXT.archiveTitle}>
                <p className="text-base font-semibold text-text-primary">{CLIENTS_TEXT.archiveTitle}</p>
                <p className="text-base text-text-body">{archiveConfirm(c.name, confirm, props.pack)}</p>
                <div className="flex flex-col gap-2 md:flex-row">
                  <Button variant="secondary" disabled={busy} onClick={() => void setArchived(true)}>
                    {CLIENTS_TEXT.archiveYes}
                  </Button>
                  <Button variant="secondary" disabled={busy} onClick={() => setConfirm(null)}>
                    {CLIENTS_TEXT.archiveNo}
                  </Button>
                </div>
              </Card>
            )}
            {confirmAnonymize && (
              <Card className="border-status-warning/40" role="alertdialog" aria-label={CLIENTS_TEXT.anonymizeTitle}>
                <p className="text-base font-semibold text-text-primary">{CLIENTS_TEXT.anonymizeTitle}</p>
                <p className="text-base text-text-body">{CLIENTS_TEXT.anonymizeText}</p>
                <div className="flex flex-col gap-2 md:flex-row">
                  <Button variant="secondary" className="border-status-warning text-status-warning" disabled={busy} onClick={() => void anonymize()}>
                    {CLIENTS_TEXT.anonymizeYes}
                  </Button>
                  <Button variant="secondary" disabled={busy} onClick={() => setConfirmAnonymize(false)}>
                    {CLIENTS_TEXT.anonymizeNo}
                  </Button>
                </div>
              </Card>
            )}
          </>
        ) : null
      }
    >
      {error && <Message tone="warning">{error}</Message>}
      {o.sections.length === 0 && <p className="text-base text-text-body">{CLIENTS_TEXT.emptyCard}</p>}
      {o.sections.map((s) => {
        const lines = full[s.key] ?? s.lines;
        const title = sectionTitle(s.key, s.count, props.pack);
        return (
          <section key={s.key} className="flex flex-col gap-2" aria-label={title}>
            <h2 className="text-lg font-semibold text-text-primary">{title}</h2>
            <ul className="flex flex-col gap-2">
              {lines.map((l) => {
                const t = overviewLineText(s.key, l, props.pack);
                return (
                  <li key={l.id}>
                    <button type="button" onClick={() => props.onOpen(s.key, l)} className="flex min-h-12 w-full flex-col gap-1 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 py-3 text-left hover:bg-chrome-hover">
                      <span className="truncate text-base font-semibold text-text-primary">{t.title}</span>
                      <span className={`amount text-base ${TONE_CLASS[t.tone]}`}>{t.detail}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {s.count > s.lines.length && (
              <Button variant="link" className="self-start" onClick={() => (full[s.key] ? setFull((f) => ({ ...f, [s.key]: undefined })) : void seeAll(s.key))}>
                {full[s.key] ? CLIENTS_TEXT.seeLess : CLIENTS_TEXT.seeAll(s.count)}
              </Button>
            )}
          </section>
        );
      })}
    </Page>
  );
}
