import { Writable } from "node:stream";
import type { Db } from "@timbak/db";
import { createMemoryScheduler } from "./actions/scheduler.js";
import type { DocumentReader } from "./providers/document-reader.js";
import { createFakeSender, type EmailSender } from "./providers/email.js";
import type { Llm } from "./providers/llm.js";
import type { Transcriber } from "./providers/transcriber.js";
import { createFakeDirectory } from "./providers/sirene-fake.js";
import { buildServer, type ServerDeps } from "./server.js";

export const TEST_SECRET = "secret-de-test-uniquement-0123456789";

/** Serveur de test : faux expéditeur (éventuellement lent), horloge réglable, journaux capturés. */
export function testServer(db: Db, start = new Date(), opts: { emailDelayMs?: number; documentReader?: DocumentReader | null; llm?: Llm | null; transcriber?: Transcriber | null; einvoice?: ServerDeps["einvoice"]; fieldEnqueue?: ServerDeps["fieldEnqueue"]; depot?: ServerDeps["depot"]; exportMaxBytes?: number; exportStore?: ServerDeps["exportStore"]; agenda?: ServerDeps["agenda"]; calendarEnqueue?: ServerDeps["calendarEnqueue"]; requestLink?: ServerDeps["requestLink"]; requestEnqueue?: ServerDeps["requestEnqueue"]; inbound?: ServerDeps["inbound"]; appOrigins?: string[]; reviewDemo?: { email: string; code: string; until: string } | null; feedbackTo?: string | null; blockedEmails?: string[]; adminNotifyEmail?: string | null; failSendEmail?: boolean | "refused" } = {}) {
  const email = createFakeSender();
  const sender: EmailSender = opts.failSendEmail
    ? {
        sendLoginCode: (to, code) => email.sendLoginCode(to, code),
        sendEmail: () => (opts.failSendEmail === "refused" ? Promise.resolve({ ok: false, outcome: "REFUSE" } as const) : Promise.reject(new Error("panne simulée"))),
      }
    : opts.emailDelayMs
    ? {
        sendLoginCode: async (to, code) => {
          await new Promise((r) => setTimeout(r, opts.emailDelayMs));
          await email.sendLoginCode(to, code);
        },
        sendEmail: (msg) => email.sendEmail(msg),
      }
    : email;
  const clock = { now: start };
  const logs: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, done) {
      logs.push(chunk.toString());
      done();
    },
  });
  const scheduler = createMemoryScheduler();
  const server = buildServer({
    scheduler,
    db,
    config: { authSecret: TEST_SECRET, appOrigins: opts.appOrigins ?? [], reviewDemo: opts.reviewDemo ?? null, feedbackTo: opts.feedbackTo === undefined ? "retours@timbak.test" : opts.feedbackTo, blockedEmails: opts.blockedEmails ?? [], adminNotifyEmail: opts.adminNotifyEmail ?? null },
    email: sender,
    directory: createFakeDirectory(),
    documentReader: opts.documentReader ?? null,
    llm: opts.llm ?? null,
    transcriber: opts.transcriber ?? null,
    ...(opts.einvoice ? { einvoice: opts.einvoice } : {}),
    ...(opts.fieldEnqueue ? { fieldEnqueue: opts.fieldEnqueue } : {}),
    ...(opts.depot ? { depot: opts.depot } : {}),
    ...(opts.exportMaxBytes === undefined ? {} : { exportMaxBytes: opts.exportMaxBytes }),
    ...(opts.exportStore ? { exportStore: opts.exportStore } : {}),
    ...(opts.agenda ? { agenda: opts.agenda } : {}),
    ...(opts.calendarEnqueue ? { calendarEnqueue: opts.calendarEnqueue } : {}),
    ...(opts.requestLink ? { requestLink: opts.requestLink } : {}),
    ...(opts.inbound ? { inbound: opts.inbound } : {}),
    ...(opts.requestEnqueue ? { requestEnqueue: opts.requestEnqueue } : {}),
    now: () => clock.now,
    logger: { level: "info", stream },
  });

  /** Attend que le n-ième email soit parti (l'envoi se fait après la réponse). */
  async function waitForEmails(n: number): Promise<{ to: string; code: string }[]> {
    for (let i = 0; i < 100 && email.sent.length < n; i++) await new Promise((r) => setTimeout(r, 20));
    if (email.sent.length < n) throw new Error(`email attendu non envoyé (${email.sent.length}/${n})`);
    return email.sent;
  }

  return { server, email, clock, logs, waitForEmails, scheduler };
}
