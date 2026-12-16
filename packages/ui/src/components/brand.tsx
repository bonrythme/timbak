import logoSvg from "../assets/timbak-logo.svg?raw";
import markSvg from "../assets/timbak-mark.svg?raw";

/**
 * Logo officiel TIMBAK (T4.4, ADR-050) : SVG du dépôt (jamais un contenu extérieur), couleur par `currentColor`
 * (#F4F5F7 sur fond sombre), jamais déformé : seule la hauteur est donnée, la largeur suit.
 */
export function Logo({ height, className = "" }: { height: number; className?: string }) {
  return <span data-brand="logo" className={`inline-flex text-text-primary [&>svg]:h-full [&>svg]:w-auto ${className}`} style={{ height }} dangerouslySetInnerHTML={{ __html: logoSvg }} />;
}

/** Monogramme « T » seul, dans un carré ; `decorative` quand le mot « TIMBAK » est écrit à côté. */
export function Mark({ size, className = "", decorative = false }: { size: number; className?: string; decorative?: boolean }) {
  return <span {...(decorative ? { "aria-hidden": true } : {})} data-brand="mark" className={`inline-flex shrink-0 [&>svg]:size-full ${className}`} style={{ width: size, height: size }} dangerouslySetInnerHTML={{ __html: markSvg }} />;
}
