import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withOrgContext, type OrgContext } from "./org-context.js";
import { pendingActionEvents, pendingActions } from "./schema/index.js";
import { appDb, ownerDb, seedOrg, type SeededOrg } from "./test-helpers.js";

const owner = ownerDb();
const app = appDb();
let A: SeededOrg;
let B: SeededOrg;

const SHA = "a".repeat(64);
const asAdmin = (o: SeededOrg): OrgContext => ({ orgId: o.orgId, userId: o.adminId, role: "ADMIN" });
const asField = (o: SeededOrg): OrgContext => ({ orgId: o.orgId, userId: o.fieldId, role: "FIELD" });
const asSystem = (o: SeededOrg): OrgContext => ({ orgId: o.orgId, role: "SYSTEM" });
const newAction = (o: SeededOrg) => ({
  organizationId: o.orgId,
  kind: "EMAIL" as const,
  payload: { to: "client@exemple.invalid", subject: "Objet", text: "Bonjour" },
  payloadSha256: SHA,
  source: "test",
});
const approved = (o: SeededOrg) => ({
  status: "APPROVED" as const,
  approvalId: randomUUID(),
  approvedBy: o.adminId,
  approvedAt: new Date(),
  executeAt: new Date(Date.now() + 5000),
});

/** Écrit via la connexion propriétaire, mais en se présentant comme le dirigeant de `o` (seul habilité à valider). */
const ownerAsAdmin = <T>(o: SeededOrg, fn: Parameters<typeof withOrgContext<T>>[2]) => withOrgContext(owner.db, asAdmin(o), fn);

async function fails(p: Promise<unknown>): Promise<void> {
  await expect(p).rejects.toThrow();
}

/** Crée une action chez `o` via la connexion propriétaire et renvoie son id. */
async function seedAction(o: SeededOrg): Promise<string> {
  const [row] = await owner.db.insert(pendingActions).values(newAction(o)).returning({ id: pendingActions.id });
  return row!.id;
}

let actionA: string;

beforeAll(async () => {
  A = await seedOrg(owner, "A");
  B = await seedOrg(owner, "B");
  const [row] = await withOrgContext(app.db, asAdmin(A), (tx) => tx.insert(pendingActions).values(newAction(A)).returning({ id: pendingActions.id }));
  actionA = row!.id;
  await withOrgContext(app.db, asAdmin(A), (tx) =>
    tx.insert(pendingActionEvents).values({ organizationId: A.orgId, actionId: actionA, event: "CREATED", payloadSha256: SHA }),
  );
});

afterAll(async () => {
  await app.close();
  await owner.close();
});

describe("actions à valider : cloisonnement entreprise + rôle", () => {
  it("orgB ne lit ni n'écrit les actions de orgA", async () => {
    const rows = await withOrgContext(app.db, asAdmin(B), (tx) => tx.select().from(pendingActions));
    expect(rows.filter((r) => r.organizationId === A.orgId)).toHaveLength(0);
    const updated = await withOrgContext(app.db, asAdmin(B), (tx) =>
      tx.update(pendingActions).set({ status: "REJECTED" }).where(eq(pendingActions.id, actionA)).returning(),
    );
    expect(updated).toHaveLength(0);
    await fails(withOrgContext(app.db, asAdmin(B), (tx) => tx.insert(pendingActions).values(newAction(A))));
    const events = await withOrgContext(app.db, asAdmin(B), (tx) => tx.select().from(pendingActionEvents));
    expect(events.filter((e) => e.organizationId === A.orgId)).toHaveLength(0);
    await fails(
      withOrgContext(app.db, asAdmin(B), (tx) =>
        tx.insert(pendingActionEvents).values({ organizationId: A.orgId, actionId: actionA, event: "CREATED", payloadSha256: SHA }),
      ),
    );
  });

  it("un salarié de la même entreprise ne lit rien et n'écrit rien", async () => {
    expect(await withOrgContext(app.db, asField(A), (tx) => tx.select().from(pendingActions))).toHaveLength(0);
    expect(await withOrgContext(app.db, asField(A), (tx) => tx.select().from(pendingActionEvents))).toHaveLength(0);
    await fails(withOrgContext(app.db, asField(A), (tx) => tx.insert(pendingActions).values(newAction(A))));
    expect(await withOrgContext(app.db, { orgId: A.orgId, role: "" as never }, (tx) => tx.select().from(pendingActions))).toHaveLength(0);
  });

  it("le contexte SYSTEM lit et met à jour les actions de son entreprise seulement", async () => {
    const mine = await withOrgContext(app.db, asSystem(A), (tx) => tx.select().from(pendingActions));
    expect(mine.map((r) => r.id)).toContain(actionA);
    const other = await withOrgContext(app.db, asSystem(B), (tx) => tx.select().from(pendingActions).where(eq(pendingActions.id, actionA)));
    expect(other).toHaveLength(0);
  });
});

describe("actions à valider : verrous dans la base", () => {
  it("transition interdite refusée, même pour le propriétaire", async () => {
    const id = await seedAction(A);
    await fails(owner.db.update(pendingActions).set({ ...approved(A), status: "DONE" }).where(eq(pendingActions.id, id)));
    await fails(owner.db.update(pendingActions).set({ ...approved(A), status: "EXECUTING" }).where(eq(pendingActions.id, id)));
    await owner.db.update(pendingActions).set({ status: "REJECTED" }).where(eq(pendingActions.id, id));
    await fails(ownerAsAdmin(A, (tx) => tx.update(pendingActions).set(approved(A)).where(eq(pendingActions.id, id))));
    await fails(owner.db.update(pendingActions).set({ status: "PENDING_APPROVAL" }).where(eq(pendingActions.id, id)));
  });

  it("chemin autorisé complet : à valider → validée → en cours → partie", async () => {
    const id = await seedAction(A);
    await ownerAsAdmin(A, (tx) => tx.update(pendingActions).set(approved(A)).where(eq(pendingActions.id, id)));
    await owner.db.update(pendingActions).set({ status: "EXECUTING" }).where(eq(pendingActions.id, id));
    await owner.db.update(pendingActions).set({ status: "DONE" }).where(eq(pendingActions.id, id));
    await fails(owner.db.update(pendingActions).set({ status: "FAILED" }).where(eq(pendingActions.id, id)));
  });

  it("annuler pendant le délai ramène à « à valider » et vide la validation", async () => {
    const id = await seedAction(A);
    await ownerAsAdmin(A, (tx) => tx.update(pendingActions).set(approved(A)).where(eq(pendingActions.id, id)));
    await fails(owner.db.update(pendingActions).set({ status: "PENDING_APPROVAL" }).where(eq(pendingActions.id, id)));
    await ownerAsAdmin(A, (tx) =>
      tx
        .update(pendingActions)
        .set({ status: "PENDING_APPROVAL", approvalId: null, approvedBy: null, approvedAt: null, executeAt: null })
        .where(eq(pendingActions.id, id)),
    );
  });

  it("contenu figé hors « à valider », même pour le propriétaire", async () => {
    const id = await seedAction(A);
    await owner.db.update(pendingActions).set({ payload: { to: "client@exemple.invalid", subject: "Objet 2", text: "Bonjour" }, payloadSha256: "b".repeat(64) }).where(eq(pendingActions.id, id));
    await ownerAsAdmin(A, (tx) => tx.update(pendingActions).set(approved(A)).where(eq(pendingActions.id, id)));
    await fails(owner.db.update(pendingActions).set({ payload: { to: "pirate@exemple.invalid", subject: "x", text: "x" } }).where(eq(pendingActions.id, id)));
    await fails(owner.db.update(pendingActions).set({ payloadSha256: "c".repeat(64) }).where(eq(pendingActions.id, id)));
  });

  it("contenu et statut ne changent pas dans la même mise à jour", async () => {
    const id = await seedAction(A);
    await fails(ownerAsAdmin(A, (tx) => tx.update(pendingActions).set({ ...approved(A), payloadSha256: "d".repeat(64) }).where(eq(pendingActions.id, id))));
  });

  it("identité de l'action immuable (entreprise, type, source, date)", async () => {
    const id = await seedAction(A);
    await fails(owner.db.update(pendingActions).set({ source: "autre" }).where(eq(pendingActions.id, id)));
    await fails(owner.db.update(pendingActions).set({ createdAt: new Date(0) }).where(eq(pendingActions.id, id)));
  });

  it("aucune suppression ; historique en ajout seulement", async () => {
    await fails(owner.db.delete(pendingActions).where(eq(pendingActions.id, actionA)));
    await fails(owner.db.execute(sql`TRUNCATE pending_actions CASCADE`));
    await fails(withOrgContext(app.db, asAdmin(A), (tx) => tx.delete(pendingActions).where(eq(pendingActions.id, actionA))));
    await fails(owner.db.update(pendingActionEvents).set({ event: "DONE" }).where(eq(pendingActionEvents.actionId, actionA)));
    await fails(owner.db.delete(pendingActionEvents).where(eq(pendingActionEvents.actionId, actionA)));
    await fails(owner.db.execute(sql`TRUNCATE pending_action_events`));
  });

  it("contrôles : validée sans heure d'envoi, empreinte mal formée, valideur d'une autre entreprise", async () => {
    const id = await seedAction(A);
    await fails(ownerAsAdmin(A, (tx) => tx.update(pendingActions).set({ ...approved(A), executeAt: null }).where(eq(pendingActions.id, id))));
    await fails(owner.db.insert(pendingActions).values({ ...newAction(A), payloadSha256: "abc" }));
    await fails(ownerAsAdmin(A, (tx) => tx.update(pendingActions).set({ ...approved(A), approvedBy: B.adminId }).where(eq(pendingActions.id, id))));
    await fails(owner.db.insert(pendingActionEvents).values({ organizationId: B.orgId, actionId: actionA, event: "CREATED", payloadSha256: SHA }));
  });
});

describe("actions à valider : seul le dirigeant valide (verrou base)", () => {
  it("une action ne naît jamais déjà validée", async () => {
    await fails(ownerAsAdmin(A, (tx) => tx.insert(pendingActions).values({ ...newAction(A), ...approved(A) })));
    await fails(owner.db.insert(pendingActions).values({ ...newAction(A), status: "REJECTED" }));
  });

  it("le contexte SYSTEM ne valide pas et n'annule pas", async () => {
    const id = await seedAction(A);
    await fails(withOrgContext(app.db, asSystem(A), (tx) => tx.update(pendingActions).set(approved(A)).where(eq(pendingActions.id, id))));
    await ownerAsAdmin(A, (tx) => tx.update(pendingActions).set(approved(A)).where(eq(pendingActions.id, id)));
    await fails(
      withOrgContext(app.db, asSystem(A), (tx) =>
        tx
          .update(pendingActions)
          .set({ status: "PENDING_APPROVAL", approvalId: null, approvedBy: null, approvedAt: null, executeAt: null })
          .where(eq(pendingActions.id, id)),
      ),
    );
  });

  it("sans contexte dirigeant, même le propriétaire ne valide pas", async () => {
    const id = await seedAction(A);
    await fails(owner.db.update(pendingActions).set(approved(A)).where(eq(pendingActions.id, id)));
  });

  it("le dirigeant ne valide qu'en son propre nom", async () => {
    const id = await seedAction(A);
    await fails(ownerAsAdmin(A, (tx) => tx.update(pendingActions).set({ ...approved(A), approvedBy: A.fieldId }).where(eq(pendingActions.id, id))));
  });

  it("le contenu ne change pas sans que son empreinte change", async () => {
    const id = await seedAction(A);
    await fails(owner.db.update(pendingActions).set({ payload: { to: "autre@exemple.invalid", subject: "Objet", text: "Bonjour" } }).where(eq(pendingActions.id, id)));
  });
});
