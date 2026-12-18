import { HomeBackButton } from "../../components/HomeBackButton.js";
import { formatCents, formatIsoDate, type LineNature, type MatchChoiceDto, type ToMatchListDto } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Card } from "../../components/shadcn/card.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { RadioGroup, RadioOption } from "../../components/shadcn/radio-group.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { periodLabel } from "../micro/micro-label.js";
import { BankNav, type BankTab } from "./BankNav.js";
import { matchedText, proposalAction, proposalText, signedAmount } from "./bank-label.js";

const selectClass = "min-h-12 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary";

type Line = ToMatchListDto["lines"][number];

/**
 * À pointer (T2.4 étape 2) : chaque opération reconnue a un seul bouton principal (Noter le paiement, Relier,
 * C'est payé…), plus « Autre facture… » et « Ignorer ». Rien n'est pointé sans clic du dirigeant ; chaque clic passe
 * par les 5 s du bandeau [Annuler].
 */
export function APointer(props: {
  api: ApiClient;
  refreshKey: number;
  mixed: boolean;
  defaultNature: LineNature;
  /** Opérations (et pointages à annuler) en délai [Annuler]. */
  pending: readonly string[];
  onMatch: (line: Line, choice: MatchChoiceDto) => void;
  onUnmatch: (matchId: string) => void;
  onTab: (t: BankTab) => void;
  onBack: () => void;
}) {
  const [data, setData] = useState<ToMatchListDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    props.api.bankToMatch().then(
      (d) => {
        if (!alive) return;
        setData(d);
        setError(null);
      },
      (e) => alive && setError(errorMessage(e, "banque")),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.refreshKey]);

  const lines = data?.lines.filter((l) => !props.pending.includes(l.id)) ?? [];
  return (
    <StepScreen step={null} title={data ? `À pointer (${lines.length})` : "À pointer"}>
      <BankNav current="pointer" onTab={props.onTab} />
      {error && <Message tone="warning">{error}</Message>}
      {data && lines.length === 0 && <p className="text-base text-status-success">Tout est pointé.</p>}
      <ul className="flex flex-col gap-3" aria-label="Opérations à pointer">
        {data &&
          lines.map((l) => (
            <li key={l.id}>
              <LineCard line={l} data={data} mixed={props.mixed} defaultNature={props.defaultNature} onMatch={(c) => props.onMatch(l, c)} />
            </li>
          ))}
      </ul>
      {data && data.matched.length > 0 && (
        <section aria-label="Pointés récemment" className="flex flex-col gap-2">
          <p className="text-base font-semibold text-text-primary">Pointés récemment</p>
          {data.matched.map((m) => {
            const pending = props.pending.includes(m.matchId);
            return (
              <Card key={m.matchId} className="gap-1 p-3">
                <p className="flex justify-between gap-3 text-base text-text-body">
                  <span className="min-w-0 truncate">
                    <span className="amount">{formatIsoDate(m.operationOn)}</span> {m.label}
                  </span>
                  <span className="amount whitespace-nowrap">{signedAmount(m.amountCents)}</span>
                </p>
                <p className="text-base text-text-muted">{matchedText(m.kind, m.invoiceNumber)}</p>
                <Button variant="link" className="self-start px-0" disabled={pending} onClick={() => props.onUnmatch(m.matchId)}>
                  {pending ? "Annulation en cours…" : "Annuler le pointage"}
                </Button>
              </Card>
            );
          })}
        </section>
      )}
      <BottomActions>
        <HomeBackButton onClick={props.onBack}>
          Retour à l'accueil
        </HomeBackButton>
      </BottomActions>
    </StepScreen>
  );
}

function LineCard(props: { line: Line; data: ToMatchListDto; mixed: boolean; defaultNature: LineNature; onMatch: (c: MatchChoiceDto) => void }) {
  const { line, data } = props;
  const p = line.proposal;
  const [other, setOther] = useState(false);
  const [invoiceId, setInvoiceId] = useState(data.openInvoices[0]?.id ?? "");
  const [nature, setNature] = useState<string>(props.mixed ? "" : props.defaultNature);
  const [declarationId, setDeclarationId] = useState(p?.kind === "URSSAF" && p.declarationId ? p.declarationId : (data.unpaidUrssaf[0]?.declarationId ?? ""));
  const [paidUntil, setPaidUntil] = useState(p?.kind === "TVA" ? p.paidUntil : "");
  const [hint, setHint] = useState<string | null>(null);
  const moneyIn = line.amountCents > 0;

  /** Choix du bouton principal, ou un message s'il manque une réponse. */
  function main(): MatchChoiceDto | string {
    switch (p!.kind) {
      case "PAIEMENT_CREE":
        return { kind: "PAIEMENT_CREE", invoiceId: p!.invoiceId, amountCents: p!.amountCents };
      case "PAIEMENT_RELIE":
        return { kind: "PAIEMENT_RELIE", paymentId: p!.paymentId };
      case "RECETTE_SANS_FACTURE":
        return nature ? { kind: "RECETTE_SANS_FACTURE", nature: nature as LineNature } : "Dites s'il s'agit d'une vente ou d'une prestation.";
      case "URSSAF":
        return declarationId ? { kind: "URSSAF", declarationId } : "Choisissez la période payée.";
      case "TVA":
        return /^\d{4}-\d{2}-\d{2}$/.test(paidUntil) ? { kind: "TVA", paidUntil } : "Indiquez jusqu'à quelle date la TVA est payée.";
    }
  }
  const send = (c: MatchChoiceDto | string) => (typeof c === "string" ? setHint(c) : props.onMatch(c));
  const chosen = data.openInvoices.find((i) => i.id === invoiceId);

  return (
    <Card className="gap-2 p-4">
      <p className="flex justify-between gap-3 text-base text-text-primary">
        <span className="min-w-0">
          <span className="amount">{formatIsoDate(line.operationOn)}</span> {line.label}
        </span>
        <span className="amount whitespace-nowrap font-semibold">{signedAmount(line.amountCents)}</span>
      </p>
      {p && <p className="text-base text-text-body">→ {proposalText(p)}</p>}
      {hint && <Message tone="pending">{hint}</Message>}
      {p?.kind === "RECETTE_SANS_FACTURE" && props.mixed && (
        <RadioGroup value={nature} onValueChange={setNature} aria-label="Vente ou prestation">
          <RadioOption value="BIEN" label="Une vente de marchandises" />
          <RadioOption value="SERVICE" label="Une prestation" />
        </RadioGroup>
      )}
      {p?.kind === "URSSAF" &&
        !p.declarationId &&
        (data.unpaidUrssaf.length > 0 ? (
          <Label className="flex flex-col gap-2">
            Période payée
            <select className={selectClass} value={declarationId} onChange={(e) => setDeclarationId(e.target.value)}>
              {data.unpaidUrssaf.map((u) => (
                <option key={u.declarationId} value={u.declarationId}>
                  {periodLabel(u)} ({formatCents(u.totalCents)})
                </option>
              ))}
            </select>
          </Label>
        ) : (
          <p className="text-base text-text-muted">Notez d'abord la période comme déclarée dans « Mes chiffres ».</p>
        ))}
      {p?.kind === "TVA" && (
        <Label className="flex flex-col gap-2">
          TVA payée jusqu'au
          <Input type="date" className="amount" value={paidUntil} onChange={(e) => setPaidUntil(e.target.value)} />
        </Label>
      )}
      {other && (
        <div className="flex flex-col gap-2">
          <Label className="flex flex-col gap-2">
            Facture payée
            <select className={selectClass} value={invoiceId} onChange={(e) => setInvoiceId(e.target.value)}>
              {data.openInvoices.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.number} · {i.clientName} · reste {formatCents(i.restCents)}
                </option>
              ))}
            </select>
          </Label>
          {chosen && (
            <Button className="self-start" onClick={() => props.onMatch({ kind: "PAIEMENT_CREE", invoiceId: chosen.id, amountCents: Math.min(line.amountCents, chosen.restCents) })}>
              Noter <span className="amount">{formatCents(Math.min(line.amountCents, chosen.restCents))}</span> sur {chosen.number}
            </Button>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {p && !other && !(p.kind === "URSSAF" && !p.declarationId && data.unpaidUrssaf.length === 0) && <Button onClick={() => send(main())}>{proposalAction(p)}</Button>}
        {moneyIn && data.openInvoices.length > 0 && !other && (
          <Button variant="link" onClick={() => setOther(true)}>
            Autre facture…
          </Button>
        )}
        {other && (
          <Button variant="link" onClick={() => setOther(false)}>
            Laisser
          </Button>
        )}
        <Button variant="link" onClick={() => props.onMatch({ kind: "IGNOREE" })}>
          Ignorer
        </Button>
      </div>
    </Card>
  );
}
