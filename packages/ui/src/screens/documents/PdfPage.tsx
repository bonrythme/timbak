import { ghostBox, type Placement } from "@timbak/shared";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { DOC_TEXT } from "./documents-text.js";

/*
 * Affichage d'une page de PDF (T3.3, ADR-041). Seul fichier qui importe pdf.js, chargé à la demande. Tout est local :
 * worker et données empaquetés avec l'application (`/pdfjs/…`), octets passés en mémoire, aucune adresse extérieure.
 * Rendu dans un `<canvas>` seulement : ni texte sélectionnable, ni liens, ni formulaire, ni scripts.
 */
type PdfJs = typeof import("pdfjs-dist");
export type PdfDoc = Awaited<ReturnType<PdfJs["getDocument"]>["promise"]>;

let pdfjsPromise: Promise<PdfJs> | null = null;
function loadPdfJs(): Promise<PdfJs> {
  pdfjsPromise ??= import("pdfjs-dist").then((m) => {
    m.GlobalWorkerOptions.workerSrc = workerUrl;
    return m;
  });
  return pdfjsPromise;
}

/** Ouvre un PDF en mémoire avec les réglages imposés (copie des octets : pdf.js les transfère au worker). */
export async function openPdf(data: Uint8Array): Promise<{ doc: PdfDoc; destroy: () => Promise<void> }> {
  const pdfjs = await loadPdfJs();
  const base = new URL("pdfjs/", document.baseURI).href;
  const task = pdfjs.getDocument({
    data: data.slice(),
    enableXfa: false,
    useWorkerFetch: false,
    disableAutoFetch: true,
    disableStream: true,
    disableRange: true,
    cMapUrl: `${base}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${base}standard_fonts/`,
    wasmUrl: `${base}wasm/`,
    iccUrl: `${base}iccs/`,
  });
  return { doc: await task.promise, destroy: () => task.destroy() };
}

/** Charge un document une fois par jeu d'octets ; le libère en quittant. */
export function usePdf(data: Uint8Array | null): { doc: PdfDoc | null; error: boolean } {
  const [state, setState] = useState<{ doc: PdfDoc | null; error: boolean }>({ doc: null, error: false });
  useEffect(() => {
    if (!data) return;
    let alive = true;
    let opened: { destroy: () => Promise<void> } | null = null;
    setState({ doc: null, error: false });
    openPdf(data).then(
      (d) => {
        opened = d;
        if (alive) setState({ doc: d.doc, error: false });
        else void d.destroy();
      },
      () => alive && setState({ doc: null, error: true }),
    );
    return () => {
      alive = false;
      if (opened) void opened.destroy();
    };
  }, [data]);
  return state;
}

/**
 * Une page affichée à la largeur de l'écran. `onPlace` reçoit le point touché en fractions (0 à 1) de la page telle
 * qu'affichée (zone visible et rotation suivies par pdf.js) ; `ghosts` dessine les blocs déjà posés sur cette page.
 */
export function PdfPage(props: { doc: PdfDoc; page: number; ghosts?: readonly Placement[]; onPlace?: ((x: number, y: number) => void) | undefined; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<{ width: number; height: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.floor(el.clientWidth)));
    ro.observe(el);
    setWidth(Math.floor(el.clientWidth));
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!width || !canvas.current) return;
    let alive = true;
    let task: { cancel: () => void; promise: Promise<void> } | null = null;
    setFailed(false);
    props.doc.getPage(props.page).then(
      (page) => {
        if (!alive || !canvas.current) return;
        const base = page.getViewport({ scale: 1 });
        setView({ width: base.width, height: base.height });
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        const vp = page.getViewport({ scale: (width / base.width) * ratio });
        const c = canvas.current;
        c.width = Math.floor(vp.width);
        c.height = Math.floor(vp.height);
        // Annotations peintes sur la page (cases remplies, notes, tampons) : on signe ce qu'on a vu. Pas de calque HTML ni de script.
        task = page.render({ canvas: c, viewport: vp, annotationMode: 1 });
        task.promise.catch((e: unknown) => {
          if (alive && !(e instanceof Error && e.name === "RenderingCancelledException")) setFailed(true);
        });
      },
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
      task?.cancel();
    };
  }, [props.doc, props.page, width]);

  function place(e: MouseEvent<HTMLDivElement>) {
    if (!props.onPlace || !canvas.current) return;
    const r = canvas.current.getBoundingClientRect();
    props.onPlace(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)));
  }
  function key(e: KeyboardEvent<HTMLDivElement>) {
    if (props.onPlace && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      props.onPlace(0.75, 0.88);
    }
  }

  const ratio = view ? view.height / view.width : 1.414;
  return (
    <div ref={box} className="w-full">
      <div
        role={props.onPlace ? "button" : "img"}
        tabIndex={props.onPlace ? 0 : undefined}
        aria-label={props.label}
        onClick={place}
        onKeyDown={key}
        className={`relative w-full overflow-hidden rounded-[8px] border border-[var(--border-card)] bg-white ${props.onPlace ? "cursor-crosshair" : ""}`}
        style={{ aspectRatio: `1 / ${ratio}` }}
      >
        <canvas ref={canvas} className="absolute inset-0 h-full w-full" />
        {failed && <p className="absolute inset-0 flex items-center justify-center p-4 text-base text-text-body">{DOC_TEXT.pageError}</p>}
        {view &&
          props.ghosts?.map((g) => {
            const b = ghostBox(view, g);
            return (
              <div
                key={`${g.page}-${g.kind}`}
                data-testid="bloc-signature"
                aria-hidden
                className="pointer-events-none absolute flex items-center justify-center rounded-[6px] border-2 border-dashed border-accent-primary bg-accent-primary/10 text-center text-sm font-semibold text-accent-primary"
                style={{ left: `${(b.left / view.width) * 100}%`, top: `${(b.top / view.height) * 100}%`, width: `${(b.width / view.width) * 100}%`, height: `${(b.height / view.height) * 100}%` }}
              >
                {g.kind === "COMPLET" ? DOC_TEXT.kindFull : DOC_TEXT.kindInitials}
              </div>
            );
          })}
      </div>
    </div>
  );
}
