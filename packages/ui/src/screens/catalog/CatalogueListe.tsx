import { HomeBackButton } from "../../components/HomeBackButton.js";
import type { CatalogItemAdminDto } from "@timbak/shared";
import { UNIT_LABELS } from "@timbak/shared";
import { useEffect, useMemo, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Input } from "../../components/shadcn/input.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { formatCents, stockLabel, TONE_CLASS } from "./stock-label.js";

/** Mon catalogue (T2.1) : une ligne par fiche, un seul bouton principal « Ajouter ». */
export function CatalogueListe(props: { api: ApiClient; refreshKey: number; onOpen: (item: CatalogItemAdminDto | null) => void; onReprendre: (count: number) => void; onBack: () => void }) {
  const [archived, setArchived] = useState(false);
  const [items, setItems] = useState<CatalogItemAdminDto[] | null>(null);
  const [memoryOffers, setMemoryOffers] = useState(0);
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setItems(null);
    setError(null);
    Promise.all([props.api.catalog(archived), archived ? Promise.resolve(null) : props.api.onboarding()])
      .then(([list, onboarding]) => {
        if (!alive) return;
        setItems(list);
        setMemoryOffers(onboarding?.memory?.offers.length ?? 0);
      })
      .catch((e) => alive && setError(errorMessage(e)));
    return () => {
      alive = false;
    };
  }, [props.api, archived, props.refreshKey]);

  const shown = useMemo(() => {
    const q = search.trim().toLocaleLowerCase("fr");
    return (items ?? []).filter((i) => !q || i.label.toLocaleLowerCase("fr").includes(q) || (i.reference ?? "").toLocaleLowerCase("fr").includes(q));
  }, [items, search]);

  return (
    <StepScreen step={null} title={archived ? "Articles retirés" : "Mon catalogue"}>
      {error && <Message tone="warning">{error}</Message>}
      {items !== null && items.length > 0 && <Input aria-label="Rechercher" placeholder="Rechercher…" value={search} onChange={(e) => setSearch(e.target.value)} />}
      {items !== null && items.length === 0 && (
        <div className="flex flex-col gap-3">
          <p className="text-base text-text-body">
            {archived ? "Aucun article retiré." : "Votre catalogue est vide. Ajoutez ce que vous vendez : articles en stock et prestations."}
          </p>
          {!archived && memoryOffers > 0 && (
            <Button variant="secondary" onClick={() => props.onReprendre(memoryOffers)}>
              {memoryOffers === 1 ? "Reprendre ma prestation" : `Reprendre mes ${memoryOffers} prestations`}
            </Button>
          )}
        </div>
      )}
      <ul className="flex flex-col gap-2" aria-label="Catalogue">
        {shown.map((i) => {
          const s = i.stock ? stockLabel(i.stock, i.unit) : null;
          return (
            <li key={i.id}>
              <button type="button" onClick={() => props.onOpen(i)} className="flex min-h-12 w-full flex-col gap-1 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 py-3 text-left hover:bg-chrome-hover">
                <span className="flex w-full items-baseline justify-between gap-3">
                  <span className="text-base font-semibold text-text-primary">{i.label}</span>
                  <span className="amount whitespace-nowrap text-base text-text-body">{formatCents(i.unitPriceCents)} HT</span>
                </span>
                {s ? (
                  <span className={`amount text-base ${TONE_CLASS[s.tone]}`}>{s.text}</span>
                ) : (
                  <span className="text-base text-text-muted">Prestation · {UNIT_LABELS[i.unit].singular}</span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {items !== null && items.length > 0 && shown.length === 0 && <p className="text-base text-text-muted">Rien ne correspond à « {search} ».</p>}
      <BottomActions>
        {!archived && <Button onClick={() => props.onOpen(null)}>Ajouter</Button>}
        <Button variant="link" onClick={() => setArchived(!archived)}>
          {archived ? "Revenir au catalogue" : "Voir les articles retirés"}
        </Button>
        <HomeBackButton onClick={props.onBack}>
          Retour à l'accueil
        </HomeBackButton>
      </BottomActions>
    </StepScreen>
  );
}
