import { formatQuantity, STOCK_UNITS, type ClientRequestDetail, type StockUnit } from "@timbak/shared";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { TONE_CLASS } from "../catalog/stock-label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { Page } from "../../components/Page.js";
import { agendaStaleLabel } from "../planning/planning-text.js";
import { frDateIn, frTimeIn } from "../quotes/quote-label.js";
import { lightSentence, REQUEST_TEXT, replyMode, requestBadge, requestErrorText, SOURCE_TEXT, wishedText } from "./requests-text.js";

const errText = (e: unknown) => {
  const code = typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : "";
  return requestErrorText(code) ?? errorMessage(e);
};
const isUnit = (u: string | null): u is StockUnit => u !== null && (STOCK_UNITS as readonly string[]).includes(u);
const section = "flex flex-col gap-2 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4";
const POLL_MS = 3_000;
const POLL_MAX = 20;

/**
 * Fiche d'une demande (T4.1 étape 2, ADR-045) : ce que le client a écrit (texte brut, jamais interprété), ce que
 * Timbak a compris (lignes, période, couleur calculée par le code), coordonnées « à vérifier » tant que le dirigeant
 * ne les a pas confirmées. Un seul bouton principal.
 */
export function FicheDemande(props: { api: ApiClient; id: string; onQuote: (quoteId: string) => void; onReply: () => void; onBack: () => void }) {
  const [d, setD] = useState<ClientRequestDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [contact, setContact] = useState({ name: "", email: "", phone: "", address: "" });

  useEffect(() => {
    let alive = true;
    props.api.openRequest(props.id).then(
      (x) => alive && setD(x),
      (e: unknown) => alive && setError(errText(e)),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.id]);

  // Lecture en cours (à l'arrivée ou au clic) : la fiche se relit toutes les 3 s, une minute au plus.
  const polls = useRef(0);
  const reading = d?.readingState === "A_LIRE" || d?.readingState === "EN_COURS";
  useEffect(() => {
    if (!reading || polls.current >= POLL_MAX) return;
    const timer = setTimeout(() => {
      polls.current++;
      props.api.request(props.id).then(setD, () => undefined);
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [props.api, props.id, reading, d]);

  async function act(fn: () => Promise<ClientRequestDetail | void>) {
    setBusy(true);
    setError(null);
    try {
      const x = await fn();
      if (x) setD(x);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  function startEdit() {
    if (!d) return;
    setContact({ name: d.contact.name ?? "", email: d.contact.email ?? "", phone: d.contact.phone ?? "", address: d.contact.address ?? "" });
    setEditing(true);
  }
  function saveContact(e: FormEvent) {
    e.preventDefault();
    if (!contact.name.trim()) return setError("Indiquez le nom du client.");
    void act(async () => {
      const x = await props.api.saveRequestContact(props.id, { name: contact.name.trim(), email: contact.email.trim() || null, phone: contact.phone.trim() || null, address: contact.address.trim() || null });
      setEditing(false);
      return x;
    });
  }
  function prepareQuote() {
    void act(async () => {
      const r = await props.api.requestQuote(props.id);
      props.onQuote(r.quoteId);
    });
  }
  function readNow() {
    if (!d) return;
    polls.current = 0;
    // La lecture se fait en arrière-plan : la fiche se relit ensuite toute seule.
    void act(async () => {
      await props.api.readRequest(props.id);
      return { ...d, readingState: "EN_COURS" as const };
    });
  }

  if (!d)
    return (
      <StepScreen step={null} title={REQUEST_TEXT.listTitle}>
        {error ? <Message tone="warning">{error}</Message> : <p className="text-base text-text-muted">Chargement…</p>}
        <BottomActions>
          <Button variant="secondary" onClick={props.onBack}>
            {REQUEST_TEXT.back}
          </Button>
        </BottomActions>
      </StepScreen>
    );

  const badge = requestBadge(d);
  const sentence = lightSentence(d.light, d.detail);
  const canQuote = !d.quoteId && (d.light === "VERT" || d.light === "ORANGE") && d.readingState === "LUE";
  // Jamais bloqué : « à préciser » ou « à lire vous-même » → devis quand même, en bouton secondaire (lignes reconnues ou vide).
  const quoteAnyway = !d.quoteId && !canQuote && d.readingState !== "A_LIRE" && d.readingState !== "EN_COURS";
  const title = d.contact.name ?? REQUEST_TEXT.noName;
  // Répondre : par email confirmé seulement. « À préciser » sans devis : [Poser la question] devient le bouton principal.
  const mode = replyMode(d);
  const askFirst = mode?.kind === "QUESTION" && !d.quoteId && d.readingState !== "A_LIRE_VOUS_MEME" && !canQuote;

  return (
    <Page
      title={title}
      primary={
        editing ? (
          <Button type="submit" form="coordonnees" disabled={busy}>
            {REQUEST_TEXT.saveContact}
          </Button>
        ) : (
          d.quoteId ? (
            <Button onClick={() => props.onQuote(d.quoteId!)}>{REQUEST_TEXT.openQuote}</Button>
          ) : d.readingState === "A_LIRE_VOUS_MEME" ? (
            <Button disabled={busy} onClick={readNow}>
              {REQUEST_TEXT.readWithAssistant}
            </Button>
          ) : canQuote ? (
            <Button disabled={busy} onClick={prepareQuote}>
              {REQUEST_TEXT.prepareQuote}
            </Button>
          ) : askFirst ? (
            <Button disabled={busy} onClick={props.onReply}>
              {REQUEST_TEXT.ask}
            </Button>
          ) : null
        )
      }
      aside={
        <>
        <p className="text-base text-text-muted">
          {SOURCE_TEXT[d.source]} · <span className="amount">{frDateIn(d.receivedAt, d.timeZone)}</span> à <span className="amount">{frTimeIn(d.receivedAt, d.timeZone)}</span>
        </p>
        <section className={section} aria-label={REQUEST_TEXT.contact}>
          <h2 className="text-base font-semibold text-text-primary">
            {REQUEST_TEXT.contact}
            {!d.contactConfirmed && <span className="font-normal text-status-pending"> ({REQUEST_TEXT.toCheck})</span>}
          </h2>
          {editing ? (
            <form id="coordonnees" onSubmit={saveContact} className="flex flex-col gap-3">
              <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3 border-0 p-0">
                {(
                  [
                    ["name", "Nom", 120, "text"],
                    ["email", "Email", 254, "email"],
                    ["phone", "Téléphone", 30, "tel"],
                    ["address", "Adresse", 300, "text"],
                  ] as const
                ).map(([k, label, max, type]) => (
                  <Label key={k} className="flex flex-col gap-2">
                    {label}
                    <Input type={type} maxLength={max} value={contact[k]} onChange={(e) => setContact({ ...contact, [k]: e.target.value })} />
                  </Label>
                ))}
              </fieldset>
            </form>
          ) : (
            <>
              {[d.contact.email, d.contact.phone, d.contact.address].filter(Boolean).map((v) => (
                <p key={v} className="break-words text-base text-text-body">
                  {v}
                </p>
              ))}
              {d.clientName && <p className="text-base text-status-success">Client : {d.clientName}</p>}
            </>
          )}
        </section>

        </>
      }
      actions={
        editing ? (
          <Button variant="secondary" onClick={() => setEditing(false)}>
            {REQUEST_TEXT.cancel}
          </Button>
        ) : (
          <>
            {mode?.kind === "REPONDRE" && (
              <Button variant="secondary" disabled={busy} onClick={props.onReply}>
                {REQUEST_TEXT.reply}
              </Button>
            )}
            {mode?.kind === "QUESTION" && !askFirst && (
              <Button variant="secondary" disabled={busy} onClick={props.onReply}>
                {REQUEST_TEXT.ask}
              </Button>
            )}
            {mode?.kind === "VERIFIER_EMAIL" && (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  startEdit();
                  setError(REQUEST_TEXT.checkEmail);
                }}
              >
                {d.light === "ROUGE" ? REQUEST_TEXT.ask : REQUEST_TEXT.reply}
              </Button>
            )}
            {mode?.kind === "APPELER" && (
              <Button asChild variant="secondary">
                <a href={`tel:${mode.phone.replace(/[^\d+]/g, "")}`}>{REQUEST_TEXT.call(mode.phone)}</a>
              </Button>
            )}
            {quoteAnyway && (
              <Button variant="secondary" disabled={busy} onClick={prepareQuote}>
                {REQUEST_TEXT.prepareQuote}
              </Button>
            )}
            <Button variant="secondary" disabled={busy} onClick={startEdit}>
              {REQUEST_TEXT.checkContact}
            </Button>
            {!d.clientId && d.contactConfirmed && (
              <Button variant="secondary" disabled={busy} onClick={() => void act(() => props.api.requestClient(props.id))}>
                {REQUEST_TEXT.createClient}
              </Button>
            )}
            {d.status === "IGNOREE" ? (
              <Button variant="secondary" disabled={busy} onClick={() => void act(() => props.api.reopenRequest(props.id))}>
                {REQUEST_TEXT.reopen}
              </Button>
            ) : (
              d.status !== "TRAITEE" && (
                <Button variant="link" disabled={busy} onClick={() => void act(() => props.api.ignoreRequest(props.id))}>
                  {REQUEST_TEXT.ignore}
                </Button>
              )
            )}
            <Button variant="secondary" onClick={props.onBack}>
              {REQUEST_TEXT.back}
            </Button>
          </>
        )
      }
    >
      {error && <Message tone="warning">{error}</Message>}
      <section className={section} aria-label={REQUEST_TEXT.written}>
        <h2 className="text-base font-semibold text-text-primary">{REQUEST_TEXT.written}</h2>
        {d.formItems.length > 0 && (
          <ul className="flex flex-col gap-1">
            {d.formItems.map((it, i) => (
              <li key={`${it.label}-${i}`} className="text-base text-text-body">
                {it.label} : <span className="amount">{it.qty}</span>
                {it.unit ? ` ${it.unit}` : ""}
              </li>
            ))}
          </ul>
        )}
        {d.wanted && <p className="whitespace-pre-wrap break-words text-base text-text-body">{d.wanted}</p>}
        {d.attachmentsCount > 0 && <p className="text-base text-text-muted">{REQUEST_TEXT.attachments(d.attachmentsCount)}</p>}
      </section>

      <section className={section} aria-label={REQUEST_TEXT.understood}>
        <h2 className="text-base font-semibold text-text-primary">{REQUEST_TEXT.understood}</h2>
        <p className={`text-base font-semibold ${TONE_CLASS[badge.tone]}`}>{badge.text}</p>
        {reading && <p role="status" className="text-base text-text-body">{REQUEST_TEXT.reading}</p>}
        {d.readingState === "A_LIRE_VOUS_MEME" && <p className="text-base text-text-body">{REQUEST_TEXT.readYourself}</p>}
        {d.detail && d.detail.lines.length > 0 && (
          <ul className="flex flex-col gap-1">
            {d.detail.lines.map((l, i) => (
              <li key={`${l.label}-${i}`} className="text-base text-text-body">
                {l.label}
                {l.itemId === null ? " (pas dans votre catalogue)" : ""} ·{" "}
                <span className="amount">{l.qtyMilli !== null && isUnit(l.unit) ? formatQuantity(l.qtyMilli, l.unit) : "quantité à préciser"}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-base text-text-body">
          {REQUEST_TEXT.wished} : {wishedText(d.wished)}
        </p>
        {sentence && <p className={`text-base ${TONE_CLASS[badge.tone]}`}>{sentence}</p>}
        {d.detail?.slot && d.detail.staleAgenda && <p className="text-base text-status-pending">{agendaStaleLabel(d.detail.staleAgenda)}</p>}
        {d.light === "ROUGE" && d.detail?.question && (
          <p className="text-base text-text-body">
            {REQUEST_TEXT.question} : « {d.detail.question} »
          </p>
        )}
      </section>

    </Page>
  );
}
