import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { EmailSender } from "../providers/email.js";
import { COUNTS_TEXT, fileDigest, notify, type BackupCounts, type BackupManifest } from "./backup.js";
import type { S3 } from "./s3.js";
import { latestComplete, megabytes } from "./watch.js";

/**
 * Restauration de contrôle (T4.3 1a, ADR-047), sur la machine de contrôle le 1er du mois à 05:00 (heure de Paris).
 * La dernière sauvegarde complète est vérifiée (empreinte et taille) AVANT tout déchiffrement, puis restaurée dans
 * un PostgreSQL éphémère : rôles recréés d'abord, `age -d | pg_restore --exit-on-error` en flux (aucune copie
 * en clair sur le disque), comptes comparés au manifeste. Le PostgreSQL éphémère est arrêté dans tous les cas.
 */
export interface RestoreDeps {
  s3: S3;
  /** Clé privée de test (montée en lecture seule). */
  identityFile: string;
  email: EmailSender;
  operatorEmail: string;
  /** Dossier réservé à ce contrôle : vidé au démarrage (reste d'un arrêt brutal) et à la fin. */
  tmpDir: string;
  now: () => Date;
  /** Propriétaire des objets dans la copie : `postgres` en production (utilisateur d'administration de l'image). */
  superuser?: string;
  /** Rôles à recréer avant la restauration ; défaut : `deploy/roles.sql` du dépôt. */
  rolesSqlFile?: string;
  /** Seuil de l'arbitrage A (fichiers en base) : 5 Go. */
  sizeThresholdBytes?: number;
  bin?: { initdb?: string; pgCtl?: string; psql?: string; pgRestore?: string; age?: string };
  log?: (event: string, fields?: Record<string, unknown>) => void;
}

const ROOT = join(import.meta.dirname, "../../../..");
const FIVE_GB = 5 * 1024 ** 3;
const DB_NAME = "timbak";
const PORT = "5432";
/** Délais de sûreté : un processus figé est arrêté et l'échec part par email. */
const SHORT_TIMEOUT_MS = 10 * 60_000;
const RESTORE_TIMEOUT_MS = 4 * 3_600_000;

const LABELS: Record<keyof BackupCounts, string> = {
  organizations: "Entreprises",
  invoices: "Factures",
  audit_logs: "Lignes du journal d'audit",
  policies: "Règles de séparation des entreprises",
  privateFunctions: "Fonctions protégées",
};

class StepError extends Error {
  constructor(
    readonly step: string,
    detail?: string,
  ) {
    super(detail ?? step);
  }
}

const parisDay = (d: Date) => new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", day: "2-digit", month: "2-digit", year: "numeric" }).format(d);
const basePath = () => process.env["PATH"] ?? "/usr/bin:/bin";

/** Lance une commande sans shell ; aucune sortie gardée sauf `stdout` si demandé. */
function exec(cmd: string, args: string[], o: { env?: Record<string, string>; capture?: boolean; timeoutMs?: number } = {}): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env: { PATH: basePath(), ...o.env }, stdio: ["ignore", o.capture ? "pipe" : "ignore", "ignore"], timeout: o.timeoutMs ?? SHORT_TIMEOUT_MS });
    let out = "";
    child.stdout?.on("data", (c: Buffer) => (out += c.toString()));
    child.on("error", () => resolve({ code: 127, out }));
    child.on("close", (code) => resolve({ code: code ?? 1, out }));
  });
}

/** `age -d -i <clé> <fichier> | pg_restore --exit-on-error` : rien en clair sur le disque. */
function decryptAndRestore(o: { age: string; pgRestore: string; identity: string; file: string; socket: string; superuser: string }): Promise<void> {
  return new Promise((resolve, reject) => {
    const age = spawn(o.age, ["-d", "-i", o.identity, o.file], { env: { PATH: basePath() }, stdio: ["ignore", "pipe", "ignore"], timeout: RESTORE_TIMEOUT_MS });
    const restore = spawn(o.pgRestore, ["--exit-on-error", "--no-password", "-h", o.socket, "-p", PORT, "-U", o.superuser, "-d", DB_NAME], {
      env: { PATH: basePath() },
      stdio: ["pipe", "ignore", "ignore"],
      timeout: RESTORE_TIMEOUT_MS,
    });
    age.stdout.pipe(restore.stdin);
    restore.stdin.on("error", () => {}); // pg_restore arrêté tôt : le code de sortie suffit.
    const codes: { age?: number; restore?: number } = {};
    let ageStopped = false;
    const done = () => {
      if (codes.age === undefined || codes.restore === undefined) return;
      if (codes.restore !== 0 && ageStopped) reject(new StepError("restauration"));
      else if (codes.age !== 0) reject(new StepError("déchiffrement de la copie"));
      else if (codes.restore !== 0) reject(new StepError("restauration"));
      else resolve();
    };
    const ageEnded = (c: number) => {
      if (codes.age !== undefined) return;
      codes.age = c;
      // age introuvable ou en échec : pg_restore attendrait la fin d'une entrée qui ne vient pas.
      if (codes.restore === undefined && c !== 0) restore.kill("SIGTERM");
      done();
    };
    const restoreEnded = (c: number) => {
      if (codes.restore !== undefined) return;
      codes.restore = c;
      // pg_restore introuvable ou arrêté avant la fin : age resterait bloqué sur un tuyau plein.
      if (codes.age === undefined && c !== 0) {
        ageStopped = true;
        age.kill("SIGTERM");
      }
      done();
    };
    age.on("error", () => ageEnded(127));
    restore.on("error", () => restoreEnded(127));
    age.on("close", (c) => ageEnded(c ?? 1));
    restore.on("close", (c) => restoreEnded(c ?? 1));
  });
}

function parseManifest(text: string, dumpKey: string): BackupManifest {
  const m = JSON.parse(text) as Partial<BackupManifest>;
  const c = m.counts as Partial<BackupCounts> | undefined;
  const ok =
    m.version === 1 &&
    m.dumpKey === dumpKey &&
    typeof m.dumpSha256 === "string" &&
    typeof m.dumpBytes === "number" &&
    typeof m.createdAt === "string" &&
    !Number.isNaN(new Date(m.createdAt).getTime()) &&
    c !== undefined &&
    (Object.keys(LABELS) as (keyof BackupCounts)[]).every((k) => Number.isInteger(c[k]));
  if (!ok) throw new StepError("manifeste", "manifeste illisible");
  return m as BackupManifest;
}

/** Vide le dossier réservé (jamais le dossier lui-même : c'est un volume). */
async function emptyDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  for (const name of await readdir(dir)) await rm(join(dir, name), { recursive: true, force: true });
}

export async function runRestoreCheck(deps: RestoreDeps): Promise<"OK" | "KO"> {
  const log = deps.log ?? (() => {});
  const bin = {
    initdb: deps.bin?.initdb ?? "initdb",
    pgCtl: deps.bin?.pgCtl ?? "pg_ctl",
    psql: deps.bin?.psql ?? "psql",
    pgRestore: deps.bin?.pgRestore ?? "pg_restore",
    age: deps.bin?.age ?? "age",
  };
  const superuser = deps.superuser ?? "postgres";
  const rolesSql = deps.rolesSqlFile ?? join(ROOT, "deploy/roles.sql");
  const threshold = deps.sizeThresholdBytes ?? FIVE_GB;
  await emptyDir(deps.tmpDir);
  const work = await mkdtemp(join(deps.tmpDir, "controle-"));
  const pgData = join(work, "pg");
  const socket = join(work, "s");
  // Un chemin de prise Unix est limité à ~107 caractères.
  const sockOk = socket.length <= 90;
  let started = false;
  let step = "lecture du stockage";
  let backupAt: Date | null = null;
  try {
    const last = latestComplete(await deps.s3.list("daily/"));
    if (!last) throw new StepError("lecture du stockage", "Aucune sauvegarde complète");

    step = "manifeste";
    const manifestFile = join(work, "manifeste.age");
    await deps.s3.get(last.manifest, manifestFile);
    const dec = await exec(bin.age, ["-d", "-i", deps.identityFile, manifestFile], { capture: true });
    if (dec.code !== 0) throw new StepError("manifeste", "manifeste indéchiffrable (mauvaise clé ?)");
    const manifest = parseManifest(dec.out, last.dump);
    backupAt = new Date(manifest.createdAt);

    step = "empreinte";
    const dumpFile = join(work, "base.dump.age");
    await deps.s3.get(last.dump, dumpFile);
    const digest = await fileDigest(dumpFile);
    if (digest.sha256 !== manifest.dumpSha256 || digest.bytes !== manifest.dumpBytes) throw new StepError("empreinte", "empreinte ou taille différente du manifeste");

    step = "base éphémère";
    if (!sockOk) throw new StepError("base éphémère", "dossier de travail trop long");
    await mkdir(socket);
    if ((await exec(bin.initdb, ["-D", pgData, "-U", superuser, "--auth=trust", "-E", "UTF8", "--locale=C"])).code !== 0) throw new StepError("base éphémère");
    started = true;
    const opts = `-c listen_addresses='' -k ${socket} -p ${PORT}`;
    if ((await exec(bin.pgCtl, ["-D", pgData, "-o", opts, "-l", join(work, "pg.log"), "-w", "-t", "60", "start"])).code !== 0) throw new StepError("base éphémère");
    const psql = (args: string[], capture = false) => exec(bin.psql, ["-X", "-q", "-v", "ON_ERROR_STOP=1", "--no-password", "-h", socket, "-p", PORT, "-U", superuser, ...args], { capture });
    if ((await psql(["-d", "postgres", "-c", `CREATE DATABASE ${DB_NAME}`])).code !== 0) throw new StepError("base éphémère");

    step = "rôles";
    if ((await psql(["-d", DB_NAME, "-f", rolesSql])).code !== 0) throw new StepError("rôles");

    step = "restauration";
    await decryptAndRestore({ age: bin.age, pgRestore: bin.pgRestore, identity: deps.identityFile, file: dumpFile, socket, superuser });

    step = "comptes";
    const q = await psql(["-d", DB_NAME, "-At", "-F", ",", "-c", `SELECT c.*, pg_database_size('${DB_NAME}')::bigint FROM (${COUNTS_TEXT}) c`], true);
    const values = q.out.trim().split(",").map(Number);
    if (q.code !== 0 || values.length !== 6 || values.some((v) => !Number.isFinite(v))) throw new StepError("comptes", "comptes illisibles");
    const keys = Object.keys(LABELS) as (keyof BackupCounts)[];
    const restored = Object.fromEntries(keys.map((k, i) => [k, values[i]!])) as unknown as BackupCounts;
    const size = values[5]!;
    const diffs = keys.filter((k) => restored[k] !== manifest.counts[k]).map((k) => `${LABELS[k].toLowerCase()} : ${restored[k]} au lieu de ${manifest.counts[k]}`);
    if (diffs.length > 0) throw new StepError("comptes", `comptes différents du manifeste (${diffs.join(" ; ")})`);

    log("restauration_ok", { ...restored, bytes: size });
    const lines = [
      `La sauvegarde du ${parisDay(new Date(manifest.createdAt))} a été restaurée sur la machine de contrôle et vérifiée.`,
      ...keys.map((k) => `${LABELS[k]} : ${restored[k]}`),
      `Taille de la base restaurée : ${megabytes(size)}`,
    ];
    if (size > threshold) lines.push("Au-delà de 5 Go, prévoir le passage des fichiers au stockage S3.");
    await notify(deps.email, deps.operatorEmail, "Restauration Timbak : OK", lines.join("\n"));
    return "OK";
  } catch (e) {
    // Ne jamais rattraper l'échec de l'email OK : c'est notify qui l'a levé, la tâche doit sortir en 1.
    if (e instanceof Error && e.message.startsWith("email d'exploitation non parti")) throw e;
    const failedStep = e instanceof StepError ? e.step : step;
    const detail = e instanceof StepError ? e.message : e instanceof Error && e.message.startsWith("stockage :") ? e.message : failedStep;
    log("restauration_ko", { step: failedStep });
    const when = backupAt ? `la sauvegarde du ${parisDay(backupAt)}` : "la dernière sauvegarde";
    await notify(
      deps.email,
      deps.operatorEmail,
      "Restauration Timbak : échec",
      `La restauration de contrôle de ${when} a échoué à l'étape « ${failedStep} » (${detail}).\nLes sauvegardes ne sont pas effacées. Suivez docs/ops-backup.md pour vérifier à la main.`,
    );
    return "KO";
  } finally {
    if (started) await exec(bin.pgCtl, ["-D", pgData, "-m", "immediate", "-w", "stop"]);
    await rm(work, { recursive: true, force: true });
    await emptyDir(deps.tmpDir).catch(() => {});
  }
}

