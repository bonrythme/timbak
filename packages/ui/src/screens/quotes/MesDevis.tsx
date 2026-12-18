import { HomeBackButton } from "../../components/HomeBackButton.js";
import { formatCents, type QuoteListItemDto } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { keepAsNewDraft, localDraftNotice, mergeQuoteList, type QuoteRow } from "../../offline/drafts.js";
import { offlineBanner, readThrough, useOfflineTick, useOnline, useRefreshWhenOnline, type OfflineSession } from "../../offline/session.js";
import type { LocalDraft } from "../../offline/store.js";
import { Button } from "../../components/shadcn/button.js";
import { TONE_CLASS } from "../catalog/stock-label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { Page } from "../../components/Page.js";
import { quoteStateLabel } from "./quote-label.js";
import { useOrgTimeZone } from "../../lib/org-time-zone.js";

/** Mes devis (T2.2) : plus récent en haut, un seul bouton principal « Nouveau devis » ; « Dicter un devis » à côté (T2.2 étape 2). */
export function MesDevis(props: {
  api: ApiClient;
  /** T3.2 : liste en cache sans réseau, et brouillons faits sur l'appareil. */
  offline: OfflineSession;
  refreshKey: number;
  onOpen: (q: QuoteListItemDto) => void;
  onOpenLocal: (d: LocalDraft) => void;
  onNew: () => Promise<void>;
  onDictate: () => void;
  onSettings: () => void;
  onBack: () => void;
}) {
  const tz = useOrgTimeZone();
  const { offline } = props;
  const [quotes, setQuotes] = useState<QuoteListItemDto[] | null>(null);
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const refresh = useRefreshWhenOnline(cachedAt !== null);
  const [locals, setLocals] = useState<LocalDraft[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const tick = useOfflineTick(offline);
  const online = useOnline();

  useEffect(() => {
    let alive = true;
    readThrough(offline, "quotes", () => props.api.quotes()).then(
      (r) => {
        if (!alive) return;
        setQuotes(r.value);
        setCachedAt(r.fromCache ? r.fetchedAt : null);
      },
      (e) => alive && setError(errorMessage(e)),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.refreshKey, offline, tick, refresh]);

  useEffect(() => {
    let alive = true;
    void offline.store.drafts.list().then((l) => alive && setLocals(l));
    return () => {
      alive = false;
    };
  }, [offline, tick, props.refreshKey]);

  const rows: QuoteRow[] = quotes === null ? [] : mergeQuoteList(quotes, locals);

  async function keepNew(d: LocalDraft) {
    await keepAsNewDraft(offline.store, d.localDraftId, Date.now());
    offline.notify();
    offline.engine.kick();
  }

  async function removeLocal(d: LocalDraft) {
    await offline.store.drafts.remove(d.localDraftId);
    offline.notify();
  }

  async function create() {
    setBusy(true);
    setError(null);
    try {
      await props.onNew();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <Page
      title="Mes devis"
      primary={
          <Button onClick={() => void create()} disabled={busy}>
            Nouveau devis
          </Button>
      }
      actions={
        <>
          <Button variant="secondary" onClick={props.onDictate} disabled={busy || !online}>
            Dicter un devis
          </Button>
          {!online && <p className="text-base text-text-body">Il faut du réseau pour dicter un devis.</p>}
          <Button variant="link" onClick={props.onSettings}>
            Réglages des devis
          </Button>
          <HomeBackButton onClick={props.onBack}>
            Retour à l'accueil
          </HomeBackButton>
        </>
      }
    >
      {cachedAt !== null && <Message tone="warning">{offlineBanner(cachedAt, tz)}</Message>}
      {offline.volatile && <Message tone="warning">Hors-ligne indisponible sur cet appareil : sans réseau, un brouillon n'est gardé que tant que l'application reste ouverte.</Message>}
      {error && <Message tone="warning">{error}</Message>}
      {quotes !== null && rows.length === 0 && <p className="text-base text-text-body">Aucun devis pour l'instant. Votre premier devis prend deux minutes.</p>}
      <ul className="flex flex-col gap-2" aria-label="Devis">
        {rows.map((row) => {
          if (row.kind === "local") return <LocalRow key={row.draft.localDraftId} draft={row.draft} onOpen={() => props.onOpenLocal(row.draft)} onKeep={() => void keepNew(row.draft)} onRemove={() => void removeLocal(row.draft)} />;
          const q = row.quote;
          const s = quoteStateLabel(q.displayState, q.validUntil);
          const notice = row.local ? localDraftNotice(row.local) : null;
          return (
            <li key={q.id}>
              <button type="button" onClick={() => props.onOpen(q)} className="flex min-h-12 w-full flex-col gap-1 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 py-3 text-left hover:bg-chrome-hover">
                <span className="flex w-full items-baseline justify-between gap-3">
                  <span className="text-base font-semibold text-text-primary">
                    <span className="amount">{q.number ?? "Brouillon"}</span> · {q.clientName ?? "Sans client"}
                  </span>
                  <span className="amount whitespace-nowrap text-base text-text-body">{formatCents(q.totalTtcCents)} TTC</span>
                </span>
                <span className={`text-base ${TONE_CLASS[s.tone]}`}>{s.text}</span>
                {notice && <span className={`text-base ${TONE_CLASS.pending}`}>{notice}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </Page>
  );
}

/** Brouillon de l'appareil pas encore sur le serveur (nouveau, copie ou « Pas enregistré »). */
function LocalRow(props: { draft: LocalDraft; onOpen: () => void; onKeep: () => void; onRemove: () => void }) {
  const d = props.draft;
  const notice = localDraftNotice(d);
  const abandoned = d.state === "PAS_ENREGISTRE" && d.problem === "BROUILLON_ABANDONNE";
  return (
    <li className="flex flex-col gap-2">
      <button type="button" onClick={props.onOpen} className="flex min-h-12 w-full flex-col gap-1 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 py-3 text-left hover:bg-chrome-hover">
        <span className="text-base font-semibold text-text-primary">Brouillon sur cet appareil</span>
        {notice && <span className={`text-base ${TONE_CLASS.pending}`}>{notice}</span>}
      </button>
      {abandoned && (
        <span className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={props.onKeep}>
            Le garder comme nouveau brouillon
          </Button>
          <Button variant="secondary" onClick={props.onRemove}>
            Supprimer
          </Button>
        </span>
      )}
    </li>
  );
}
