import { HomeBackButton } from "../../components/HomeBackButton.js";
import { parseSearchQuery, type SearchGroup, type SearchItem, type SearchResultDto, type TradePack } from "@timbak/shared";
import { useEffect, useRef, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { Button } from "../../components/shadcn/button.js";
import { Input } from "../../components/shadcn/input.js";
import { BottomActions, Message, StepScreen } from "../onboarding/common.js";
import { CLIENTS_TEXT, noResultText, searchGroupTitle, searchItemText } from "./clients-text.js";

/**
 * Recherche globale (Classeur, ADR-043) : 300 ms après la frappe, 20 résultats au plus, groupés. Une réponse plus
 * ancienne n'écrase jamais une plus récente (la requête précédente est arrêtée).
 */
export function Recherche(props: { api: ApiClient; initial: string; pack: TradePack | null; onQueryChange: (q: string) => void; onOpen: (group: SearchGroup, item: SearchItem) => void; onBack: () => void }) {
  const [q, setQ] = useState(props.initial);
  const [result, setResult] = useState<{ q: string; data: SearchResultDto } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
  }, []);

  useEffect(() => {
    props.onQueryChange(q);
    if (!parseSearchQuery(q)) {
      setResult(null);
      setError(null);
      return;
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      props.api.search(q, ctl.signal).then(
        (data) => {
          if (ctl.signal.aborted) return; // une saisie plus récente est en cours
          setResult({ q, data });
          setError(null);
        },
        (e: unknown) => !ctl.signal.aborted && setError(errorMessage(e)),
      );
    }, 300);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [q, props.api]);

  const tooShort = q.trim() !== "" && !parseSearchQuery(q);
  return (
    <StepScreen step={null} title={CLIENTS_TEXT.searchTitle} wide>
      <Input ref={input} type="search" aria-label={CLIENTS_TEXT.searchLabel} placeholder={CLIENTS_TEXT.searchPlaceholder} value={q} onChange={(e) => setQ(e.target.value)} className="min-h-12 text-base" />
      {tooShort && <p className="text-base text-text-muted">{CLIENTS_TEXT.searchHint}</p>}
      {error && <Message tone="warning">{error}</Message>}
      {result && result.data.groups.length === 0 && <p role="status" className="text-base text-text-body">{noResultText(result.q)}</p>}
      {result?.data.groups.map((g) => {
        const title = searchGroupTitle(g.key, props.pack);
        return (
          <section key={g.key} className="flex flex-col gap-2" aria-label={title}>
            <h2 className="text-lg font-semibold text-text-primary">{title}</h2>
            <ul className="flex flex-col gap-2">
              {g.items.map((i) => {
                const t = searchItemText(g.key, i);
                return (
                  <li key={i.id}>
                    <button type="button" onClick={() => props.onOpen(g.key, i)} className="flex min-h-12 w-full flex-col gap-1 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface px-4 py-3 text-left hover:bg-chrome-hover">
                      <span className="truncate text-base font-semibold text-text-primary">{t.title}</span>
                      {t.detail && <span className="amount text-base text-text-body">{t.detail}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      <BottomActions>
        <HomeBackButton onClick={props.onBack}>
          {CLIENTS_TEXT.backHome}
        </HomeBackButton>
      </BottomActions>
    </StepScreen>
  );
}
