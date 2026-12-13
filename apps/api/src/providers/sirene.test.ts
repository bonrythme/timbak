import { describe, expect, it } from "vitest";
import { createSireneDirectory } from "./sirene.js";
import { createFakeDirectory, FAKE_SIRETS } from "./sirene-fake.js";

const KEY = "cle-secrete-de-test-0123";
const SIRET = "73282932000074";

function etablissement(over: { ul?: object; adresse?: object; periode?: object; root?: object } = {}) {
  return {
    header: { statut: 200, message: "ok" },
    etablissement: {
      siren: "732829320",
      siret: SIRET,
      statutDiffusionEtablissement: "O",
      dateCreationEtablissement: "2019-03-04",
      uniteLegale: {
        statutDiffusionUniteLegale: "O",
        dateCreationUniteLegale: "2019-03-04",
        denominationUniteLegale: "PLOMBERIE DU LAGON",
        nomUniteLegale: null,
        prenomUsuelUniteLegale: null,
        categorieJuridiqueUniteLegale: "5499",
        ...over.ul,
      },
      adresseEtablissement: {
        numeroVoieEtablissement: "12",
        indiceRepetitionEtablissement: "B",
        typeVoieEtablissement: "RUE",
        libelleVoieEtablissement: "DES LILAS",
        complementAdresseEtablissement: "BATIMENT 2",
        codePostalEtablissement: "97400",
        libelleCommuneEtablissement: "SAINT-DENIS",
        ...over.adresse,
      },
      periodesEtablissement: [
        { dateFin: null, etatAdministratifEtablissement: "A", activitePrincipaleEtablissement: "43.22A", nomenclatureActivitePrincipaleEtablissement: "NAFRev2", ...over.periode },
        { dateFin: "2019-03-03", etatAdministratifEtablissement: "A", activitePrincipaleEtablissement: "47.11A", nomenclatureActivitePrincipaleEtablissement: "NAFRev2" },
      ],
      ...over.root,
    },
  };
}

type Call = { url: string; headers: Record<string, string>; redirect?: RequestInit["redirect"] };
function fakeFetch(status: number, body: unknown, calls: Call[] = [], raw = false): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string>, redirect: init.redirect });
    return new Response(raw ? (body as string) : JSON.stringify(body), { status, headers: { "content-type": raw ? "text/html" : "application/json" } });
  }) as unknown as typeof fetch;
}
const issues: string[] = [];
const dir = (f: typeof fetch, timeoutMs?: number) =>
  createSireneDirectory({ apiKey: KEY, fetch: f, onIssue: (what) => issues.push(what), ...(timeoutMs ? { timeoutMs } : {}) });

describe("annuaire officiel (API Sirene 3.11)", () => {
  it("appelle la bonne adresse avec la clé dans l'en-tête prévu", async () => {
    const calls: Call[] = [];
    await dir(fakeFetch(200, etablissement(), calls)).lookup(SIRET);
    expect(calls[0]?.url).toBe(`https://api.insee.fr/api-sirene/3.11/siret/${SIRET}`);
    expect(calls[0]?.headers["X-INSEE-Api-Key-Integration"]).toBe(KEY);
    // Une redirection emporterait la clé vers un autre site : refusée.
    expect(calls[0]?.redirect).toBe("error");
  });

  it("date de début : celle de l'entreprise (pas de l'établissement), même avant 2000", async () => {
    const moved = await dir(fakeFetch(200, etablissement({ ul: { dateCreationUniteLegale: "2015-02-01" }, root: { dateCreationEtablissement: "2025-06-01" } }))).lookup(SIRET);
    expect(moved.status === "FOUND" && moved.activityStart).toBe("2015-02-01");
    const old = await dir(fakeFetch(200, etablissement({ ul: { dateCreationUniteLegale: "1987-06-01" }, root: { dateCreationEtablissement: "1987-06-01" } }))).lookup(SIRET);
    expect(old.status === "FOUND" && old.activityStart).toBe("1987-06-01");
    const absurd = await dir(fakeFetch(200, etablissement({ ul: { dateCreationUniteLegale: "1850-13-45" } }))).lookup(SIRET);
    expect(absurd.status === "FOUND" && absurd.activityStart).toBeNull();
  });

  it("caractères de contrôle retirés des textes de l'annuaire", async () => {
    const r = await dir(fakeFetch(200, etablissement({ ul: { denominationUniteLegale: "PLOMBERIE\u0000 DU\nLAGON" } }))).lookup(SIRET);
    expect(r.status === "FOUND" && r.identity.legalName).toBe("PLOMBERIE DU LAGON");
  });

  it("une réponse anormale de l'annuaire est signalée dans le journal (code seulement, jamais la clé)", async () => {
    issues.length = 0;
    await dir(fakeFetch(403, {})).lookup(SIRET);
    await dir(fakeFetch(500, {})).lookup(SIRET);
    expect(issues).toEqual(["statut 403", "statut 500"]);
    expect(issues.join(" ")).not.toContain(KEY);
  });

  it("entreprise trouvée : identité, activité et date de création", async () => {
    expect(await dir(fakeFetch(200, etablissement())).lookup(SIRET)).toEqual({
      status: "FOUND",
      identity: {
        siret: SIRET,
        legalName: "PLOMBERIE DU LAGON",
        addressLine1: "12 B RUE DES LILAS",
        addressLine2: "BATIMENT 2",
        postalCode: "97400",
        city: "SAINT-DENIS",
        legalFormCode: "5499",
        nafCode: "43.22A",
        nafNomenclature: "NAFRev2",
      },
      activityStart: "2019-03-04",
    });
  });

  it("entrepreneur individuel : prénom et nom ; texte gardé tel quel et borné à 200 caractères", async () => {
    const r = await dir(fakeFetch(200, etablissement({ ul: { denominationUniteLegale: null, prenomUsuelUniteLegale: "JEAN", nomUniteLegale: "MARTIN", categorieJuridiqueUniteLegale: "1000" } }))).lookup(SIRET);
    expect(r.status === "FOUND" && r.identity.legalName).toBe("JEAN MARTIN");
    const long = await dir(fakeFetch(200, etablissement({ ul: { denominationUniteLegale: `<b>A&B</b>${"x".repeat(300)}` } }))).lookup(SIRET);
    expect(long.status === "FOUND" && long.identity.legalName).toBe(`<b>A&B</b>${"x".repeat(300)}`.slice(0, 200));
  });

  it("informations masquées : seuls les champs diffusés sont repris", async () => {
    const r = await dir(
      fakeFetch(200, etablissement({ ul: { statutDiffusionUniteLegale: "P", denominationUniteLegale: null, nomUniteLegale: "[ND]", prenomUsuelUniteLegale: "[ND]", categorieJuridiqueUniteLegale: "1000" }, adresse: { numeroVoieEtablissement: "[ND]", libelleVoieEtablissement: "[ND]", typeVoieEtablissement: null, indiceRepetitionEtablissement: null, complementAdresseEtablissement: null } })),
    ).lookup(SIRET);
    expect(r.status).toBe("MASKED");
    if (r.status !== "MASKED") return;
    expect(r.identity.legalName).toBeUndefined();
    expect(r.identity.addressLine1).toBeUndefined();
    expect(r.identity.postalCode).toBe("97400");
    expect(r.identity.legalFormCode).toBe("1000");
  });

  it("établissement fermé", async () => {
    expect((await dir(fakeFetch(200, etablissement({ periode: { etatAdministratifEtablissement: "F" } }))).lookup(SIRET)).status).toBe("CLOSED");
  });

  it("nomenclature inconnue : code d'activité omis", async () => {
    const r = await dir(fakeFetch(200, etablissement({ periode: { nomenclatureActivitePrincipaleEtablissement: "NAFRev1" } }))).lookup(SIRET);
    expect(r.status === "FOUND" && r.identity.nafCode).toBeUndefined();
  });

  it("inconnu, non diffusible, quota, panne, réponse illisible, délai dépassé", async () => {
    expect(await dir(fakeFetch(404, { header: { statut: 404 } })).lookup(SIRET)).toEqual({ status: "NOT_FOUND" });
    expect(await dir(fakeFetch(403, { header: { statut: 403 } })).lookup(SIRET)).toEqual({ status: "MASKED", identity: { siret: SIRET }, activityStart: null });
    expect(await dir(fakeFetch(429, {})).lookup(SIRET)).toEqual({ status: "UNAVAILABLE" });
    expect(await dir(fakeFetch(500, {})).lookup(SIRET)).toEqual({ status: "UNAVAILABLE" });
    expect(await dir(fakeFetch(401, {})).lookup(SIRET)).toEqual({ status: "UNAVAILABLE" });
    expect(await dir(fakeFetch(200, "<html>maintenance</html>", [], true)).lookup(SIRET)).toEqual({ status: "UNAVAILABLE" });
    expect(await dir(fakeFetch(200, { etablissement: { siret: 12 } })).lookup(SIRET)).toEqual({ status: "UNAVAILABLE" });
    const rejects = (async () => {
      throw new Error(`réseau ${KEY}`);
    }) as unknown as typeof fetch;
    expect(await dir(rejects).lookup(SIRET)).toEqual({ status: "UNAVAILABLE" });
    const slow = ((_u: string, init: RequestInit) =>
      new Promise((_r, reject) => init.signal?.addEventListener("abort", () => reject(new Error("abandon"))))) as unknown as typeof fetch;
    expect(await dir(slow, 10).lookup(SIRET)).toEqual({ status: "UNAVAILABLE" });
  });
});

describe("annuaire simulé (développement)", () => {
  it("4 entreprises fictives, chacune avec un SIRET valide", async () => {
    const d = createFakeDirectory();
    expect((await d.lookup(FAKE_SIRETS.plombierReunion)).status).toBe("FOUND");
    expect((await d.lookup(FAKE_SIRETS.boutiqueMetropole)).status).toBe("FOUND");
    expect((await d.lookup(FAKE_SIRETS.masque)).status).toBe("MASKED");
    expect((await d.lookup(FAKE_SIRETS.ferme)).status).toBe("CLOSED");
    expect((await d.lookup(SIRET)).status).toBe("NOT_FOUND");
  });
});
