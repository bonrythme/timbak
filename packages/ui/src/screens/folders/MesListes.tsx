import { FOLDER_LIMITS, PIECE_ACCEPT, PIECE_CHECKS, STARTER_LISTS, pieceListWriteSchema, type CatalogItemAdminDto, type PieceItem, type PieceListDto, type PieceListWrite, type TradePack } from "@timbak/shared";
import { useEffect, useState, type FormEvent } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { CheckboxOption } from "../../components/shadcn/checkbox.js";
import { Input } from "../../components/shadcn/input.js";
import { Label } from "../../components/shadcn/label.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { ACCEPT_LABEL, CHECK_LABEL, FOLDER_TEXT, folderErrorText } from "./folders-text.js";

const selectClass = "min-h-12 w-full rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 text-base text-text-primary";
const cardClass = "flex flex-col gap-3 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4";
const blankItem = (): PieceItem => ({ label: "", instructions: "", accept: "LES_DEUX", checks: ["LISIBLE"] });
const errText = (e: unknown) => {
  const code = typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : "";
  return folderErrorText(code) ?? errorMessage(e);
};

/**
 * « Mes listes de pièces » (T3.3 étape 2, ADR-042) : les modèles du dirigeant, liés à ses prestations. Liste vide :
 * un exemple par métier, présenté comme « Exemple à adapter » (aucune liste officielle).
 */
export function MesListes(props: { api: ApiClient; tradePack: TradePack | null; onBack: () => void }) {
  const [lists, setLists] = useState<PieceListDto[] | null>(null);
  const [editing, setEditing] = useState<{ id: string | null; w: PieceListWrite } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [again, setAgain] = useState(0);

  useEffect(() => {
    let alive = true;
    props.api.pieceLists().then(
      (l) => alive && setLists(l.filter((x) => !x.archived)),
      (e: unknown) => alive && setError(errText(e)),
    );
    return () => {
      alive = false;
    };
  }, [props.api, again]);

  if (editing)
    return (
      <ListeEditeur
        api={props.api}
        initial={editing}
        onDone={(text) => {
          setEditing(null);
          setNotice(text);
          setAgain((n) => n + 1);
        }}
        onBack={() => setEditing(null)}
      />
    );

  const examples = props.tradePack ? STARTER_LISTS[props.tradePack] : Object.values(STARTER_LISTS).flat().slice(0, 2);
  return (
    <StepScreen step={null} title={FOLDER_TEXT.listsTitle}>
      {error && <Message tone="warning">{error}</Message>}
      {notice && <Message tone="info">{notice}</Message>}
      {lists !== null && lists.length === 0 && (
        <>
          <p className="text-base text-text-body">{FOLDER_TEXT.listsEmpty}</p>
          {examples.map((ex) => (
            <section key={ex.name} className={cardClass} aria-label={`${FOLDER_TEXT.example} : ${ex.name}`}>
              <p className="text-base text-status-pending">{FOLDER_TEXT.example}</p>
              <p className="text-base font-semibold text-text-primary">{ex.name}</p>
              <ul className="list-disc pl-6 text-base text-text-body">
                {ex.items.map((i) => (
                  <li key={i.label}>{i.label}</li>
                ))}
              </ul>
              <Button variant="secondary" onClick={() => setEditing({ id: null, w: structuredClone(ex) as PieceListWrite })}>
                {FOLDER_TEXT.useExample}
              </Button>
            </section>
          ))}
        </>
      )}
      <ul className="flex flex-col gap-2" aria-label={FOLDER_TEXT.listsTitle}>
        {lists?.map((l) => (
          <li key={l.id}>
            <button
              type="button"
              onClick={() => setEditing({ id: l.id, w: { name: l.name, items: l.items, catalogItemIds: l.catalogItemIds } })}
              className="flex min-h-12 w-full flex-col gap-1 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 py-3 text-left hover:bg-chrome-hover"
            >
              <span className="text-base font-semibold text-text-primary">{l.name}</span>
              <span className="text-base text-text-body">
                {l.items.length} {l.items.length > 1 ? "pièces" : "pièce"}
                {l.catalogItemIds.length > 0 ? ` · ${l.catalogItemIds.length} ${l.catalogItemIds.length > 1 ? "prestations liées" : "prestation liée"}` : ""}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <BottomActions>
        <Button onClick={() => setEditing({ id: null, w: { name: "", items: [blankItem()], catalogItemIds: [] } })}>{FOLDER_TEXT.newList}</Button>
        <Button variant="secondary" onClick={props.onBack}>
          {FOLDER_TEXT.back}
        </Button>
      </BottomActions>
    </StepScreen>
  );
}

function ListeEditeur(props: { api: ApiClient; initial: { id: string | null; w: PieceListWrite }; onDone: (notice: string) => void; onBack: () => void }) {
  const [w, setW] = useState<PieceListWrite>(props.initial.w);
  const [catalog, setCatalog] = useState<CatalogItemAdminDto[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    props.api.catalog().then(
      (items) => alive && setCatalog(items),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [props.api]);

  const setItem = (i: number, patch: Partial<PieceItem>) => setW({ ...w, items: w.items.map((it, k) => (k === i ? { ...it, ...patch } : it)) });

  async function save(e: FormEvent) {
    e.preventDefault();
    const checked = pieceListWriteSchema.safeParse({ ...w, items: w.items.filter((i) => i.label.trim() !== "") });
    if (!checked.success) return setError("Donnez un nom à la liste et à chaque pièce (80 caractères au plus).");
    setBusy(true);
    setError(null);
    try {
      if (props.initial.id) await props.api.updatePieceList(props.initial.id, checked.data);
      else await props.api.createPieceList(checked.data);
      props.onDone(FOLDER_TEXT.saved);
    } catch (err) {
      setError(errText(err));
      setBusy(false);
    }
  }

  async function archive() {
    if (!props.initial.id) return;
    setBusy(true);
    try {
      await props.api.archivePieceList(props.initial.id);
      props.onDone(FOLDER_TEXT.listArchived);
    } catch (err) {
      setError(errText(err));
      setBusy(false);
    }
  }

  return (
    <StepScreen step={null} title={props.initial.id ? FOLDER_TEXT.editList : FOLDER_TEXT.newList}>
      {error && <Message tone="warning">{error}</Message>}
      <form id="liste-pieces" onSubmit={save} className="flex flex-col gap-4">
        <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4 border-0 p-0">
          <Label className="flex flex-col gap-2">
            {FOLDER_TEXT.listName}
            <Input value={w.name} maxLength={FOLDER_LIMITS.labelMax} onChange={(e) => setW({ ...w, name: e.target.value })} />
          </Label>
          {w.items.map((it, i) => (
            <section key={i} className={cardClass} aria-label={`${FOLDER_TEXT.pieceLabel} ${i + 1}`}>
              <Label className="flex flex-col gap-2">
                {FOLDER_TEXT.pieceLabel} {i + 1}
                <Input value={it.label} maxLength={FOLDER_LIMITS.labelMax} onChange={(e) => setItem(i, { label: e.target.value })} />
              </Label>
              <Label className="flex flex-col gap-2">
                {FOLDER_TEXT.pieceInstructions}
                <Input value={it.instructions} maxLength={FOLDER_LIMITS.instructionsMax} onChange={(e) => setItem(i, { instructions: e.target.value })} />
              </Label>
              <Label className="flex flex-col gap-2">
                {FOLDER_TEXT.accept}
                <select className={selectClass} value={it.accept} onChange={(e) => setItem(i, { accept: e.target.value as PieceItem["accept"] })}>
                  {PIECE_ACCEPT.map((a) => (
                    <option key={a} value={a}>
                      {ACCEPT_LABEL[a]}
                    </option>
                  ))}
                </select>
              </Label>
              <fieldset className="flex flex-col gap-2 border-0 p-0">
                <legend className="mb-2 text-base text-text-body">{FOLDER_TEXT.checks}</legend>
                {PIECE_CHECKS.map((c) => (
                  <CheckboxOption
                    key={c}
                    label={CHECK_LABEL[c]}
                    checked={it.checks.includes(c)}
                    onCheckedChange={(v) => setItem(i, { checks: v === true ? PIECE_CHECKS.filter((k) => k === c || it.checks.includes(k)) : it.checks.filter((k) => k !== c) })}
                  />
                ))}
              </fieldset>
              {w.items.length > 1 && (
                <Button variant="link" className="w-auto self-start" onClick={() => setW({ ...w, items: w.items.filter((_, k) => k !== i) })}>
                  {FOLDER_TEXT.removePiece}
                </Button>
              )}
            </section>
          ))}
          {w.items.length < FOLDER_LIMITS.piecesMax && (
            <Button variant="secondary" onClick={() => setW({ ...w, items: [...w.items, blankItem()] })}>
              {FOLDER_TEXT.addPiece}
            </Button>
          )}
          {catalog.length > 0 && (
            <fieldset className="flex flex-col gap-2 border-0 p-0">
              <legend className="mb-2 text-base text-text-body">{FOLDER_TEXT.linkedItems}</legend>
              {catalog.map((c) => (
                <CheckboxOption
                  key={c.id}
                  label={c.label}
                  checked={w.catalogItemIds.includes(c.id)}
                  onCheckedChange={(v) => setW({ ...w, catalogItemIds: v === true ? [...w.catalogItemIds, c.id] : w.catalogItemIds.filter((x) => x !== c.id) })}
                />
              ))}
            </fieldset>
          )}
        </fieldset>
      </form>
      <BottomActions>
        <Button type="submit" form="liste-pieces" disabled={busy}>
          {FOLDER_TEXT.save}
        </Button>
        {props.initial.id && (
          <Button variant="secondary" onClick={() => void archive()} disabled={busy}>
            {FOLDER_TEXT.archiveList}
          </Button>
        )}
        <Button variant="secondary" onClick={props.onBack} disabled={busy}>
          {FOLDER_TEXT.back}
        </Button>
      </BottomActions>
    </StepScreen>
  );
}
