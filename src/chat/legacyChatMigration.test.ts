import { describe, expect, it } from "vitest";
import { ApiError } from "../utils/api";
import {
  LEGACY_CHAT_MIGRATION_COOKIE,
  LEGACY_CHAT_MIGRATION_MAX_CHAT_BYTES,
  LEGACY_CHAT_MIGRATION_MAX_MANIFEST_BYTES,
  LEGACY_CHAT_MIGRATION_MAX_MESSAGES,
  LEGACY_CHAT_MIGRATION_MAX_REVIEWS,
  LEGACY_CHAT_MIGRATION_TTL_MS,
  clearLegacyChatMigrationCookie,
  createLegacyChatMigrationCookie,
  createLegacyChatMigrationTicket,
  deriveLegacyMigrationKey,
  getLegacyChatMigrationTicket,
  isStrictSameOriginRequest,
  normalizeLegacyChatManifest,
  parseLegacyChatManifestRequest,
  sanitizeLegacyChatMessages,
  verifyLegacyChatMigrationTicket,
  type LegacyChatManifest
} from "./legacyChatMigration";

const LEGACY_USER_ID = "local_user_5f76a184-27c1-4fb2-9c30-da192c0aa30e";
const CHAT_ID = "chat_4f27a184-27c1-4fb2-9c30-da192c0aa30e";
const SECRET = "test-only-chat-migration-secret";

function manifest(): LegacyChatManifest {
  return {
    legacyUserId: LEGACY_USER_ID,
    reviews: [
      {
        id: CHAT_ID,
        title: "Backend roles",
        createdAt: 1_000,
        updatedAt: 2_000
      }
    ]
  };
}

async function expectApiError(
  operation: Promise<unknown> | (() => unknown),
  code: string,
  status: number
) {
  try {
    if (typeof operation === "function") operation();
    else await operation;
    throw new Error("Expected an ApiError.");
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe(code);
    expect((error as ApiError).status).toBe(status);
  }
}

describe("legacy chat manifest validation", () => {
  it("allows an empty legacy directory without inventing a chat", () => {
    expect(
      normalizeLegacyChatManifest({
        legacyUserId: LEGACY_USER_ID,
        reviews: []
      })
    ).toEqual({ legacyUserId: LEGACY_USER_ID, reviews: [] });
  });

  it("requires an explicit exact Origin for migration POST requests", () => {
    expect(
      isStrictSameOriginRequest(
        new Request(
          "https://aitherpath-workinghelper.com/api/chat-migration/prepare",
          {
            headers: { Origin: "https://aitherpath-workinghelper.com" }
          }
        )
      )
    ).toBe(true);
    expect(
      isStrictSameOriginRequest(
        new Request(
          "https://aitherpath-workinghelper.com/api/chat-migration/prepare"
        )
      )
    ).toBe(false);
    expect(
      isStrictSameOriginRequest(
        new Request(
          "https://aitherpath-workinghelper.com/api/chat-migration/prepare",
          {
            headers: {
              Origin: "https://aitherpath-workinghelper.com.attacker.example"
            }
          }
        )
      )
    ).toBe(false);
  });

  it("normalizes titles and timestamps into a stable signed manifest", () => {
    expect(
      normalizeLegacyChatManifest({
        legacyUserId: LEGACY_USER_ID,
        reviews: [
          {
            id: CHAT_ID,
            title: "  Backend   roles  ",
            createdAt: -1,
            updatedAt: 0
          }
        ]
      })
    ).toEqual({
      legacyUserId: LEGACY_USER_ID,
      reviews: [
        {
          id: CHAT_ID,
          title: "Backend roles",
          createdAt: 1,
          updatedAt: 1
        }
      ]
    });
  });

  it("rejects guessed owners, duplicate chat IDs, and oversized directories", async () => {
    await expectApiError(
      () =>
        normalizeLegacyChatManifest({
          legacyUserId: "local_user_guessed",
          reviews: []
        }),
      "VALIDATION_ERROR",
      400
    );
    await expectApiError(
      () =>
        normalizeLegacyChatManifest({
          legacyUserId: LEGACY_USER_ID,
          reviews: [manifest().reviews[0], manifest().reviews[0]]
        }),
      "VALIDATION_ERROR",
      400
    );
    await expectApiError(
      () =>
        normalizeLegacyChatManifest({
          legacyUserId: LEGACY_USER_ID,
          reviews: Array.from(
            { length: LEGACY_CHAT_MIGRATION_MAX_REVIEWS + 1 },
            (_, index) => ({
              id: `chat_00000000-0000-4000-8000-${index
                .toString()
                .padStart(12, "0")}`,
              title: "Chat",
              createdAt: index + 1,
              updatedAt: index + 1
            })
          )
        }),
      "VALIDATION_ERROR",
      400
    );
  });

  it("enforces both declared and actual UTF-8 request size", async () => {
    await expectApiError(
      parseLegacyChatManifestRequest(
        new Request(
          "https://aitherpath-workinghelper.com/api/chat-migration/prepare",
          {
            method: "POST",
            headers: {
              "Content-Length": String(
                LEGACY_CHAT_MIGRATION_MAX_MANIFEST_BYTES + 1
              )
            },
            body: "{}"
          }
        )
      ),
      "VALIDATION_ERROR",
      413
    );
    await expectApiError(
      parseLegacyChatManifestRequest(
        new Request(
          "https://aitherpath-workinghelper.com/api/chat-migration/prepare",
          {
            method: "POST",
            body: `{"padding":"${"界".repeat(
              LEGACY_CHAT_MIGRATION_MAX_MANIFEST_BYTES
            )}"}`
          }
        )
      ),
      "VALIDATION_ERROR",
      413
    );
  });
});

describe("legacy chat migration tickets", () => {
  it("binds an unexpired ticket to the exact normalized manifest", async () => {
    const now = 1_700_000_000_000;
    const source = manifest();
    const created = await createLegacyChatMigrationTicket(source, SECRET, now);
    const claims = await verifyLegacyChatMigrationTicket(
      created.ticket,
      source,
      SECRET,
      now + 1
    );

    expect(claims.legacyUserId).toBe(LEGACY_USER_ID);
    expect(claims.expiresAt).toBe(now + LEGACY_CHAT_MIGRATION_TTL_MS);
    expect(claims.manifestDigest).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("rejects a tampered manifest, signature, or signing secret", async () => {
    const now = 1_700_000_000_000;
    const source = manifest();
    const { ticket } = await createLegacyChatMigrationTicket(
      source,
      SECRET,
      now
    );
    const changedManifest = {
      ...source,
      reviews: [{ ...source.reviews[0], title: "Injected title" }]
    };
    await expectApiError(
      verifyLegacyChatMigrationTicket(ticket, changedManifest, SECRET, now + 1),
      "AUTHENTICATION_REQUIRED",
      401
    );

    const [encodedClaims, signature] = ticket.split(".");
    const replacement = encodedClaims.endsWith("A") ? "B" : "A";
    const tamperedTicket = `${encodedClaims.slice(0, -1)}${replacement}.${signature}`;
    await expectApiError(
      verifyLegacyChatMigrationTicket(tamperedTicket, source, SECRET, now + 1),
      "AUTHENTICATION_REQUIRED",
      401
    );
    await expectApiError(
      verifyLegacyChatMigrationTicket(
        ticket,
        source,
        "different-secret",
        now + 1
      ),
      "AUTHENTICATION_REQUIRED",
      401
    );
    await expectApiError(
      verifyLegacyChatMigrationTicket("A.A", source, SECRET, now + 1),
      "AUTHENTICATION_REQUIRED",
      401
    );
  });

  it("expires at the exact TTL boundary", async () => {
    const now = 1_700_000_000_000;
    const source = manifest();
    const { ticket, expiresAt } = await createLegacyChatMigrationTicket(
      source,
      SECRET,
      now
    );
    await expectApiError(
      verifyLegacyChatMigrationTicket(ticket, source, SECRET, expiresAt),
      "AUTHENTICATION_REQUIRED",
      401
    );
  });

  it("creates an HttpOnly cookie and derives owner-scoped idempotency keys", async () => {
    const source = manifest();
    const { ticket } = await createLegacyChatMigrationTicket(source, SECRET, 1);
    const cookie = createLegacyChatMigrationCookie(ticket, 60);

    expect(cookie).toContain(`${LEGACY_CHAT_MIGRATION_COOKIE}=${ticket}`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Max-Age=60");
    expect(clearLegacyChatMigrationCookie()).toContain("Max-Age=0");
    expect(
      getLegacyChatMigrationTicket(
        new Request("https://aitherpath-workinghelper.com", {
          headers: { Cookie: `other=value; ${cookie}` }
        })
      )
    ).toBe(ticket);

    const claims = await verifyLegacyChatMigrationTicket(
      ticket,
      source,
      SECRET,
      2
    );
    const first = await deriveLegacyMigrationKey("owner-a", claims);
    expect(await deriveLegacyMigrationKey("owner-a", claims)).toBe(first);
    expect(await deriveLegacyMigrationKey("owner-b", claims)).not.toBe(first);
  });
});

describe("legacy transcript sanitizer", () => {
  it("returns a detached JSON-only transcript and its UTF-8 size", () => {
    const source = [
      {
        id: "message-1",
        role: "user",
        parts: [{ type: "text", text: "你好 backend" }],
        ignored: undefined
      },
      {
        id: "message-2",
        role: "assistant",
        parts: [{ type: "text", text: "Saved" }]
      }
    ];
    const result = sanitizeLegacyChatMessages(source);

    expect(result.messages).toEqual(JSON.parse(JSON.stringify(source)));
    expect(result.messages).not.toBe(source);
    expect(result.byteLength).toBe(
      new TextEncoder().encode(JSON.stringify(source)).byteLength
    );
  });

  it("rejects excessive message counts and serialized bytes", async () => {
    await expectApiError(
      () =>
        sanitizeLegacyChatMessages(
          Array.from(
            { length: LEGACY_CHAT_MIGRATION_MAX_MESSAGES + 1 },
            (_, index) => ({
              id: `message-${index}`,
              role: "user",
              parts: [{ type: "text", text: "x" }]
            })
          )
        ),
      "VALIDATION_ERROR",
      413
    );
    await expectApiError(
      () =>
        sanitizeLegacyChatMessages([
          {
            id: "message-large",
            role: "user",
            parts: [
              {
                type: "text",
                text: "x".repeat(LEGACY_CHAT_MIGRATION_MAX_CHAT_BYTES)
              }
            ]
          }
        ]),
      "VALIDATION_ERROR",
      413
    );
  });

  it("rejects malformed, cyclic, and unsupported top-level messages", async () => {
    await expectApiError(
      () => sanitizeLegacyChatMessages([{ role: "user", parts: [] }]),
      "STORAGE_ERROR",
      500
    );
    await expectApiError(
      () =>
        sanitizeLegacyChatMessages([
          { id: "message", role: "developer", parts: [] }
        ]),
      "STORAGE_ERROR",
      500
    );
    await expectApiError(
      () =>
        sanitizeLegacyChatMessages([
          { id: "message", role: "user", parts: [null] }
        ]),
      "STORAGE_ERROR",
      500
    );
    await expectApiError(
      () =>
        sanitizeLegacyChatMessages([
          { id: "message", role: "user", parts: [{}] }
        ]),
      "STORAGE_ERROR",
      500
    );

    const cyclic: {
      id: string;
      role: string;
      parts: unknown[];
      self?: unknown;
    } = { id: "message", role: "user", parts: [] };
    cyclic.self = cyclic;
    await expectApiError(
      () => sanitizeLegacyChatMessages([cyclic]),
      "STORAGE_ERROR",
      500
    );
  });
});
