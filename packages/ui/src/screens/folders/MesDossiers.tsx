import { HomeBackButton } from "../../components/HomeBackButton.js";
import type { ClientDto, FolderListItemDto, PieceListDto } from "@timbak/shared";
import { FOLDER_LIMITS } from "@timbak/shared";
import { useEffect, useState, type FormEvent } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { CheckboxOption } from "../../components/shadcn/checkbox.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { TONE_CLASS } from "../catalog/stock-label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { Page } from "../../components/Page.js";
import { frDateIn } from "../quotes/quote-label.js";
import { FOLDER_TEXT, folderErrorText, folderStateLabel } from "./folders-text.js";
import { useOrgTimeZone } from "../../lib/org-time-zone.js";

const selectClass = "min-h-12 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary";
const errText = (e: unknown) => {
  const code = typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : "";
  return folderErrorText(code) ?? errorMessage(e);
};

/** « Dossiers administratifs » (T3.3 étape 2) : plus récent en haut, état en mots, [Ouvrir un dossier] principal. */
export function MesDossiers(props: { api: ApiClient; refreshKey: number; onOpen: (id: string) => void; onNew: () => void; onLists: () => void; onBack: () => void }) {
  const tz = useOrgTimeZone();
  const [archived, setArchived] = useState(false);
  const [list, setList] = useState<FolderListItemDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setList(null);
    props.api.folders(archived).then(
      (l) => alive && setList(l),
      (e: unknown) => alive && setError(errText(e)),
    );
    return () => {
      alive = false;
    };
  }, [props.api, props.refreshKey, archived]);

  return (
    <Page
      title={FOLDER_TEXT.listTitle}
      primary={
          <Button onClick={props.onNew}>{FOLDER_TEXT.open}</Button>
      }
      actions={
        <>
          <Button variant="secondary" onClick={props.onLists}>
            {FOLDER_TEXT.myLists}
          </Button>
          <Button variant="link" onClick={() => setArchived((a) => !a)}>
            {archived ? FOLDER_TEXT.showCurrent : FOLDER_TEXT.showArchived}
          </Button>
          <HomeBackButton onClick={props.onBack}>
            {FOLDER_TEXT.backHome}
          </HomeBackButton>
        </>
      }
    >
      {error && <Message tone="warning">{error}</Message>}
      {list !== null && list.length === 0 && <p className="text-base text-text-body">{FOLDER_TEXT.empty}</p>}
      <ul className="flex flex-col gap-2" aria-label={FOLDER_TEXT.listTitle}>
        {list?.map((f) => {
          const s = folderStateLabel(f.state);
          return (
            <li key={f.id}>
              <button type="button" onClick={() => props.onOpen(f.id)} className="flex min-h-12 w-full flex-col gap-1 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 py-3 text-left hover:bg-chrome-hover">
                <span className="truncate text-base font-semibold text-text-primary">{f.title}</span>
                <span className="text-base text-text-body">
                  {f.clientName} · <span className={TONE_CLASS[s.tone]}>{s.text}</span> ·{" "}
                  <span className="amount">
                    {f.piecesAccepted} sur {f.piecesAsked}
                  </span>{" "}
                  {f.piecesAsked > 1 ? "acceptées" : "acceptée"} · {frDateIn(f.openedAt, tz)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </Page>
  );
}

/** Ouvrir un dossier à la main (sans devis) : client, listes de pièces, titre facultatif visible par le client. */
export function NouveauDossier(props: { api: ApiClient; clientId: string | null; missionId: string | null; onOpened: (id: string) => void; onLists: () => void; onBack: () => void }) {
  const [clients, setClients] = useState<ClientDto[] | null>(null);
  const [lists, setLists] = useState<PieceListDto[] | null>(null);
  const [clientId, setClientId] = useState(props.clientId ?? "");
  const [listIds, setListIds] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    Promise.all([props.api.clients(), props.api.pieceLists()]).then(
      ([c, l]) => {
        if (!alive) return;
        setClients(c);
        setLists(l.filter((x) => !x.archived));
      },
      (e: unknown) => alive && setError(errText(e)),
    );
    return () => {
      alive = false;
    };
  }, [props.api]);

  async function open(e: FormEvent) {
    e.preventDefault();
    if (!clientId) return setError("Choisissez le client.");
    if (listIds.length === 0) return setError("Choisissez au moins une liste de pièces.");
    setBusy(true);
    setError(null);
    try {
      const f = await props.api.openFolder({ clientId, listIds, ...(title.trim() ? { title: title.trim() } : {}), ...(props.missionId ? { missionId: props.missionId } : {}) });
      props.onOpened(f.id);
    } catch (err) {
      setError(errText(err));
      setBusy(false);
    }
  }

  const noLists = lists !== null && lists.length === 0;
  return (
    <StepScreen step={null} title={FOLDER_TEXT.openTitle}>
      {error && <Message tone="warning">{error}</Message>}
      {noLists && <Message tone="pending">{FOLDER_TEXT.noLists}</Message>}
      {clients && lists && !noLists && (
        <form id="nouveau-dossier" onSubmit={open} className="flex flex-col gap-4">
          <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4 border-0 p-0">
            <Label className="flex flex-col gap-2">
              {FOLDER_TEXT.client}
              <select className={selectClass} value={clientId} onChange={(e) => setClientId(e.target.value)}>
                <option value="">{FOLDER_TEXT.chooseClient}</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Label>
            <fieldset className="flex flex-col gap-2 border-0 p-0">
              <legend className="mb-2 text-base text-text-body">{FOLDER_TEXT.lists}</legend>
              {lists.map((l) => (
                <CheckboxOption key={l.id} label={l.name} checked={listIds.includes(l.id)} onCheckedChange={(v) => setListIds((ids) => (v === true ? [...ids, l.id] : ids.filter((x) => x !== l.id)))} />
              ))}
            </fieldset>
            <Label className="flex flex-col gap-2">
              {FOLDER_TEXT.titleLabel}
              <Input value={title} maxLength={FOLDER_LIMITS.titleMax} placeholder={FOLDER_TEXT.titleHelp} onChange={(e) => setTitle(e.target.value)} />
            </Label>
          </fieldset>
        </form>
      )}
      <BottomActions>
        {noLists ? (
          <Button onClick={props.onLists}>{FOLDER_TEXT.myLists}</Button>
        ) : (
          <Button type="submit" form="nouveau-dossier" disabled={busy || !clients}>
            {FOLDER_TEXT.create}
          </Button>
        )}
        <Button variant="secondary" onClick={props.onBack} disabled={busy}>
          {FOLDER_TEXT.back}
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
