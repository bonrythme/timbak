import { sirenValid, type ClientDto, type ClientInput, type ClientKind } from "@timbak/shared";
import { useState, type FormEvent } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { Message } from "../onboarding/common.js";

/** Pays proposés (codes à deux lettres) ; « Autre pays » = ZZ. La France comprend les DOM. */
const COUNTRIES: [string, string][] = [
  ["FR", "France (DOM compris)"],
  ["BE", "Belgique"],
  ["CH", "Suisse"],
  ["LU", "Luxembourg"],
  ["MC", "Monaco"],
  ["DE", "Allemagne"],
  ["ES", "Espagne"],
  ["IT", "Italie"],
  ["PT", "Portugal"],
  ["GB", "Royaume-Uni"],
  ["CA", "Canada"],
  ["MU", "Maurice"],
  ["MG", "Madagascar"],
  ["ZZ", "Autre pays"],
];

const selectClass = "min-h-12 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary";

/**
 * Nouveau client, depuis le devis ou la facture (T2.2, T2.3) : seul le nom est obligatoire. Avec `client`, complète
 * une fiche existante (la facture demande l'adresse et « particulier ou professionnel »).
 */
export function ClientRapide(props: { api: ApiClient; client?: ClientDto; onCreated: (c: ClientDto) => void; onCancel: () => void }) {
  const c0 = props.client;
  const [f, setF] = useState({
    name: c0?.name ?? "",
    email: c0?.email ?? "",
    phone: c0?.phone ?? "",
    addressLine1: c0?.addressLine1 ?? "",
    postalCode: c0?.postalCode ?? "",
    city: c0?.city ?? "",
    kind: (c0?.kind ?? "") as ClientKind | "",
    siren: c0?.siren ?? "",
    country: c0?.country ?? "FR",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!f.name.trim()) return setError("Donnez le nom du client.");
    const siren = f.kind === "PROFESSIONNEL" ? f.siren.replace(/\s/g, "") : "";
    if (siren && !sirenValid(siren)) return setError("Ce numéro SIREN n'est pas valable : il compte 9 chiffres.");
    const input: ClientInput = {
      name: f.name.trim(),
      email: f.email.trim() || null,
      phone: f.phone.trim() || null,
      addressLine1: f.addressLine1.trim() || null,
      addressLine2: c0?.addressLine2 ?? null,
      postalCode: f.postalCode.trim() || null,
      city: f.city.trim() || null,
      kind: f.kind || null,
      siren: siren || null,
      country: f.country,
    };
    setBusy(true);
    setError(null);
    try {
      props.onCreated(c0 ? await props.api.updateClient(c0.id, input) : await props.api.createClient(input));
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <section aria-label={c0 ? "Fiche du client" : "Nouveau client"} className="flex flex-col gap-4 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4">
      <p className="text-base font-semibold text-text-primary">{c0 ? "Fiche du client" : "Nouveau client"}</p>
      {error && <Message tone="warning">{error}</Message>}
      <form id="client-rapide" onSubmit={save} className="flex flex-col gap-4">
        <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4 border-0 p-0">
          <Label className="flex flex-col gap-2">
            Nom
            <Input value={f.name} maxLength={120} onChange={set("name")} autoFocus={!c0} />
          </Label>
          <Label className="flex flex-col gap-2">
            Particulier ou professionnel
            <select aria-label="Particulier ou professionnel" className={selectClass} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as ClientKind | "" })}>
              <option value="">À préciser (obligatoire pour une facture)</option>
              <option value="PARTICULIER">Particulier</option>
              <option value="PROFESSIONNEL">Professionnel</option>
            </select>
          </Label>
          {f.kind === "PROFESSIONNEL" && (
            <Label className="flex flex-col gap-2">
              SIREN (facultatif, obligatoire sur les factures à partir du 01/09/2027)
              <Input inputMode="numeric" className="amount" value={f.siren} maxLength={11} onChange={set("siren")} />
            </Label>
          )}
          <Label className="flex flex-col gap-2">
            Email (facultatif)
            <Input type="email" value={f.email} maxLength={254} onChange={set("email")} />
          </Label>
          <Label className="flex flex-col gap-2">
            Téléphone (facultatif)
            <Input inputMode="tel" value={f.phone} maxLength={20} onChange={set("phone")} />
          </Label>
          <Label className="flex flex-col gap-2">
            Adresse (facultatif)
            <Input value={f.addressLine1} maxLength={120} onChange={set("addressLine1")} />
          </Label>
          <div className="flex gap-3">
            <Label className="flex w-1/3 flex-col gap-2">
              Code postal
              <Input inputMode="numeric" value={f.postalCode} maxLength={10} onChange={set("postalCode")} />
            </Label>
            <Label className="flex flex-1 flex-col gap-2">
              Ville
              <Input value={f.city} maxLength={80} onChange={set("city")} />
            </Label>
          </div>
          <Label className="flex flex-col gap-2">
            Pays
            <select aria-label="Pays" className={selectClass} value={f.country} onChange={(e) => setF({ ...f, country: e.target.value })}>
              {COUNTRIES.some(([c]) => c === f.country) ? null : <option value={f.country}>{f.country}</option>}
              {COUNTRIES.map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
          </Label>
        </fieldset>
        <Button type="submit" variant="secondary" disabled={busy}>
          {c0 ? "Enregistrer la fiche" : "Ajouter ce client"}
        </Button>
        <Button variant="link" onClick={props.onCancel}>
          Annuler
        </Button>
      </form>
    </section>
  );
}
