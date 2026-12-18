import { HomeBackButton } from "../../components/HomeBackButton.js";
import { formatIsoDate, type AvailableResponseDto } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Card } from "../../components/shadcn/card.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { periodLabel } from "../micro/micro-label.js";
import { BankNav, type BankTab } from "./BankNav.js";
import { availableRows, markText, urssafDetail, vatDetail } from "./bank-label.js";

type Period = NonNullable<AvailableResponseDto["urssaf"]>["periods"][number];

/**
 * Mon disponible (T2.4 étape 2) : solde en banque, moins les cotisations URSSAF (micro) et la TVA à reverser (au plus),
 * comptées jusqu'à la date du relevé. Uniquement des calculs, aucun conseil. « Déjà payé » et « TVA payée jusqu'au »
 * se notent ici quand le paiement n'apparaît sur aucun relevé importé.
 */
export function MonDisponible(props: {
  api: ApiClient;
  refreshKey: number;
  /** Notes « déjà payé » en délai [Annuler] (identifiant de déclaration, ou « tva »). */
  pending: readonly string[];
  onUrssafPaid: (p: Period & { declarationId: string }) => void;
  onVatPaid: (paidUntil: string) => void;
  onCancelMark: (matchId: string) => void;
  onImport: () => void;
  onConfirmTaxes: () => void;
  onTab: (t: BankTab) => void;
  onBack: () => void;
}) {
  const [a, setA] = useState<AvailableResponseDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paidUntil, setPaidUntil] = useState("");
  const [hint, setHint] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    props.api.bankAvailable().then(
      (x) => {
        if (!alive) return;
        setA(x);
        setError(null);
      },
      (e) => alive && setError(errorMessage(e, "banque")),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.refreshKey]);

  const rows = a ? availableRows(a) : [];
  const declaredUnpaid = (a?.urssaf?.periods ?? []).filter((p): p is Period & { declarationId: string } => !p.paid && p.declarationId !== null);
  return (
    <StepScreen step={null} title="Mon disponible">
      <BankNav current="disponible" onTab={props.onTab} />
      {error && <Message tone="warning">{error}</Message>}
      {a && !a.available && (
        <>
          <p className="text-base text-text-body">Importez un relevé de votre banque pour voir ce dont vous disposez vraiment.</p>
          <Button className="self-start" onClick={props.onImport}>
            Importer un relevé
          </Button>
        </>
      )}
      {a?.available && (
        <Card className="gap-2 p-4">
          <ul className="flex flex-col gap-2" aria-label="Disponible">
            {rows.map((r) => (
              <li key={r.key} className="flex flex-col">
                <span className={`flex justify-between gap-3 text-base ${r.key === "disponible" ? "border-t border-[var(--border-card)] pt-2 text-lg font-semibold text-text-primary" : "text-text-body"}`}>
                  <span>{r.label}</span>
                  <span className="amount whitespace-nowrap">{r.amount}</span>
                </span>
                {r.key === "urssaf" && a.urssaf && urssafDetail(a.urssaf.periods) && <span className="amount text-base text-text-muted">{urssafDetail(a.urssaf.periods)}</span>}
                {r.key === "tva" && a.vat && <span className="text-base text-text-muted">{vatDetail(a.vat.paidUntil)}</span>}
              </li>
            ))}
          </ul>
          {(a.urssaf || a.vat) && (
            <p className="text-base text-text-muted">
              {a.urssaf && a.vat ? "Cotisations et TVA comptées" : a.vat ? "TVA comptée" : "Cotisations comptées"} jusqu'au <span className="amount">{formatIsoDate(a.available.asOf)}</span>, date de votre relevé.
            </p>
          )}
        </Card>
      )}
      {a?.available?.stale && (
        <Message tone="pending">
          Votre dernier relevé date de plus de 7 jours.{" "}
          <Button variant="link" className="px-0" onClick={props.onImport}>
            Importer un relevé
          </Button>
        </Message>
      )}
      {a?.urssaf?.rateMissing && (
        <Message tone="pending">
          Un taux de cotisation manque : le montant des cotisations est incomplet.{" "}
          <Button variant="link" className="px-0" onClick={props.onConfirmTaxes}>
            Vérifier mes taux
          </Button>
        </Message>
      )}
      {hint && <Message tone="pending">{hint}</Message>}
      {declaredUnpaid.length > 0 && (
        <section aria-label="Cotisations déjà payées" className="flex flex-col gap-2">
          <p className="text-base text-text-body">Cotisations payées sans apparaître sur un relevé importé ?</p>
          {declaredUnpaid.map((p) => {
            const pending = props.pending.includes(p.declarationId);
            return (
              <Button key={p.declarationId} variant="secondary" className="self-start" disabled={pending} onClick={() => props.onUrssafPaid(p)}>
                {pending ? "Enregistrement…" : `${periodLabel(p)} : déjà payé`}
              </Button>
            );
          })}
        </section>
      )}
      {a?.vat && (
        <section aria-label="TVA déjà payée" className="flex flex-col gap-2">
          <Label className="flex flex-col gap-2">
            TVA payée jusqu'au
            <Input type="date" className="amount" value={paidUntil} onChange={(e) => setPaidUntil(e.target.value)} />
          </Label>
          <Button
            variant="secondary"
            className="self-start"
            disabled={props.pending.includes("tva")}
            onClick={() => {
              if (!/^\d{4}-\d{2}-\d{2}$/.test(paidUntil)) return setHint("Indiquez jusqu'à quelle date la TVA est payée.");
              setHint(null);
              props.onVatPaid(paidUntil);
              setPaidUntil("");
            }}
          >
            {props.pending.includes("tva") ? "Enregistrement…" : "Noter la TVA payée"}
          </Button>
        </section>
      )}
      {a && a.marks.length > 0 && (
        <section aria-label="Paiements notés" className="flex flex-col gap-2">
          <p className="text-base font-semibold text-text-primary">Paiements notés sans relevé</p>
          {a.marks.map((m) => {
            const pending = props.pending.includes(m.matchId);
            return (
              <Card key={m.matchId} className="gap-1 p-3">
                <p className="amount text-base text-text-body">{markText(m)}</p>
                <Button variant="link" className="self-start px-0" disabled={pending} onClick={() => props.onCancelMark(m.matchId)}>
                  {pending ? "Annulation en cours…" : "Annuler"}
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
