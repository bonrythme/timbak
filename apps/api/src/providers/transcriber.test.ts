import { describe, expect, it } from "vitest";
import { createFakeFieldTranscriber, FAKE_FIELD_TEXTS } from "./transcriber.js";

const audio = (marker: string) => new Uint8Array(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from(marker, "latin1"), Buffer.alloc(50, 1)]));
const req = (marker: string) => ({ audio: audio(marker), mimeType: "audio/webm", durationSeconds: 5 });

describe("faux de développement pour les vocaux du terrain", () => {
  it("texte choisi par une marque dans le son (stable même quand plusieurs parcours tournent en même temps)", async () => {
    const t = createFakeFieldTranscriber();
    expect(await t.transcribe(req("TIMBAK:termine"))).toEqual({ ok: true, text: FAKE_FIELD_TEXTS.termine, audioSeconds: 5 });
    expect(await t.transcribe(req("TIMBAK:devis"))).toEqual({ ok: true, text: "Le client demande aussi un devis pour la terrasse.", audioSeconds: 5 });
    expect(await t.transcribe(req("TIMBAK:vide"))).toEqual({ ok: true, text: "", audioSeconds: 5 });
    expect(await t.transcribe(req("TIMBAK:echec"))).toEqual({ ok: false, reason: "REFUS" });
  });

  it("sans marque : phrase neutre, rangée nulle part (aucune carte dans les autres parcours)", async () => {
    expect(FAKE_FIELD_TEXTS.termine).toBe("Le chantier est terminé, tout est propre.");
    expect(await createFakeFieldTranscriber().transcribe(req(""))).toEqual({ ok: true, text: FAKE_FIELD_TEXTS.neutre, audioSeconds: 5 });
  });
});
