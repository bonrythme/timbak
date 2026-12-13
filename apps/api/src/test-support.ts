import type { Db } from "@timbak/db";
import { createFakeSender } from "./providers/email.js";
import { buildServer } from "./server.js";

export const TEST_SECRET = "secret-de-test-uniquement-0123456789";

/** Serveur de test : faux expéditeur, horloge réglable. */
export function testServer(db: Db, start = new Date()) {
  const email = createFakeSender();
  const clock = { now: start };
  const server = buildServer({ db, config: { authSecret: TEST_SECRET, appOrigins: [] }, email, now: () => clock.now });
  return { server, email, clock };
}
