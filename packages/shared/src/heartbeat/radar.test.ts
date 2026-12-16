import { describe, expect, it } from "vitest";
import { homeTextPlain, pickHomeCards, type HomeCandidate } from "./home.js";
import { actionsCandidate, EMPTY_RADAR_FACTS, radarCandidates, type RadarFacts, type RadarMoment } from "./radar.js";

// Mercredi 16/12/2026, 17 h à Paris.
const NOW = new Date("2026-12-16T16:00:00Z");
const H = 3_600_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const M: RadarMoment = { now: NOW, today: "2026-12-16", radar: true, pack: "CHANTIER", territory: "FR_METRO" };
const run = (f: Partial<RadarFacts>, m: Partial<typeof M> = {}) => radarCandidates({ ...EMPTY_RADAR_FACTS, ...f }, { ...M, ...m });
const titles = (cs: readonly HomeCandidate[]) => cs.map((c) => homeTextPlain(c.title));

describe("R1 demande sans réponse", () => {
  it("23 h 59 → rien ; 24 h → carte avec le nom ; 3 jours → « depuis 3 jours »", () => {
    expect(run({ requests: [{ id: "r1", name: "Mme Payet", receivedAt: ago(24 * H - 60_000) }] })).toEqual([]);
    const c = run({ requests: [{ id: "r1", name: "Mme Payet", receivedAt: ago(24 * H) }] });
    expect(titles(c)).toEqual(["Demande de Mme Payet sans réponse depuis 1 jour"]);
    // Élision (revue Fable n° 17).
    expect(titles(run({ requests: [{ id: "r2", name: "Emma Roux", receivedAt: ago(30 * H) }] }))).toEqual(["Demande d'Emma Roux sans réponse depuis 1 jour"]);
    expect(c[0]).toMatchObject({ family: "DEMANDES", subjects: ["request:r1"], tone: "pending", hideable: true, action: { label: "Répondre", to: { screen: "demande", id: "r1" } } });
    expect(titles(run({ requests: [{ id: "r1", name: null, receivedAt: ago(72 * H) }] }))).toEqual(["Demande sans réponse depuis 3 jours"]);
  });
});

describe("R2 créneau proposé sans suite", () => {
  const slot = (sentAgo: number) => ({ requestId: "q1", name: "Emma Roux", slotStartsAt: "2026-12-21T08:00:00Z", slotEndsAt: "2026-12-21T11:00:00Z", sentAt: ago(sentAgo) });
  it("23 h 59 → rien ; 24 h → carte (libéré à 48 h) ; 48 h → rien", () => {
    expect(run({ slots: [slot(24 * H - 60_000)] })).toEqual([]);
    // Envoyé mardi 15 à 17 h (Paris) : libéré jeudi 17 à 17 h → « demain à 17 h ».
    const c = run({ slots: [slot(24 * H)] });
    expect(titles(c)).toEqual(["Créneau proposé à Emma Roux : libéré demain à 17 h sans réponse"]);
    expect(c[0]).toMatchObject({ family: "CRENEAU", subjects: ["request:q1"], action: { label: "Voir la demande", to: { screen: "demande", id: "q1" } } });
    expect(run({ slots: [slot(48 * H)] })).toEqual([]);
  });
  it("heure locale du territoire, minutes affichées", () => {
    const c = run({ slots: [{ requestId: "q1", name: null, slotStartsAt: "2026-12-21T08:00:00Z", slotEndsAt: "2026-12-21T11:00:00Z", sentAt: "2026-12-15T06:30:00Z" }] }, { territory: "REUNION" });
    // Envoyé 10 h 30 à La Réunion le 15, libéré le 17 à 10 h 30 ; aujourd'hui (16, Réunion 20 h) → « demain ».
    expect(titles(c)).toEqual(["Créneau proposé : libéré demain à 10 h 30 sans réponse"]);
  });
  it("créneau passé → rien ; créneau qui finit avant les 48 h → libéré à sa fin (revue Fable n° 3)", () => {
    const sent = ago(30 * H);
    // Commencé il y a 5 h, fini il y a 2 h : plus rien à libérer.
    expect(run({ slots: [{ requestId: "q1", name: "Emma", slotStartsAt: ago(5 * H), slotEndsAt: ago(2 * H), sentAt: sent }] })).toEqual([]);
    // Fini à la minute près maintenant : passé aussi.
    expect(run({ slots: [{ requestId: "q1", name: "Emma", slotStartsAt: ago(3 * H), slotEndsAt: NOW.toISOString(), sentAt: sent }] })).toEqual([]);
    // Finit ce soir à 20 h (Paris), avant envoi + 48 h : libéré « aujourd'hui à 20 h ».
    const c = run({ slots: [{ requestId: "q1", name: "Emma", slotStartsAt: "2026-12-16T17:00:00Z", slotEndsAt: "2026-12-16T19:00:00Z", sentAt: sent }] });
    expect(titles(c)).toEqual(["Créneau proposé à Emma : libéré aujourd'hui à 20 h sans réponse"]);
  });
});

describe("R3 et R4 devis", () => {
  it("R3 : signé depuis 24 h à 7 jours, client avec un email", () => {
    const q = (signedAgo: number, clientHasEmail = true) => ({ id: "d1", number: "D-2026-0012", signedAt: ago(signedAgo), clientHasEmail });
    expect(run({ unsentQuotes: [q(23 * H)] })).toEqual([]);
    const c = run({ unsentQuotes: [q(24 * H)] });
    expect(titles(c)).toEqual(["Devis D-2026-0012 signé, pas encore envoyé"]);
    expect(c[0]).toMatchObject({ family: "DEVIS", subjects: ["quote:d1"], action: { label: "Envoyer", to: { screen: "envoyer-devis", id: "d1" } } });
    expect(run({ unsentQuotes: [q(7 * 24 * H + 60_000)] })).toEqual([]);
    expect(run({ unsentQuotes: [q(48 * H, false)] })).toEqual([]);
  });
  it("R4 : plus valable dans 0 à 3 jours (jour de la semaine)", () => {
    const q = (validUntil: string) => ({ id: "d9", number: "D-2026-0009", validUntil });
    expect(titles(run({ expiringQuotes: [q("2026-12-18")] }))).toEqual(["Devis D-2026-0009 : plus valable après vendredi"]);
    expect(titles(run({ expiringQuotes: [q("2026-12-16")] }))).toEqual(["Devis D-2026-0009 : plus valable après aujourd'hui"]);
    expect(titles(run({ expiringQuotes: [q("2026-12-17")] }))).toEqual(["Devis D-2026-0009 : plus valable après demain"]);
    expect(run({ expiringQuotes: [q("2026-12-20")] })).toEqual([]);
    expect(run({ expiringQuotes: [q("2026-12-15")] })).toEqual([]);
  });
  it("R3 et R4 du même devis : un seul sujet", () => {
    const cs = run({ unsentQuotes: [{ id: "d1", number: "D-1", signedAt: ago(30 * H), clientHasEmail: true }], expiringQuotes: [{ id: "d1", number: "D-1", validUntil: "2026-12-17" }] });
    const r = pickHomeCards(cs, []);
    expect(r.cards).toHaveLength(1);
    expect(r.cards[0]!.subjects).toEqual(["quote:d1"]);
    expect(homeTextPlain(r.cards[0]!.title)).toBe("Devis D-1 signé, pas encore envoyé");
  });
});

describe("R5 chantier du jour pas clos", () => {
  const m = (o: Partial<RadarFacts["missionsDue"][number]> = {}) => ({ id: "m1", title: "Payet", hasEmail: true, scheduledOn: "2026-12-16", endsOn: null, status: "COMMENCEE" as const, ...o });
  it("avant 16 h 30 → rien ; après → carte", () => {
    expect(run({ missionsDue: [m()] }, { radar: false })).toEqual([]);
    const c = run({ missionsDue: [m()] });
    expect(titles(c)).toEqual(["Chantier « Payet » pas terminé aujourd'hui"]);
    expect(c[0]).toMatchObject({ family: "MISSION_DU_JOUR", subjects: ["mission:m1"], action: { label: "Prévenir le client", to: { screen: "prevenir", missionId: "m1" } } });
    // Lien discret vers la fiche (Nicolas, 16/12) : souvent le chantier est fini, juste pas coché.
    expect(c[0]!.link).toEqual({ label: "Voir le chantier", to: { screen: "mission", id: "m1" } });
    // Sans email, le geste principal est déjà la fiche : pas de lien en double.
    expect(run({ missionsDue: [m({ hasEmail: false })] })[0]!.link).toBeUndefined();
    // Plusieurs chantiers regroupés : la carte ouvre la liste, pas de lien vers un seul.
    const two = pickHomeCards(run({ missionsDue: [m(), m({ id: "m2", title: "Roux" })] }), []).cards[0]!;
    expect(two.link).toBeUndefined();
  });
  it("1er jour d'un chantier de 5 jours → rien ; dernier jour → carte", () => {
    expect(run({ missionsDue: [m({ scheduledOn: "2026-12-16", endsOn: "2026-12-20" })] })).toEqual([]);
    expect(run({ missionsDue: [m({ scheduledOn: "2026-12-12", endsOn: "2026-12-16" })] })).toHaveLength(1);
  });
  it("client sans email → « Voir le chantier » ; libellé et accord du métier", () => {
    expect(run({ missionsDue: [m({ hasEmail: false })] })[0]!.action).toEqual({ label: "Voir le chantier", to: { screen: "mission", id: "m1" } });
    const i = run({ missionsDue: [m({ hasEmail: false })] }, { pack: "INTERVENTION" });
    expect(titles(i)).toEqual(["Intervention « Payet » pas terminée aujourd'hui"]);
    expect(i[0]!.action).toEqual({ label: "Voir l'intervention", to: { screen: "mission", id: "m1" } });
  });
  it("mission terminée ou annulée → rien", () => {
    expect(run({ missionsDue: [m({ status: "TERMINEE" as never })] })).toEqual([]);
  });
});

describe("R6 à R8", () => {
  it("R6 : terminé depuis 2 jours", () => {
    const f = (closedAgo: number) => ({ toInvoice: [{ id: "m1", title: "Payet", quoteId: "d1", closedAt: ago(closedAgo) }] });
    expect(run(f(48 * H - 60_000))).toEqual([]);
    const c = run(f(48 * H));
    expect(titles(c)).toEqual(["Chantier « Payet » terminé, pas encore facturé"]);
    expect(c[0]).toMatchObject({ family: "A_FACTURER", subjects: ["mission:m1"], action: { label: "Préparer la facture", to: { screen: "facturer", missionId: "m1", quoteId: "d1" } } });
  });
  it("R7 : dernier fichier reçu il y a 47 h → rien ; 48 h → carte", () => {
    const f = (a: number) => ({ pieces: [{ id: "p1", folderId: "f1", folderTitle: "Prime Payet", receivedAt: ago(a) }] });
    expect(run(f(47 * H))).toEqual([]);
    const c = run(f(48 * H));
    expect(titles(c)).toEqual(["Prime Payet : 1 pièce reçue à regarder"]);
    expect(c[0]).toMatchObject({ family: "PIECE", subjects: ["piece:p1"], action: { label: "Voir le dossier", to: { screen: "dossier", id: "f1" } } });
  });
  it("R8 : remontée qui dort depuis 24 h, comptée", () => {
    const f = (a: number, count = 1) => ({ suggestions: [{ missionId: "m1", title: "Payet", count, oldestAt: ago(a) }] });
    expect(run(f(23 * H))).toEqual([]);
    expect(titles(run(f(24 * H)))).toEqual(["Chantier « Payet » : 1 remontée du terrain à regarder"]);
    const c = run(f(30 * H, 2));
    expect(titles(c)).toEqual(["Chantier « Payet » : 2 remontées du terrain à regarder"]);
    expect(c[0]).toMatchObject({ family: "TERRAIN", subjects: ["mission:m1"], count: 2 });
  });
  it("plusieurs sujets d'une famille : titre groupé, geste vers la liste", () => {
    const cs = run({ requests: [{ id: "a", name: "A", receivedAt: ago(30 * H) }, { id: "b", name: "B", receivedAt: ago(30 * H) }] });
    const r = pickHomeCards(cs, []);
    expect(homeTextPlain(r.cards[0]!.title)).toBe("2 demandes sans réponse");
    expect(r.cards[0]!.action).toEqual({ label: "Voir", to: { screen: "demandes" } });
  });
});

describe("R9 actions qui dorment (carte « actions à valider »)", () => {
  it("47 h → pas de « dont » ; 3 jours → « dont 1 depuis 3 jours »", () => {
    expect(homeTextPlain(actionsCandidate([{ id: "a", createdAt: ago(47 * H) }], NOW).title)).toBe("1 action à valider");
    const c = actionsCandidate([{ id: "a", createdAt: ago(72 * H) }, { id: "b", createdAt: ago(H) }, { id: "c", createdAt: ago(H) }], NOW);
    expect(homeTextPlain(c.title, 3)).toBe("3 actions à valider, dont 1 depuis 3 jours");
    expect(c).toMatchObject({ family: "ACTIONS", subjects: ["action:a", "action:b", "action:c"], text: "Rien ne part sans votre accord." });
  });

  it("« depuis » recalculé sur les actions restantes après masquage (revue Fable n° 2)", () => {
    const cs = [actionsCandidate([{ id: "a", createdAt: ago(72 * H) }, { id: "b", createdAt: ago(96 * H) }, { id: "c", createdAt: ago(H) }, { id: "d", createdAt: ago(H) }], NOW)];
    const hide = (...ids: string[]) => ids.map((id) => ({ family: "ACTIONS", subject: `action:${id}` }));
    // Les anciennes masquées, une nouvelle arrive : plus de « dont ».
    expect(homeTextPlain(pickHomeCards(cs, hide("a", "b", "c")).cards[0]!.title)).toBe("1 action à valider");
    // Une ancienne et une récente restent : « dont 1 depuis 3 jours ».
    expect(homeTextPlain(pickHomeCards(cs, hide("b", "d")).cards[0]!.title)).toBe("2 actions à valider, dont 1 depuis 3 jours");
    // Une seule action, ancienne : « depuis », sans « dont ».
    expect(homeTextPlain(pickHomeCards(cs, hide("a", "c", "d")).cards[0]!.title)).toBe("1 action à valider, depuis 4 jours");
  });
});
