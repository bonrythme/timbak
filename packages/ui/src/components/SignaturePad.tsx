import { forwardRef, useImperativeHandle, useRef, type PointerEvent } from "react";

export interface SignaturePadHandle {
  clear(): void;
  /** Pixels de la zone (fond transparent, trait foncé). */
  imageData(): ImageData | null;
}

const WIDTH = 600;
const HEIGHT = 220;

/**
 * Zone de signature au doigt, à la souris ou au stylet (événements pointeur, aucune bibliothèque).
 * Fond clair comme une feuille, quel que soit le thème, pour que le trait se voie.
 */
export const SignaturePad = forwardRef<SignaturePadHandle, { onChange: (hasInk: boolean) => void }>(function SignaturePad(props, ref) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const last = useRef<{ x: number; y: number } | null>(null);

  useImperativeHandle(ref, () => ({
    clear() {
      canvas.current?.getContext("2d")?.clearRect(0, 0, WIDTH, HEIGHT);
      props.onChange(false);
    },
    imageData() {
      return canvas.current?.getContext("2d")?.getImageData(0, 0, WIDTH, HEIGHT) ?? null;
    },
  }));

  function point(e: PointerEvent<HTMLCanvasElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * WIDTH, y: ((e.clientY - r.top) / r.height) * HEIGHT };
  }
  function line(to: { x: number; y: number }) {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx || !last.current) return;
    ctx.strokeStyle = "#1a1a1a";
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(last.current.x, last.current.y);
    ctx.lineTo(to.x + 0.01, to.y);
    ctx.stroke();
    last.current = to;
  }

  return (
    <canvas
      ref={canvas}
      width={WIDTH}
      height={HEIGHT}
      role="img"
      aria-label="Zone de signature"
      className="w-full touch-none rounded-xl border border-[var(--border-strong)] bg-white"
      style={{ aspectRatio: `${WIDTH} / ${HEIGHT}` }}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        last.current = point(e);
        line(point(e));
        props.onChange(true);
      }}
      onPointerMove={(e) => {
        if (last.current) line(point(e));
      }}
      onPointerUp={() => {
        last.current = null;
      }}
      onPointerCancel={() => {
        last.current = null;
      }}
    />
  );
});
