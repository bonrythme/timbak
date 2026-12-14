import type { ClientDto, ClientInput } from "@timbak/shared";
import { useState, type FormEvent } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { Message } from "../onboarding/common.js";

/** Nouveau client, depuis le devis (T2.2) : seul le nom est obligatoire. */
export function ClientRapide(props: { api: ApiClient; onCreated: (c: ClientDto) => void; onCancel: () => void }) {
  const [f, setF] = useState({ name: "", email: "", phone: "", addressLine1: "", postalCode: "", city: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!f.name.trim()) return setError("Donnez le nom du client.");
    const input: ClientInput = {
      name: f.name.trim(),
      email: f.email.trim() || null,
      phone: f.phone.trim() || null,
      addressLine1: f.addressLine1.trim() || null,
      addressLine2: null,
      postalCode: f.postalCode.trim() || null,
      city: f.city.trim() || null,
      kind: null,
      siren: null,
    };
    setBusy(true);
    setError(null);
    try {
      props.onCreated(await props.api.createClient(input));
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <section aria-label="Nouveau client" className="flex flex-col gap-4 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4">
      <p className="text-base font-semibold text-text-primary">Nouveau client</p>
      {error && <Message tone="warning">{error}</Message>}
      <form id="client-rapide" onSubmit={save} className="flex flex-col gap-4">
        <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4 border-0 p-0">
          <Label className="flex flex-col gap-2">
            Nom
            <Input value={f.name} maxLength={120} onChange={set("name")} autoFocus />
          </Label>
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
        </fieldset>
        <Button type="submit" variant="secondary" disabled={busy}>
          Ajouter ce client
        </Button>
        <Button variant="link" onClick={props.onCancel}>
          Annuler
        </Button>
      </form>
    </section>
  );
}
