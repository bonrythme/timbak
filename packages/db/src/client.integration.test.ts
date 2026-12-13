import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createDb } from "./client.js";

const url = process.env["DATABASE_URL"] ?? "postgres://timbak:timbak@localhost:5432/timbak";
const { db, close } = createDb(url);

afterAll(async () => {
  await close();
});

describe("connexion PostgreSQL locale", () => {
  it("parle à un serveur PostgreSQL 16", async () => {
    const rows = await db.execute<{ server_version_num: string }>(sql`SHOW server_version_num`);
    const version = Number(rows[0]?.server_version_num);
    expect(version).toBeGreaterThanOrEqual(160000);
    expect(version).toBeLessThan(170000);
  });
});
