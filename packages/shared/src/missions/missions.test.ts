import { describe, expect, it } from "vitest";
import {
  applyTransition,
  canChangeMissionStatus,
  draftFromQuote,
  fieldMissionSchema,
  FIELD_MISSION_KEYS,
  jpegSize,
  missionInputSchema,
  missionLabel,
  normalizeMime,
  sniffMediaType,
  sortFieldMissions,
  summarizeReports,
  validateCapturedAt,
  fieldMissionFromCache,
} from "./index.js";

const NOW = new Date("2026-12-15T08:00:00Z");

describe("libellé du métier", () => {
  it("suit le métier choisi, « Mission » sans métier", () => {
    expect(missionLabel("CHANTIER")).toEqual({ singular: "Chantier", plural: "Chantiers" });
    expect(missionLabel("COMMANDE")).toEqual({ singular: "Commande", plural: "Commandes" });
    expect(missionLabel(null)).toEqual({ singular: "Mission", plural: "Missions" });
  });
});

describe("statuts", () => {
  it("transitions permises et refusées", () => {
    expect(canChangeMissionStatus("A_FAIRE", "COMMENCEE")).toBe(true);
    expect(canChangeMissionStatus("A_FAIRE", "TERMINEE")).toBe(true);
    expect(canChangeMissionStatus("COMMENCEE", "A_FAIRE")).toBe(false);
    expect(canChangeMissionStatus("TERMINEE", "ANNULEE")).toBe(false);
    expect(canChangeMissionStatus("TERMINEE", "A_FAIRE")).toBe(false);
    expect(canChangeMissionStatus("ANNULEE", "TERMINEE")).toBe(false);
    expect(canChangeMissionStatus("COMMENCEE", "COMMENCEE")).toBe(false);
  });

  it("A_FAIRE → TERMINEE pose aussi la date de début (ajustement 3)", () => {
    expect(applyTransition({ status: "A_FAIRE", startedAt: null, closedAt: null }, "TERMINEE", NOW)).toEqual({ status: "TERMINEE", startedAt: NOW, closedAt: NOW });
  });

  it("commencer garde une date de début existante ; clore pose la date de clôture", () => {
    const s = new Date("2026-12-01T08:00:00Z");
    expect(applyTransition({ status: "A_FAIRE", startedAt: null, closedAt: null }, "COMMENCEE", NOW)).toEqual({ status: "COMMENCEE", startedAt: NOW, closedAt: null });
    expect(applyTransition({ status: "COMMENCEE", startedAt: s, closedAt: null }, "ANNULEE", NOW)).toEqual({ status: "ANNULEE", startedAt: s, closedAt: NOW });
  });

  it("rouvrir : terminée → commencée ; annulée → commencée si commencée, sinon à faire ; clôture effacée", () => {
    const s = new Date("2026-12-01T08:00:00Z");
    expect(applyTransition({ status: "TERMINEE", startedAt: s, closedAt: s }, "COMMENCEE", NOW)).toEqual({ status: "COMMENCEE", startedAt: s, closedAt: null });
    expect(applyTransition({ status: "ANNULEE", startedAt: s, closedAt: s }, "COMMENCEE", NOW)).toEqual({ status: "COMMENCEE", startedAt: s, closedAt: null });
    expect(applyTransition({ status: "ANNULEE", startedAt: null, closedAt: s }, "A_FAIRE", NOW)).toEqual({ status: "A_FAIRE", startedAt: null, closedAt: null });
    expect(canChangeMissionStatus("ANNULEE", "A_FAIRE")).toBe(true);
  });

  it("une transition refusée lève une erreur", () => {
    expect(() => applyTransition({ status: "TERMINEE", startedAt: NOW, closedAt: NOW }, "ANNULEE", NOW)).toThrow();
  });
});

describe("ordre des missions du salarié", () => {
  it("aujourd'hui, puis à venir, puis passées non closes (plus récente d'abord), puis sans date", () => {
    const m = (id: string, d: string | null) => ({ id, scheduledOn: d });
    const out = sortFieldMissions([m("sans", null), m("passee-1", "2026-12-10"), m("demain", "2026-12-16"), m("auj", "2026-12-15"), m("passee-2", "2026-12-12"), m("plus-tard", "2026-12-20")], "2026-12-15");
    expect(out.map((x) => x.id)).toEqual(["auj", "demain", "plus-tard", "passee-2", "passee-1", "sans"]);
  });
});

describe("brouillon depuis un devis accepté", () => {
  const client = { id: "c1", name: "Mme Martin", phone: "06 12 34 56 78", addressLine1: "12 rue des Lilas", addressLine2: null, postalCode: "97400", city: "Saint-Denis" };
  const quote = { id: "q1", number: "D-2026-0012", site: null as string | null, lines: [{ label: "Dépose baignoire" }, { label: "Pose receveur" }, { label: "Dépose baignoire" }] };

  it("titre, lieu = adresse du client, contact, étapes = libellés dédoublonnés", () => {
    expect(draftFromQuote(quote, client)).toEqual({
      title: "Mme Martin",
      clientId: "c1",
      quoteId: "q1",
      place: "12 rue des Lilas, 97400 Saint-Denis",
      contactName: "Mme Martin",
      contactPhone: "06 12 34 56 78",
      steps: ["Dépose baignoire", "Pose receveur"],
    });
  });

  it("lieu des travaux du devis prioritaire ; étapes coupées à 12 et 120 caractères", () => {
    const lines = Array.from({ length: 15 }, (_, i) => ({ label: `${i} ${"x".repeat(130)}` }));
    const d = draftFromQuote({ ...quote, site: "Chantier 4 chemin des Goyaves", lines }, client);
    expect(d.place).toBe("Chantier 4 chemin des Goyaves");
    expect(d.steps).toHaveLength(12);
    expect(d.steps.every((s) => s.length <= 120)).toBe(true);
  });

  it("aucun prix ni quantité ne peut entrer : seules les clés attendues sortent", () => {
    const d = draftFromQuote({ ...quote, lines: [{ label: "Pose", unitPriceCents: 9000, qtyMilli: 2000 } as { label: string }] }, client);
    expect(JSON.stringify(d)).not.toMatch(/9000|Cents|qty/);
  });

  it("sans client : pas de lieu ni de contact ; titre = 1re étape (le salarié ne voit jamais le numéro du devis)", () => {
    expect(draftFromQuote(quote, null)).toMatchObject({ title: "Dépose baignoire", place: null, contactName: null, contactPhone: null, clientId: null });
    expect(draftFromQuote({ ...quote, lines: [] }, null).title).toBe("Travaux");
    expect(JSON.stringify(draftFromQuote(quote, client).title)).not.toContain("D-2026");
  });
});

describe("fichiers envoyés", () => {
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
  it("reconnaît JPEG, webm, mp4, ogg par leurs premiers octets ; refuse le reste", () => {
    expect(sniffMediaType(jpeg)).toBe("image/jpeg");
    expect(sniffMediaType(Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2]))).toBe("audio/webm");
    expect(sniffMediaType(Uint8Array.from([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41]))).toBe("audio/mp4");
    expect(sniffMediaType(Uint8Array.from([0x4f, 0x67, 0x67, 0x53, 0, 2]))).toBe("audio/ogg");
    expect(sniffMediaType(new TextEncoder().encode("%PDF-1.7"))).toBeNull();
    expect(sniffMediaType(new TextEncoder().encode("bonjour"))).toBeNull();
    expect(sniffMediaType(new Uint8Array())).toBeNull();
  });

  it("type déclaré normalisé avant le « ; » (ajustement 2)", () => {
    expect(normalizeMime("audio/webm;codecs=opus")).toBe("audio/webm");
    expect(normalizeMime(" Audio/MP4; codecs=mp4a.40.2")).toBe("audio/mp4");
    expect(normalizeMime(undefined)).toBe("");
  });

  it("lit largeur et hauteur dans l'en-tête JPEG (segment SOF)", () => {
    // SOI, APP0 (longueur 4), SOF0 : longueur 17, précision 8, hauteur 1200, largeur 1600.
    const bytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x04, 0xb0, 0x06, 0x40, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(jpegSize(bytes)).toEqual({ width: 1600, height: 1200 });
    expect(jpegSize(jpeg)).toBeNull();
  });

  it("heure de prise : pas plus de 10 min dans le futur ni 7 jours dans le passé", () => {
    expect(validateCapturedAt("2026-12-15T08:09:00Z", NOW)).toBe(true);
    expect(validateCapturedAt("2026-12-15T08:11:00Z", NOW)).toBe(false);
    expect(validateCapturedAt("2026-12-08T08:01:00Z", NOW)).toBe(true);
    expect(validateCapturedAt("2026-12-08T07:59:00Z", NOW)).toBe(false);
    expect(validateCapturedAt("pas une date", NOW)).toBe(false);
  });
});

describe("envois du salarié", () => {
  it("aujourd'hui en détail (date du téléphone), avant en résumé", () => {
    const r = (id: string, kind: "PHOTO" | "VOCAL", day: string) => ({ id, kind, capturedAt: `${day}T10:00:00`, durationMs: kind === "VOCAL" ? 35_000 : null, receivedAt: `${day}T10:00:05`, purged: false });
    const s = summarizeReports([r("a", "PHOTO", "2026-12-15"), r("b", "VOCAL", "2026-12-15"), r("c", "PHOTO", "2026-12-14"), r("d", "PHOTO", "2026-12-13"), r("e", "VOCAL", "2026-12-10")], "2026-12-15", (iso) => iso.slice(0, 10));
    expect(s.today.map((x) => x.id)).toEqual(["a", "b"]);
    expect(s.earlier).toEqual({ photos: 2, vocals: 1 });
  });
});

describe("ce que reçoit le salarié", () => {
  const ok = {
    id: "0b1c7d1e-3a0e-4c5f-9d7a-2f0d2a6c1b22",
    label: "Chantier",
    title: "Salle de bain Martin",
    status: "A_FAIRE",
    scheduledOn: "2026-12-15",
    place: "12 rue des Lilas",
    contactName: "Mme Martin",
    contactPhone: "0612345678",
    steps: ["Dépose"],
    instructions: null,
    myReports: [],
    startsAt: "2026-12-15T04:30:00.000Z",
    durationMinutes: 90,
    endsOn: null,
  };
  it("la liste exacte des clés (toute clé ajoutée fait échouer ce test)", () => {
    expect([...FIELD_MISSION_KEYS].sort()).toEqual(["contactName", "contactPhone", "durationMinutes", "endsOn", "id", "instructions", "label", "myReports", "place", "scheduledOn", "startsAt", "status", "steps", "title"]);
    expect(Object.keys(fieldMissionSchema.shape).sort()).toEqual([...FIELD_MISSION_KEYS].sort());
    expect(fieldMissionSchema.parse(ok)).toEqual(ok);
  });
  it("refuse toute clé de plus (client, devis, montant)", () => {
    expect(() => fieldMissionSchema.parse({ ...ok, clientId: "x" })).toThrow();
    expect(() => fieldMissionSchema.parse({ ...ok, quoteId: "x" })).toThrow();
    expect(() => fieldMissionSchema.parse({ ...ok, amountCents: 100 })).toThrow();
  });
});

describe("saisie d'une mission", () => {
  it("titre obligatoire, étapes 12 au plus et non vides, consignes 1 000 caractères", () => {
    expect(missionInputSchema.safeParse({ title: "Salle de bain", steps: [] }).success).toBe(true);
    expect(missionInputSchema.safeParse({ title: "", steps: [] }).success).toBe(false);
    expect(missionInputSchema.safeParse({ title: "X", steps: Array(13).fill("a") }).success).toBe(false);
    expect(missionInputSchema.safeParse({ title: "X", steps: [""] }).success).toBe(false);
    expect(missionInputSchema.safeParse({ title: "X", steps: [], instructions: "a".repeat(1001) }).success).toBe(false);
    expect(missionInputSchema.safeParse({ title: "X", steps: [], scheduledOn: "15/12/2026" }).success).toBe(false);
  });
});

describe("heure et durée d'une mission (T4.1)", () => {
  const base = { title: "Pose", steps: [], scheduledOn: "2026-12-17" };
  const ok = (v: object) => missionInputSchema.safeParse({ ...base, ...v }).success;
  it("heure seulement avec une date ; durée seulement avec une heure", () => {
    expect(ok({ startTime: "08:30", durationMinutes: 90 })).toBe(true);
    expect(missionInputSchema.safeParse({ title: "Pose", steps: [], startTime: "08:30" }).success).toBe(false);
    expect(ok({ durationMinutes: 60 })).toBe(false);
    expect(ok({ startTime: "8h30" })).toBe(false);
    expect(ok({ startTime: "08:30", durationMinutes: 10 })).toBe(false);
    expect(ok({ startTime: "08:30", durationMinutes: 1441 })).toBe(false);
  });
  it("dernier jour : sans heure, pas avant la date, 60 jours au plus", () => {
    expect(ok({ endsOn: "2026-12-19" })).toBe(true);
    expect(ok({ endsOn: "2026-12-16" })).toBe(false);
    expect(ok({ endsOn: "2027-02-15" })).toBe(true);
    expect(ok({ endsOn: "2027-02-16" })).toBe(false);
    expect(ok({ endsOn: "2026-12-19", startTime: "08:00" })).toBe(false);
    expect(missionInputSchema.safeParse({ title: "Pose", steps: [], endsOn: "2026-12-19" }).success).toBe(false);
  });
});

describe("missions en cache sur le téléphone avant T4.1 (ajustement 4 de Nicolas)", () => {
  it("une mission sans heure, durée ni dernier jour reste lisible", () => {
    const old = {
      id: "0b1c7d1e-3a0e-4c5f-9d7a-2f0d2a6c1b22", label: "Chantier", title: "Ancienne", status: "A_FAIRE", scheduledOn: "2026-12-15",
      place: null, contactName: null, contactPhone: null, steps: [], instructions: null, myReports: [],
    };
    expect(fieldMissionSchema.safeParse(old).success).toBe(false);
    expect(fieldMissionFromCache(old)).toEqual({ ...old, startsAt: null, durationMinutes: null, endsOn: null });
    expect(fieldMissionFromCache({ ...old, title: 3 })).toBeNull();
  });
});
