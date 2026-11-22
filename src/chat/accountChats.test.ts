import { describe, expect, it } from "vitest";
import {
  deriveAccountOwnerKey,
  isProtectedAccountChatName,
  isProtectedDefaultAgentRoute,
  isSameOriginAccountChatRequest,
  isValidAccountChatId,
  normalizeAccountChatTitle
} from "./accountChatIdentity";

describe("account chat identity helpers", () => {
  it("derives one stable opaque owner per Google subject", async () => {
    const first = await deriveAccountOwnerKey("google-subject-a");
    const repeated = await deriveAccountOwnerKey("google-subject-a");
    const other = await deriveAccountOwnerKey("google-subject-b");

    expect(first).toBe(repeated);
    expect(first).not.toBe(other);
    expect(first).not.toContain("google-subject-a");
  });

  it("accepts only server-shaped chat IDs", () => {
    expect(
      isValidAccountChatId("chat_5f76a184-27c1-4fb2-9c30-da192c0aa30e")
    ).toBe(true);
    expect(isValidAccountChatId("chat_guessed")).toBe(false);
    expect(isValidAccountChatId("../../other-user")).toBe(false);
  });

  it("normalizes titles without accepting empty values", () => {
    expect(normalizeAccountChatTitle("  Backend   roles  ")).toBe(
      "Backend roles"
    );
    expect(normalizeAccountChatTitle("   ")).toBeNull();
    expect(normalizeAccountChatTitle(42)).toBeNull();
  });
});

describe("account chat route protection", () => {
  it("rejects direct addressing of protected chat and directory objects", () => {
    expect(isProtectedAccountChatName("account-chat:owner:chat_id")).toBe(true);
    expect(isProtectedAccountChatName("local_user:chat_id")).toBe(false);
    expect(
      isProtectedDefaultAgentRoute(
        "/agents/chat-agent/account-chat%3Aowner%3Achat_id/get-messages"
      )
    ).toBe(true);
    expect(
      isProtectedDefaultAgentRoute(
        "/agents/ChatAgent/account-chat%3Aowner%3Achat_id"
      )
    ).toBe(true);
    expect(
      isProtectedDefaultAgentRoute("/agents/chat-directory/known-owner")
    ).toBe(true);
    expect(
      isProtectedDefaultAgentRoute("/agents/chat-agent/local_user%3Achat_id")
    ).toBe(false);
    expect(
      isProtectedDefaultAgentRoute(
        "/agents/chat-agent/account-chat%3Aowner%3Achat_id%2Fmessages"
      )
    ).toBe(true);
    expect(
      isProtectedDefaultAgentRoute("/agents/chatdirectory/known-owner")
    ).toBe(true);
    expect(isProtectedDefaultAgentRoute("/api/account-chat")).toBe(false);
    expect(isProtectedDefaultAgentRoute("/agents/chat-agent/%E0%A4%A")).toBe(
      true
    );
  });

  it("allows same-origin browser routing and rejects cross-origin routing", () => {
    expect(
      isSameOriginAccountChatRequest(
        new Request("https://aitherpath-workinghelper.com/api/account-chat", {
          headers: { Origin: "https://aitherpath-workinghelper.com" }
        })
      )
    ).toBe(true);
    expect(
      isSameOriginAccountChatRequest(
        new Request("https://aitherpath-workinghelper.com/api/account-chat", {
          headers: { Origin: "https://attacker.example" }
        })
      )
    ).toBe(false);
    expect(
      isSameOriginAccountChatRequest(
        new Request("https://aitherpath-workinghelper.com/api/account-chat", {
          headers: { Origin: "http://aitherpath-workinghelper.com" }
        })
      )
    ).toBe(false);
    expect(
      isSameOriginAccountChatRequest(
        new Request("https://aitherpath-workinghelper.com/api/account-chat", {
          headers: { Origin: "https://aitherpath-workinghelper.com:8443" }
        })
      )
    ).toBe(false);
    expect(
      isSameOriginAccountChatRequest(
        new Request("https://aitherpath-workinghelper.com/api/account-chat")
      )
    ).toBe(true);
  });
});
