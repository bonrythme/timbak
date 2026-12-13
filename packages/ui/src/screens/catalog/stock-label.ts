import { formatQuantity, type CatalogItemAdminDto, type StockUnit } from "@timbak/shared";

export type Tone = "ok" | "pending" | "neutral";
type Stock = NonNullable<CatalogItemAdminDto["stock"]>;

/** État d'un article en mots simples ; la couleur double le texte, jamais seule. Aucun rouge : rien ne bloque. */
export function stockLabel(stock: Stock, unit: StockUnit): { text: string; tone: Tone } {
  switch (stock.state) {
    case "DISPONIBLE":
      return { text: `Disponible : ${formatQuantity(stock.sellableMilli, unit)}`, tone: "ok" };
    case "EPUISE":
      return { text: "Épuisé", tone: "neutral" };
    case "A_COMMANDER":
      return { text: `À commander : ${formatQuantity(stock.missingMilli ?? -stock.sellableMilli, unit)}`, tone: "pending" };
    case "A_VERIFIER":
      return { text: "Stock à vérifier", tone: "pending" };
  }
}

export const TONE_CLASS: Record<Tone, string> = { ok: "text-status-success", pending: "text-status-pending", neutral: "text-text-muted" };

/** Centimes → « 1 234,50 € ». Affichage seulement. */
export function formatCents(cents: number): string {
  const euros = String(Math.trunc(cents / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return `${euros},${String(cents % 100).padStart(2, "0")} €`;
}

/** Centimes → saisie en euros : « 40 », « 42,50 ». */
export const priceInput = (cents: number | null) => (cents === null ? "" : cents % 100 === 0 ? String(cents / 100) : `${Math.floor(cents / 100)},${String(cents % 100).padStart(2, "0")}`);
