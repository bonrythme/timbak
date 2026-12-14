import { formatBasisPoints, formatCents, formatQtyNumber, UNIT_LABELS, type QuoteDetailDto, type QuoteSettings } from "@timbak/shared";
import type { ReactNode } from "react";

/** Contenu d'un devis, tel que le serveur l'a calculé (aperçu avant signature et devis signé). */
export function QuoteBody({ q, settings, children }: { q: QuoteDetailDto; settings?: QuoteSettings | null; children?: ReactNode }) {
  const c = q.client;
  const showVat = q.chargesVat && q.vatKnown;
  return (
    <article aria-label="Devis" className="flex flex-col gap-4 rounded-[16px] border border-[var(--border-card)] bg-chrome-surface p-4">
      <div className="flex flex-col gap-1">
        <p className="text-base font-semibold text-text-primary">{c ? c.name : "Client à choisir"}</p>
        {c?.addressLine1 && <p className="text-base text-text-body">{c.addressLine1}</p>}
        {(c?.postalCode || c?.city) && <p className="text-base text-text-body">{[c.postalCode, c.city].filter(Boolean).join(" ")}</p>}
        {q.site && <p className="whitespace-pre-line text-base text-text-muted">Lieu : {q.site}</p>}
      </div>
      <ul className="flex flex-col gap-2" aria-label="Lignes du devis">
        {q.lines.map((l, i) => (
          <li key={i} className="flex flex-col border-b border-[var(--border-card)] pb-2">
            <span className="flex justify-between gap-3 text-base text-text-primary">
              <span>{l.label}</span>
              <span className="amount whitespace-nowrap">{formatCents(l.lineTotalCents)}</span>
            </span>
            <span className="amount text-base text-text-muted">
              {formatQtyNumber(l.qtyMilli)} {l.qtyMilli >= 2000 ? UNIT_LABELS[l.unit].plural : UNIT_LABELS[l.unit].singular} × {formatCents(l.unitPriceCents)} HT
              {showVat && l.vatBp !== null ? ` · TVA ${formatBasisPoints(l.vatBp)}` : ""}
            </span>
            {l.unitPriceCents === 0 && <span className="text-base font-semibold text-status-pending">0 € — à vérifier</span>}
          </li>
        ))}
      </ul>
      <div className="flex flex-col gap-1">
        <p className="amount flex justify-between text-base text-text-body">
          <span>Total HT</span>
          <span>{formatCents(q.totalHtCents)}</span>
        </p>
        {showVat &&
          q.byRate.map((r) => (
            <p key={r.vatBp} className="amount flex justify-between text-base text-text-body">
              <span>TVA {formatBasisPoints(r.vatBp)}</span>
              <span>{formatCents(r.vatCents)}</span>
            </p>
          ))}
        {(showVat || !q.chargesVat) && (
          <p className="amount flex justify-between text-base font-semibold text-text-primary">
            <span>Total TTC</span>
            <span>{formatCents(q.totalTtcCents)}</span>
          </p>
        )}
        {!q.chargesVat && <p className="text-base text-text-muted">TVA non applicable, article 293 B du CGI.</p>}
        {q.depositCents !== null && q.depositBp !== null && (
          <p className="amount flex justify-between text-base text-text-body">
            <span>Acompte à la commande ({formatBasisPoints(q.depositBp)})</span>
            <span>{formatCents(q.depositCents)}</span>
          </p>
        )}
      </div>
      {settings && <p className="text-base text-text-muted">{[settings.paymentTerms, settings.freeQuote ? "Devis gratuit." : null].filter(Boolean).join(" ")}</p>}
      {q.note && <p className="whitespace-pre-line text-base text-text-body">{q.note}</p>}
      {children}
    </article>
  );
}
