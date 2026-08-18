import type { UIMessage } from "ai";
import {
  isValidAccountChatId,
  normalizeAccountChatTitle
} from "./accountChatIdentity";
import { ApiError } from "../utils/api";

export const LEGACY_CHAT_MIGRATION_COOKIE =
  "workinghelper_legacy_chat_migration";
export const LEGACY_CHAT_MIGRATION_TTL_MS = 10 * 60 * 1000;
export const LEGACY_CHAT_MIGRATION_MAX_REVIEWS = 30;
export const LEGACY_CHAT_MIGRATION_MAX_MANIFEST_BYTES = 24 * 1024;
export const LEGACY_CHAT_MIGRATION_MAX_MESSAGES = 100;
export const LEGACY_CHAT_MIGRATION_MAX_CHAT_BYTES = 768 * 1024;
export const LEGACY_CHAT_MIGRATION_MAX_TOTAL_BYTES = 4 * 1024 * 1024;

const LEGACY_USER_ID_PATTERN =
  /^local_user_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TICKET_AUDIENCE = "legacy-chat-migration";

export type LegacyChatReview = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
};

export type LegacyChatManifest = {
  legacyUserId: string;
  reviews: LegacyChatReview[];
};

export type LegacyChatMigrationTicketClaims = {
  version: 1;
  audience: typeof TICKET_AUDIENCE;
  nonce: string;
  legacyUserId: string;
  manifestDigest: string;
  expiresAt: number;
};

function byteLength(value: string) {
  return new TextEncoder().encode(value).byteLength;
}

function normalizeTimestamp(value: unknown, fallback: number) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : fallback;
}

function base64UrlEncode(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function base64UrlDecode(value: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) {
    throw new ApiError(
      "AUTHENTICATION_REQUIRED",
      "The chat migration authorization is invalid.",
      401
    );
  }
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, "="));
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    throw new ApiError(
      "AUTHENTICATION_REQUIRED",
      "The chat migration authorization is invalid.",
      401
    );
  }
}

async function sha256Base64Url(value: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return base64UrlEncode(new Uint8Array(digest));
}

async function hmacKey(secret: string) {
  if (!secret) {
    throw new ApiError(
      "INTERNAL_ERROR",
      "Chat migration is not configured.",
      500
    );
  }
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

export function isStrictSameOriginRequest(request: Request) {
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

export function normalizeLegacyChatManifest(
  value: unknown
): LegacyChatManifest {
  if (!value || typeof value !== "object") {
    throw new ApiError(
      "VALIDATION_ERROR",
      "A legacy chat manifest is required.",
      400
    );
  }

  const input = value as {
    legacyUserId?: unknown;
    reviews?: unknown;
  };
  if (
    typeof input.legacyUserId !== "string" ||
    !LEGACY_USER_ID_PATTERN.test(input.legacyUserId)
  ) {
    throw new ApiError(
      "VALIDATION_ERROR",
      "The anonymous chat owner is invalid.",
      400
    );
  }
  if (!Array.isArray(input.reviews)) {
    throw new ApiError(
      "VALIDATION_ERROR",
      "The legacy chat directory is invalid.",
      400
    );
  }
  if (input.reviews.length > LEGACY_CHAT_MIGRATION_MAX_REVIEWS) {
    throw new ApiError(
      "VALIDATION_ERROR",
      `At most ${LEGACY_CHAT_MIGRATION_MAX_REVIEWS} chats can be migrated at once.`,
      400
    );
  }

  const seen = new Set<string>();
  const normalizedReviews = input.reviews.map((review, index) => {
    if (!review || typeof review !== "object") {
      throw new ApiError(
        "VALIDATION_ERROR",
        "A legacy chat entry is invalid.",
        400
      );
    }
    const row = review as {
      id?: unknown;
      title?: unknown;
      createdAt?: unknown;
      updatedAt?: unknown;
    };
    if (typeof row.id !== "string" || !isValidAccountChatId(row.id)) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "A legacy chat ID is invalid.",
        400
      );
    }
    if (seen.has(row.id)) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "The legacy chat directory contains duplicate IDs.",
        400
      );
    }
    seen.add(row.id);
    const fallback = index + 1;
    const createdAt = normalizeTimestamp(row.createdAt, fallback);
    const updatedAt = Math.max(
      createdAt,
      normalizeTimestamp(row.updatedAt, createdAt)
    );
    return {
      id: row.id,
      title: normalizeAccountChatTitle(row.title) || "New chat",
      createdAt,
      updatedAt
    };
  });

  const manifest = {
    legacyUserId: input.legacyUserId,
    reviews: normalizedReviews
  };
  if (
    byteLength(JSON.stringify(manifest)) >
    LEGACY_CHAT_MIGRATION_MAX_MANIFEST_BYTES
  ) {
    throw new ApiError(
      "VALIDATION_ERROR",
      "The legacy chat manifest is too large.",
      413
    );
  }
  return manifest;
}

export async function parseLegacyChatManifestRequest(request: Request) {
  const declaredLength = Number(request.headers.get("Content-Length") || "0");
  if (declaredLength > LEGACY_CHAT_MIGRATION_MAX_MANIFEST_BYTES) {
    throw new ApiError(
      "VALIDATION_ERROR",
      "The legacy chat manifest is too large.",
      413
    );
  }
  const text = await request.text();
  if (byteLength(text) > LEGACY_CHAT_MIGRATION_MAX_MANIFEST_BYTES) {
    throw new ApiError(
      "VALIDATION_ERROR",
      "The legacy chat manifest is too large.",
      413
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ApiError(
      "VALIDATION_ERROR",
      "The legacy chat manifest is invalid JSON.",
      400
    );
  }
  return normalizeLegacyChatManifest(value);
}

export function serializeLegacyChatManifest(manifest: LegacyChatManifest) {
  return JSON.stringify(manifest);
}

export async function digestLegacyChatManifest(manifest: LegacyChatManifest) {
  return sha256Base64Url(serializeLegacyChatManifest(manifest));
}

export async function createLegacyChatMigrationTicket(
  manifest: LegacyChatManifest,
  secret: string,
  now = Date.now()
) {
  const claims: LegacyChatMigrationTicketClaims = {
    version: 1,
    audience: TICKET_AUDIENCE,
    nonce: crypto.randomUUID(),
    legacyUserId: manifest.legacyUserId,
    manifestDigest: await digestLegacyChatManifest(manifest),
    expiresAt: now + LEGACY_CHAT_MIGRATION_TTL_MS
  };
  const encodedClaims = base64UrlEncode(
    new TextEncoder().encode(JSON.stringify(claims))
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(secret),
    new TextEncoder().encode(encodedClaims)
  );
  return {
    ticket: `${encodedClaims}.${base64UrlEncode(new Uint8Array(signature))}`,
    expiresAt: claims.expiresAt
  };
}

export async function verifyLegacyChatMigrationTicket(
  ticket: string,
  manifest: LegacyChatManifest,
  secret: string,
  now = Date.now()
) {
  const parts = ticket.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new ApiError(
      "AUTHENTICATION_REQUIRED",
      "The chat migration authorization is invalid.",
      401
    );
  }
  const valid = await crypto.subtle.verify(
    "HMAC",
    await hmacKey(secret),
    base64UrlDecode(parts[1]),
    new TextEncoder().encode(parts[0])
  );
  if (!valid) {
    throw new ApiError(
      "AUTHENTICATION_REQUIRED",
      "The chat migration authorization is invalid.",
      401
    );
  }

  let claims: LegacyChatMigrationTicketClaims;
  try {
    claims = JSON.parse(
      new TextDecoder().decode(base64UrlDecode(parts[0]))
    ) as LegacyChatMigrationTicketClaims;
  } catch {
    throw new ApiError(
      "AUTHENTICATION_REQUIRED",
      "The chat migration authorization is invalid.",
      401
    );
  }
  const expectedDigest = await digestLegacyChatManifest(manifest);
  if (
    claims.version !== 1 ||
    claims.audience !== TICKET_AUDIENCE ||
    typeof claims.nonce !== "string" ||
    !claims.nonce ||
    claims.legacyUserId !== manifest.legacyUserId ||
    claims.manifestDigest !== expectedDigest ||
    !Number.isSafeInteger(claims.expiresAt) ||
    claims.expiresAt <= now
  ) {
    throw new ApiError(
      "AUTHENTICATION_REQUIRED",
      claims.expiresAt <= now
        ? "The chat migration authorization expired. Log in again to retry."
        : "The chat migration authorization does not match this browser.",
      401
    );
  }
  return claims;
}

export function createLegacyChatMigrationCookie(
  ticket: string,
  maxAgeSeconds = Math.floor(LEGACY_CHAT_MIGRATION_TTL_MS / 1000)
) {
  return `${LEGACY_CHAT_MIGRATION_COOKIE}=${ticket}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

export function clearLegacyChatMigrationCookie() {
  return `${LEGACY_CHAT_MIGRATION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

export function getLegacyChatMigrationTicket(request: Request) {
  const cookies = request.headers.get("Cookie") || "";
  for (const entry of cookies.split(";")) {
    const separator = entry.indexOf("=");
    if (separator < 0) continue;
    if (entry.slice(0, separator).trim() === LEGACY_CHAT_MIGRATION_COOKIE) {
      return entry.slice(separator + 1).trim() || null;
    }
  }
  return null;
}

export async function deriveLegacyMigrationKey(
  ownerKey: string,
  claims: Pick<LegacyChatMigrationTicketClaims, "nonce" | "manifestDigest">
) {
  return sha256Base64Url(
    `${ownerKey}\n${claims.nonce}\n${claims.manifestDigest}`
  );
}

export function sanitizeLegacyChatMessages(value: unknown): {
  messages: UIMessage[];
  byteLength: number;
} {
  if (!Array.isArray(value)) {
    throw new ApiError(
      "STORAGE_ERROR",
      "A legacy chat transcript is invalid.",
      500
    );
  }
  if (value.length > LEGACY_CHAT_MIGRATION_MAX_MESSAGES) {
    throw new ApiError(
      "VALIDATION_ERROR",
      `A legacy chat exceeds the ${LEGACY_CHAT_MIGRATION_MAX_MESSAGES}-message migration limit.`,
      413
    );
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new ApiError(
      "STORAGE_ERROR",
      "A legacy chat transcript could not be serialized.",
      500
    );
  }
  const serializedBytes = byteLength(serialized);
  if (serializedBytes > LEGACY_CHAT_MIGRATION_MAX_CHAT_BYTES) {
    throw new ApiError(
      "VALIDATION_ERROR",
      "A legacy chat transcript is too large to migrate.",
      413
    );
  }
  for (const message of value) {
    if (!message || typeof message !== "object") {
      throw new ApiError(
        "STORAGE_ERROR",
        "A legacy chat transcript contains an invalid message.",
        500
      );
    }
    const candidate = message as {
      id?: unknown;
      role?: unknown;
      parts?: unknown;
    };
    if (
      typeof candidate.id !== "string" ||
      !candidate.id ||
      candidate.id.length > 256 ||
      !["system", "user", "assistant"].includes(String(candidate.role)) ||
      !Array.isArray(candidate.parts) ||
      candidate.parts.some((part) => {
        if (!part || typeof part !== "object") return true;
        const type = (part as { type?: unknown }).type;
        return typeof type !== "string" || !type || type.length > 128;
      })
    ) {
      throw new ApiError(
        "STORAGE_ERROR",
        "A legacy chat transcript contains an invalid message.",
        500
      );
    }
  }
  return {
    messages: JSON.parse(serialized) as UIMessage[],
    byteLength: serializedBytes
  };
}
