import { DurableObject } from "cloudflare:workers";
import { getGoogleIdentity } from "../auth/googleOAuth";
import {
  appendCookies,
  getGoogleSession,
  type GoogleSession
} from "../auth/googleSession";
import {
  ApiError,
  errorJson,
  getRequestId,
  normalizeError,
  successJson
} from "../utils/api";
import {
  ACCOUNT_CHAT_DEFAULT_TITLE,
  deriveAccountOwnerKey,
  isSameOriginAccountChatRequest,
  isValidAccountChatId,
  normalizeAccountChatTitle
} from "./accountChatIdentity";
import {
  clearLegacyChatMigrationCookie,
  createLegacyChatMigrationCookie,
  createLegacyChatMigrationTicket,
  deriveLegacyMigrationKey,
  digestLegacyChatManifest,
  getLegacyChatMigrationTicket,
  isStrictSameOriginRequest,
  LEGACY_CHAT_MIGRATION_MAX_TOTAL_BYTES,
  parseLegacyChatManifestRequest,
  verifyLegacyChatMigrationTicket,
  type LegacyChatManifest,
  type LegacyChatReview
} from "./legacyChatMigration";

const INTERNAL_DIRECTORY_HEADER = "account-chat-directory";
const ENTRY_CHAT_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

type ChatReviewRow = {
  id: string;
  title: string;
  created_at: number;
  updated_at: number;
  is_draft: number;
};

type LegacyMigrationReceiptRow = {
  result_json: string;
};

type LegacyChatMigrationStatus =
  | "imported"
  | "skipped_nonempty"
  | "empty_source";

type LegacyChatMigrationResult = {
  legacyUserId: string;
  imported: number;
  skipped: number;
  empty: number;
  chats: Array<{
    chatId: string;
    status: LegacyChatMigrationStatus;
    messageCount: number;
  }>;
  completedAt: number;
};

export type AccountChatReview = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  isDraft: boolean;
};

type AuthenticatedAccount = {
  memoryOwnerName: string;
  ownerKey: string;
  session: GoogleSession;
};

function toReview(row: ChatReviewRow): AccountChatReview {
  return {
    id: row.id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    isDraft: row.is_draft === 1
  };
}

export class ChatDirectory extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS chat_reviews (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        is_draft INTEGER NOT NULL DEFAULT 0
      )
    `);
    const chatReviewColumns = this.ctx.storage.sql
      .exec<{ name: string }>("PRAGMA table_info(chat_reviews)")
      .toArray();
    if (!chatReviewColumns.some(({ name }) => name === "is_draft")) {
      this.ctx.storage.sql.exec(
        "ALTER TABLE chat_reviews ADD COLUMN is_draft INTEGER NOT NULL DEFAULT 0"
      );
    }
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS chat_review_tombstones (
        id TEXT PRIMARY KEY,
        deleted_at INTEGER NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE INDEX IF NOT EXISTS chat_reviews_updated_at
      ON chat_reviews(updated_at DESC)
    `);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS legacy_chat_migrations (
        migration_key TEXT PRIMARY KEY,
        legacy_user_id TEXT NOT NULL,
        manifest_digest TEXT NOT NULL,
        result_json TEXT NOT NULL,
        completed_at INTEGER NOT NULL
      )
    `);
  }

  /** Worker-internal Durable Object RPC; never exposed through an HTTP route. */
  getLegacyMigrationResult(migrationKey: string) {
    const row = this.ctx.storage.sql
      .exec<LegacyMigrationReceiptRow>(
        `SELECT result_json FROM legacy_chat_migrations WHERE migration_key = ? LIMIT 1`,
        migrationKey
      )
      .toArray()[0];
    if (!row) return null;
    try {
      return JSON.parse(row.result_json) as LegacyChatMigrationResult;
    } catch {
      return null;
    }
  }

  /**
   * Imports only missing directory entries. Existing account chat metadata is
   * authoritative and is never overwritten by browser-local legacy data.
   */
  importLegacyReviews(reviews: LegacyChatReview[]) {
    for (const review of reviews) {
      this.ctx.storage.sql.exec(
        `
          INSERT OR IGNORE INTO chat_reviews (id, title, created_at, updated_at)
          SELECT ?, ?, ?, ?
          WHERE NOT EXISTS (
            SELECT 1 FROM chat_review_tombstones WHERE id = ?
          )
        `,
        review.id,
        review.title,
        review.createdAt,
        review.updatedAt,
        review.id
      );
    }
    return this.listReviews();
  }

  /** Records an immutable receipt so OAuth reloads and retries are idempotent. */
  recordLegacyMigrationResult(
    migrationKey: string,
    legacyUserId: string,
    manifestDigest: string,
    result: LegacyChatMigrationResult
  ) {
    this.ctx.storage.sql.exec(
      `
        INSERT OR IGNORE INTO legacy_chat_migrations (
          migration_key,
          legacy_user_id,
          manifest_digest,
          result_json,
          completed_at
        ) VALUES (?, ?, ?, ?, ?)
      `,
      migrationKey,
      legacyUserId,
      manifestDigest,
      JSON.stringify(result),
      result.completedAt
    );
    return this.getLegacyMigrationResult(migrationKey) || result;
  }

  private listReviews() {
    return this.ctx.storage.sql
      .exec<ChatReviewRow>(`
        SELECT id, title, created_at, updated_at, is_draft
        FROM chat_reviews
        ORDER BY updated_at DESC, created_at DESC
      `)
      .toArray()
      .map(toReview);
  }

  private getReview(chatId: string) {
    const row = this.ctx.storage.sql
      .exec<ChatReviewRow>(
        `
          SELECT id, title, created_at, updated_at, is_draft
          FROM chat_reviews
          WHERE id = ?
          LIMIT 1
        `,
        chatId
      )
      .toArray()[0];
    return row ? toReview(row) : null;
  }

  private createReview(title = ACCOUNT_CHAT_DEFAULT_TITLE) {
    const id = `chat_${crypto.randomUUID()}`;
    const now = Date.now();
    this.ctx.storage.sql.exec(
      `
        INSERT INTO chat_reviews (id, title, created_at, updated_at)
        VALUES (?, ?, ?, ?)
      `,
      id,
      title,
      now,
      now
    );
    return { id, title, createdAt: now, updatedAt: now, isDraft: false };
  }

  private ensureReview(chatId: string, title = ACCOUNT_CHAT_DEFAULT_TITLE) {
    const now = Date.now();
    const wasExplicitlyDeleted =
      this.ctx.storage.sql
        .exec<{ id: string }>(
          `SELECT id FROM chat_review_tombstones WHERE id = ? LIMIT 1`,
          chatId
        )
        .toArray().length > 0;
    if (wasExplicitlyDeleted) return null;

    this.ctx.storage.sql.exec(
      `DELETE FROM chat_reviews WHERE is_draft = 1 AND updated_at < ?`,
      now - ENTRY_CHAT_DRAFT_TTL_MS
    );
    this.ctx.storage.sql.exec(
      `
        INSERT OR IGNORE INTO chat_reviews (
          id,
          title,
          created_at,
          updated_at,
          is_draft
        ) VALUES (?, ?, ?, ?, 1)
      `,
      chatId,
      title,
      now,
      now
    );
    this.ctx.storage.sql.exec(
      `UPDATE chat_reviews SET updated_at = ? WHERE id = ? AND is_draft = 1`,
      now,
      chatId
    );
    return this.getReview(chatId)!;
  }

  private ensureAtLeastOneReview() {
    const reviews = this.listReviews();
    if (reviews.length > 0) return reviews;
    return [this.createReview()];
  }

  override async fetch(request: Request) {
    if (
      request.headers.get("X-WorkingHelper-Internal") !==
      INTERNAL_DIRECTORY_HEADER
    ) {
      return new Response("Not found", { status: 404 });
    }

    const url = new URL(request.url);
    if (url.pathname === "/internal/chats") {
      if (request.method === "GET") {
        return Response.json({ reviews: this.ensureAtLeastOneReview() });
      }
      if (request.method === "POST") {
        const body = (await request.json().catch(() => ({}))) as {
          title?: unknown;
        };
        const review = this.createReview(
          normalizeAccountChatTitle(body.title) || ACCOUNT_CHAT_DEFAULT_TITLE
        );
        return Response.json({
          review,
          reviews: this.listReviews()
        });
      }
      return new Response("Method not allowed", { status: 405 });
    }

    const match = url.pathname.match(/^\/internal\/chats\/([^/]+)$/);
    const chatId = match?.[1] ? decodeURIComponent(match[1]) : null;
    if (!isValidAccountChatId(chatId)) {
      return new Response("Not found", { status: 404 });
    }

    if (request.method === "PUT") {
      const body = (await request.json().catch(() => ({}))) as {
        title?: unknown;
      };
      const review = this.ensureReview(
        chatId!,
        normalizeAccountChatTitle(body.title) || ACCOUNT_CHAT_DEFAULT_TITLE
      );
      if (!review) return new Response("Not found", { status: 404 });
      return Response.json({ review, reviews: this.listReviews() });
    }

    if (request.method === "DELETE") {
      // DELETE is intentionally idempotent: if the first response is lost,
      // retrying must still return a usable directory instead of trapping the
      // browser on a chat that no longer exists.
      this.ctx.storage.sql.exec(
        `
          INSERT INTO chat_review_tombstones (id, deleted_at)
          VALUES (?, ?)
          ON CONFLICT(id) DO UPDATE SET deleted_at = excluded.deleted_at
        `,
        chatId,
        Date.now()
      );
      this.ctx.storage.sql.exec(
        `DELETE FROM chat_reviews WHERE id = ?`,
        chatId
      );
      return Response.json({ reviews: this.ensureAtLeastOneReview() });
    }

    const current = this.getReview(chatId!);
    if (!current) return new Response("Not found", { status: 404 });

    if (request.method === "GET") {
      return Response.json({ review: current });
    }
    if (request.method === "PATCH") {
      const body = (await request.json().catch(() => ({}))) as {
        title?: unknown;
      };
      const title = normalizeAccountChatTitle(body.title) || current.title;
      const updatedAt = Date.now();
      this.ctx.storage.sql.exec(
        `
          UPDATE chat_reviews
          SET title = ?, updated_at = ?, is_draft = 0
          WHERE id = ?
        `,
        title,
        updatedAt,
        chatId
      );
      return Response.json({
        review: { ...current, title, updatedAt, isDraft: false }
      });
    }
    return new Response("Method not allowed", { status: 405 });
  }
}

async function resolveAuthenticatedAccount(
  request: Request,
  env: Env
): Promise<AuthenticatedAccount> {
  const session = await getGoogleSession(request, env);
  if (!session) {
    throw new ApiError(
      "AUTHENTICATION_REQUIRED",
      "Log in with Google to access account chats.",
      401
    );
  }

  const identity = await getGoogleIdentity(session.accessToken);
  if (!identity?.sub) {
    throw new ApiError(
      "REAUTHORIZATION_REQUIRED",
      "Google identity could not be verified. Please log in again.",
      401
    );
  }

  return {
    memoryOwnerName: `google:${identity.sub}`,
    ownerKey: await deriveAccountOwnerKey(identity.sub),
    session
  };
}

function directoryStub(env: Env, ownerKey: string) {
  return env.ChatDirectory.get(env.ChatDirectory.idFromName(ownerKey));
}

async function callDirectory(
  env: Env,
  ownerKey: string,
  path: string,
  init: RequestInit = {}
) {
  const headers = new Headers(init.headers);
  headers.set("X-WorkingHelper-Internal", INTERNAL_DIRECTORY_HEADER);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  return directoryStub(env, ownerKey).fetch(
    new Request(`https://account-chat.internal${path}`, {
      ...init,
      headers
    })
  );
}

async function requireChatMembership(
  env: Env,
  ownerKey: string,
  chatId: string
) {
  const response = await callDirectory(
    env,
    ownerKey,
    `/internal/chats/${encodeURIComponent(chatId)}`
  );
  if (!response.ok) {
    throw new ApiError("VALIDATION_ERROR", "Chat not found.", 404);
  }
}

function accountChatAgent(env: Env, ownerKey: string, chatId: string) {
  const name = `account-chat:${ownerKey}:${chatId}`;
  return env.ChatAgent.get(env.ChatAgent.idFromName(name));
}

function legacyChatAgent(env: Env, legacyUserId: string, chatId: string) {
  const name = `${legacyUserId}:${chatId}`;
  return env.ChatAgent.get(env.ChatAgent.idFromName(name));
}

async function prepareLegacyChatMigration(request: Request, env: Env) {
  if (request.method !== "POST") {
    throw new ApiError("VALIDATION_ERROR", "Method not allowed.", 405);
  }
  if (!isStrictSameOriginRequest(request)) {
    throw new ApiError(
      "AUTHENTICATION_REQUIRED",
      "Cross-origin chat migration requests are not allowed.",
      403
    );
  }
  const manifest = await parseLegacyChatManifestRequest(request);
  const authorization = await createLegacyChatMigrationTicket(
    manifest,
    env.GOOGLE_CLIENT_SECRET
  );
  const response = successJson({
    prepared: true,
    expiresAt: authorization.expiresAt
  });
  response.headers.append(
    "Set-Cookie",
    createLegacyChatMigrationCookie(authorization.ticket)
  );
  return response;
}

async function migrateLegacyChatMessages(
  env: Env,
  account: AuthenticatedAccount,
  manifest: LegacyChatManifest
) {
  const exported: Array<{
    review: LegacyChatReview;
    transcript: string;
    byteLength: number;
    messageCount: number;
  }> = [];
  let totalBytes = 0;

  // Read and validate every source before writing any target. This prevents a
  // late oversized transcript from leaving a needlessly partial migration.
  for (const review of manifest.reviews) {
    const transcript = await legacyChatAgent(
      env,
      manifest.legacyUserId,
      review.id
    ).exportLegacyChatMessages();
    totalBytes += transcript.byteLength;
    if (totalBytes > LEGACY_CHAT_MIGRATION_MAX_TOTAL_BYTES) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "The combined legacy chat history is too large to migrate at once.",
        413
      );
    }
    exported.push({ review, ...transcript });
  }

  const chats: LegacyChatMigrationResult["chats"] = [];
  for (const transcript of exported) {
    const imported = await accountChatAgent(
      env,
      account.ownerKey,
      transcript.review.id
    ).importLegacyChatMessages(transcript.transcript);
    chats.push({
      chatId: transcript.review.id,
      status: imported.status,
      messageCount: imported.messageCount
    });
  }

  const directoryChatIds = new Set(
    chats
      .filter((chat) => chat.status !== "empty_source")
      .map((chat) => chat.chatId)
  );
  await directoryStub(env, account.ownerKey).importLegacyReviews(
    manifest.reviews.filter((review) => directoryChatIds.has(review.id))
  );
  return chats;
}

async function importLegacyChats(
  request: Request,
  env: Env,
  account: AuthenticatedAccount
) {
  if (request.method !== "POST") {
    throw new ApiError("VALIDATION_ERROR", "Method not allowed.", 405);
  }
  if (!isStrictSameOriginRequest(request)) {
    throw new ApiError(
      "AUTHENTICATION_REQUIRED",
      "Cross-origin chat migration requests are not allowed.",
      403
    );
  }

  const ticket = getLegacyChatMigrationTicket(request);
  if (!ticket) {
    // Normal signed-in page reloads call the sync endpoint too. With no signed
    // ticket there is deliberately nothing to import, but this is not an error.
    return appendCookies(
      successJson({ migration: { status: "skipped", reason: "no_ticket" } }),
      account.session.cookies
    );
  }

  const manifest = await parseLegacyChatManifestRequest(request);
  const claims = await verifyLegacyChatMigrationTicket(
    ticket,
    manifest,
    env.GOOGLE_CLIENT_SECRET
  );
  const migrationKey = await deriveLegacyMigrationKey(account.ownerKey, claims);
  const directory = directoryStub(env, account.ownerKey);
  const existing = await directory.getLegacyMigrationResult(migrationKey);
  if (existing) {
    const response = appendCookies(
      successJson({ migration: existing, idempotent: true }),
      account.session.cookies
    );
    response.headers.append("Set-Cookie", clearLegacyChatMigrationCookie());
    return response;
  }

  const chats = await migrateLegacyChatMessages(env, account, manifest);
  const result: LegacyChatMigrationResult = {
    legacyUserId: manifest.legacyUserId,
    imported: chats.filter((chat) => chat.status === "imported").length,
    skipped: chats.filter((chat) => chat.status === "skipped_nonempty").length,
    empty: chats.filter((chat) => chat.status === "empty_source").length,
    chats,
    completedAt: Date.now()
  };
  const recorded = await directory.recordLegacyMigrationResult(
    migrationKey,
    manifest.legacyUserId,
    await digestLegacyChatManifest(manifest),
    result
  );
  const response = appendCookies(
    successJson({ migration: recorded, idempotent: false }),
    account.session.cookies
  );
  response.headers.append("Set-Cookie", clearLegacyChatMigrationCookie());
  return response;
}

function withSessionCookies(response: Response, cookies: string[]) {
  if (cookies.length === 0) return response;
  try {
    return appendCookies(response, cookies);
  } catch {
    // WebSocket upgrade responses cannot always be cloned or mutated. The
    // preceding directory request normally refreshes the browser cookie; a
    // failed header append must not break the established Agent connection.
    return response;
  }
}

async function handleDirectoryApi(
  request: Request,
  env: Env,
  account: AuthenticatedAccount
) {
  const url = new URL(request.url);
  if (url.pathname === "/api/chats") {
    if (request.method !== "GET" && request.method !== "POST") {
      throw new ApiError("VALIDATION_ERROR", "Method not allowed.", 405);
    }
    const body = request.method === "POST" ? await request.text() : undefined;
    const response = await callDirectory(
      env,
      account.ownerKey,
      "/internal/chats",
      {
        method: request.method,
        body
      }
    );
    const data = await response.json();
    return appendCookies(successJson(data), account.session.cookies);
  }

  const match = url.pathname.match(/^\/api\/chats\/([^/]+)$/);
  const chatId = match?.[1] ? decodeURIComponent(match[1]) : null;
  if (!isValidAccountChatId(chatId)) {
    throw new ApiError("VALIDATION_ERROR", "Chat not found.", 404);
  }
  if (!["GET", "PUT", "PATCH", "DELETE"].includes(request.method)) {
    throw new ApiError("VALIDATION_ERROR", "Method not allowed.", 405);
  }
  const body =
    request.method === "PATCH" || request.method === "PUT"
      ? await request.text()
      : undefined;
  const response = await callDirectory(
    env,
    account.ownerKey,
    `/internal/chats/${encodeURIComponent(chatId!)}`,
    { method: request.method, body }
  );
  if (response.status === 404) {
    throw new ApiError("VALIDATION_ERROR", "Chat not found.", 404);
  }
  if (!response.ok) {
    throw new ApiError("STORAGE_ERROR", "Unable to update chats.", 500);
  }
  const data = await response.json();
  return appendCookies(successJson(data), account.session.cookies);
}

async function handleAccountAgentRoute(
  request: Request,
  env: Env,
  account: AuthenticatedAccount
) {
  const url = new URL(request.url);
  const chatId = url.searchParams.get("chatId");
  if (!isValidAccountChatId(chatId)) {
    throw new ApiError("VALIDATION_ERROR", "A valid chat ID is required.", 400);
  }

  if (
    url.pathname === "/api/account-chat/auth-sync" &&
    request.method === "POST"
  ) {
    // This single directory request both verifies membership and promotes the
    // page-start draft. Durable Object request serialization makes the check
    // and promotion atomic with respect to deletion and stale-draft cleanup.
    const promotionResponse = await callDirectory(
      env,
      account.ownerKey,
      `/internal/chats/${encodeURIComponent(chatId!)}`,
      { method: "PATCH", body: JSON.stringify({}) }
    );
    if (promotionResponse.status === 404) {
      throw new ApiError("VALIDATION_ERROR", "Chat not found.", 404);
    }
    if (!promotionResponse.ok) {
      throw new ApiError("STORAGE_ERROR", "Unable to prepare this chat.", 500);
    }
    const agent = accountChatAgent(env, account.ownerKey, chatId!);
    const syncUrl = new URL(request.url);
    syncUrl.pathname = "/internal/auth-sync";
    const response = await agent.fetch(
      new Request(syncUrl.toString(), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: request.headers.get("Cookie") || "",
          "X-WorkingHelper-Internal": "auth-sync",
          "X-WorkingHelper-Verified-Owner": account.memoryOwnerName
        },
        body: JSON.stringify({})
      })
    );
    return withSessionCookies(response, account.session.cookies);
  }

  await requireChatMembership(env, account.ownerKey, chatId!);
  const agent = accountChatAgent(env, account.ownerKey, chatId!);
  return withSessionCookies(
    await agent.fetch(request),
    account.session.cookies
  );
}

/**
 * Authenticated chat routing. The browser supplies only a validated random
 * chat ID; the Google subject and Durable Object owner are resolved from
 * verified HttpOnly OAuth cookies on every request. PUT creation stays scoped
 * to that owner and is idempotent for reliable page-start retries.
 */
export async function handleAccountChatRoutes(
  request: Request,
  env: Env
): Promise<Response | null> {
  const url = new URL(request.url);
  const isMigrationPrepareRoute =
    url.pathname === "/api/chat-migration/prepare";
  const isMigrationImportRoute = url.pathname === "/api/chats/import-legacy";
  const isDirectoryRoute =
    url.pathname === "/api/chats" || url.pathname.startsWith("/api/chats/");
  const isAgentRoute =
    url.pathname === "/api/account-chat" ||
    url.pathname.startsWith("/api/account-chat/");
  if (!isMigrationPrepareRoute && !isDirectoryRoute && !isAgentRoute) {
    return null;
  }

  const requestId = getRequestId(request);
  try {
    if (isMigrationPrepareRoute) {
      return await prepareLegacyChatMigration(request, env);
    }
    if (!isSameOriginAccountChatRequest(request)) {
      throw new ApiError(
        "AUTHENTICATION_REQUIRED",
        "Cross-origin account chat requests are not allowed.",
        403
      );
    }
    const account = await resolveAuthenticatedAccount(request, env);
    if (isMigrationImportRoute) {
      return await importLegacyChats(request, env, account);
    }
    return isDirectoryRoute
      ? await handleDirectoryApi(request, env, account)
      : await handleAccountAgentRoute(request, env, account);
  } catch (error) {
    return errorJson(normalizeError(error), requestId);
  }
}
