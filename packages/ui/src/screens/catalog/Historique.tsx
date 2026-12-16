import { formatQuantity, type CatalogItemAdminDto, type StockMovementDto, type StockMovementKind } from "@timbak/shared";
import { useEffect, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { useOrgTimeZone } from "../../lib/org-time-zone.js";

const KIND_LABEL: Record<StockMovementKind, string> = {
  RECEPTION: "Réception",
  RECOMPTE: "Recompte",
  RESERVATION: "Réservé pour un devis",
  LIBERATION: "Réservation levée",
  SORTIE_RESERVEE: "Sorti (facture d'un devis)",
  SORTIE_DIRECTE: "Sorti (facture)",
  RETOUR_CLIENT: "Revenu (avoir)",
};
const signed = (n: number, unit: CatalogItemAdminDto["unit"]) => `${n > 0 ? "+" : ""}${formatQuantity(n, unit)}`;
const day = (iso: string, timeZone: string) => new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", timeZone }).format(new Date(iso));

/** 20 derniers mouvements, en phrases simples (T2.1). */
export function Historique(props: { api: ApiClient; item: CatalogItemAdminDto; onBack: () => void }) {
  const tz = useOrgTimeZone();
  const [rows, setRows] = useState<StockMovementDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    props.api.movements(props.item.id).then(setRows, (e) => setError(errorMessage(e)));
  }, [props.api, props.item.id]);
  return (
    <StepScreen step={null} title="Historique">
      <p className="text-base text-text-body">{props.item.label}</p>
      {error && <Message tone="warning">{error}</Message>}
      {rows?.length === 0 && <p className="text-base text-text-muted">Aucun mouvement pour l'instant.</p>}
      <ul className="flex flex-col gap-2">
        {rows?.map((m) => {
          const delta = m.kind === "RESERVATION" || m.kind === "LIBERATION" ? m.reservedDeltaMilli : m.physicalDeltaMilli;
          return (
            <li key={m.id} className="amount text-base text-text-body">
              {day(m.at, tz)} — {KIND_LABEL[m.kind]} : {signed(delta, props.item.unit)}
              {m.userName ? ` — ${m.userName}` : ""}
              {m.note ? <span className="block text-text-muted">{m.note}</span> : null}
            </li>
          );
        })}
      </ul>
      <BottomActions>
        <Button variant="secondary" onClick={props.onBack}>
          Retour
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
