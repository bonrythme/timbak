import { buildMemoryProposal, EMPTY_COMPANY_MEMORY, parseEuros, WEEK_DAYS, type CompanyMemory, type InvoiceExtraction } from "@timbak/shared";
import { useRef, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { CheckboxOption } from "../../components/shadcn/checkbox.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { RadioGroup, RadioOption } from "../../components/shadcn/radio-group.js";
import { BottomActions, Message, Question, StepScreen } from "./common.js";
import { ImportFactures } from "./ImportFactures.js";

const DAY_LABELS: Record<(typeof WEEK_DAYS)[number], string> = { MON: "Lundi", TUE: "Mardi", WED: "Mercredi", THU: "Jeudi", FRI: "Vendredi", SAT: "Samedi", SUN: "Dimanche" };
const MAX_OFFERS = 5;

/** Centimes → saisie en euros : « 40 », « 42,50 ». */
const euroInput = (cents: number | null) => (cents === null ? "" : cents % 100 === 0 ? String(cents / 100) : `${Math.floor(cents / 100)},${String(cents % 100).padStart(2, "0")}`);

/** Étape 5 : Mémoire d'entreprise, 3 questions facultatives. */
export function EtapeMemoire(props: { api: ApiClient; onDone: () => void; memoryImport?: boolean }) {
  const [offers, setOffers] = useState([{ label: "", price: "" }]);
  const [days, setDays] = useState<(typeof WEEK_DAYS)[number][]>([]);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [clientAddress, setClientAddress] = useState("");
  const [tone, setTone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const offersRef = useRef(offers);
  offersRef.current = offers;
  const [proposed, setProposed] = useState(false);
  const [reading, setReading] = useState(false);
  const [importMessages, setImportMessages] = useState<string[]>([]);

  function build(): CompanyMemory | string {
    const list: CompanyMemory["offers"] = [];
    for (const o of offers) {
      if (!o.label.trim() && !o.price.trim()) continue;
      if (!o.label.trim()) return "Indiquez ce que vous vendez pour chaque prix saisi.";
      const cents = o.price.trim() ? parseEuros(o.price) : null;
      if (o.price.trim() && cents === null) return "Écrivez les prix en euros, par exemple 90 ou 90,50.";
      list.push({ label: o.label.trim(), usualPriceCents: cents });
    }
    if ((start && !end) || (!start && end)) return "Indiquez l'heure de début et l'heure de fin.";
    if (start && end && start >= end) return "L'heure de fin doit suivre l'heure de début.";
    return {
      offers: list,
      workDays: WEEK_DAYS.filter((d) => days.includes(d)),
      workHours: start && end ? { start, end } : null,
      clientAddress: clientAddress === "VOUS" || clientAddress === "TU" ? clientAddress : null,
      tone: tone === "SOBRE" || tone === "CHALEUREUX" ? tone : null,
    };
  }

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      props.onDone();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  function finish() {
    const m = build();
    if (typeof m === "string") return setError(m);
    void run(() => props.api.saveMemory(m));
  }

  /**
   * Proposition faite par le code à partir de ce que le serveur a lu. Part toujours de l'état **courant** du formulaire
   * et ne retire jamais une saisie du dirigeant (même incomplète) : seules des lignes nouvelles sont ajoutées, et le
   * vous/tu n'est changé que si les factures l'indiquent.
   */
  function applyProposal(extractions: InvoiceExtraction[], messages: string[]) {
    setImportMessages(messages);
    if (extractions.length === 0) return;
    const fromInvoices = buildMemoryProposal(extractions, EMPTY_COMPANY_MEMORY).clientAddress;
    // Lu par référence : la lecture prend du temps et cette fonction a été capturée avant (état périmé sinon).
    const kept = offersRef.current.filter((o) => o.label.trim() || o.price.trim());
    // Lignes déjà saisies : seul le libellé compte pour les doublons ; leur prix, même invalide, n'est pas touché.
    const base = { ...EMPTY_COMPANY_MEMORY, offers: kept.filter((o) => o.label.trim()).map((o) => ({ label: o.label.trim().slice(0, 80), usualPriceCents: null })) };
    const fresh = buildMemoryProposal(extractions, base).offers.slice(base.offers.length);
    const extra = fresh.slice(0, Math.max(0, MAX_OFFERS - kept.length)).map((o) => ({ label: o.label, price: euroInput(o.usualPriceCents) }));
    if (extra.length > 0) setOffers([...kept, ...extra]);
    if (fromInvoices) setClientAddress(fromInvoices);
    if (extra.length > 0 || fromInvoices) {
      setProposed(true);
      setError(null);
    }
  }

  const setOffer = (i: number, field: "label" | "price", value: string) => setOffers(offers.map((o, j) => (j === i ? { ...o, [field]: value } : o)));

  return (
    <StepScreen step={5} title="Votre façon de travailler">
      <p className="text-base text-text-body">Trois questions pour que Timbak prépare des devis et des messages qui vous ressemblent. Tout est facultatif.</p>
      {props.memoryImport && <ImportFactures api={props.api} disabled={busy} onBusyChange={setReading} onRead={applyProposal} />}
      {importMessages.map((m) => (
        <Message key={m} tone="warning">
          {m}
        </Message>
      ))}
      {proposed && <Message tone="pending">Proposé d'après vos factures. Vérifiez et corrigez avant de terminer.</Message>}

      {/* Pendant la lecture des factures, le formulaire est figé : la proposition ne peut rien écraser. */}
      <fieldset disabled={reading} className="flex min-w-0 flex-col gap-6 border-0 p-0">
      <Question>Que vendez-vous le plus souvent ?</Question>
      {offers.map((o, i) => (
        <div key={i} className="flex gap-3">
          <Label className="flex flex-1 flex-col gap-2">
            Prestation ou produit
            <Input value={o.label} maxLength={80} onChange={(e) => setOffer(i, "label", e.target.value)} />
          </Label>
          <Label className="flex w-32 flex-col gap-2">
            Prix habituel (€)
            <Input inputMode="decimal" value={o.price} onChange={(e) => setOffer(i, "price", e.target.value)} className="amount" />
          </Label>
        </div>
      ))}
      {offers.length < MAX_OFFERS && (
        <Button variant="secondary" onClick={() => setOffers([...offers, { label: "", price: "" }])}>
          Ajouter une ligne
        </Button>
      )}

      <Question>Quand travaillez-vous ?</Question>
      <div className="grid grid-cols-2 gap-2">
        {WEEK_DAYS.map((d) => (
          <CheckboxOption
            key={d}
            label={DAY_LABELS[d]}
            checked={days.includes(d)}
            onCheckedChange={(c) => setDays(c === true ? [...days, d] : days.filter((x) => x !== d))}
          />
        ))}
      </div>
      <div className="flex gap-3">
        <Label className="flex flex-1 flex-col gap-2">
          De
          <Input type="time" value={start} onChange={(e) => setStart(e.target.value)} className="amount" />
        </Label>
        <Label className="flex flex-1 flex-col gap-2">
          À
          <Input type="time" value={end} onChange={(e) => setEnd(e.target.value)} className="amount" />
        </Label>
      </div>

      <Question>Comment parlez-vous à vos clients ?</Question>
      <RadioGroup value={clientAddress} onValueChange={setClientAddress} aria-label="Vouvoiement ou tutoiement">
        <RadioOption value="VOUS" label="Je les vouvoie" />
        <RadioOption value="TU" label="Je les tutoie" />
      </RadioGroup>
      <RadioGroup value={tone} onValueChange={setTone} aria-label="Ton des messages">
        <RadioOption value="SOBRE" label="Ton sobre" />
        <RadioOption value="CHALEUREUX" label="Ton chaleureux" />
      </RadioGroup>
      </fieldset>

      {error && <Message tone="warning">{error}</Message>}
      <BottomActions>
        <Button disabled={busy || reading} onClick={finish}>
          Terminer
        </Button>
        <Button variant="link" disabled={busy || reading} onClick={() => void run(() => props.api.deferMemory())}>
          Plus tard
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
