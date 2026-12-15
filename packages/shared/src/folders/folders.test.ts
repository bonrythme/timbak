import { describe, expect, it } from "vitest";
import { aiVerdictSchema, FOLDER_LIMITS, pieceListWriteSchema } from "./schemas.js";
import { folderStateOf, mergePieceLists } from "./folder-state.js";
import { STARTER_LISTS } from "./starter-lists.js";
import { depotEmailText, LINK_MARK } from "./depot-email.js";
import { reminderDue } from "./reminder-due.js";
import { zipEntryName } from "./zip-names.js";
import { TRADE_PACKS } from "../onboarding/trade-pack.js";

const item = (label: string) => ({ label, instructions: "", accept: "PHOTO" as const, checks: [] as ("LISIBLE" | "DATE_VISIBLE" | "ADRESSE_VISIBLE")[] });

describe("folderStateOf", () => {
  it("à compléter dès qu'une pièce est à déposer ou à refaire ; liste vide = à compléter", () => {
    expect(folderStateOf([])).toBe("A_COMPLETER");
    expect(folderStateOf(["ACCEPTEE", "A_DEPOSER"])).toBe("A_COMPLETER");
    expect(folderStateOf(["RECUE", "A_REFAIRE"])).toBe("A_COMPLETER");
  });
  it("à vérifier quand tout est reçu mais pas encore tranché", () => {
    expect(folderStateOf(["RECUE", "ACCEPTEE"])).toBe("A_VERIFIER");
  });
  it("complet quand toutes les pièces demandées sont acceptées ; une pièce retirée ne compte pas", () => {
    expect(folderStateOf(["ACCEPTEE", "RETIREE"])).toBe("COMPLET");
    expect(folderStateOf(["RETIREE"])).toBe("A_COMPLETER");
  });
});

describe("mergePieceLists", () => {
  it("fusionne les libellés identiques à la casse, aux accents et aux espaces près, garde le premier", () => {
    const merged = mergePieceLists([[item("Photo avant travaux"), item("Facture")], [item("photo  avant  travaux"), item("Attestation signée")], [item("FACTURE ")]]);
    expect(merged.map((m) => m.label)).toEqual(["Photo avant travaux", "Facture", "Attestation signée"]);
  });
});

describe("reminderDue — J+3 puis J+7, étape la plus haute atteinte (ADR-035)", () => {
  const first = "2027-01-10";
  it.each([
    ["2027-01-12", 0, null],
    ["2027-01-13", 0, 1],
    ["2027-01-16", 1, null],
    ["2027-01-17", 1, 2],
    ["2027-01-17", 0, 2],
    ["2027-01-19", 0, 2],
    ["2027-01-19", 2, null],
  ] as const)("aujourd'hui %s, étape faite %s → %s", (today, done, want) => {
    expect(reminderDue(first, today, done)).toBe(want);
  });
});

describe("zipEntryName", () => {
  it("neutralise chemins, caractères interdits et doublons", () => {
    const taken = new Set<string>();
    expect(zipEntryName(1, "../../etc/passwd", "jpg", taken)).toBe("01 - etc passwd.jpg");
    expect(zipEntryName(2, 'Devis: "final" <v2>?', "pdf", taken)).toBe("02 - Devis final v2.pdf");
    expect(zipEntryName(1, "../../etc/passwd", "jpg", taken)).toBe("01 - etc passwd (2).jpg");
    expect(zipEntryName(3, "\u0000\u0007", "png", taken)).toBe("03 - Pièce.png");
  });
  it("coupe un nom trop long sans casser un emoji", () => {
    const name = zipEntryName(4, `${"a".repeat(110)}😀😀😀😀😀😀😀😀😀😀😀😀`, "jpg", new Set());
    expect(() => encodeURIComponent(name)).not.toThrow();
    expect([...name.replace(/\.jpg$/, "")].length).toBeLessThanOrEqual(120);
  });
});

describe("depotEmailText", () => {
  const base = { companyName: "Plomberie du Lagon", senderName: "Paul", folderTitle: "Dossier aide rénovation" };
  it("lien : liste les pièces demandées, repère du lien exactement une fois, vouvoiement par défaut", () => {
    const m = depotEmailText({ ...base, variant: "LIEN", address: "VOUS", pieces: [{ label: "Photo avant travaux", reason: null }, { label: "Facture", reason: null }] });
    expect(m.text.split(LINK_MARK)).toHaveLength(2);
    expect(m.text).toContain("- Photo avant travaux");
    expect(m.text).toContain("vous");
    expect(m.subject).toContain("Dossier aide rénovation");
  });
  it("relance : seulement les pièces manquantes ou à refaire, avec le motif ; tutoiement", () => {
    const m = depotEmailText({ ...base, variant: "RELANCE", address: "TU", pieces: [{ label: "Facture", reason: "Date illisible" }] });
    expect(m.text).toContain("- Facture (à refaire : Date illisible)");
    expect(m.text).toContain("tu");
    expect(m.text.split(LINK_MARK)).toHaveLength(2);
  });
});

describe("schémas", () => {
  it("avis de l'IA : 3 valeurs, motif court, strict", () => {
    expect(aiVerdictSchema.safeParse({ verdict: "OK", motif: "Date visible", dateVisible: true, adresseVisible: null }).success).toBe(true);
    expect(aiVerdictSchema.safeParse({ verdict: "CONFORME", motif: "x", dateVisible: null, adresseVisible: null }).success).toBe(false);
    expect(aiVerdictSchema.safeParse({ verdict: "OK", motif: "x".repeat(121), dateVisible: null, adresseVisible: null }).success).toBe(false);
    expect(aiVerdictSchema.safeParse({ verdict: "OK", motif: "x", dateVisible: null, adresseVisible: null, note: "y" }).success).toBe(false);
  });
  it("liste de pièces : contrôles sans doublon, au plus 30 pièces", () => {
    const ok = { name: "Aide rénovation", items: [item("Photo")], catalogItemIds: [] };
    expect(pieceListWriteSchema.safeParse(ok).success).toBe(true);
    expect(pieceListWriteSchema.safeParse({ ...ok, items: [{ ...item("Photo"), checks: ["LISIBLE", "LISIBLE"] }] }).success).toBe(false);
    expect(pieceListWriteSchema.safeParse({ ...ok, items: Array.from({ length: FOLDER_LIMITS.piecesMax + 1 }, (_, i) => item(`P${i}`)) }).success).toBe(false);
  });
  it("modèles de départ : un jeu valide par métier, jamais présentés comme officiels", () => {
    for (const pack of TRADE_PACKS) {
      expect(STARTER_LISTS[pack].length).toBeGreaterThan(0);
      for (const l of STARTER_LISTS[pack]) {
        expect(pieceListWriteSchema.safeParse(l).success).toBe(true);
        expect(JSON.stringify(l)).not.toMatch(/officiel|conforme/i);
      }
    }
  });
});
