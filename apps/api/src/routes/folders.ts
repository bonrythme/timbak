import {
  activeFolderLink,
  addPiece,
  createExternalDocument,
  archiveFolder,
  archivePieceList,
  createFolderLink,
  createPieceList,
  decidePiece,
  getDepotEmailDraft,
  prepareDepotEmail,
  eraseFile,
  existingSignCopy,
  getFolder,
  listFolders,
  listPieceLists,
  markFolderLinkShared,
  openFolder,
  organizations,
  orgTerritory,
  PostgresFolderStore,
  readFolderFile,
  recheckFile,
  removePiece,
  revokeFolderLink,
  updatePieceList,
  withOrgContext,
  type Db,
  type FolderDetail,
  type OrgContext,
  type Role,
  type Tx,
} from "@timbak/db";
import {
  depotEmailDraftSchema,
  depotEmailRequestSchema,
  FOLDER_LIMITS,
  linkMarkCount,
  folderDtoSchema,
  folderLinkDtoSchema,
  folderListItemDtoSchema,
  folderOpenRequestSchema,
  pieceDecisionRequestSchema,
  pieceItemSchema,
  pieceListDtoSchema,
  pieceListWriteSchema,
  TERRITORY_TIMEZONE,
  type FolderDto,
} from "@timbak/shared";
import { folderZipPlan } from "../folders/zip-plan.js";
import { folderSummaryPdf } from "../pdf/folder-summary.js";
import { inspectExternalPdf } from "../pdf/sign-external.js";
import { storeZip, type ZipEntry } from "../zip/store-zip.js";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { authOf, type AuthContext } from "../auth/plugin.js";
import { linkToken, linkUrl, tokenHash, validLinkUrl, type DepotLinkConfig } from "../folders/depot-link.js";
import type { FolderEnqueue } from "../folders/jobs.js";

/**
 * Dossiers administratifs (T3.3 étape 2, ADR-042) : routes du dirigeant seulement (le salarié reçoit 403, sa base
 * ne montre rien). Aucun téléchargement public : les fichiers ne sortent que par `GET /folders/:id/files/:fileId`.
 */
const ADMIN_ONLY: { access: "auth"; roles: Role[] } = { access: "auth", roles: ["ADMIN"] };
const ctxOf = (a: AuthContext): OrgContext => ({ orgId: a.orgId, userId: a.userId, role: a.role });
const store = new PostgresFolderStore();
const listQuerySchema = z.object({ archived: z.enum(["0", "1"]).optional(), clientId: z.uuid().optional(), missionId: z.uuid().optional() }).strict();

export interface FolderDeps {
  db: Db;
  now: () => Date;
  depot: DepotLinkConfig | null;
  /** File « dossiers » : avis automatique remis en file après « Recontrôler » (absente en test : le rattrapage reprend). */
  folderEnqueue?: FolderEnqueue | null;
}

/** Levée dans une transaction pour l'annuler et renvoyer un refus. */
class Refused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "application/pdf": "pdf" };

/** Nom de fichier sûr pour l'en-tête : repli ASCII + forme encodée, rien qui casse l'en-tête. */
/** Téléchargement de l'archive : nom ASCII de repli + nom UTF-8 (RFC 6266). */
export function zipDisposition(name: string): string {
  const clean = name.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029"\\/;]/g, " ");
  const ascii = clean
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9 ._()-]/g, "_");
  const encoded = encodeURIComponent(clean).replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export function fileDisposition(label: string, seq: number, mime: string): string {
  const name = `${label} ${seq}.${EXT[mime] ?? "bin"}`.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029"\\/;]/g, " ");
  const ascii = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9 ._()-]/g, "_");
  const encoded = encodeURIComponent(name).replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `inline; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export function folderDto(f: FolderDetail): FolderDto {
  return {
    id: f.id,
    title: f.title,
    clientId: f.clientId,
    clientName: f.clientName,
    clientHasEmail: Boolean(f.clientEmail),
    quoteId: f.quoteId,
    quoteCancelled: f.quoteStatus === "ANNULE",
    missionId: f.missionId,
    state: f.state,
    archived: f.archivedAt !== null,
    openedAt: f.openedAt.toISOString(),
    firstLinkSharedAt: f.firstLinkSharedAt?.toISOString() ?? null,
    link: f.link ? { expiresAt: f.link.expiresAt.toISOString() } : null,
    pieces: f.pieces.map((p) => ({
      id: p.id,
      label: p.label,
      instructions: p.instructions,
      accept: p.accept,
      checks: p.checks,
      status: p.status,
      redoReason: p.redoReason,
      files: p.files.map((x) => ({
        id: x.id,
        seq: x.seq,
        source: x.source,
        mime: x.mime,
        byteSize: x.byteSize,
        receivedAt: x.receivedAt.toISOString(),
        setAside: x.supersededAt !== null,
        erased: x.purgedAt !== null,
        aiStatus: x.aiStatus,
        aiVerdict: x.aiVerdict,
        aiMotif: x.aiMotif,
        canRecheck: x.purgedAt === null && x.source !== "SIGNATURE" && (x.aiStatus === "FAITE" || x.aiStatus === "ECHEC" || x.aiStatus === "SAUTEE") && x.aiReruns < 1,
      })),
    })),
  };
}

const PIECE_ERR: Record<string, number> = {
  INTROUVABLE: 404,
  DOSSIER_RANGE: 409,
  TROP_DE_PIECES: 409,
  RIEN_A_ACCEPTER: 409,
  DEJA_DECIDEE: 409,
  FICHIER_NOUVEAU: 409,
  CLIENT_INTROUVABLE: 404,
  LISTE_INTROUVABLE: 404,
  CATALOGUE_INTROUVABLE: 404,
  FICHIER_EFFACE: 410,
  DEJA_RECONTROLE: 409,
  EN_COURS: 409,
  PAS_DIRIGEANT: 403,
  PIECE_ACCEPTEE: 409,
  DEJA_EFFACE: 410,
};

export function folderRoutes(app: FastifyInstance, deps: FolderDeps): void {
  const refuse = (reply: FastifyReply, status: number, error: string) => reply.code(status).send({ error });
  const run = <T>(a: AuthContext, fn: (tx: Tx) => Promise<T>) => withOrgContext(deps.db, ctxOf(a), fn);
  const detail = async (a: AuthContext, id: string) => {
    const f = await run(a, (tx) => getFolder(tx, id));
    return f ? folderDtoSchema.parse(folderDto(f)) : null;
  };
  /** La pièce doit appartenir au dossier de l'adresse : sinon 404, même si elle existe ailleurs. */
  const pieceInFolder = async (tx: Tx, folderId: string, pieceId: string) => {
    const f = await getFolder(tx, folderId);
    return f !== null && f.pieces.some((p) => p.id === pieceId);
  };

  // ——— Modèles de pièces ———

  app.get("/piece-lists", { config: ADMIN_ONLY }, async (req) => {
    const rows = await run(authOf(req), (tx) => listPieceLists(tx));
    return rows.map((l) => pieceListDtoSchema.parse({ id: l.id, name: l.name, items: l.items, catalogItemIds: l.catalogItemIds, archived: l.archivedAt !== null }));
  });

  app.post("/piece-lists", { config: ADMIN_ONLY }, async (req, reply) => {
    const body = pieceListWriteSchema.safeParse(req.body);
    if (!body.success) return refuse(reply, 400, "DONNEES_INVALIDES");
    const a = authOf(req);
    const r = await run(a, (tx) => createPieceList(tx, body.data, a.userId, deps.now()));
    if ("error" in r) return refuse(reply, 404, r.error);
    return reply.code(201).send({ id: r.id });
  });

  app.put<{ Params: { id: string } }>("/piece-lists/:id", { config: ADMIN_ONLY }, async (req, reply) => {
    const body = pieceListWriteSchema.safeParse(req.body);
    if (!body.success) return refuse(reply, 400, "DONNEES_INVALIDES");
    const r = await run(authOf(req), (tx) => updatePieceList(tx, req.params.id, body.data, deps.now()));
    if ("error" in r) return refuse(reply, 404, r.error);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>("/piece-lists/:id/archive", { config: ADMIN_ONLY }, async (req, reply) => {
    const r = await run(authOf(req), (tx) => archivePieceList(tx, req.params.id, deps.now()));
    if ("error" in r) return refuse(reply, 404, r.error);
    return { ok: true };
  });

  // ——— Dossiers ———

  app.get("/folders", { config: ADMIN_ONLY }, async (req, reply) => {
    const q = listQuerySchema.safeParse(req.query);
    if (!q.success) return refuse(reply, 400, "DONNEES_INVALIDES");
    const rows = await run(authOf(req), (tx) => listFolders(tx, { archived: q.data.archived === "1", ...(q.data.clientId ? { clientId: q.data.clientId } : {}), ...(q.data.missionId ? { missionId: q.data.missionId } : {}) }));
    return rows.map((r) =>
      folderListItemDtoSchema.parse({ id: r.id, title: r.title, clientName: r.clientName, state: r.state, openedAt: r.openedAt.toISOString(), archived: r.archivedAt !== null, piecesAsked: r.piecesAsked, piecesAccepted: r.piecesAccepted }),
    );
  });

  app.post("/folders", { config: ADMIN_ONLY }, async (req, reply) => {
    const body = folderOpenRequestSchema.safeParse(req.body);
    if (!body.success) return refuse(reply, 400, "DONNEES_INVALIDES");
    const a = authOf(req);
    const r = await run(a, (tx) =>
      openFolder(tx, {
        clientId: body.data.clientId,
        listIds: body.data.listIds,
        ...(body.data.title ? { title: body.data.title } : {}),
        missionId: body.data.missionId ?? null,
        by: a.userId,
        now: deps.now(),
      }),
    );
    if ("error" in r) return refuse(reply, PIECE_ERR[r.error] ?? 400, r.error);
    return reply.code(201).send(await detail(a, r.id));
  });

  app.get<{ Params: { id: string } }>("/folders/:id", { config: ADMIN_ONLY }, async (req, reply) => {
    const f = await detail(authOf(req), req.params.id);
    return f ?? refuse(reply, 404, "INTROUVABLE");
  });

  app.post<{ Params: { id: string } }>("/folders/:id/pieces", { config: ADMIN_ONLY }, async (req, reply) => {
    const body = pieceItemSchema.safeParse(req.body);
    if (!body.success) return refuse(reply, 400, "DONNEES_INVALIDES");
    const r = await run(authOf(req), (tx) => addPiece(tx, req.params.id, body.data));
    if ("error" in r) return refuse(reply, PIECE_ERR[r.error] ?? 400, r.error);
    return reply.code(201).send({ id: r.id });
  });

  app.post<{ Params: { id: string; pieceId: string } }>("/folders/:id/pieces/:pieceId/remove", { config: ADMIN_ONLY }, async (req, reply) => {
    const r = await run(authOf(req), async (tx) => ((await pieceInFolder(tx, req.params.id, req.params.pieceId)) ? removePiece(tx, req.params.pieceId) : { error: "INTROUVABLE" as const }));
    if ("error" in r) return refuse(reply, PIECE_ERR[r.error] ?? 400, r.error);
    return { ok: true };
  });

  app.post<{ Params: { id: string; pieceId: string } }>("/folders/:id/pieces/:pieceId/decision", { config: ADMIN_ONLY }, async (req, reply) => {
    const body = pieceDecisionRequestSchema.safeParse(req.body);
    if (!body.success) return refuse(reply, 400, "DONNEES_INVALIDES");
    const a = authOf(req);
    const decision = body.data.decision === "ACCEPTER" ? ("ACCEPTER" as const) : { refaire: body.data.reason };
    const r = await run(a, async (tx) =>
      (await pieceInFolder(tx, req.params.id, req.params.pieceId)) ? decidePiece(tx, req.params.pieceId, decision, { by: a.userId, now: deps.now(), ...(body.data.decision === "ACCEPTER" && body.data.seenSeq ? { seenSeq: body.data.seenSeq } : {}) }) : { error: "INTROUVABLE" as const },
    );
    if ("error" in r) return refuse(reply, PIECE_ERR[r.error] ?? 400, r.error);
    return { ok: true };
  });

  app.get<{ Params: { id: string; fileId: string } }>("/folders/:id/files/:fileId", { config: ADMIN_ONLY }, async (req, reply) => {
    const file = await run(authOf(req), (tx) => readFolderFile(tx, req.params.id, req.params.fileId, store));
    if (!file) return refuse(reply, 404, "INTROUVABLE");
    if (!file.content) return refuse(reply, 410, "FICHIER_EFFACE");
    return reply
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", "sandbox")
      .header("cache-control", "private, no-store")
      .header("content-disposition", fileDisposition(file.label, file.seq, file.mime))
      .type(file.mime)
      .send(file.content);
  });

  // Signer une pièce PDF (tâche 12) : copie du fichier dans « Documents signés », mêmes contrôles qu'à l'import.
  app.post<{ Params: { id: string; fileId: string } }>("/folders/:id/files/:fileId/sign", { config: ADMIN_ONLY }, async (req, reply) => {
    const a = authOf(req);
    const r = await run(a, async (tx): Promise<{ status: number; error: string } | { documentId: string }> => {
      const f = await getFolder(tx, req.params.id);
      const piece = f?.pieces.find((p) => p.files.some((x) => x.id === req.params.fileId));
      if (!f || !piece || piece.status === "RETIREE") return { status: 404, error: "INTROUVABLE" };
      if (f.archivedAt) return { status: 409, error: "DOSSIER_RANGE" };
      const file = await readFolderFile(tx, f.id, req.params.fileId, store);
      if (!file) return { status: 404, error: "INTROUVABLE" };
      if (!file.content) return { status: 410, error: "FICHIER_EFFACE" };
      if (file.mime !== "application/pdf") return { status: 400, error: "FORMAT_REFUSE" };
      if (piece.files.find((x) => x.id === req.params.fileId)?.supersededAt) return { status: 409, error: "FICHIER_REMPLACE" };
      const already = await existingSignCopy(tx, req.params.fileId);
      if (already) return { documentId: already };
      const inspected = await inspectExternalPdf(file.content);
      if (!inspected.ok) return { status: inspected.reason === "TROP_GROS" ? 413 : 400, error: inspected.reason };
      const c = await createExternalDocument(tx, {
        title: piece.label.slice(0, 120),
        clientId: f.clientId,
        pdf: file.content,
        pageCount: inspected.pageCount,
        hasPriorSignature: inspected.hasPriorSignature,
        folderFileId: req.params.fileId,
        by: a.userId,
        now: deps.now(),
      });
      if ("error" in c) return { status: c.error === "PLACE_PLEINE" ? 413 : 404, error: c.error };
      return { documentId: c.id };
    });
    if ("error" in r) return refuse(reply, r.status, r.error);
    return reply.code(201).send(r);
  });

  // Export pour le dirigeant (tâche 11) : récapitulatif + fichiers retenus, archive « stockage » sans compression.
  app.get<{ Params: { id: string } }>("/folders/:id/zip", { config: ADMIN_ONLY }, async (req, reply) => {
    const at = deps.now();
    const out = await run(authOf(req), async (tx) => {
      const f = await getFolder(tx, req.params.id);
      if (!f) return null;
      const [org] = await tx.select({ name: organizations.name, legalName: organizations.legalName, siret: organizations.siret }).from(organizations);
      const territory = await orgTerritory(tx);
      const plan = folderZipPlan(f.pieces, f.title);
      const files: ZipEntry[] = [];
      for (const x of plan.files) {
        const content = await store.get(tx, x.fileId);
        if (content) files.push({ name: x.name, data: content, date: x.receivedAt });
      }
      const summary = await folderSummaryPdf({
        company: { legalName: org?.legalName || org?.name || "", siret: org?.siret ?? null },
        title: f.title,
        clientName: f.clientName,
        territory,
        at,
        rows: plan.summary,
      });
      return { zipName: plan.zipName, zip: storeZip([{ name: "Récapitulatif.pdf", data: summary, date: at }, ...files], TERRITORY_TIMEZONE[territory]) };
    });
    if (!out) return refuse(reply, 404, "INTROUVABLE");
    return reply
      .header("x-content-type-options", "nosniff")
      .header("cache-control", "private, no-store")
      .header("content-disposition", zipDisposition(out.zipName))
      .type("application/zip")
      .send(out.zip);
  });

  app.post<{ Params: { id: string; fileId: string } }>("/folders/:id/files/:fileId/recheck", { config: ADMIN_ONLY }, async (req, reply) => {
    const r = await run(authOf(req), (tx) => recheckFile(tx, req.params.id, req.params.fileId));
    if ("error" in r) return refuse(reply, PIECE_ERR[r.error] ?? 400, r.error);
    // File injoignable : jamais d'erreur à l'écran, le rattrapage (5 min) reprend le fichier.
    await deps.folderEnqueue?.({ orgId: authOf(req).orgId, fileId: req.params.fileId }).catch(() => {});
    return { ok: true };
  });

  app.post<{ Params: { id: string; fileId: string } }>("/folders/:id/files/:fileId/erase", { config: ADMIN_ONLY }, async (req, reply) => {
    const a = authOf(req);
    // Le fichier doit être dans le dossier de l'adresse.
    const inFolder = await run(a, async (tx) => (await readFolderFile(tx, req.params.id, req.params.fileId, { get: async () => null, put: async () => {}, purge: async () => {} })) !== null);
    if (!inFolder) return refuse(reply, 404, "INTROUVABLE");
    const r = await eraseFile(deps.db, { orgId: a.orgId, userId: a.userId }, req.params.fileId, deps.now(), store);
    if ("error" in r) return refuse(reply, PIECE_ERR[r.error] ?? 400, r.error);
    req.log.info({ folderId: req.params.id, fileId: req.params.fileId }, "fichier de dossier effacé");
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>("/folders/:id/archive", { config: ADMIN_ONLY }, async (req, reply) => {
    const r = await run(authOf(req), (tx) => archiveFolder(tx, req.params.id, deps.now()));
    if ("error" in r) return refuse(reply, 404, r.error);
    return { ok: true };
  });

  // ——— Lien de dépôt ———

  /** Nouveau lien (l'ancien est révoqué). Pas de page au nom de n'importe qui : raison sociale et SIRET obligatoires (ADR-021). */
  const newLink = async (tx: Tx, depot: DepotLinkConfig, folderId: string, by: string, now: Date): Promise<{ error: string; status: number } | { id: string; expiresAt: Date }> => {
    const [org] = await tx.select({ legalName: organizations.legalName, siret: organizations.siret }).from(organizations);
    if (!org?.legalName || !org.siret) return { status: 412, error: "IDENTITE_MANQUANTE" };
    const linkId = crypto.randomUUID();
    const expiresAt = new Date(now.getTime() + FOLDER_LIMITS.linkDays * 86_400_000);
    const c = await createFolderLink(tx, { folderId, linkId, tokenSha256: tokenHash(linkToken(depot.secret, linkId)), keyVersion: depot.keyVersion, expiresAt, by, now });
    if ("error" in c) return { status: c.error === "INTROUVABLE" ? 404 : 409, error: c.error };
    return { id: linkId, expiresAt };
  };

  app.post<{ Params: { id: string } }>("/folders/:id/link", { config: ADMIN_ONLY }, async (req, reply) => {
    if (!deps.depot) return refuse(reply, 409, "LIEN_INDISPONIBLE");
    const depot = deps.depot;
    const a = authOf(req);
    const now = deps.now();
    const r = await run(a, (tx) => newLink(tx, depot, req.params.id, a.userId, now));
    if ("error" in r) return refuse(reply, r.status, r.error);
    return reply.code(201).send({ expiresAt: r.expiresAt.toISOString() });
  });

  app.post<{ Params: { id: string } }>("/folders/:id/link/revoke", { config: ADMIN_ONLY }, async (req, reply) => {
    const r = await run(authOf(req), (tx) => revokeFolderLink(tx, req.params.id, deps.now()));
    if ("error" in r) return refuse(reply, 404, r.error);
    return { ok: true };
  });

  /** « Copier le lien » : URL recalculée pour le dirigeant ; la première copie compte comme un premier partage. */
  app.get<{ Params: { id: string } }>("/folders/:id/link", { config: ADMIN_ONLY }, async (req, reply) => {
    if (!deps.depot) return refuse(reply, 409, "LIEN_INDISPONIBLE");
    const depot = deps.depot;
    const now = deps.now();
    const r = await run(authOf(req), async (tx): Promise<{ status: number; error: string } | { url: string; expiresAt: Date }> => {
      const f = await getFolder(tx, req.params.id);
      if (!f || f.archivedAt) return { status: 404, error: "INTROUVABLE" };
      const l = await activeFolderLink(tx, f.id);
      if (!l) return { status: 404, error: "PAS_DE_LIEN" };
      if (l.expiresAt <= now) return { status: 409, error: "LIEN_EXPIRE" };
      const token = linkToken(depot.secret, l.id);
      if (l.keyVersion !== depot.keyVersion || tokenHash(token) !== l.tokenSha256) return { status: 409, error: "LIEN_A_REFAIRE" };
      await markFolderLinkShared(tx, f.id, now);
      return { url: linkUrl(depot.publicUrl, token), expiresAt: l.expiresAt };
    });
    if ("error" in r) return refuse(reply, r.status, r.error);
    return folderLinkDtoSchema.parse({ url: r.url, expiresAt: r.expiresAt.toISOString() });
  });

  // ——— Envoi du lien par email (niveau 2) ———

  const DRAFT_STATUS: Record<string, number> = { INTROUVABLE: 404, DOSSIER_RANGE: 409, RIEN_A_DEMANDER: 409, ENVOI_EN_COURS: 409, LIEN_MANQUANT: 400, CLIENT_ANONYMISE: 409 };

  /** Texte proposé : modèle fixe, adresse de la fiche client, pièces encore à demander, repère du lien. */
  app.get<{ Params: { id: string } }>("/folders/:id/email-draft", { config: ADMIN_ONLY }, async (req, reply) => {
    const a = authOf(req);
    const r = await run(a, (tx) => getDepotEmailDraft(tx, req.params.id, a.userId));
    if ("error" in r) return refuse(reply, DRAFT_STATUS[r.error] ?? 409, r.error);
    return depotEmailDraftSchema.parse(r);
  });

  /**
   * Prépare l'envoi du lien (action à valider, puis 5 s d'annulation). Le lien actif est réutilisé s'il est encore
   * valable ; sinon un nouveau lien est créé dans la même transaction.
   */
  app.post<{ Params: { id: string } }>("/folders/:id/email", { config: ADMIN_ONLY }, async (req, reply) => {
    if (!deps.depot) return refuse(reply, 409, "LIEN_INDISPONIBLE");
    const depot = deps.depot;
    const body = depotEmailRequestSchema.safeParse(req.body);
    if (!body.success) return refuse(reply, 400, "DONNEES_INVALIDES");
    if (linkMarkCount(body.data.text) !== 1) return refuse(reply, 400, "LIEN_MANQUANT");
    const a = authOf(req);
    const now = deps.now();
    const r = await run(a, async (tx): Promise<{ status: number; error: string } | { actionId: string; payloadSha256: string }> => {
      const draft = await getDepotEmailDraft(tx, req.params.id, a.userId);
      if ("error" in draft) return { status: DRAFT_STATUS[draft.error] ?? 409, error: draft.error };
      const active = await activeFolderLink(tx, req.params.id);
      let linkId = active && validLinkUrl(depot, active, now) ? active.id : null;
      if (!linkId) {
        const created = await newLink(tx, depot, req.params.id, a.userId, now);
        if ("error" in created) return created;
        linkId = created.id;
      }
      const p = await prepareDepotEmail(tx, { orgId: a.orgId, userId: a.userId, folderId: req.params.id, linkId, variant: "LIEN", req: body.data });
      // Refus après la création d'un lien : tout est annulé (un envoi déjà validé garde son lien).
      if ("error" in p) throw new Refused(DRAFT_STATUS[p.error] ?? 409, p.error);
      return p;
    }).catch((e: unknown) => {
      if (e instanceof Refused) return { status: e.status, error: e.code };
      throw e;
    });
    if ("error" in r) return refuse(reply, r.status, r.error);
    return reply.code(201).send({ actionId: r.actionId, payloadSha256: r.payloadSha256 });
  });
}
