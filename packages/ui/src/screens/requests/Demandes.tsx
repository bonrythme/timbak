import { useLayout } from "../../shell/layout.js";
import { HomeBackButton } from "../../components/HomeBackButton.js";
import { REQUEST_LIMITS, type ClientRequestListItem } from "@timbak/shared";
import { useEffect, useState, type FormEvent } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { TONE_CLASS } from "../catalog/stock-label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { Page } from "../../components/Page.js";
import { frDateIn } from "../quotes/quote-label.js";
import { REQUEST_TEXT, requestBadge, requestErrorText } from "./requests-text.js";

const errText = (e: unknown) => {
  const code = typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : "";
  return requestErrorText(code) ?? errorMessage(e);
};

function Row(props: { r: ClientRequestListItem; onOpen: (id: string) => void }) {
  const b = requestBadge(props.r);
  return (
    <li>
      <button type="button" onClick={() => props.onOpen(props.r.id)} className="flex min-h-12 w-full flex-col gap-1 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 py-3 text-left hover:bg-chrome-hover">
        <span className="flex items-center justify-between gap-2">
          <span className={`truncate text-base ${props.r.status === "NOUVELLE" ? "font-semibold" : ""} text-text-primary`}>{props.r.name ?? REQUEST_TEXT.noName}</span>
          <span className="amount shrink-0 text-base text-text-muted">{frDateIn(props.r.receivedAt, props.r.timeZone)}</span>
        </span>
        <span className="line-clamp-2 text-base text-text-body">{props.r.summary}</span>
        <span className={`text-base font-semibold ${TONE_CLASS[b.tone]}`}>{b.text}</span>
      </button>
    </li>
  );
}

function StartCard(props: { title: string; text: string; onClick: () => void }) {
  return (
    <button type="button" onClick={props.onClick} className="flex min-h-12 flex-col gap-2 rounded-[16px] border border-line-subtle bg-chrome-surface p-5 text-left hover:bg-chrome-hover">
      <span className="text-base font-semibold text-text-primary">{props.title}</span>
      <span className="text-base text-text-muted">{props.text}</span>
    </button>
  );
}

/**
 * « Demandes » (T4.1 étape 2, ADR-045) : nouvelles d'abord, une pastille en mots par demande, indésirables repliées.
 * [Coller un email] lit un email reçu ailleurs ; rien n'est envoyé au client depuis cet écran.
 */
export function Demandes(props: { api: ApiClient; onOpen: (id: string) => void; onLink: () => void; onInbound: () => void; onBack: () => void }) {
  const layout = useLayout();
  const [ignored, setIgnored] = useState(false);
  const [list, setList] = useState<ClientRequestListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pasting, setPasting] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    setList(null);
    props.api.requests(ignored).then(
      (l) => alive && setList(l),
      (e: unknown) => alive && setError(errText(e)),
    );
    return () => {
      alive = false;
    };
  }, [props.api, ignored]);

  async function paste(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const r = await props.api.pasteRequest(text.trim());
      props.onOpen(r.id);
    } catch (err) {
      setError(errText(err));
      setBusy(false);
    }
  }

  const spam = list?.filter((r) => r.readingState === "INDESIRABLE") ?? [];
  const main = list?.filter((r) => r.readingState !== "INDESIRABLE") ?? [];
  const empty = list !== null && main.length === 0 && spam.length === 0;
  /** Ordinateur large, aucune demande : les 3 façons d'en recevoir, côte à côte (pilotes, 18/12). */
  const startCards = layout === "shell" && empty && !ignored && !pasting;
  return (
    <Page
      title={ignored ? REQUEST_TEXT.ignoredTitle : REQUEST_TEXT.listTitle}
      primary={
        pasting ? (
          <Button type="submit" form="coller" disabled={busy || text.trim() === ""}>
            {REQUEST_TEXT.pasteSubmit}
          </Button>
        ) : undefined
      }
      actions={
        pasting ? (
          <>
            <Button variant="secondary" onClick={() => setPasting(false)}>
              {REQUEST_TEXT.cancel}
            </Button>
          </>
        ) : (
          <>
            {!ignored && !startCards && (
              <Button variant="secondary" onClick={() => setPasting(true)}>
                {REQUEST_TEXT.paste}
              </Button>
            )}
            {!startCards && (
              <Button variant="secondary" onClick={props.onLink}>
                {REQUEST_TEXT.myLink}
              </Button>
            )}
            {!startCards && (
              <Button variant="secondary" onClick={props.onInbound}>
                {REQUEST_TEXT.myInbound}
              </Button>
            )}
            <Button variant="link" onClick={() => setIgnored((v) => !v)}>
              {ignored ? REQUEST_TEXT.showCurrent : REQUEST_TEXT.showIgnored}
            </Button>
            <HomeBackButton onClick={props.onBack}>
              {REQUEST_TEXT.backHome}
            </HomeBackButton>
          </>
        )
      }
    >
      {error && <Message tone="warning">{error}</Message>}
      {pasting ? (
        <form id="coller" onSubmit={(e) => void paste(e)} className="flex flex-col gap-3">
          <label className="flex flex-col gap-2 text-base text-text-body">
            {REQUEST_TEXT.pasteLabel}
            <textarea
              rows={8}
              maxLength={REQUEST_LIMITS.pasteChars}
              value={text}
              onChange={(e) => setText(e.target.value)}
              className="w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4 text-base text-text-primary outline-none focus:border-accent-primary"
            />
          </label>
          <p className="text-base text-text-muted">{REQUEST_TEXT.pasteHint}</p>
        </form>
      ) : (
        <>
          {empty && !startCards && <p className="text-base text-text-body">{REQUEST_TEXT.empty}</p>}
          {startCards && (
            <>
              <p className="text-base text-text-body">{REQUEST_TEXT.emptyShell}</p>
              <div data-start-cards className="grid grid-cols-3 gap-4">
                <StartCard title={REQUEST_TEXT.paste} text={REQUEST_TEXT.pasteCard} onClick={() => setPasting(true)} />
                <StartCard title={REQUEST_TEXT.myLink} text={REQUEST_TEXT.linkCard} onClick={props.onLink} />
                <StartCard title={REQUEST_TEXT.myInbound} text={REQUEST_TEXT.inboundCard} onClick={props.onInbound} />
              </div>
            </>
          )}
          <ul className="flex flex-col gap-2" aria-label={REQUEST_TEXT.listTitle}>
            {main.map((r) => (
              <Row key={r.id} r={r} onOpen={props.onOpen} />
            ))}
          </ul>
          {spam.length > 0 && (
            <details className="text-base text-text-body">
              <summary className="min-h-12 cursor-pointer py-3 text-text-muted">
                {REQUEST_TEXT.spam} ({spam.length})
              </summary>
              <ul className="flex flex-col gap-2">
                {spam.map((r) => (
                  <Row key={r.id} r={r} onOpen={props.onOpen} />
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </Page>
  );
}
