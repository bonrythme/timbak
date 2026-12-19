import { addDays, localDate } from "@timbak/shared";
import { describe, expect, it } from "vitest";
import { assertAiReady, checkDocumentsReady, DEV_AUTH_SECRET, documentReaderFor, einvoicePlatformFor, llmFor, loadAgenda, loadAdminNotifyEmail, loadBlockedEmails, loadConfig, loadFeedbackTo, loadInbound, loadRequestLink, transcriberFor } from "./config.js";

const base = { APP_DATABASE_URL: "postgres://x", REDIS_URL: "redis://localhost:6379", AUTH_SECRET: "a".repeat(32), EMAIL_FROM: "no-reply@timbak.fr", EMAIL_MODE: "console" };
const prod = {
  APP_DATABASE_URL: "postgres://x",
  REDIS_URL: "redis://localhost:6379",
  AUTH_SECRET: "a".repeat(32),
  EMAIL_FROM: "no-reply@timbak.fr",
  NODE_ENV: "production",
  CALENDAR_URL_KEY: Buffer.alloc(32, 1).toString("base64"),
  AGENDA_FEED_SECRET: "f".repeat(32),
};

describe("compte de démonstration pour la relecture d'Apple (T4.3 1c, ADR-049)", () => {
  it("désactivé par défaut", () => {
    expect(loadConfig(base).reviewDemo).toBeNull();
  });
  // Date de fin dans 10 jours (heure de Paris), toujours valable quel que soit le jour où le test tourne.
  const until = addDays(localDate(new Date(), "FR_METRO"), 10);
  const demo = { REVIEW_DEMO_EMAIL: " Demo@Timbak.App ", REVIEW_DEMO_CODE: "482917", REVIEW_DEMO_UNTIL: until };
  it("activé seulement avec l'adresse, un code de 6 chiffres ET une date de fin ; adresse ramenée en minuscules", () => {
    expect(loadConfig({ ...base, ...demo }).reviewDemo).toEqual({ email: "demo@timbak.app", code: "482917", until });
    expect(() => loadConfig({ ...base, REVIEW_DEMO_EMAIL: "demo@timbak.app", REVIEW_DEMO_UNTIL: until })).toThrow();
    expect(() => loadConfig({ ...base, REVIEW_DEMO_CODE: "482917", REVIEW_DEMO_UNTIL: until })).toThrow();
    for (const code of ["12345", "1234567", "abcdef", "000000", "123456", "111111"]) {
      expect(() => loadConfig({ ...base, ...demo, REVIEW_DEMO_CODE: code })).toThrow();
    }
    expect(() => loadConfig({ ...base, ...demo, REVIEW_DEMO_EMAIL: "pas-une-adresse" })).toThrow();
  });
  it("date de fin obligatoire, au format AAAA-MM-JJ, à 30 jours au plus (accord de Nicolas, relecture Fable P3)", () => {
    expect(() => loadConfig({ ...base, ...demo, REVIEW_DEMO_UNTIL: "" })).toThrow(/REVIEW_DEMO_UNTIL/);
    for (const bad of ["31/12/2026", "2026-13-01", "2026-02-30", "demain"]) {
      expect(() => loadConfig({ ...base, ...demo, REVIEW_DEMO_UNTIL: bad })).toThrow(/REVIEW_DEMO_UNTIL/);
    }
    const today = localDate(new Date(), "FR_METRO");
    expect(() => loadConfig({ ...base, ...demo, REVIEW_DEMO_UNTIL: addDays(today, 31) })).toThrow(/30 jours/);
    expect(loadConfig({ ...base, ...demo, REVIEW_DEMO_UNTIL: addDays(today, 30) }).reviewDemo?.until).toBe(addDays(today, 30));
    // Date passée : l'API démarre (pas de panne si on oublie), mais le code fixe ne sert plus (test d'intégration).
    expect(loadConfig({ ...base, ...demo, REVIEW_DEMO_UNTIL: addDays(today, -1) }).reviewDemo?.until).toBe(addDays(today, -1));
  });
  it("une date de fin seule, sans adresse ni code, est refusée", () => {
    expect(() => loadConfig({ ...base, REVIEW_DEMO_UNTIL: until })).toThrow();
  });
});

describe("configuration", () => {
  it("REDIS_URL est obligatoire (file des actions validées)", () => {
    const { REDIS_URL: _r, ...noRedis } = base;
    expect(() => loadConfig(noRedis)).toThrow();
    expect(loadConfig(base).redisUrl).toBe("redis://localhost:6379");
  });
  it("lit les valeurs et découpe les origines autorisées", () => {
    const c = loadConfig({ ...base, APP_ORIGINS: "http://localhost:5173, tauri://localhost" });
    expect(c.appOrigins).toEqual(["http://localhost:5173", "tauri://localhost"]);
    expect(c.brevoApiKey).toBeNull();
    expect(c.isProduction).toBe(false);
  });
  it("refuse un secret trop court", () => {
    expect(() => loadConfig({ ...base, AUTH_SECRET: "court" })).toThrow();
  });
  it("en production : refuse l'absence de clé Brevo, le mode console et le secret de développement", () => {
    expect(() => loadConfig(prod)).toThrow();
    expect(() => loadConfig({ ...prod, EMAIL_MODE: "console" })).toThrow();
    expect(() => loadConfig({ ...prod, BREVO_API_KEY: "k", AUTH_SECRET: DEV_AUTH_SECRET })).toThrow();
    expect(loadConfig({ ...prod, BREVO_API_KEY: "k" }).isProduction).toBe(true);
  });
  it("en production : refuse de démarrer avec un accès réservé aux tâches d'exploitation (administrateur de la base, sauvegardes)", () => {
    const ok = { ...prod, BREVO_API_KEY: "k" };
    for (const name of ["ADMIN_DATABASE_URL", "POSTGRES_ADMIN_PASSWORD", "S3_SECRET_KEY", "S3_ACCESS_KEY", "BACKUP_RECIPIENTS"]) {
      expect(() => loadConfig({ ...ok, [name]: "valeur-secrete" }), name).toThrow(`${name} ne doit pas être donné à l'API ni au worker.`);
      // Vide (forcé par compose.prod.yml) : accepté.
      expect(loadConfig({ ...ok, [name]: "" }).isProduction).toBe(true);
    }
  });
  it("NODE_ENV oublié : sans mode console explicite, la clé Brevo et un vrai secret restent obligatoires", () => {
    const { NODE_ENV: _n, ...noEnv } = prod;
    expect(() => loadConfig(noEnv)).toThrow();
    expect(() => loadConfig({ ...noEnv, BREVO_API_KEY: "k", AUTH_SECRET: DEV_AUTH_SECRET })).toThrow();
    expect(loadConfig({ ...base, AUTH_SECRET: DEV_AUTH_SECRET }).consoleEmail).toBe(true);
  });
  it("TRUST_PROXY est un nombre de proxys, jamais « toute la chaîne »", () => {
    expect(loadConfig({ ...base, TRUST_PROXY: "1" }).trustProxy).toBe(1);
    expect(loadConfig({ ...base, TRUST_PROXY: "true" }).trustProxy).toBe(false);
  });
  it("le message d'erreur ne contient pas le secret", () => {
    try {
      loadConfig({ ...base, AUTH_SECRET: "secret-court" });
    } catch (e) {
      expect(String(e)).not.toContain("secret-court");
    }
  });
  it("annuaire : simulé en développement seulement, coupé sans clé, réel avec clé", () => {
    expect(loadConfig({ ...base, SIRENE_MODE: "fake" }).sirene).toEqual({ mode: "fake" });
    expect(() => loadConfig({ ...prod, BREVO_API_KEY: "k", SIRENE_MODE: "fake" })).toThrow();
    expect(loadConfig(base).sirene).toEqual({ mode: "off" });
    expect(loadConfig({ ...base, SIRENE_API_KEY: " k " }).sirene).toEqual({ mode: "live", apiKey: "k" });
  });
  it("assistant : modes simulés refusés en production, modèle obligatoire avec la clé, modèle sans tarif refusé", () => {
    expect(loadConfig(base).ai).toEqual({ llm: { mode: "off" }, transcriber: { mode: "off" }, documents: { mode: "off" } });
    expect(loadConfig({ ...base, MISTRAL_MODE: "fake", GLADIA_MODE: "fake" }).ai).toEqual({ llm: { mode: "fake" }, transcriber: { mode: "fake" }, documents: { mode: "fake" } });
    expect(() => loadConfig({ ...prod, BREVO_API_KEY: "k", MISTRAL_MODE: "fake" })).toThrow();
    expect(() => loadConfig({ ...prod, BREVO_API_KEY: "k", GLADIA_MODE: "fake" })).toThrow();
    expect(() => loadConfig({ ...base, MISTRAL_API_KEY: "k" })).toThrow(/MISTRAL_MODEL/);
    expect(() => loadConfig({ ...base, MISTRAL_API_KEY: "k", MISTRAL_MODEL: "modele-sans-tarif" })).toThrow(/tarif/);
    expect(loadConfig({ ...base, MISTRAL_API_KEY: " k ", MISTRAL_MODEL: "mistral-small-latest", GLADIA_API_KEY: "g" }).ai).toEqual({
      llm: { mode: "live", apiKey: "k", model: "mistral-small-latest" },
      transcriber: { mode: "live", apiKey: "g" },
      documents: { mode: "off" },
    });
  });
  it("assistant : refuse de démarrer si le modèle n'est pas servi en Europe ; rien à vérifier hors mode réel", async () => {
    const live = loadConfig({ ...base, MISTRAL_API_KEY: "k", MISTRAL_MODEL: "mistral-small-latest" });
    const models = (ids: string[]) => (async () => new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), { status: 200 })) as unknown as typeof fetch;
    await expect(assertAiReady(live, models(["mistral-small-latest"]))).resolves.toBeUndefined();
    await expect(assertAiReady(live, models(["autre"]))).rejects.toThrow(/européenne/);
    await expect(assertAiReady(loadConfig(base), models([]))).resolves.toBeUndefined();
    // Mistral injoignable au démarrage : on démarre (l'essentiel ne dépend pas de l'assistant), avec un avertissement.
    const warnings: string[] = [];
    const down = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    await expect(assertAiReady(live, down, (m) => warnings.push(m))).resolves.toBeUndefined();
    const busy = (async () => new Response(null, { status: 503 })) as unknown as typeof fetch;
    await expect(assertAiReady(live, busy, (m) => warnings.push(m))).resolves.toBeUndefined();
    expect(warnings).toHaveLength(2);
    const refused = (async () => new Response(null, { status: 401 })) as unknown as typeof fetch;
    await expect(assertAiReady(live, refused)).rejects.toThrow();
    expect(llmFor(loadConfig(base))).toBeNull();
    expect(llmFor(live)?.model).toBe("mistral-small-latest");
    expect(transcriberFor(loadConfig(base))).toBeNull();
    expect(transcriberFor(loadConfig({ ...base, GLADIA_API_KEY: "g" }))?.model).toBe("solaria-3");
  });
});


describe("configuration : lecture de document (ADR-024)", () => {
  const key = { MISTRAL_API_KEY: "k", MISTRAL_MODEL: "mistral-small-latest" };
  const models = (ids: string[]) => (async () => new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), { status: 200 })) as typeof fetch;
  it("sans clé ou sans modèle de lecture → off", () => {
    expect(loadConfig({ ...base, MISTRAL_OCR_MODEL: "mistral-ocr-4-1" }).ai.documents).toEqual({ mode: "off" });
    expect(loadConfig({ ...base, ...key }).ai.documents).toEqual({ mode: "off" });
    expect(documentReaderFor(loadConfig(base))).toBeNull();
  });
  it("clé + modèle avec tarif → live ; modèle sans tarif refusé", () => {
    expect(loadConfig({ ...base, ...key, MISTRAL_OCR_MODEL: "mistral-ocr-4-1" }).ai.documents).toEqual({ mode: "live", apiKey: "k", model: "mistral-ocr-4-1" });
    expect(() => loadConfig({ ...base, ...key, MISTRAL_OCR_MODEL: "ocr-inconnu" })).toThrow(/tarif/);
  });
  it("MISTRAL_MODE=fake → faux lecteur (refusé en production comme le reste)", () => {
    const c = loadConfig({ ...base, MISTRAL_MODE: "fake" });
    expect(c.ai.documents).toEqual({ mode: "fake" });
    expect(documentReaderFor(c)?.model).toBe("mistral-ocr-4-1");
    expect(() => loadConfig({ ...prod, BREVO_API_KEY: "k", MISTRAL_MODE: "fake" })).toThrow();
  });
  it("vérification au démarrage : absent → false avec avertissement, injoignable → true avec avertissement, jamais de refus", async () => {
    const live = loadConfig({ ...base, ...key, MISTRAL_OCR_MODEL: "mistral-ocr-4-1" });
    const warnings: string[] = [];
    await expect(checkDocumentsReady(live, models(["mistral-ocr-4-1"]), (m) => warnings.push(m))).resolves.toBe(true);
    expect(warnings).toEqual([]);
    await expect(checkDocumentsReady(live, models(["mistral-small-latest"]), (m) => warnings.push(m))).resolves.toBe(false);
    const down = (async () => { throw new Error("réseau"); }) as typeof fetch;
    await expect(checkDocumentsReady(live, down, (m) => warnings.push(m))).resolves.toBe(true);
    expect(warnings).toHaveLength(2);
    await expect(checkDocumentsReady(loadConfig(base), models([]))).resolves.toBe(false);
    await expect(checkDocumentsReady(loadConfig({ ...base, MISTRAL_MODE: "fake" }), models([]))).resolves.toBe(true);
  });
});

describe("factures électroniques (SUPERPDP_*)", () => {
  const key = Buffer.alloc(32, 7).toString("base64");
  const live = { SUPERPDP_CLIENT_ID: "id", SUPERPDP_CLIENT_SECRET: "s", SUPERPDP_REDIRECT_URI: "https://api.timbak.fr/einvoice/callback", SUPERPDP_TOKEN_KEY: key };
  it("sans mode : désactivé ; fake : clé de développement, 20 activations par jour par défaut", () => {
    expect(loadConfig(base).einvoice.mode).toBe("off");
    const c = loadConfig({ ...base, SUPERPDP_MODE: "fake" });
    expect(c.einvoice.mode).toBe("fake");
    expect(c.einvoice.tokenKey.length).toBe(32);
    expect(c.einvoice.dailyActivations).toBe(20);
    expect(loadConfig({ ...base, SUPERPDP_MODE: "fake", SUPERPDP_DAILY_ACTIVATIONS: "5" }).einvoice.dailyActivations).toBe(5);
  });
  it("bac à sable ou production : les 4 réglages sont obligatoires, la clé fait 32 octets", () => {
    expect(() => loadConfig({ ...base, SUPERPDP_MODE: "sandbox" })).toThrow();
    expect(() => loadConfig({ ...base, SUPERPDP_MODE: "sandbox", ...live, SUPERPDP_TOKEN_KEY: Buffer.alloc(16).toString("base64") })).toThrow();
    expect(() => loadConfig({ ...base, SUPERPDP_MODE: "sandbox", ...live, SUPERPDP_REDIRECT_URI: "http://api.timbak.fr/cb" })).toThrow();
    const c = loadConfig({ ...base, SUPERPDP_MODE: "sandbox", ...live });
    expect(c.einvoice).toMatchObject({ mode: "sandbox", clientId: "id", redirectUri: live.SUPERPDP_REDIRECT_URI });
  });
  it("production : le mode simulé et le bac à sable sont interdits", () => {
    expect(() => loadConfig({ ...prod, BREVO_API_KEY: "k", SUPERPDP_MODE: "fake" })).toThrow();
    expect(() => loadConfig({ ...prod, BREVO_API_KEY: "k", SUPERPDP_MODE: "sandbox", ...live })).toThrow();
    expect(loadConfig({ ...prod, BREVO_API_KEY: "k", SUPERPDP_MODE: "production", ...live }).einvoice.mode).toBe("production");
  });
  it("mode inconnu refusé", () => {
    expect(() => loadConfig({ ...base, SUPERPDP_MODE: "prod" })).toThrow();
  });
  it("plateforme : aucune si désactivé, simulée en fake, réelle sinon (bac à sable ou production)", () => {
    expect(einvoicePlatformFor(loadConfig(base))).toBeNull();
    expect(einvoicePlatformFor(loadConfig({ ...base, SUPERPDP_MODE: "fake" }))?.authorizeUrl({ state: "s", codeChallenge: "c", email: "a@b.fr", siren: "732829320" })).toMatch(/^\/einvoice\/callback\?/);
    expect(einvoicePlatformFor(loadConfig({ ...base, SUPERPDP_MODE: "sandbox", ...live }))?.env).toBe("SANDBOX");
    expect(einvoicePlatformFor(loadConfig({ ...prod, BREVO_API_KEY: "k", SUPERPDP_MODE: "production", ...live }))?.env).toBe("PRODUCTION");
  });
});

describe("lien de dépôt des dossiers (T3.3, ADR-042)", () => {
  const okProd = { ...prod, BREVO_API_KEY: "k" };
  it("absent : lien indisponible ; complet : adresse sans / final, secret en octets, version 1", () => {
    expect(loadConfig(base).depot).toBeNull();
    const c = loadConfig({ ...base, DEPOT_PUBLIC_URL: "http://localhost:3000/", DEPOT_LINK_SECRET: "s".repeat(32) });
    expect(c.depot).toEqual({ publicUrl: "http://localhost:3000", secret: Buffer.from("s".repeat(32)), keyVersion: 1 });
  });
  it("refuse un secret de moins de 32 octets", () => {
    expect(() => loadConfig({ ...base, DEPOT_PUBLIC_URL: "http://localhost:3000", DEPOT_LINK_SECRET: "court" })).toThrow();
  });
  it("en production : l'un sans l'autre refusé, https obligatoire, TRUST_PROXY obligatoire", () => {
    expect(() => loadConfig({ ...okProd, DEPOT_PUBLIC_URL: "https://api.timbak.fr" })).toThrow();
    expect(() => loadConfig({ ...okProd, DEPOT_LINK_SECRET: "s".repeat(32) })).toThrow();
    expect(() => loadConfig({ ...okProd, DEPOT_PUBLIC_URL: "http://api.timbak.fr", DEPOT_LINK_SECRET: "s".repeat(32), TRUST_PROXY: "1" })).toThrow();
    expect(() => loadConfig({ ...okProd, DEPOT_PUBLIC_URL: "https://api.timbak.fr", DEPOT_LINK_SECRET: "s".repeat(32) })).toThrow();
    expect(loadConfig({ ...okProd, DEPOT_PUBLIC_URL: "https://api.timbak.fr", DEPOT_LINK_SECRET: "s".repeat(32), TRUST_PROXY: "1" }).depot?.publicUrl).toBe("https://api.timbak.fr");
  });
});

describe("agendas (T4.1, ADR-044)", () => {
  it("développement : clés de développement, distinctes ; lien du flux indisponible sans adresse publique", () => {
    const a = loadAgenda({}, false);
    expect(a.urlKey.length).toBe(32);
    expect(a.feedSecret.length).toBeGreaterThanOrEqual(32);
    expect(a.urlKey.equals(a.feedSecret.subarray(0, 32))).toBe(false);
    expect(a.publicUrl).toBeNull();
    expect(a.fake).toBe(false);
    expect(loadAgenda({ CALENDAR_MODE: "fake", DEPOT_PUBLIC_URL: "http://localhost:3000/" }, false)).toMatchObject({ fake: true, publicUrl: "http://localhost:3000" });
  });
  it("production : les deux clés obligatoires, tailles vérifiées, mode simulé et adresse http refusés", () => {
    const k = { CALENDAR_URL_KEY: Buffer.alloc(32, 1).toString("base64"), AGENDA_FEED_SECRET: "f".repeat(32) };
    expect(() => loadAgenda({}, true)).toThrow(/obligatoires/);
    expect(() => loadAgenda({ AGENDA_FEED_SECRET: k.AGENDA_FEED_SECRET }, true)).toThrow();
    expect(() => loadAgenda({ ...k, CALENDAR_URL_KEY: Buffer.alloc(16).toString("base64") }, true)).toThrow(/32 octets/);
    expect(() => loadAgenda({ ...k, AGENDA_FEED_SECRET: "court" }, true)).toThrow(/32 octets/);
    expect(() => loadAgenda({ ...k, AGENDA_FEED_SECRET: Buffer.alloc(32, 1).toString("latin1") }, true)).toThrow(/différents/);
    const same = Buffer.alloc(32, 7).toString("base64");
    expect(() => loadAgenda({ CALENDAR_URL_KEY: same, AGENDA_FEED_SECRET: same }, true)).toThrow(/différents/);
    expect(() => loadAgenda({ ...k, CALENDAR_MODE: "fake" }, true)).toThrow(/interdit/);
    expect(() => loadAgenda({ ...k, CALENDAR_MODE: "autre" }, false)).toThrow();
    expect(() => loadAgenda({ ...k, AGENDA_PUBLIC_URL: "http://api.timbak.fr" }, true)).toThrow(/https/);
    expect(loadAgenda({ ...k, AGENDA_PUBLIC_URL: "https://api.timbak.fr/" }, true).publicUrl).toBe("https://api.timbak.fr");
  });
  it("le message d'erreur ne contient pas la clé", () => {
    try {
      loadAgenda({ CALENDAR_URL_KEY: "c2VjcmV0LWNvdXJ0", AGENDA_FEED_SECRET: "f".repeat(32) }, true);
    } catch (e) {
      expect(String(e)).not.toContain("c2VjcmV0LWNvdXJ0");
    }
  });
});

describe("lien de demande (T4.1 étape 2, ADR-045)", () => {
  const secret = "s".repeat(40);
  const prod = { REQUEST_LINK_SECRET: secret, DEPOT_PUBLIC_URL: "https://api.timbak.fr/", TRUST_PROXY: "1" };
  it("absent : lien indisponible (null) ; présent : adresse publique sans / final", () => {
    expect(loadRequestLink({}, false)).toBeNull();
    expect(loadRequestLink({ REQUEST_LINK_SECRET: secret, DEPOT_PUBLIC_URL: "http://localhost:3000/" }, false)).toMatchObject({ publicUrl: "http://localhost:3000" });
    expect(loadRequestLink({ ...prod, REQUEST_PUBLIC_URL: "https://demande.timbak.fr" }, true)?.publicUrl).toBe("https://demande.timbak.fr");
  });
  it("secret court, identique à une autre clé, adresse non https ou TRUST_PROXY absent : refusé", () => {
    expect(() => loadRequestLink({ ...prod, REQUEST_LINK_SECRET: "court" }, true)).toThrow(/32 octets/);
    expect(() => loadRequestLink({ ...prod, DEPOT_LINK_SECRET: secret }, true)).toThrow(/différent/);
    expect(() => loadRequestLink({ ...prod, AGENDA_FEED_SECRET: ` ${secret} ` }, true)).toThrow(/différent/);
    expect(() => loadRequestLink({ ...prod, AUTH_SECRET: secret }, false)).toThrow(/différent/);
    expect(() => loadRequestLink({ ...prod, DEPOT_PUBLIC_URL: "http://api.timbak.fr" }, true)).toThrow(/https/);
    expect(() => loadRequestLink({ ...prod, TRUST_PROXY: "" }, true)).toThrow(/TRUST_PROXY/);
    expect(() => loadRequestLink({ REQUEST_LINK_SECRET: secret }, true)).toThrow(/adresse/);
  });
});

describe("adresse de transfert (T4.1 PR 2b, ADR-045)", () => {
  const key = Buffer.alloc(32, 7).toString("base64");
  const token = "t".repeat(40);
  const all = { INBOUND_DOMAIN: "Recu.Timbak.fr.", INBOUND_ADDRESS_KEY: key, BREVO_INBOUND_TOKEN: token };
  it("absente : indisponible (null) ; complète : domaine en minuscules sans point final", () => {
    expect(loadInbound({}, true)).toBeNull();
    expect(loadInbound(all, true)).toMatchObject({ domain: "recu.timbak.fr" });
  });
  it("relecture Fable : espace ou retour à la ligne collé autour du jeton → retirés (sinon Brevo serait refusé)", () => {
    expect(loadInbound({ ...all, BREVO_INBOUND_TOKEN: ` ${token}\n` }, true)?.webhookToken.toString("utf8")).toBe(token);
  });
  it("incomplète en production, clé de mauvaise taille, jeton court, clés égales ou domaine invalide : refusé", () => {
    expect(() => loadInbound({ INBOUND_DOMAIN: "recu.timbak.fr" }, true)).toThrow(/ensemble/);
    expect(loadInbound({ INBOUND_DOMAIN: "recu.timbak.fr" }, false)).toBeNull();
    expect(() => loadInbound({ ...all, INBOUND_ADDRESS_KEY: Buffer.alloc(16).toString("base64") }, true)).toThrow(/32 octets/);
    expect(() => loadInbound({ ...all, BREVO_INBOUND_TOKEN: "court" }, true)).toThrow(/32 octets/);
    expect(() => loadInbound({ ...all, AUTH_SECRET: token }, true)).toThrow(/différent/);
    expect(() => loadInbound({ ...all, CALENDAR_URL_KEY: key }, true)).toThrow(/différent/);
    expect(() => loadInbound({ ...all, INBOUND_DOMAIN: "pas un domaine" }, true)).toThrow(/domaine/);
  });
});

describe("adresse des retours des pilotes (FEEDBACK_TO_EMAIL, 18/12)", () => {
  it("vide = retours indisponibles", () => {
    expect(loadFeedbackTo({})).toBeNull();
    expect(loadFeedbackTo({ FEEDBACK_TO_EMAIL: "  " })).toBeNull();
    expect(loadConfig(base).feedbackTo).toBeNull();
  });
  it("adresse lue et mise en minuscules", () => {
    expect(loadFeedbackTo({ FEEDBACK_TO_EMAIL: " Retours@Timbak.app " })).toBe("retours@timbak.app");
  });
  it("adresse mal écrite : retours indisponibles, avertissement sans la valeur, l'API démarre", () => {
    const lines: string[] = [];
    expect(loadFeedbackTo({ FEEDBACK_TO_EMAIL: "pas-une-adresse" }, (l) => lines.push(l))).toBeNull();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("FEEDBACK_TO_EMAIL");
    expect(lines[0]).not.toContain("pas-une-adresse");
  });
});

describe("accès suspendus et alerte d'inscription (19/12)", () => {
  it("BLOCKED_EMAILS : virgules, espaces et majuscules ignorés ; vide = personne", () => {
    expect(loadConfig(base).blockedEmails).toEqual([]);
    expect(loadConfig({ ...base, BLOCKED_EMAILS: " A@Exemple.fr ,b@exemple.fr,, a@exemple.fr , " }).blockedEmails).toEqual(["a@exemple.fr", "b@exemple.fr"]);
  });

  it("BLOCKED_EMAILS mal écrite : entrées illisibles écartées et signalées, sans leur valeur", () => {
    const warnings: string[] = [];
    expect(loadBlockedEmails({ BLOCKED_EMAILS: 'a@x.fr;b@x.fr, "c@x.fr", d@x.fr' }, (l) => warnings.push(l))).toEqual(["d@x.fr"]);
    expect(warnings).toEqual(["2 entrée(s) de BLOCKED_EMAILS illisible(s) : séparer les adresses par des virgules, sans guillemets."]);
  });

  it("ADMIN_NOTIFY_EMAIL : vide = aucune alerte ; adresse fausse = aucune alerte, avertissement sans la valeur", () => {
    expect(loadConfig(base).adminNotifyEmail).toBeNull();
    expect(loadAdminNotifyEmail({ ADMIN_NOTIFY_EMAIL: " nicolas@timbak.app " })).toBe("nicolas@timbak.app");
    const warnings: string[] = [];
    expect(loadAdminNotifyEmail({ ADMIN_NOTIFY_EMAIL: "pas-une-adresse" }, (l) => warnings.push(l))).toBeNull();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).not.toContain("pas-une-adresse");
  });
});
