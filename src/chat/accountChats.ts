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

const INTERNAL_DIRECTORY_HEADER = "account-chat-directory";

type ChatReviewRow = {
  id: string;
  title: string;
  created_at: number;
  updated_at: number;
};

export type AccountChatReview = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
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
    updatedAt: row.updated_at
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
        updated_at INTEGER NOT NULL
      )
    `);
    this.ctx.storage.sql.exec(`
      CREATE INDEX IF NOT EXISTS chat_reviews_updated_at
      ON chat_reviews(updated_at DESC)
    `);
  }

  private listReviews() {
    return this.ctx.storage.sql
      .exec<ChatReviewRow>(`
        SELECT id, title, created_at, updated_at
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
          SELECT id, title, created_at, updated_at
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
    return { id, title, createdAt: now, updatedAt: now };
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
        return Response.json({
          review: this.createReview(
            normalizeAccountChatTitle(body.title) || ACCOUNT_CHAT_DEFAULT_TITLE
          )
        });
      }
      return new Response("Method not allowed", { status: 405 });
    }

    const match = url.pathname.match(/^\/internal\/chats\/([^/]+)$/);
    const chatId = match?.[1] ? decodeURIComponent(match[1]) : null;
    if (!isValidAccountChatId(chatId)) {
      return new Response("Not found", { status: 404 });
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
        `UPDATE chat_reviews SET title = ?, updated_at = ? WHERE id = ?`,
        title,
        updatedAt,
        chatId
      );
      return Response.json({
        review: { ...current, title, updatedAt }
      });
    }
    if (request.method === "DELETE") {
      this.ctx.storage.sql.exec(
        `DELETE FROM chat_reviews WHERE id = ?`,
        chatId
      );
      return Response.json({ reviews: this.ensureAtLeastOneReview() });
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
  if (!["GET", "PATCH", "DELETE"].includes(request.method)) {
    throw new ApiError("VALIDATION_ERROR", "Method not allowed.", 405);
  }
  const body = request.method === "PATCH" ? await request.text() : undefined;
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
  await requireChatMembership(env, account.ownerKey, chatId!);
  const agent = accountChatAgent(env, account.ownerKey, chatId!);

  if (
    url.pathname === "/api/account-chat/auth-sync" &&
    request.method === "POST"
  ) {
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

  return withSessionCookies(
    await agent.fetch(request),
    account.session.cookies
  );
}

/**
 * Authenticated chat routing. The browser supplies only a server-issued chat
 * ID; the Google subject and Durable Object owner are resolved from verified
 * HttpOnly OAuth cookies on every request.
 */
export async function handleAccountChatRoutes(
  request: Request,
  env: Env
): Promise<Response | null> {
  const url = new URL(request.url);
  const isDirectoryRoute =
    url.pathname === "/api/chats" || url.pathname.startsWith("/api/chats/");
  const isAgentRoute =
    url.pathname === "/api/account-chat" ||
    url.pathname.startsWith("/api/account-chat/");
  if (!isDirectoryRoute && !isAgentRoute) return null;

  const requestId = getRequestId(request);
  try {
    if (!isSameOriginAccountChatRequest(request)) {
      throw new ApiError(
        "AUTHENTICATION_REQUIRED",
        "Cross-origin account chat requests are not allowed.",
        403
      );
    }
    const account = await resolveAuthenticatedAccount(request, env);
    return isDirectoryRoute
      ? await handleDirectoryApi(request, env, account)
      : await handleAccountAgentRoute(request, env, account);
  } catch (error) {
    return errorJson(normalizeError(error), requestId);
  }
}
