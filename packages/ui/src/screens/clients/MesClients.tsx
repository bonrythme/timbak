import { HomeBackButton } from "../../components/HomeBackButton.js";
import type { ClientDto, ClientSummary } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { Page } from "../../components/Page.js";
import { CLIENTS_TEXT, sortClients, summaryText } from "./clients-text.js";

/**
 * « Mes clients » (Classeur, ADR-043) : activité la plus récente en haut, une ligne courte par client ; le résumé vient
 * avec la liste en un seul appel. [Nouveau client] principal ; « Clients archivés » en lien discret.
 */
export function MesClients(props: { api: ApiClient; refreshKey: number; archived: boolean; onOpen: (id: string) => void; onNew: () => void; onToggleArchived: () => void; onBack: () => void }) {
  const [data, setData] = useState<{ clients: ClientDto[]; summaries: ClientSummary[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setData(null);
    setError(null);
    props.api.clientsWithSummary(props.archived).then(
      (d) => alive && setData(d),
      (e: unknown) => alive && setError(errorMessage(e)),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.refreshKey, props.archived]);

  const title = props.archived ? CLIENTS_TEXT.archivedTitle : CLIENTS_TEXT.listTitle;
  const bySummary = new Map((data?.summaries ?? []).map((s) => [s.clientId, s]));
  const list = data ? sortClients(data.clients, data.summaries) : null;
  return (
    <Page
      title={title}
      primary={!props.archived && <Button onClick={props.onNew}>{CLIENTS_TEXT.newClient}</Button>}
      actions={
        <>
          <Button variant="link" onClick={props.onToggleArchived}>
            {props.archived ? CLIENTS_TEXT.showCurrent : CLIENTS_TEXT.showArchived}
          </Button>
          <HomeBackButton onClick={props.onBack}>
            {CLIENTS_TEXT.backHome}
          </HomeBackButton>
        </>
      }
    >
      {error && <Message tone="warning">{error}</Message>}
      {list !== null && list.length === 0 && <p className="text-base text-text-body">{props.archived ? CLIENTS_TEXT.noneArchived : CLIENTS_TEXT.none}</p>}
      <ul className="flex flex-col gap-2" aria-label={title}>
        {list?.map((c) => {
          const s = bySummary.get(c.id);
          return (
            <li key={c.id}>
              <button type="button" onClick={() => props.onOpen(c.id)} className="flex min-h-12 w-full flex-col gap-1 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 py-3 text-left hover:bg-chrome-hover">
                <span className="truncate text-base font-semibold text-text-primary">{c.name}</span>
                <span className={`amount text-base ${s && s.dueCount > 0 ? "text-status-pending" : "text-text-body"}`}>{summaryText(s)}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </Page>
  );
}
