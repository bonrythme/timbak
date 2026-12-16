import { formatBasisPoints, formatQuantity, parseEuros, STOCK_UNITS, UNIT_LABELS, type CatalogItemAdminDto, type CatalogItemInput, type CatalogKind, type StockUnit, type VatCategoriesDto, type VatCategory } from "@timbak/shared";
import { useEffect, useState, type FormEvent } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { CheckboxOption } from "../../components/shadcn/checkbox.js";
import { durationText } from "../planning/planning-text.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { RadioGroup, RadioOption } from "../../components/shadcn/radio-group.js";
import { BottomActions, Message, Question, StepScreen } from "../onboarding/common.js";
import { priceInput, stockLabel, TONE_CLASS } from "./stock-label.js";

const selectClass = "min-h-12 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary";

/** Fiche d'un article ou d'une prestation (T2.1). Un seul bouton principal : Enregistrer. */
export function FicheArticle(props: {
  api: ApiClient;
  item: CatalogItemAdminDto | null;
  onSaved: (item: CatalogItemAdminDto, created: boolean) => void;
  onBack: () => void;
  onReception: (item: CatalogItemAdminDto) => void;
  onRecount: (item: CatalogItemAdminDto) => void;
  onHistory: (item: CatalogItemAdminDto) => void;
}) {
  const it = props.item;
  const [kind, setKind] = useState<CatalogKind>(it?.kind ?? "ARTICLE");
  const [label, setLabel] = useState(it?.label ?? "");
  const [reference, setReference] = useState(it?.reference ?? "");
  const [unit, setUnit] = useState<StockUnit>(it?.unit ?? "PIECE");
  const [price, setPrice] = useState(priceInput(it?.unitPriceCents ?? null));
  const [vat, setVat] = useState<VatCategory | "">(it?.vatCategory ?? "NORMAL");
  const [purchase, setPurchase] = useState(priceInput(it?.purchasePriceCents ?? null));
  // Lien de demande (T4.1 étape 2) : visible sur la page publique (jamais le prix), délai pour en recevoir, durée.
  const [onRequestLink, setOnRequestLink] = useState(it?.onRequestLink ?? false);
  const [restockDays, setRestockDays] = useState(it?.restockDays === null || it?.restockDays === undefined ? "" : String(it.restockDays));
  const [durationMinutes, setDurationMinutes] = useState<number | null>(it?.durationMinutes ?? null);
  const [vatInfo, setVatInfo] = useState<VatCategoriesDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const frozen = it?.hasMovements === true;

  useEffect(() => {
    props.api.vatCategories().then((info) => {
      setVatInfo(info);
      // Catégorie absente du territoire (ou disparue) : jamais affichée comme une autre ; le dirigeant choisit.
      setVat((v) => (info.options.some((o) => o.category === v) ? v : ""));
    }, () => setVatInfo(null));
  }, [props.api]);

  async function save(e: FormEvent) {
    e.preventDefault();
    const cents = parseEuros(price);
    const purchaseCents = purchase.trim() ? parseEuros(purchase) : null;
    if (!label.trim()) return setError("Donnez un nom.");
    if (cents === null || (purchase.trim() && purchaseCents === null)) return setError("Écrivez les prix en euros, par exemple 90 ou 14,90.");
    if (cents > 1_000_000 * 100 || (purchaseCents ?? 0) > 1_000_000 * 100) return setError("Un prix ne peut pas dépasser 1 000 000 €.");
    if (vat === "") return setError("Choisissez le taux de TVA.");
    const restock = restockDays.trim() === "" ? null : Number(restockDays.trim());
    if (restock !== null && (!Number.isInteger(restock) || restock < 0 || restock > 120)) return setError("Le délai pour en recevoir s'écrit en jours, de 0 à 120.");
    const timed = unit !== "HEURE" && unit !== "JOUR";
    const input: CatalogItemInput = {
      kind,
      label: label.trim(),
      reference: reference.trim() || null,
      unit,
      unitPriceCents: cents,
      vatCategory: vat,
      purchasePriceCents: purchaseCents,
      onRequestLink,
      restockDays: kind === "ARTICLE" ? restock : null,
      durationMinutes: timed ? durationMinutes : null,
    };
    setBusy(true);
    setError(null);
    try {
      props.onSaved(it ? await props.api.updateItem(it.id, input) : await props.api.createItem(input), it === null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function toggleArchive() {
    if (!it) return;
    setError(null);
    try {
      props.onSaved(it.archived ? await props.api.restoreItem(it.id) : await props.api.archiveItem(it.id), false);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const s = it?.stock ? stockLabel(it.stock, it.unit) : null;
  return (
    <StepScreen step={null} title={it ? it.label : "Ajouter au catalogue"}>
      {it?.stock && s && (
        <section className="flex flex-col gap-2 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4" aria-label="Stock">
          <p className="amount text-base text-text-body">
            En stock {formatQuantity(it.stock.physicalMilli, it.unit)} · Réservé {formatQuantity(it.stock.reservedMilli, it.unit)}
          </p>
          <p className={`amount text-base font-semibold ${TONE_CLASS[s.tone]}`}>{s.text}</p>
          {!it.archived && (
            <div className="flex flex-col gap-1">
              <Button variant="link" onClick={() => props.onReception(it)}>
                Réception
              </Button>
              <Button variant="link" onClick={() => props.onRecount(it)}>
                J'ai recompté
              </Button>
            </div>
          )}
          <Button variant="link" onClick={() => props.onHistory(it)}>
            Historique
          </Button>
        </section>
      )}
      {error && <Message tone="warning">{error}</Message>}
      <form id="fiche" onSubmit={save} className="flex flex-col gap-5">
        <fieldset disabled={busy || it?.archived === true} className="flex min-w-0 flex-col gap-5 border-0 p-0">
          <Question>Qu'est-ce que c'est ?</Question>
          <RadioGroup value={kind} onValueChange={(v) => setKind(v as CatalogKind)} disabled={frozen} aria-label="Type">
            <RadioOption value="ARTICLE" label="Un article compté en stock" />
            <RadioOption value="PRESTATION" label="Une prestation (main-d'œuvre, forfait…)" />
          </RadioGroup>
          <Label className="flex flex-col gap-2">
            Nom
            <Input value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} />
          </Label>
          <Label className="flex flex-col gap-2">
            Référence (facultatif)
            <Input value={reference} maxLength={40} onChange={(e) => setReference(e.target.value)} />
          </Label>
          <Label className="flex flex-col gap-2">
            Unité
            <select className={selectClass} value={unit} disabled={frozen} onChange={(e) => setUnit(e.target.value as StockUnit)}>
              {STOCK_UNITS.map((u) => (
                <option key={u} value={u}>
                  {UNIT_LABELS[u].singular}
                </option>
              ))}
            </select>
          </Label>
          {frozen && <p className="text-base text-text-muted">Du stock est déjà enregistré : le type et l'unité ne changent plus.</p>}
          <Label className="flex flex-col gap-2">
            Prix de vente HT (€){unit !== "FORFAIT" ? ` par ${UNIT_LABELS[unit].singular}` : ""}
            <Input inputMode="decimal" className="amount" value={price} onChange={(e) => setPrice(e.target.value)} />
          </Label>
          {vatInfo?.chargesVat !== false && (
            <Label className="flex flex-col gap-2">
              TVA
              <select className={selectClass} value={vat} onChange={(e) => setVat(e.target.value as VatCategory | "")}>
                {vat === "" && <option value="">Taux à choisir</option>}
                {(vatInfo?.options ?? (vat ? [{ category: vat, rateBp: 0, label: "TVA" }] : [])).map((o) => (
                  <option key={o.category} value={o.category}>
                    {vatInfo ? `${o.label} — ${formatBasisPoints(o.rateBp)}` : o.label}
                  </option>
                ))}
              </select>
              {vatInfo && !vatInfo.confirmed && <span className="text-base text-status-pending">Taux de la métropole, en attendant que vous confirmiez vos taux.</span>}
            </Label>
          )}
          <Label className="flex flex-col gap-2">
            Prix d'achat HT (€, facultatif)
            <Input inputMode="decimal" className="amount" value={purchase} onChange={(e) => setPurchase(e.target.value)} />
            <span className="text-base text-text-muted">Pour calculer ce que vous gagnez. Jamais montré à votre équipe.</span>
          </Label>
          <div className="flex flex-col gap-1">
            <CheckboxOption label="Visible sur mon lien de demande" checked={onRequestLink} onCheckedChange={(v) => setOnRequestLink(v === true)} />
            <span className="text-base text-text-muted">Vos clients peuvent le cocher sur votre page de demande. Le prix n'y est jamais montré.</span>
          </div>
          {kind === "ARTICLE" && (
            <Label className="flex flex-col gap-2">
              Délai pour en recevoir (jours, facultatif)
              <Input inputMode="numeric" className="amount" value={restockDays} maxLength={3} onChange={(e) => setRestockDays(e.target.value)} />
            </Label>
          )}
          {unit !== "HEURE" && unit !== "JOUR" && (
            <Label className="flex flex-col gap-2">
              Durée habituelle{unit !== "FORFAIT" ? ` pour 1 ${UNIT_LABELS[unit].singular}` : ""} (facultatif)
              <select className={selectClass} value={durationMinutes ?? ""} onChange={(e) => setDurationMinutes(e.target.value ? Number(e.target.value) : null)}>
                <option value="">Durée habituelle d'un rendez-vous</option>
                {[...new Set([15, 30, 45, 60, 90, 120, 180, 240, 480, ...(durationMinutes ? [durationMinutes] : [])])].sort((a, b) => a - b).map((n) => (
                  <option key={n} value={n}>
                    {durationText(n)}
                  </option>
                ))}
              </select>
              <span className="text-base text-text-muted">Sert à proposer un créneau libre à vos clients.</span>
            </Label>
          )}
        </fieldset>
      </form>
      <BottomActions>
        {it?.archived !== true && (
          <Button type="submit" form="fiche" disabled={busy}>
            Enregistrer
          </Button>
        )}
        {it && (
          <Button variant="link" onClick={() => void toggleArchive()}>
            {it.archived ? "Remettre dans le catalogue" : "Retirer du catalogue"}
          </Button>
        )}
        <Button variant="secondary" onClick={props.onBack}>
          Retour
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
