import type { SignatureSource } from "@timbak/shared";
import { useEffect, useRef, useState } from "react";
import { errorMessage, type ApiClient } from "../../api/client.js";
import { SignaturePad, type SignaturePadHandle } from "../../components/SignaturePad.js";
import { Button } from "../../components/shadcn/button.js";
import { cleanDrawing, cleanPhoto, encodeSignature } from "../../lib/signature-image.js";
import { BottomActions, Message, Question, StepScreen } from "./common.js";

const NO_SIGNATURE_IN_PHOTO = "Nous n'avons pas trouvé de signature sur cette photo. Essayez sur une feuille blanche, bien éclairée.";
const TOO_SMALL = "Votre signature est trop petite. Signez en prenant toute la place.";

/**
 * Étape 6 (T1.1 étape 2, ADR-016) : signature au doigt, à la souris ou en photo, et aperçu du tampon.
 * La photo est nettoyée sur l'appareil ; seule l'image nettoyée part au serveur.
 */
export function EtapeSignature(props: { api: ApiClient; step: number | null; onDone: () => void }) {
  const pad = useRef<SignaturePadHandle>(null);
  const file = useRef<HTMLInputElement>(null);
  const [hasInk, setHasInk] = useState(false);
  const [photo, setPhoto] = useState<{ base64: string; previewUrl: string } | null>(null);
  const [stampUrl, setStampUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let url: string | null = null;
    props.api
      .stampBlob()
      .then((b) => {
        if (b) setStampUrl((url = URL.createObjectURL(b)));
      })
      .catch(() => setStampUrl(null));
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, []);

  function clear() {
    setError(null);
    if (photo) URL.revokeObjectURL(photo.previewUrl);
    setPhoto(null);
    pad.current?.clear();
  }

  async function onPhoto(f: File | undefined) {
    if (!f) return;
    setError(null);
    setBusy(true);
    let encoded: Awaited<ReturnType<typeof encodeSignature>> = null;
    try {
      const clean = await cleanPhoto(f);
      encoded = clean ? await encodeSignature(clean) : null;
    } catch (err) {
      return setError(errorMessage(err));
    } finally {
      setBusy(false);
      if (file.current) file.current.value = "";
    }
    if (!encoded) return setError(NO_SIGNATURE_IN_PHOTO);
    if (photo) URL.revokeObjectURL(photo.previewUrl);
    setPhoto(encoded);
  }

  async function save() {
    setError(null);
    setBusy(true);
    let source: SignatureSource = "PHOTO";
    let base64 = photo?.base64 ?? null;
    try {
      if (!base64) {
        source = "DRAWN";
        const data = pad.current?.imageData();
        const clean = data ? cleanDrawing(data) : null;
        const encoded = clean ? await encodeSignature(clean) : null;
        if (encoded) URL.revokeObjectURL(encoded.previewUrl);
        base64 = encoded?.base64 ?? null;
      }
      if (!base64) {
        setBusy(false);
        return setError(TOO_SMALL);
      }
      await props.api.saveSignature({ imagePngBase64: base64, source });
      props.onDone();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  async function later() {
    setBusy(true);
    try {
      await props.api.deferSignature();
      props.onDone();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <StepScreen step={props.step} title="Votre signature">
      <Question>Signez dans le cadre, ou prenez en photo votre signature sur une feuille blanche.</Question>
      {photo ? (
        <img src={photo.previewUrl} alt="Votre signature" className="w-full rounded-xl border border-[var(--border-strong)] bg-white object-contain p-2" />
      ) : (
        <SignaturePad ref={pad} onChange={setHasInk} />
      )}
      <div className="flex gap-2">
        <Button variant="secondary" disabled={busy} onClick={clear}>
          Effacer
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => file.current?.click()}>
          Prendre une photo
        </Button>
      </div>
      <input
        ref={file}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        aria-label="Photo de votre signature"
        onChange={(e) => void onPhoto(e.target.files?.[0])}
      />
      {stampUrl && (
        <figure className="flex flex-col gap-2">
          <figcaption className="text-base text-text-muted">Votre tampon, fait à partir de vos informations :</figcaption>
          <img src={stampUrl} alt="Tampon de votre entreprise" className="w-full max-w-sm rounded-xl bg-white p-2" />
        </figure>
      )}
      <Message tone="info">Seul vous pouvez voir et utiliser votre signature. Timbak ne l'appose jamais sans votre clic.</Message>
      {error && <Message tone="warning">{error}</Message>}
      <BottomActions>
        <Button disabled={busy || (!hasInk && !photo)} onClick={() => void save()}>
          Enregistrer ma signature
        </Button>
        {props.step !== null ? (
          <Button variant="link" disabled={busy} onClick={() => void later()}>
            Plus tard
          </Button>
        ) : (
          <Button variant="link" disabled={busy} onClick={props.onDone}>
            Retour
          </Button>
        )}
      </BottomActions>
    </StepScreen>
  );
}
