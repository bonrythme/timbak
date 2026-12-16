import { describe, expect, it } from "vitest";
import { loadBackupConfig, loadControlConfig } from "./ops-config.js";

/* T4.3 1a (ADR-047) — un chargeur par machine : la machine de contrôle n'a jamais l'administrateur de la base. */
const R1 = "age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p";
const R2 = "age1lggyhqrw2nlhcxprm67z43rta597azn8gknawjehu9d9dl0jq3yqqvfafg";
const common = { S3_ENDPOINT: "https://s3.fr-par.scw.cloud", S3_REGION: "fr-par", S3_BUCKET: "timbak-sauvegardes", S3_ACCESS_KEY: "SCWX", S3_SECRET_KEY: "s", BREVO_API_KEY: "k", EMAIL_FROM: "ne-pas-repondre@timbak.app", OPS_EMAIL: "exploitant@exemple.fr" };

describe("ops-config", () => {
  it("sauvegarde : tout est exigé, deux destinataires distincts", () => {
    const c = loadBackupConfig({ ...common, ADMIN_DATABASE_URL: "postgres://postgres:x@postgres:5432/timbak", BACKUP_RECIPIENTS: `${R1} ${R2}` });
    expect(c.recipients).toEqual([R1, R2]);
    expect(() => loadBackupConfig({ ...common, BACKUP_RECIPIENTS: `${R1} ${R2}` })).toThrow("ADMIN_DATABASE_URL");
    expect(() => loadBackupConfig({ ...common, ADMIN_DATABASE_URL: "postgres://x", BACKUP_RECIPIENTS: R1 })).toThrow("deux clés publiques");
    expect(() => loadBackupConfig({ ...common, ADMIN_DATABASE_URL: "postgres://x", BACKUP_RECIPIENTS: `${R1} ${R1}` })).toThrow("deux clés publiques");
    expect(() => loadBackupConfig({ ...common, ADMIN_DATABASE_URL: "postgres://x", BACKUP_RECIPIENTS: `${R1} AGE-SECRET-KEY-1ABC` })).toThrow("deux clés publiques");
  });
  it("machine de contrôle : démarre sans administrateur de base ni destinataires", () => {
    const c = loadControlConfig(common);
    expect(c.s3.bucket).toBe("timbak-sauvegardes");
    expect(c.identityFile).toBe("/run/timbak/cle-test.txt");
    expect(c.restoreTmpDir).toBe("/var/tmp/timbak-restore");
    for (const bad of ["/", "/home", "/var/tmp", "tmp/timbak-restore"]) expect(() => loadControlConfig({ ...common, RESTORE_TMP_DIR: bad }), bad).toThrow("RESTORE_TMP_DIR");
    expect(() => loadControlConfig({ ...common, ADMIN_DATABASE_URL: "postgres://x" })).toThrow("ne doit pas avoir ADMIN_DATABASE_URL");
  });
  it("stockage en https seulement (sauf adresse locale des tests)", () => {
    expect(() => loadControlConfig({ ...common, S3_ENDPOINT: "http://s3.fr-par.scw.cloud" })).toThrow("https");
    expect(loadControlConfig({ ...common, S3_ENDPOINT: "http://127.0.0.1:9000" }).s3.endpoint).toBe("http://127.0.0.1:9000");
  });
  it("variable manquante : message qui la nomme", () => {
    expect(() => loadControlConfig({ ...common, OPS_EMAIL: "" })).toThrow("OPS_EMAIL");
  });
});
