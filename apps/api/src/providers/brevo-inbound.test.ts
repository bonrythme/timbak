import { describe, expect, it } from "vitest";
import { parseInboundPayload } from "./brevo.js";

/* Exemple de la documentation Brevo (« Parse inbound email », relue le 16/12/2026), réduit aux champs lus. */
const sample = {
  items: [
    {
      Uuid: ["ae7bb9e1-d3a6-4b5e-8d4e-1f3d6bc02e30"],
      MessageId: "<CAGQ=1@mail.gmail.com>",
      From: { Name: "Paul", Address: " Paul@Exemple.FR " },
      To: [{ Name: null, Address: "demandes-abcdefghijkmnpqrstuv@recu.timbak.fr" }],
      Cc: [{ Address: "copie@exemple.fr" }],
      Recipients: [{ Address: "Demandes-abcdefghijkmnpqrstuv@recu.timbak.fr" }],
      Subject: "Tr: Devis salle de bain",
      RawTextBody: "Bonjour,\nvoici la demande.",
      RawHtmlBody: "<p>Bonjour</p>",
      SpamScore: 1.2,
      Attachments: [{ Name: "plan.pdf", ContentType: "application/pdf", ContentLength: 1000, DownloadToken: "x" }],
      Headers: { "Message-Id": "<CAGQ=1@mail.gmail.com>" },
    },
  ],
};

describe("emails reçus par Brevo", () => {
  it("champs utiles lus, adresses en minuscules sans espaces, pièces jointes comptées seulement", () => {
    expect(parseInboundPayload(sample)).toEqual([
      {
        messageId: "<CAGQ=1@mail.gmail.com>",
        from: "paul@exemple.fr",
        recipients: ["demandes-abcdefghijkmnpqrstuv@recu.timbak.fr", "copie@exemple.fr"],
        subject: "Tr: Devis salle de bain",
        text: "Bonjour,\nvoici la demande.",
        html: "<p>Bonjour</p>",
        spamScore: 1.2,
        attachments: 1,
      },
    ]);
  });

  it("note de spam sous Spam.Score aussi ; sans MessageId → Uuid ; sans les deux → écarté ; corps illisible → rien", () => {
    const [a] = parseInboundPayload({ items: [{ ...sample.items[0], MessageId: null, SpamScore: undefined, Spam: { Score: 7 } }] });
    expect(a).toMatchObject({ messageId: "ae7bb9e1-d3a6-4b5e-8d4e-1f3d6bc02e30", spamScore: 7 });
    expect(parseInboundPayload({ items: [{ ...sample.items[0], MessageId: "", Uuid: [] }] })).toEqual([]);
    expect(parseInboundPayload({ items: [42, "x", null] })).toEqual([]);
    expect(parseInboundPayload("pas du json")).toEqual([]);
    expect(parseInboundPayload({})).toEqual([]);
    // Un champ de type inattendu ne fait pas perdre l'email.
    expect(parseInboundPayload({ items: [{ ...sample.items[0], Subject: 12, To: "x" }] })[0]).toMatchObject({ subject: null, recipients: ["demandes-abcdefghijkmnpqrstuv@recu.timbak.fr", "copie@exemple.fr"] });
  });
});
