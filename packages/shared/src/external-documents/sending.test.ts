import { describe, expect, it } from "vitest";
import { documentEmailPayloadSchema } from "../actions/schemas.js";
import { defaultDocumentEmail, documentFileName } from "./sending.js";

describe("envoi d'un document signé", () => {
  it("nom du fichier : titre nettoyé, « signé » pour une version signée, .pdf une seule fois", () => {
    expect(documentFileName("Contrat Électricité", true)).toBe("Contrat Électricité - signé.pdf");
    expect(documentFileName("Bon de commande.PDF", false)).toBe("Bon de commande.pdf");
    expect(documentFileName('a"b\r\nX-Evil: 1/..\;é', true)).toBe("a b X-Evil 1 .. é - signé.pdf");
    expect(documentFileName("///", false)).toBe("document.pdf");
    expect(documentFileName("x".repeat(150), true).length).toBeLessThanOrEqual(120);
  });

  it("texte proposé : modèle fixe, sans IA", () => {
    expect(defaultDocumentEmail({ title: "Contrat", companyName: "PLOMBERIE DU LAGON", senderName: "Paul", signed: true })).toEqual({
      subject: "Contrat — PLOMBERIE DU LAGON",
      text: "Bonjour,\n\nVeuillez trouver ci-joint le document « Contrat », signé.\n\nCordialement,\nPaul — PLOMBERIE DU LAGON",
    });
    expect(defaultDocumentEmail({ title: "Contrat", companyName: "SARL A", senderName: null, signed: false }).text).toBe("Bonjour,\n\nVeuillez trouver ci-joint le document « Contrat ».\n\nCordialement,\nSARL A");
  });

  it("contenu de l'action : version 0 (original) permise, nom de fichier sûr", () => {
    const ok = { documentId: crypto.randomUUID(), seq: 1, sha256: "a".repeat(64), fileName: "Contrat - signé.pdf", to: "a@b.fr", subject: "Contrat", text: "Bonjour" };
    expect(documentEmailPayloadSchema.safeParse(ok).success).toBe(true);
    expect(documentEmailPayloadSchema.safeParse({ ...ok, seq: 0 }).success).toBe(true);
    expect(documentEmailPayloadSchema.safeParse({ ...ok, seq: -1 }).success).toBe(false);
    expect(documentEmailPayloadSchema.safeParse({ ...ok, fileName: "a/b.pdf" }).success).toBe(false);
    expect(documentEmailPayloadSchema.safeParse({ ...ok, fileName: "a\nb.pdf" }).success).toBe(false);
    expect(documentEmailPayloadSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });
});

describe("documentFileName — coupure sans casser un caractère", () => {
  it("ne laisse jamais une moitié d'emoji à la 100e position", () => {
    const name = documentFileName(`${"a".repeat(99)}😀 suite`, false);
    expect(() => encodeURIComponent(name)).not.toThrow();
    expect(name).toBe(`${"a".repeat(99)}😀.pdf`);
  });
});
