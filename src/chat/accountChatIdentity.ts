export const ACCOUNT_CHAT_DEFAULT_TITLE = "New chat";
const MAX_TITLE_LENGTH = 120;
const CHAT_ID_PATTERN =
  /^chat_[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidAccountChatId(value: string | null | undefined) {
  return Boolean(value && CHAT_ID_PATTERN.test(value));
}

export function normalizeAccountChatTitle(value: unknown) {
  if (typeof value !== "string") return null;
  const title = value.replace(/\s+/g, " ").trim();
  if (!title) return null;
  return title.slice(0, MAX_TITLE_LENGTH);
}

export function isProtectedAccountChatName(value: string | null | undefined) {
  return Boolean(value?.startsWith("account-chat:"));
}

/**
 * Blocks callers from bypassing the authenticated custom route and addressing
 * an account-owned ChatAgent or the directory Durable Object directly.
 */
export function isProtectedDefaultAgentRoute(pathname: string) {
  const match = pathname.match(/^\/agents\/([^/]+)\/([^/]+)(?:\/|$)/i);
  if (!match) return false;

  let agentType: string;
  let instanceName: string;
  try {
    agentType = decodeURIComponent(match[1]).toLowerCase();
    instanceName = decodeURIComponent(match[2]);
  } catch {
    return true;
  }

  if (agentType === "chat-directory" || agentType === "chatdirectory") {
    return true;
  }
  return (
    (agentType === "chat-agent" || agentType === "chatagent") &&
    isProtectedAccountChatName(instanceName)
  );
}

export function isSameOriginAccountChatRequest(request: Request) {
  const origin = request.headers.get("Origin");
  if (!origin) return true;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

export async function deriveAccountOwnerKey(googleSubject: string) {
  const bytes = new TextEncoder().encode(googleSubject);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
  return `google_${hex}`;
}
