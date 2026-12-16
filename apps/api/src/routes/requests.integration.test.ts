import { clientRequests, putWorkTime, withOrgContext } from "@timbak/db";
import { appDb, ownerDb } from "@timbak/db/testing";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createFakeLlm, type Llm } from "../providers/llm.js";
import { runRequestReading } from "../requests/read-job.js";
import { testServer } from "../test-support.js";

/* T4.1 étape 2 (ADR-045) — demandes entrantes, côté dirigeant. */
const app = appDb();
const owner = ownerDb();
afterAll(async () => {
  await app.close();
  await owner.close();
});

// Mercredi 16/12/2026, 7 h à Paris.
const START = new Date("2026-12-16T06:00:00Z");
type T = ReturnType<typeof testServer>;
const ip = () => `10.8.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
const req = (t: T, method: "GET" | "POST" | "PUT", url: string, token: string, payload?: object) =>
  t.server.inject({ method, url, headers: { authorization: `Bearer ${token}` }, remoteAddress: ip(), ...(payload ? { payload } : {}) });
const final = (value: object) => ({ step: { kind: "final", final: value } });
const reading = (over: object = {}) => ({ lines: [], wished: null, clear: true, question: null, contact: { name: null, email: null, phone: null, address: null }, ...over });

/** Serveur dont la file lit tout de suite (et attend la fin), avec l'assistant donné. */
function server(llm: Llm | null) {
  const t: T = testServer(app.db, new Date(START), {
    ...(llm ? { requestEnqueue: async (job: { orgId: string; requestId: string; manual?: boolean }) => void (await runRequestReading({ db: app.db, now: () => t.clock.now, llm }, job)) } : {}),
  });
  return t;
}

export async function signup(t: T) {
  const email = `demandes-${crypto.randomUUID().slice(0, 8)}@exemple.fr`;
  const before = t.email.sent.length;
  const remoteAddress = ip();
  await t.server.inject({ method: "POST", url: "/auth/signup", remoteAddress, payload: { organizationName: "Carrelage du Sud", displayName: "Paul", email } });
  const code = (await t.waitForEmails(before + 1)).at(-1)!.code;
  const token = (await t.server.inject({ method: "POST", url: "/auth/login/verify", remoteAddress, payload: { email, code } })).json().token as string;
  const me = (await req(t, "GET", "/me", token)).json();
  const orgId = me.organization.id as string;
  const userId = me.user.id as string;
  await withOrgContext(app.db, { orgId, userId, role: "ADMIN" }, (tx) => putWorkTime(tx, { workDays: ["MON", "TUE", "WED", "THU", "FRI"], workHours: { start: "08:00", end: "17:00" } }, { userId, now: START }));
  const pose = (await req(t, "POST", "/catalog", token, { kind: "PRESTATION", label: "Pose de carrelage", reference: null, unit: "M2", unitPriceCents: 4_567, vatCategory: "NORMAL", purchasePriceCents: null })).json().id as string;
  const r = (await req(t, "POST", "/team/field-users", token, { displayName: "Léa" })).json() as { code: string };
  const field = (await t.server.inject({ method: "POST", url: "/auth/pair", payload: { code: r.code } })).json().token as string;
  return { token, orgId, userId, pose, field };
}
const rowOf = async (id: string) => (await owner.db.select().from(clientRequests).where(eq(clientRequests.id, id)))[0]!;

describe("« Coller un email » et lecture au clic", () => {
  it("texte collé → demande lue par l'assistant, couleur posée ; salarié refusé", async () => {
    const t = server(null);
    const s0 = await signup(t);
    const llm = createFakeLlm([final(reading({ lines: [{ itemId: s0.pose, label: "Pose de carrelage", qty: "12" }] }))]);
    const t2 = server(llm);
    const s = { ...s0 };
    const r = await req(t2, "POST", "/requests/paste", s.token, { text: "Bonjour,\r\nil me faudrait 12 m² de carrelage posé." });
    expect(r.statusCode).toBe(201);
    const row = await rowOf(r.json().id);
    expect(row).toMatchObject({ source: "COLLE", readingState: "LUE", light: "VERT", wanted: "Bonjour,\nil me faudrait 12 m² de carrelage posé." });
    expect(llm.calls).toHaveLength(1);
    for (const [m, u, p] of [["POST", "/requests/paste", { text: "x" }], ["POST", `/requests/${row.id}/read`]] as const) expect((await req(t2, m, u, s.field, p)).statusCode, u).toBe(403);
    expect((await req(t2, "POST", "/requests/paste", s.token, { text: "   " })).statusCode).toBe(400);
    expect((await req(t2, "POST", "/requests/paste", s.token, { text: "x".repeat(20_001) })).statusCode).toBe(400);
  });

  it("[Lire avec l'assistant] : seulement sur une demande à lire vous-même ; déjà lue → 409 ; autre entreprise → 404", async () => {
    const llm = createFakeLlm([{ fakeFailure: "INDISPONIBLE" }, { fakeFailure: "INDISPONIBLE" }, { fakeFailure: "INDISPONIBLE" }, final(reading())]);
    const t = server(llm);
    const s = await signup(t);
    const other = await signup(t);
    const id = (await req(t, "POST", "/requests/paste", s.token, { text: "Une fuite" })).json().id as string;
    expect((await rowOf(id)).readingState).toBe("A_LIRE");
    // Deux nouveaux essais après les délais, puis « à lire vous-même ».
    t.clock.now = new Date(START.getTime() + 6 * 60_000);
    expect((await req(t, "POST", `/requests/${id}/read`, s.token)).json().error).toBe("LECTURE_EN_COURS");
    await runRequestReading({ db: app.db, now: () => t.clock.now, llm }, { orgId: s.orgId, requestId: id });
    t.clock.now = new Date(START.getTime() + 3_600_000);
    await runRequestReading({ db: app.db, now: () => t.clock.now, llm }, { orgId: s.orgId, requestId: id });
    expect((await rowOf(id)).readingState).toBe("A_LIRE_VOUS_MEME");
    expect((await req(t, "POST", `/requests/${id}/read`, other.token)).statusCode).toBe(404);
    const r = await req(t, "POST", `/requests/${id}/read`, s.token);
    expect(r.statusCode).toBe(202);
    expect((await rowOf(id)).readingState).toBe("LUE");
    expect((await req(t, "POST", `/requests/${id}/read`, s.token)).json().error).toBe("DEJA_LUE");
  });

  it("sans assistant : texte collé gardé « à lire vous-même », lecture au clic indisponible", async () => {
    const t = server(null);
    const s = await signup(t);
    const id = (await req(t, "POST", "/requests/paste", s.token, { text: "Une fuite" })).json().id as string;
    expect((await rowOf(id)).readingState).toBe("A_LIRE_VOUS_MEME");
    expect((await req(t, "POST", `/requests/${id}/read`, s.token)).json().error).toBe("ASSISTANT_INDISPONIBLE");
  });
});
