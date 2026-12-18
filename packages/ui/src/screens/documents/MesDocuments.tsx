import { HomeBackButton } from "../../components/HomeBackButton.js";
import type { ExternalDocumentListItemDto } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Input } from "../../components/shadcn/input.js";
import { TONE_CLASS } from "../catalog/stock-label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { frDateIn } from "../quotes/quote-label.js";
import { DOC_TEXT, docStateLabel } from "./documents-text.js";
import { useOrgTimeZone } from "../../lib/org-time-zone.js";

/** « Documents signés » (T3.3) : plus récent en haut, recherche par nom, états en mots, [Ranger] (rien n'est supprimé). */
export function MesDocuments(props: { api: ApiClient; refreshKey: number; onOpen: (id: string) => void; onNew: () => void; onBack: () => void }) {
  const tz = useOrgTimeZone();
  const [archived, setArchived] = useState(false);
  const [q, setQ] = useState("");
  const [list, setList] = useState<ExternalDocumentListItemDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [again, setAgain] = useState(0);

  useEffect(() => {
    let alive = true;
    const t = setTimeout(
      () =>
        props.api.documents(archived, q).then(
          (l) => alive && setList(l),
          (e: unknown) => alive && setError(errorMessage(e)),
        ),
      q ? 250 : 0,
    );
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [props.api, props.refreshKey, archived, q, again]);

  async function archive(id: string) {
    setError(null);
    try {
      await props.api.archiveDocument(id);
      setNotice(DOC_TEXT.archived);
      setAgain((n) => n + 1);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <StepScreen step={null} title={DOC_TEXT.listTitle}>
      {error && <Message tone="warning">{error}</Message>}
      {notice && <Message tone="info">{notice}</Message>}
      <Input type="search" value={q} maxLength={100} placeholder={DOC_TEXT.search} aria-label={DOC_TEXT.search} onChange={(e) => setQ(e.target.value)} />
      {list !== null && list.length === 0 && <p className="text-base text-text-body">{DOC_TEXT.empty}</p>}
      <ul className="flex flex-col gap-2" aria-label="Documents">
        {list?.map((d) => (
          <li key={d.id} className="flex items-stretch gap-2">
            <button type="button" onClick={() => props.onOpen(d.id)} className="flex min-h-12 min-w-0 flex-1 flex-col gap-1 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 py-3 text-left hover:bg-chrome-hover">
              <span className="truncate text-base font-semibold text-text-primary">{d.title}</span>
              <span className="text-base text-text-body">
                <span className={TONE_CLASS[d.state === "IMPORTE" ? "neutral" : "ok"]}>{docStateLabel(d.state)}</span> · {frDateIn(d.updatedAt, tz)}
                {d.clientName ? ` · ${d.clientName}` : ""}
              </span>
            </button>
            {!archived && (
              <Button variant="secondary" className="w-auto shrink-0" onClick={() => void archive(d.id)} aria-label={`${DOC_TEXT.archive} : ${d.title}`}>
                {DOC_TEXT.archive}
              </Button>
            )}
          </li>
        ))}
      </ul>
      <BottomActions>
        <Button onClick={props.onNew}>{DOC_TEXT.home}</Button>
        <Button variant="link" onClick={() => setArchived((a) => !a)}>
          {archived ? DOC_TEXT.showCurrent : DOC_TEXT.showArchived}
        </Button>
        <HomeBackButton onClick={props.onBack}>
          Retour à l'accueil
        </HomeBackButton>
      </BottomActions>
    </StepScreen>
  );
}
