import {
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type RefObject
} from "react";
import { useAgent } from "agents/react";
import { useAgentChat } from "@cloudflare/ai-chat/react";
import { getToolName, isToolUIPart, type UIMessage } from "ai";
import type { ChatAgent } from "./server";
import {
  Badge,
  Button,
  Empty,
  InputArea,
  Surface,
  Text
} from "@cloudflare/kumo";
import { Streamdown } from "streamdown";
import { code } from "@streamdown/code";
import { ApplicationInterruptPanel } from "./applications/ApplicationInterruptPanel";
import {
  activateFreshAccountChat,
  beginFreshBrowserChatSession,
  mergeBrowserChatReviews,
  visibleAccountChatReviews,
  type BrowserChatDeletion,
  type BrowserChatReview as ChatReview
} from "./chat/browserChatSession";
import {
  autoApplicationPrompt,
  directApplicationPrompt,
  jobEvaluationPrompt,
  parseJobToolResult,
  recommendedApplicationPrompt,
  type JobResultCard
} from "./jobs/toolResultCards";
import {
  PaperPlaneRightIcon,
  StopIcon,
  TrashIcon,
  PlusIcon,
  GearIcon,
  ChatCircleDotsIcon,
  CircleIcon,
  MoonIcon,
  SunIcon,
  XIcon,
  PaperclipIcon,
  ImageIcon,
  PencilSimpleIcon,
  CheckIcon,
  ListIcon,
  BriefcaseIcon,
  ArrowRightIcon,
  UploadSimpleIcon,
  LinkedinLogoIcon,
  GoogleLogoIcon,
  ClockCounterClockwiseIcon,
  SparkleIcon,
  SignOutIcon,
  CheckCircleIcon
} from "@phosphor-icons/react";

// Image attachments are optional, but the helper keeps the message format small and predictable.

const CHAT_REVIEW_LIMIT = 30;
const USER_ID_KEY = "workinghelper_user_id";
const CHAT_DELETION_STORAGE_PREFIX = "workinghelper_chat_deletions_";
const CHAT_MIGRATION_PENDING_PREFIX = "workinghelper_chat_migration_pending_";
const CHAT_MIGRATION_COMPLETE_PREFIX = "workinghelper_chat_migration_complete_";

type AccountChatsPayload = {
  success?: boolean;
  data?: {
    review?: ChatReview;
    reviews?: ChatReview[];
  };
  error?: { message?: string };
};

type GmailStatus = {
  configured: boolean;
  connected: boolean;
  email?: string;
  placeholderEmail?: string;
};

type AccountSyncState = "idle" | "syncing" | "synced" | "error";

type LegacyChatMigrationPayload = {
  legacyUserId: string;
  reviews: ChatReview[];
};

type ChatMigrationResponse = {
  data?: {
    migration?: {
      status?: string;
      reason?: string;
    };
  };
  error?: { message?: string };
};

type LinkedInStatus = {
  authenticated: boolean;
  connecting: boolean;
  error?: string;
};

type ResumeUploadStatus = {
  state: "idle" | "loading" | "success" | "error";
  message: string;
};

interface Attachment {
  id: string;
  file: File;
  preview: string;
  mediaType: string;
}

function createId(prefix: string) {
  return `${prefix}_${crypto.randomUUID()}`;
}

function getOrCreateUserId() {
  const existing = localStorage.getItem(USER_ID_KEY);
  if (existing) return existing;

  const userId = createId("local_user");
  localStorage.setItem(USER_ID_KEY, userId);
  return userId;
}

function getReviewStorageKey(userId: string) {
  return `workinghelper_chat_reviews_${userId}`;
}

function getReviewDeletionStorageKey(userId: string) {
  return `${CHAT_DELETION_STORAGE_PREFIX}${userId}`;
}

function createEmptyReview(): ChatReview {
  return {
    id: createId("chat"),
    title: "New chat",
    updatedAt: Date.now()
  };
}

function loadStoredChatReviews(userId: string): ChatReview[] {
  const raw = localStorage.getItem(getReviewStorageKey(userId));
  if (!raw) return [];

  try {
    const reviews = JSON.parse(raw) as ChatReview[];
    return Array.isArray(reviews) ? reviews : [];
  } catch {
    return [];
  }
}

function loadChatReviewDeletions(userId: string): BrowserChatDeletion[] {
  const raw = localStorage.getItem(getReviewDeletionStorageKey(userId));
  if (!raw) return [];

  try {
    const deletions = JSON.parse(raw) as BrowserChatDeletion[];
    return Array.isArray(deletions) ? deletions : [];
  } catch {
    return [];
  }
}

function loadChatReviews(userId: string) {
  const reviews = mergeBrowserChatReviews(
    [],
    loadStoredChatReviews(userId),
    loadChatReviewDeletions(userId),
    CHAT_REVIEW_LIMIT
  );
  return reviews.length > 0 ? reviews : [createEmptyReview()];
}

async function withChatStorageLock<T>(
  userId: string,
  operation: () => T | Promise<T>
): Promise<T> {
  const lockManager =
    typeof navigator === "undefined"
      ? undefined
      : (
          navigator as Navigator & {
            locks?: {
              request: <Value>(
                name: string,
                callback: () => Value | PromiseLike<Value>
              ) => Promise<Value>;
            };
          }
        ).locks;

  if (!lockManager) return operation();
  return lockManager.request(`workinghelper-chat-storage-${userId}`, operation);
}

async function saveChatReviews(userId: string, reviews: ChatReview[]) {
  return withChatStorageLock(userId, () => {
    const merged = mergeBrowserChatReviews(
      reviews,
      loadStoredChatReviews(userId),
      loadChatReviewDeletions(userId),
      CHAT_REVIEW_LIMIT
    );
    localStorage.setItem(getReviewStorageKey(userId), JSON.stringify(merged));
  });
}

async function deleteStoredChatReview(userId: string, reviewId: string) {
  return withChatStorageLock(userId, () => {
    const deletedAt = Date.now();
    const remaining = loadStoredChatReviews(userId).filter(
      (review) => review.id !== reviewId
    );
    const deletions = [
      { id: reviewId, deletedAt },
      ...loadChatReviewDeletions(userId).filter(
        (deletion) => deletion.id !== reviewId
      )
    ].sort((left, right) => right.deletedAt - left.deletedAt);

    localStorage.setItem(
      getReviewStorageKey(userId),
      JSON.stringify(remaining)
    );
    localStorage.setItem(
      getReviewDeletionStorageKey(userId),
      JSON.stringify(deletions)
    );
  });
}

function getLegacyChatMigrationPayload(
  userId: string,
  reviews = loadChatReviews(userId)
): LegacyChatMigrationPayload {
  return {
    legacyUserId: userId,
    // A newly opened anonymous browser always has one local "New chat" row,
    // even when no transcript exists. Do not turn that placeholder into a
    // cross-device account chat during migration.
    reviews: reviews
      .filter(
        (review) =>
          review.title.trim().toLowerCase() !== "new chat" ||
          review.createdAt !== undefined
      )
      .slice(0, CHAT_REVIEW_LIMIT)
  };
}

function getChatMigrationPendingKey(userId: string) {
  return `${CHAT_MIGRATION_PENDING_PREFIX}${userId}`;
}

function getChatMigrationCompleteKey(userId: string) {
  return `${CHAT_MIGRATION_COMPLETE_PREFIX}${userId}`;
}

async function chatMigrationRequest(
  path: "/api/chat-migration/prepare" | "/api/chats/import-legacy",
  payload: LegacyChatMigrationPayload,
  signal?: AbortSignal
) {
  const response = await fetch(path, {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal
  });
  const body = (await response
    .json()
    .catch(() => ({}))) as ChatMigrationResponse;
  if (!response.ok) {
    throw new Error(
      body.error?.message || "Unable to migrate local chats to this account."
    );
  }
  return body;
}

function createReviewTitle(text: string) {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "Image chat";
  return clean.length > 48 ? `${clean.slice(0, 45)}...` : clean;
}

async function accountChatsRequest(path = "", init?: RequestInit) {
  const headers = new Headers(init?.headers);
  if (init?.body) headers.set("Content-Type", "application/json");
  const response = await fetch(`/api/chats${path}`, {
    cache: "no-store",
    ...init,
    headers
  });
  const payload = (await response
    .json()
    .catch(() => ({}))) as AccountChatsPayload;
  if (!response.ok || !payload.data) {
    throw new Error(payload.error?.message || "Unable to load account chats.");
  }
  return payload.data;
}

function createAttachment(file: File): Attachment {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    file,
    preview: URL.createObjectURL(file),
    mediaType: file.type || "application/octet-stream"
  };
}

function fileToDataUri(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function ThemeToggle() {
  const [dark, setDark] = useState(
    () => document.documentElement.getAttribute("data-mode") === "dark"
  );

  const toggle = useCallback(() => {
    const next = !dark;
    setDark(next);
    const mode = next ? "dark" : "light";
    document.documentElement.setAttribute("data-mode", mode);
    document.documentElement.style.colorScheme = mode;
    localStorage.setItem("theme", mode);
  }, [dark]);

  return (
    <Button
      variant="secondary"
      shape="square"
      icon={dark ? <SunIcon size={16} /> : <MoonIcon size={16} />}
      onClick={toggle}
      aria-label="Toggle theme"
    />
  );
}

function WelcomeScreen({
  onLogin,
  onAnonymousLogin
}: {
  onLogin: () => void;
  onAnonymousLogin: () => void;
}) {
  return (
    <main className="welcome-shell">
      <div className="welcome-glow welcome-glow-one" aria-hidden="true" />
      <div className="welcome-glow welcome-glow-two" aria-hidden="true" />
      <div className="welcome-brand" aria-label="AitherPath">
        <span className="welcome-brand-mark" aria-hidden="true">
          <SparkleIcon size={18} weight="fill" />
        </span>
        <span>
          <strong>AitherPath</strong>
          <small>AI career workspace</small>
        </span>
      </div>
      <section className="welcome-panel" aria-labelledby="welcome-title">
        <div className="welcome-panel-inner welcome-copy">
          <div className="app-section-label">
            <span aria-hidden="true" />
            AI career copilot
          </div>
          <h1 id="welcome-title" className="welcome-title">
            Your next move,
            <span> made simpler.</span>
          </h1>
          <p className="welcome-subtitle">
            Bring job discovery, application support, and career context into
            one calm workspace built to move at your pace.
          </p>

          <div
            className="welcome-features"
            aria-label="What the assistant can do"
          >
            <div className="welcome-feature">
              <ChatCircleDotsIcon size={20} />
              <div>
                <strong>Ask naturally</strong>
                <span>Start every visit with a clean, focused chat.</span>
              </div>
            </div>
            <div className="welcome-feature">
              <BriefcaseIcon size={20} />
              <div>
                <strong>Apply with context</strong>
                <span>
                  Use your resume and profile to prepare applications.
                </span>
              </div>
            </div>
            <div className="welcome-feature">
              <LinkedinLogoIcon size={20} />
              <div>
                <strong>Connect your network</strong>
                <span>Bring LinkedIn job context into your workspace.</span>
              </div>
            </div>
            <div className="welcome-feature">
              <ClockCounterClockwiseIcon size={20} />
              <div>
                <strong>Keep useful history</strong>
                <span>Return to earlier research only when you choose.</span>
              </div>
            </div>
          </div>
        </div>

        <aside className="welcome-auth-card" aria-label="Sign in options">
          <div className="welcome-auth-visual" aria-hidden="true">
            <div className="welcome-auth-orbit welcome-auth-orbit-one" />
            <div className="welcome-auth-orbit welcome-auth-orbit-two" />
            <span className="welcome-auth-icon">
              <PaperPlaneRightIcon size={26} weight="fill" />
            </span>
          </div>
          <div className="welcome-auth-copy">
            <span className="welcome-auth-eyebrow">Ready when you are</span>
            <h2>Build a workspace that remembers what matters.</h2>
            <p>
              Sign in to sync chats, your resume, and connected career tools
              across devices.
            </p>
          </div>
          <div className="welcome-trust-list" aria-label="Account benefits">
            <span>
              <CheckCircleIcon size={16} weight="fill" /> Private profile memory
            </span>
            <span>
              <CheckCircleIcon size={16} weight="fill" /> Cross-device chat
              history
            </span>
          </div>
          <div className="welcome-actions">
            <button type="button" className="welcome-primary" onClick={onLogin}>
              <GoogleLogoIcon size={19} weight="bold" />
              Continue with Google
              <ArrowRightIcon size={18} />
            </button>
            <button
              type="button"
              className="welcome-secondary"
              onClick={onAnonymousLogin}
            >
              Continue without an account
            </button>
          </div>
          <p className="welcome-footnote">
            Anonymous mode stays in this browser. A new conversation opens on
            every visit either way.
          </p>
        </aside>
      </section>
    </main>
  );
}

function getConfirmationPreview(
  toolName: string,
  input: unknown
): Array<[string, unknown]> {
  const values = (input || {}) as Record<string, unknown>;
  if (toolName === "sendGmailEmail") {
    return [
      ["Recipient", values.to],
      ["Subject", values.subject],
      ["Body", values.body]
    ];
  }
  if (toolName === "scheduleGmailEmail") {
    return [
      ["Recipient", values.to],
      ["Subject", values.subject],
      ["Body", values.body],
      ["Scheduled for", values.scheduledAt],
      ["Time zone", values.timeZone]
    ];
  }
  if (toolName === "setDefaultTimeZone") {
    return [["Time zone", values.timeZone]];
  }
  if (toolName === "createCalendarEvent") {
    return [
      ["Event", values.summary],
      ["Start", values.startDateTime],
      ["End", values.endDateTime],
      ["Time zone", values.timeZone],
      ["Location", values.location],
      ["Attendees", (values.attendeeEmails as string[] | undefined)?.join(", ")]
    ];
  }
  if (toolName === "approveApplicationSubmission") {
    const approved = values.approved;
    return [
      ["Application", values.runId],
      ["Decision", approved === true ? "Submit" : "Do not submit"]
    ];
  }
  return Object.entries(values);
}

function getApprovalActionLabel(toolName: string) {
  if (toolName === "sendGmailEmail") return "email";
  if (toolName === "scheduleGmailEmail") return "scheduled email";
  if (toolName === "setDefaultTimeZone") return "default time zone";
  if (toolName === "createCalendarEvent") return "calendar event";
  if (toolName === "approveApplicationSubmission") {
    return "application submission";
  }
  return "external action";
}

function getApprovalButtonLabels(toolName: string) {
  return toolName === "setDefaultTimeZone"
    ? { approve: "Set as default", decline: "Use only this time" }
    : { approve: "Confirm action", decline: "Cancel" };
}

function rawToolResult(output: unknown) {
  const formatted = JSON.stringify(output, null, 2);
  return formatted === undefined ? String(output) : formatted;
}

function JobEvaluationCard({
  card,
  disabled,
  onPrompt
}: {
  card: JobResultCard;
  disabled: boolean;
  onPrompt: (prompt: string) => void;
}) {
  const recommendedPrompt = recommendedApplicationPrompt(card);
  const directPrompt = directApplicationPrompt(card);
  const autoApplyPrompt = autoApplicationPrompt(card);
  const evaluationPrompt = jobEvaluationPrompt(card);
  const statusLabel =
    card.status === "evaluated"
      ? "Evaluated"
      : card.status === "insufficient_job_content"
        ? "Insufficient job content"
        : card.status === "unavailable"
          ? "Evaluation unavailable"
          : "Not evaluated";
  const recommendationLabel =
    card.recommendation === "recommended"
      ? "Apply recommended"
      : card.recommendation === "skip"
        ? "Skip recommendation"
        : card.recommendation === "unavailable"
          ? "Unable to score"
          : "View match before applying";

  return (
    <article className="rounded-xl border border-kumo-line bg-kumo-base p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-semibold text-kumo-default break-words">
            {card.viewUrl ? (
              <a
                href={card.viewUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="underline-offset-2 hover:text-kumo-brand hover:underline"
                aria-label={`View ${card.title} job details`}
              >
                {card.title}
              </a>
            ) : (
              card.title
            )}
          </h3>
          <p className="text-sm text-kumo-inactive break-words">
            {card.company} · {card.location}
          </p>
        </div>
        {card.source && <Badge variant="secondary">{card.source}</Badge>}
      </div>

      <section className="mt-3 rounded-lg bg-kumo-control px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium uppercase tracking-wide text-kumo-inactive">
            Evaluation status
          </span>
          <Badge variant="secondary">{statusLabel}</Badge>
        </div>
        {card.score !== null && (
          <p className="mt-1 text-sm font-semibold text-kumo-default">
            Match score: {card.score}/100
          </p>
        )}
        <p className="mt-1 text-sm font-medium text-kumo-default">
          {recommendationLabel}
        </p>
        {card.reason && (
          <p className="mt-1 text-xs text-kumo-inactive">{card.reason}</p>
        )}
        {card.matchedSkills.length > 0 && (
          <p className="mt-1 text-xs text-kumo-inactive">
            Matched: {card.matchedSkills.slice(0, 6).join(", ")}
          </p>
        )}
      </section>

      <section className="mt-3">
        <p className="mb-2 text-xs font-medium uppercase tracking-wide text-kumo-inactive">
          Application actions
        </p>
        <div className="flex flex-wrap gap-2">
          {autoApplyPrompt && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onPrompt(autoApplyPrompt)}
              className="rounded-lg bg-kumo-brand px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
              aria-label={`Start Auto Apply for ${card.title}`}
            >
              Auto Apply
            </button>
          )}
          {card.status === "not_evaluated" && evaluationPrompt && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onPrompt(evaluationPrompt)}
              className="rounded-lg border border-kumo-line px-3 py-2 text-sm font-medium text-kumo-default disabled:opacity-50"
            >
              View Match
            </button>
          )}
          {card.viewUrl && (
            <a
              href={card.viewUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-lg border border-kumo-line px-3 py-2 text-sm font-medium text-kumo-default underline-offset-2 hover:border-kumo-brand hover:text-kumo-brand"
              aria-label={`Open ${card.title} job details in a new tab`}
            >
              View job details ↗
            </a>
          )}
        </div>
        {autoApplyPrompt && !recommendedPrompt && !directPrompt && (
          <p className="mt-2 text-xs text-kumo-inactive">
            Auto Apply will first verify this {card.source || "provider"} link
            and locate a supported official application page. It will not submit
            without your final approval.
          </p>
        )}
      </section>
    </article>
  );
}

function ToolPartView({
  part,
  disabled,
  onApproval,
  onPrompt
}: {
  part: UIMessage["parts"][number];
  disabled: boolean;
  onApproval: (id: string, approved: boolean) => void;
  onPrompt: (prompt: string) => void;
}) {
  if (!isToolUIPart(part)) return null;
  const toolName = getToolName(part);
  const approvalLabels = getApprovalButtonLabels(toolName);

  if (part.state === "approval-requested") {
    return (
      <div className="flex justify-start">
        <Surface className="max-w-[92%] px-4 py-3 rounded-xl ring ring-kumo-line">
          <div className="flex items-center gap-2 mb-3">
            <GearIcon size={14} className="text-kumo-brand" />
            <Text size="sm" bold>
              Confirm {getApprovalActionLabel(toolName)}
            </Text>
            <Badge variant="secondary">Approval required</Badge>
          </div>
          <dl className="space-y-2 text-sm">
            {getConfirmationPreview(toolName, part.input)
              .filter(([, value]) => value !== undefined && value !== "")
              .map(([label, value]) => (
                <div key={label} className="grid grid-cols-[5.5rem_1fr] gap-2">
                  <dt className="text-kumo-inactive">{label}</dt>
                  <dd className="text-kumo-default whitespace-pre-wrap break-words">
                    {String(value)}
                  </dd>
                </div>
              ))}
          </dl>
          <div className="flex flex-wrap gap-2 mt-4">
            <button
              type="button"
              disabled={disabled}
              onClick={() => onApproval(part.approval.id, true)}
              className="rounded-lg bg-kumo-brand px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
              aria-label={`Confirm ${toolName}`}
            >
              {approvalLabels.approve}
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onApproval(part.approval.id, false)}
              className="rounded-lg border border-kumo-line px-3 py-2 text-sm font-medium text-kumo-default disabled:opacity-50"
              aria-label={`Cancel ${toolName}`}
            >
              {approvalLabels.decline}
            </button>
          </div>
        </Surface>
      </div>
    );
  }

  if (part.state === "approval-responded") {
    return (
      <div className="flex justify-start">
        <Surface className="max-w-[85%] px-4 py-2.5 rounded-xl ring ring-kumo-line">
          <Text size="sm" variant="secondary">
            {toolName === "setDefaultTimeZone"
              ? part.approval.approved
                ? "Default time zone approved. Saving it once…"
                : "Using this time zone only for the current request. The saved default was not changed."
              : part.approval.approved
                ? "Action approved. Executing once…"
                : "Action cancelled. No external change was made."}
          </Text>
        </Surface>
      </div>
    );
  }

  if (part.state === "output-denied") {
    return (
      <div className="flex justify-start">
        <Surface className="max-w-[85%] px-4 py-2.5 rounded-xl ring ring-kumo-line">
          <Text size="sm" variant="secondary">
            {toolName === "setDefaultTimeZone"
              ? "Using this time zone only for the current request. The saved default was not changed."
              : "Action cancelled. No external change was made."}
          </Text>
        </Surface>
      </div>
    );
  }

  if (part.state === "output-error") {
    return (
      <div className="flex justify-start">
        <Surface className="max-w-[85%] px-4 py-2.5 rounded-xl ring ring-kumo-line">
          <Text size="sm" variant="secondary">
            {part.errorText || "The tool could not complete this request."}
          </Text>
        </Surface>
      </div>
    );
  }

  if (part.state === "output-available") {
    const jobResult = parseJobToolResult(toolName, part.output, part.input);
    return (
      <div className="flex justify-start">
        <Surface className="max-w-[95%] px-4 py-2.5 rounded-xl ring ring-kumo-line">
          <div className="flex items-center gap-2 mb-1">
            <GearIcon size={14} className="text-kumo-inactive" />
            <Text size="xs" variant="secondary" bold>
              {toolName}
            </Text>
            <Badge variant="secondary">Done</Badge>
          </div>
          {jobResult && jobResult.summaryReason && (
            <p className="mb-2 text-xs text-kumo-inactive">
              {jobResult.summaryReason}
            </p>
          )}
          {jobResult && jobResult.cards.length > 0 && (
            <div className="mt-3 space-y-3">
              {jobResult.cards.map((card, index) => (
                <JobEvaluationCard
                  key={`${card.evaluationId || card.viewUrl || card.title}-${index}`}
                  card={card}
                  disabled={disabled}
                  onPrompt={onPrompt}
                />
              ))}
            </div>
          )}
          <details className="mt-3 rounded-lg border border-kumo-line px-3 py-2">
            <summary className="cursor-pointer text-xs font-medium text-kumo-inactive">
              Raw tool result
            </summary>
            <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-kumo-inactive">
              {rawToolResult(part.output)}
            </pre>
          </details>
        </Surface>
      </div>
    );
  }

  if (part.state === "input-available" || part.state === "input-streaming") {
    return (
      <div className="flex justify-start">
        <Surface className="max-w-[85%] px-4 py-2.5 rounded-xl ring ring-kumo-line">
          <div className="flex items-center gap-2">
            <GearIcon size={14} className="text-kumo-inactive animate-spin" />
            <Text size="xs" variant="secondary">
              Running {toolName}...
            </Text>
          </div>
        </Surface>
      </div>
    );
  }

  return null;
}

function Chat({
  agentName,
  accountChat,
  chatId,
  onMessageSent,
  onOpenSidebar
}: {
  agentName: string;
  accountChat: boolean;
  chatId: string;
  onMessageSent: (text: string) => void;
  onOpenSidebar: () => void;
}) {
  const [connected, setConnected] = useState(false);
  const [authSyncError, setAuthSyncError] = useState<string | null>(null);
  const [isPreparingAction, setIsPreparingAction] = useState(false);
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const dragDepthRef = useRef(0);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const actionPendingRef = useRef(false);
  const actionReleaseTimerRef = useRef<number | null>(null);
  const connectedRef = useRef(false);
  const reconnectPendingRef = useRef(false);
  const reconnectTimeoutRef = useRef<number | null>(null);
  const accountChatQuery = useMemo(() => ({ chatId }), [chatId]);

  const finishReconnect = useCallback(() => {
    if (reconnectTimeoutRef.current !== null) {
      window.clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }
    reconnectPendingRef.current = false;
    setIsReconnecting(false);
  }, []);

  const agent = useAgent<ChatAgent>({
    agent: "ChatAgent",
    ...(accountChat
      ? {
          basePath: "api/account-chat",
          // useAgentChat keys its initial-message cache by agent name, not by
          // query string. Including chatId here prevents one account chat from
          // hydrating with another chat's cached messages.
          name: chatId,
          query: accountChatQuery
        }
      : { name: agentName }),
    onOpen: useCallback(() => {
      connectedRef.current = true;
      setConnected(true);
      finishReconnect();
    }, [finishReconnect]),
    onClose: useCallback(() => {
      connectedRef.current = false;
      setConnected(false);
    }, []),
    onError: useCallback(
      (error: Event) => console.error("WebSocket error:", error),
      []
    )
  });

  const {
    messages,
    sendMessage,
    clearHistory,
    stop,
    status,
    error,
    addToolApprovalResponse
  } = useAgentChat({ agent, experimental_throttle: 100 });

  const isStreaming = status === "streaming" || status === "submitted";

  const recoverConnection = useCallback(async () => {
    if (reconnectPendingRef.current) return;
    reconnectPendingRef.current = true;
    setIsReconnecting(true);
    try {
      if (accountChat) {
        await accountChatsRequest(`/${encodeURIComponent(chatId)}`, {
          method: "PUT",
          body: JSON.stringify({ title: "New chat" })
        });
      }
      if (connectedRef.current) {
        finishReconnect();
        return;
      }
      setAuthSyncError(null);
      reconnectTimeoutRef.current = window.setTimeout(() => {
        setAuthSyncError(
          "The chat connection is taking longer than expected. Try again."
        );
        finishReconnect();
      }, 12_000);
      agent.reconnect();
    } catch (error) {
      setAuthSyncError(
        error instanceof Error
          ? error.message
          : "Unable to reconnect this chat. Please try again."
      );
      finishReconnect();
    }
  }, [accountChat, agent, chatId, finishReconnect]);

  useEffect(() => {
    if (!accountChat) return;

    // Keep an unused page-start draft alive while its tab is open. PUT is
    // idempotent and never turns a draft into visible history by itself.
    const keepDraftAlive = () => {
      void accountChatsRequest(`/${encodeURIComponent(chatId)}`, {
        method: "PUT",
        body: JSON.stringify({ title: "New chat" })
      }).catch((error: unknown) => {
        console.error("Unable to keep account chat active:", error);
      });
    };
    keepDraftAlive();
    const interval = window.setInterval(keepDraftAlive, 30 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, [accountChat, chatId]);

  useEffect(() => {
    if (!accountChat || connected) return;
    const timer = window.setTimeout(() => {
      void recoverConnection();
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [accountChat, connected, recoverConnection]);

  const syncAgentAuth = useCallback(async () => {
    try {
      const endpoint = accountChat
        ? `/api/account-chat/auth-sync?chatId=${encodeURIComponent(chatId)}`
        : `/api/agent/auth-sync?name=${encodeURIComponent(agentName)}`;
      const requestSync = () =>
        fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({})
        });
      let response = await requestSync();

      if (!response.ok && accountChat) {
        // An entry draft may have been cleaned up while this tab was idle.
        // Recreate the same membership so its Durable Object transcript and
        // the user's unsent input remain recoverable, then retry once.
        await accountChatsRequest(`/${encodeURIComponent(chatId)}`, {
          method: "PUT",
          body: JSON.stringify({ title: "New chat" })
        });
        response = await requestSync();
      }

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as {
          error?: { message?: string };
        };
        throw new Error(
          payload.error?.message ||
            "Unable to prepare this chat. Please try again."
        );
      }
      setAuthSyncError(null);
      return true;
    } catch (error) {
      console.error("Failed to sync agent auth:", error);
      setAuthSyncError(
        error instanceof Error
          ? error.message
          : "Unable to prepare this chat. Please try again."
      );
      return false;
    }
  }, [accountChat, agentName, chatId]);

  const releaseActionLock = useCallback(() => {
    if (actionReleaseTimerRef.current !== null) {
      window.clearTimeout(actionReleaseTimerRef.current);
      actionReleaseTimerRef.current = null;
    }
    actionPendingRef.current = false;
    setIsPreparingAction(false);
  }, []);

  const runPreparedAction = useCallback(
    async (action: () => void | Promise<void>) => {
      if (!connected || isStreaming || actionPendingRef.current) return false;
      actionPendingRef.current = true;
      setIsPreparingAction(true);
      let dispatched = false;
      try {
        if (!(await syncAgentAuth())) return false;
        await action();
        dispatched = true;
        // useAgentChat normally enters submitted immediately. The timer is a
        // bounded fallback for actions that do not change streaming status.
        actionReleaseTimerRef.current = window.setTimeout(
          releaseActionLock,
          750
        );
        return true;
      } finally {
        if (!dispatched) releaseActionLock();
      }
    },
    [connected, isStreaming, releaseActionLock, syncAgentAuth]
  );

  useEffect(() => {
    if (isStreaming) releaseActionLock();
  }, [isStreaming, releaseActionLock]);

  useEffect(
    () => () => {
      if (actionReleaseTimerRef.current !== null) {
        window.clearTimeout(actionReleaseTimerRef.current);
      }
      if (reconnectTimeoutRef.current !== null) {
        window.clearTimeout(reconnectTimeoutRef.current);
      }
      reconnectPendingRef.current = false;
    },
    []
  );

  const isActionBusy = isStreaming || isPreparingAction;
  const isActionUnavailable = !connected || isActionBusy;

  const sendTextPrompt = useCallback(
    async (text: string) => {
      await runPreparedAction(() => {
        sendMessage({
          role: "user",
          parts: [{ type: "text", text }]
        });
        onMessageSent(text);
      });
    },
    [onMessageSent, runPreparedAction, sendMessage]
  );

  const respondToApproval = useCallback(
    async (id: string, approved: boolean) => {
      await runPreparedAction(() => {
        addToolApprovalResponse({ id, approved });
      });
    },
    [addToolApprovalResponse, runPreparedAction]
  );

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  // Re-focus the input after streaming ends
  useEffect(() => {
    if (!isStreaming && textareaRef.current) {
      textareaRef.current.focus();
    }
  }, [isStreaming]);

  // A drag that is cancelled outside the chat surface does not always emit a
  // dragleave event on the React root. Clear the drop target on browser-level
  // cancellation so an abandoned drag can never trap the chat UI.
  useEffect(() => {
    const cancelDrag = () => {
      dragDepthRef.current = 0;
      setIsDragging(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancelDrag();
    };

    window.addEventListener("dragend", cancelDrag);
    window.addEventListener("drop", cancelDrag);
    window.addEventListener("blur", cancelDrag);
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("dragend", cancelDrag);
      window.removeEventListener("drop", cancelDrag);
      window.removeEventListener("blur", cancelDrag);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  const addFiles = useCallback((files: FileList | File[]) => {
    const images = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (images.length === 0) return;
    setAttachments((prev) => [...prev, ...images.map(createAttachment)]);
  }, []);

  const removeAttachment = useCallback((id: string) => {
    setAttachments((prev) => {
      const att = prev.find((a) => a.id === id);
      if (att) URL.revokeObjectURL(att.preview);
      return prev.filter((a) => a.id !== id);
    });
  }, []);

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer.types.includes("Files")) {
      dragDepthRef.current += 1;
      setIsDragging(true);
    }
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer.types.includes("Files")) setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragging(false);
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      dragDepthRef.current = 0;
      setIsDragging(false);
      if (e.dataTransfer.files.length > 0) addFiles(e.dataTransfer.files);
    },
    [addFiles]
  );

  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const files: File[] = [];
      for (const item of items) {
        if (item.kind === "file") {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
      if (files.length > 0) {
        e.preventDefault();
        addFiles(files);
      }
    },
    [addFiles]
  );

  const send = useCallback(async () => {
    const text = input.trim();
    if (!text && attachments.length === 0) return;

    await runPreparedAction(async () => {
      setInput("");

      const parts: Array<
        | { type: "text"; text: string }
        | { type: "file"; mediaType: string; url: string }
      > = [];
      if (text) parts.push({ type: "text", text });

      for (const att of attachments) {
        const dataUri = await fileToDataUri(att.file);
        parts.push({ type: "file", mediaType: att.mediaType, url: dataUri });
      }

      for (const att of attachments) URL.revokeObjectURL(att.preview);
      setAttachments([]);

      sendMessage({ role: "user", parts });
      onMessageSent(text);
      if (textareaRef.current) textareaRef.current.style.height = "auto";
    });
  }, [input, attachments, onMessageSent, runPreparedAction, sendMessage]);

  return (
    <div
      className="app-chat-surface flex flex-col h-screen bg-kumo-elevated relative min-w-0 flex-1"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDragging && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-kumo-elevated/80 backdrop-blur-sm border-2 border-dashed border-kumo-brand rounded-xl m-2">
          <div className="flex flex-col items-center gap-2 text-kumo-brand">
            <ImageIcon size={40} />
            <Text variant="heading3" as="span">
              Drop images here
            </Text>
            <button
              type="button"
              className="mt-2 rounded-md border border-kumo-line bg-kumo-base px-3 py-1.5 text-sm text-kumo-default hover:bg-kumo-hover"
              onClick={() => {
                dragDepthRef.current = 0;
                setIsDragging(false);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Header */}
      <header className="app-chat-header px-3 py-3 sm:px-5 sm:py-4 bg-kumo-base border-b border-kumo-line">
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <Button
              variant="ghost"
              shape="square"
              aria-label="Open chat sidebar"
              icon={<ListIcon size={18} />}
              onClick={onOpenSidebar}
              className="md:hidden shrink-0"
            />
            <h1 className="text-base sm:text-lg font-semibold text-kumo-default truncate">
              AitherPath AI Assistant Agent
            </h1>
            <Badge variant="secondary" className="hidden sm:inline-flex">
              <ChatCircleDotsIcon size={12} weight="bold" className="mr-1" />
              AI Chat
            </Badge>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
            <output className="flex items-center gap-1.5" aria-live="polite">
              <CircleIcon
                size={8}
                weight="fill"
                className={connected ? "text-kumo-success" : "text-kumo-danger"}
              />
              <Text size="xs" variant="secondary">
                {connected
                  ? "Connected"
                  : isReconnecting
                    ? "Reconnecting..."
                    : "Disconnected"}
              </Text>
            </output>
            {!connected && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={isReconnecting}
                onClick={() => void recoverConnection()}
              >
                Retry
              </Button>
            )}
            <ThemeToggle />
            <Button
              variant="secondary"
              icon={<TrashIcon size={16} />}
              onClick={clearHistory}
              className="hidden sm:inline-flex"
            >
              Clear
            </Button>
            <Button
              variant="secondary"
              shape="square"
              aria-label="Clear chat"
              icon={<TrashIcon size={16} />}
              onClick={clearHistory}
              className="sm:hidden"
            />
          </div>
        </div>
      </header>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto px-3 sm:px-5 py-5 sm:py-6 space-y-5">
          {messages.length === 0 && (
            <Empty
              icon={<ChatCircleDotsIcon size={32} />}
              title="Start a conversation"
              contents={
                <div className="flex flex-wrap justify-center gap-2 max-w-full">
                  {[
                    "Find frontend engineer jobs in New York",
                    "Search remote software engineer internships",
                    "Find data analyst jobs in San Francisco",
                    "Look for product manager roles in Seattle"
                  ].map((prompt) => (
                    <Button
                      key={prompt}
                      variant="outline"
                      size="sm"
                      disabled={isActionUnavailable}
                      onClick={() => sendTextPrompt(prompt)}
                    >
                      {prompt}
                    </Button>
                  ))}
                </div>
              }
            />
          )}

          {messages.map((message: UIMessage, index: number) => {
            const isUser = message.role === "user";
            const isLastAssistant =
              message.role === "assistant" && index === messages.length - 1;

            return (
              <div key={message.id} className="space-y-2">
                {message.parts.filter(isToolUIPart).map((part) => (
                  <ToolPartView
                    key={part.toolCallId}
                    part={part}
                    disabled={isActionUnavailable}
                    onApproval={respondToApproval}
                    onPrompt={sendTextPrompt}
                  />
                ))}

                {/* Image parts */}
                {message.parts
                  .filter(
                    (part): part is Extract<typeof part, { type: "file" }> =>
                      part.type === "file" &&
                      (part as { mediaType?: string }).mediaType?.startsWith(
                        "image/"
                      ) === true
                  )
                  .map((part, i) => (
                    <div
                      key={`file-${i}`}
                      className={`flex ${isUser ? "justify-end" : "justify-start"}`}
                    >
                      <img
                        src={part.url}
                        alt="Attachment"
                        className="max-h-64 rounded-xl border border-kumo-line object-contain"
                      />
                    </div>
                  ))}

                {/* Text parts */}
                {message.parts
                  .filter((part) => part.type === "text")
                  .map((part, i) => {
                    const text = (part as { type: "text"; text: string }).text;
                    if (!text) return null;

                    if (isUser) {
                      return (
                        <div key={i} className="flex justify-end">
                          <div className="max-w-[85%] px-4 py-2.5 rounded-2xl rounded-br-md bg-kumo-contrast text-kumo-inverse leading-relaxed">
                            {text}
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div key={i} className="flex justify-start">
                        <div className="max-w-[85%] rounded-2xl rounded-bl-md bg-kumo-base text-kumo-default leading-relaxed">
                          <Streamdown
                            className="sd-theme rounded-2xl rounded-bl-md p-3"
                            plugins={{ code }}
                            controls={false}
                            isAnimating={isLastAssistant && isStreaming}
                          >
                            {text}
                          </Streamdown>
                        </div>
                      </div>
                    );
                  })}
              </div>
            );
          })}

          <div ref={messagesEndRef} />
        </div>
      </div>

      {/* Input */}
      <div className="app-chat-composer-shell border-t border-kumo-line bg-kumo-base">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
          className="max-w-3xl mx-auto px-3 sm:px-5 py-4"
        >
          {(authSyncError || error) && (
            <div
              role="alert"
              className="mb-3 rounded-lg border border-kumo-danger/30 bg-kumo-danger/10 px-3 py-2 text-sm text-kumo-default"
            >
              {authSyncError ||
                error?.message ||
                "The assistant could not complete this request. Please try again."}
            </div>
          )}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/*"
            aria-label="Upload image attachments"
            className="hidden"
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files);
              e.target.value = "";
            }}
          />

          {attachments.length > 0 && (
            <div className="flex gap-2 mb-2 flex-wrap">
              {attachments.map((att) => (
                <div
                  key={att.id}
                  className="relative group rounded-lg border border-kumo-line bg-kumo-control overflow-hidden"
                >
                  <img
                    src={att.preview}
                    alt={att.file.name}
                    className="h-16 w-16 object-cover"
                  />
                  <button
                    type="button"
                    onClick={() => removeAttachment(att.id)}
                    className="absolute top-0.5 right-0.5 rounded-full bg-kumo-contrast/80 text-kumo-inverse p-0.5 opacity-0 group-hover:opacity-100 transition-opacity"
                    aria-label={`Remove ${att.file.name}`}
                  >
                    <XIcon size={10} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="app-chat-composer flex items-end gap-3 rounded-xl border border-kumo-line bg-kumo-base p-3 shadow-sm focus-within:ring-2 focus-within:ring-kumo-ring focus-within:border-transparent transition-shadow">
            <Button
              type="button"
              variant="ghost"
              shape="square"
              aria-label="Attach images"
              icon={<PaperclipIcon size={18} />}
              onClick={() => fileInputRef.current?.click()}
              disabled={isActionUnavailable}
              className="mb-0.5"
            />
            <InputArea
              ref={textareaRef}
              value={input}
              onValueChange={setInput}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              onInput={(e) => {
                const el = e.currentTarget;
                el.style.height = "auto";
                el.style.height = `${el.scrollHeight}px`;
              }}
              onPaste={handlePaste}
              placeholder={
                attachments.length > 0
                  ? "Add a message or send images..."
                  : "Ask for jobs by role and location..."
              }
              disabled={isActionUnavailable}
              rows={1}
              className="flex-1 ring-0! focus:ring-0! shadow-none! bg-transparent! outline-none! resize-none max-h-40"
            />
            {isStreaming ? (
              <Button
                type="button"
                variant="secondary"
                shape="square"
                aria-label="Stop generation"
                icon={<StopIcon size={18} />}
                onClick={stop}
                className="mb-0.5"
              />
            ) : (
              <Button
                type="submit"
                variant="primary"
                shape="square"
                aria-label="Send message"
                disabled={
                  (!input.trim() && attachments.length === 0) ||
                  isActionUnavailable
                }
                icon={<PaperPlaneRightIcon size={18} />}
                className="mb-0.5"
              />
            )}
          </div>
        </form>
      </div>
    </div>
  );
}

type SidebarContentProps = {
  sections?: "all" | "history" | "setup";
  reviews: ChatReview[];
  activeChatId: string;
  gmailStatus: GmailStatus;
  userId: string;
  editingChatId: string | null;
  editingTitle: string;
  editInputRef: RefObject<HTMLInputElement | null>;
  setEditingTitle: (title: string) => void;
  createNewChat: () => void;
  selectChat: (chatId: string) => void;
  startEditingReview: (review: ChatReview) => void;
  saveEditingReview: () => void;
  cancelEditingReview: () => void;
  deleteReview: (reviewId: string) => void;
  disconnectGmail: () => void;
  loginWithGoogle: () => void;
  accountSyncState: AccountSyncState;
  accountSyncError: string | null;
  linkedInStatus: LinkedInStatus;
  connectLinkedIn: () => void;
  uploadResume: (file: File) => Promise<void>;
  resumeStatus: ResumeUploadStatus;
};

export function SidebarContent({
  sections = "all",
  reviews,
  activeChatId,
  gmailStatus,
  userId,
  editingChatId,
  editingTitle,
  editInputRef,
  setEditingTitle,
  createNewChat,
  selectChat,
  startEditingReview,
  saveEditingReview,
  cancelEditingReview,
  deleteReview,
  disconnectGmail,
  loginWithGoogle,
  accountSyncState,
  accountSyncError,
  linkedInStatus,
  connectLinkedIn,
  uploadResume,
  resumeStatus
}: SidebarContentProps) {
  const resumeInputRef = useRef<HTMLInputElement>(null);
  const sidebarId = useId();
  const historyHeadingId = `${sidebarId}-chat-history`;
  const setupHeadingId = `${sidebarId}-workspace-setup`;
  const accountSyncLabel =
    accountSyncState === "syncing"
      ? "Syncing workspace..."
      : accountSyncState === "synced"
        ? "Synced across devices"
        : accountSyncState === "error"
          ? "Sync needs attention"
          : "Ready to sync";
  const resumeStatusIsError = resumeStatus.state === "error";
  const resumeStatusIsLoading = resumeStatus.state === "loading";
  const resumeStatusIsSuccess = resumeStatus.state === "success";

  return (
    <div className={`career-sidebar career-sidebar-${sections}`}>
      <div className="career-sidebar-brand" hidden={sections === "setup"}>
        <span className="career-sidebar-brand-mark" aria-hidden="true">
          <SparkleIcon size={17} weight="fill" />
        </span>
        <span className="career-sidebar-brand-copy">
          <strong>AitherPath</strong>
          <small>Career workspace</small>
        </span>
      </div>

      <section
        className="sidebar-history-section"
        aria-labelledby={historyHeadingId}
        hidden={sections === "setup"}
      >
        <div className="sidebar-section-heading">
          <div>
            <span className="app-section-label">
              <span aria-hidden="true" />
              Chat history
            </span>
            <h2 id={historyHeadingId}>Conversations</h2>
          </div>
          <span
            className="sidebar-count"
            aria-label={`${reviews.length} chats`}
          >
            {reviews.length}
          </span>
        </div>

        <button
          type="button"
          onClick={createNewChat}
          className="sidebar-new-chat"
        >
          <PlusIcon size={17} weight="bold" />
          New chat
          <ArrowRightIcon size={16} />
        </button>

        <nav className="sidebar-history-list" aria-label="Chat history">
          {reviews.map((review) => {
            const isActive = review.id === activeChatId;
            const isEditing =
              sections !== "setup" && review.id === editingChatId;

            return (
              <div
                key={review.id}
                className={`sidebar-history-item group ${isActive ? "is-active" : ""}`}
              >
                {isEditing ? (
                  <input
                    ref={editInputRef}
                    value={editingTitle}
                    onChange={(event) => setEditingTitle(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") saveEditingReview();
                      if (event.key === "Escape") cancelEditingReview();
                    }}
                    aria-label="Edit chat name"
                    className="sidebar-history-edit"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => selectChat(review.id)}
                    className="sidebar-history-select"
                  >
                    <span className="sidebar-history-icon" aria-hidden="true">
                      <ChatCircleDotsIcon
                        size={17}
                        weight={isActive ? "fill" : "regular"}
                      />
                    </span>
                    <span className="sidebar-history-copy">
                      <strong>{review.title}</strong>
                      <small>
                        {new Date(review.updatedAt).toLocaleDateString(
                          undefined,
                          {
                            month: "short",
                            day: "numeric"
                          }
                        )}
                      </small>
                    </span>
                  </button>
                )}

                <div className="sidebar-history-actions">
                  {isEditing ? (
                    <>
                      <button
                        type="button"
                        onClick={saveEditingReview}
                        aria-label="Save chat name"
                        title="Save"
                      >
                        <CheckIcon size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={cancelEditingReview}
                        aria-label="Cancel editing"
                        title="Cancel"
                      >
                        <XIcon size={14} />
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => startEditingReview(review)}
                        aria-label={`Rename ${review.title}`}
                        title="Rename"
                      >
                        <PencilSimpleIcon size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteReview(review.id)}
                        aria-label={`Delete ${review.title}`}
                        title="Delete"
                      >
                        <TrashIcon size={14} />
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </nav>
      </section>

      <section
        className="sidebar-setup-section"
        aria-labelledby={setupHeadingId}
        hidden={sections === "history"}
      >
        <div className="sidebar-section-heading sidebar-setup-heading">
          <div>
            <span className="app-section-label">
              <span aria-hidden="true" />
              Workspace setup
            </span>
            <h2 id={setupHeadingId}>Career profile</h2>
          </div>
        </div>
        <p className="sidebar-setup-intro">
          Connect your context once, then let the assistant use it where it
          helps.
        </p>

        <input
          ref={resumeInputRef}
          type="file"
          accept="application/pdf"
          className="hidden"
          aria-label="Upload PDF resume"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void uploadResume(file);
          }}
        />

        <div className="sidebar-setup-actions">
          <button
            type="button"
            className={`sidebar-setup-action ${!gmailStatus.connected ? "is-primary" : ""}`}
            onClick={loginWithGoogle}
            aria-label={
              gmailStatus.connected
                ? "Switch Google account"
                : "Log in with Google"
            }
          >
            <span className="sidebar-setup-icon is-google" aria-hidden="true">
              <GoogleLogoIcon size={19} weight="bold" />
            </span>
            <span className="sidebar-setup-copy">
              <strong>
                {gmailStatus.connected
                  ? "Google account"
                  : "Log in with Google"}
              </strong>
              <small>
                {gmailStatus.connected
                  ? gmailStatus.email || "Connected"
                  : "Sync chats, resume, and preferences"}
              </small>
            </span>
            <ArrowRightIcon size={16} className="sidebar-setup-arrow" />
          </button>

          <button
            type="button"
            className="sidebar-setup-action"
            onClick={() => resumeInputRef.current?.click()}
            disabled={!gmailStatus.connected}
          >
            <span className="sidebar-setup-icon is-resume" aria-hidden="true">
              <UploadSimpleIcon size={19} weight="bold" />
            </span>
            <span className="sidebar-setup-copy">
              <strong>
                {resumeStatusIsLoading
                  ? "Processing resume"
                  : resumeStatusIsSuccess
                    ? "Resume ready"
                    : "Upload resume"}
              </strong>
              <small>
                {resumeStatus.message ||
                  (gmailStatus.connected
                    ? "PDF · Personalize applications"
                    : "Log in first to save your PDF")}
              </small>
            </span>
            {resumeStatusIsSuccess ? (
              <CheckCircleIcon
                size={17}
                weight="fill"
                className="sidebar-action-success"
              />
            ) : resumeStatusIsLoading ? (
              <CircleIcon
                size={17}
                weight="duotone"
                className="sidebar-action-loading"
              />
            ) : (
              <ArrowRightIcon size={16} className="sidebar-setup-arrow" />
            )}
          </button>

          <button
            type="button"
            className="sidebar-setup-action"
            onClick={connectLinkedIn}
            disabled={linkedInStatus.connecting}
            aria-label={
              linkedInStatus.authenticated
                ? "Reconnect LinkedIn"
                : "Connect LinkedIn"
            }
          >
            <span className="sidebar-setup-icon is-linkedin" aria-hidden="true">
              <LinkedinLogoIcon size={19} weight="fill" />
            </span>
            <span className="sidebar-setup-copy">
              <strong>
                {linkedInStatus.connecting
                  ? "Opening LinkedIn..."
                  : linkedInStatus.authenticated
                    ? "LinkedIn connected"
                    : "Connect LinkedIn"}
              </strong>
              <small>
                {linkedInStatus.error ||
                  (linkedInStatus.authenticated
                    ? "Profile and job context available"
                    : "Add professional and job context")}
              </small>
            </span>
            {linkedInStatus.authenticated ? (
              <CheckCircleIcon
                size={17}
                weight="fill"
                className="sidebar-action-success"
              />
            ) : (
              <ArrowRightIcon size={16} className="sidebar-setup-arrow" />
            )}
          </button>
        </div>

        <div className="sidebar-account-summary">
          <span className="sidebar-account-avatar" aria-hidden="true">
            {gmailStatus.connected ? (
              <GoogleLogoIcon size={17} weight="bold" />
            ) : (
              <SparkleIcon size={16} weight="fill" />
            )}
          </span>
          <span className="sidebar-account-copy">
            <strong>
              {gmailStatus.connected
                ? "Connected workspace"
                : "Local workspace"}
            </strong>
            <small>
              {gmailStatus.connected
                ? accountSyncLabel
                : `Browser session · ${userId.slice(-8)}`}
            </small>
          </span>
          <span
            className={`sidebar-account-dot ${gmailStatus.connected ? "is-connected" : ""}`}
            aria-hidden="true"
          />
        </div>

        {(resumeStatus.message || linkedInStatus.error || accountSyncError) && (
          <div
            className={`sidebar-inline-status ${
              resumeStatusIsError || linkedInStatus.error || accountSyncError
                ? "is-error"
                : ""
            }`}
            role={
              resumeStatusIsError || linkedInStatus.error || accountSyncError
                ? "alert"
                : "status"
            }
            aria-live="polite"
          >
            {accountSyncError || linkedInStatus.error || resumeStatus.message}
          </div>
        )}

        {gmailStatus.connected && (
          <button
            type="button"
            onClick={disconnectGmail}
            className="sidebar-logout-action"
          >
            <SignOutIcon size={15} />
            Log out
          </button>
        )}
      </section>
    </div>
  );
}

export default function App() {
  const [entryMode, setEntryMode] = useState<"welcome" | "chat">("welcome");
  const [userId] = useState(getOrCreateUserId);
  const [initialBrowserSession] = useState(() =>
    beginFreshBrowserChatSession(
      loadChatReviews(userId),
      createEmptyReview,
      CHAT_REVIEW_LIMIT
    )
  );
  const [reviews, setReviews] = useState(initialBrowserSession.reviews);
  const [activeChatId, setActiveChatId] = useState(
    initialBrowserSession.activeChatId
  );
  const [chatDirectoryReady, setChatDirectoryReady] = useState(true);
  const [accountChatsLoaded, setAccountChatsLoaded] = useState(false);
  const [chatDirectoryError, setChatDirectoryError] = useState<string | null>(
    null
  );
  const [gmailStatus, setGmailStatus] = useState<GmailStatus>({
    configured: false,
    connected: false
  });
  const [linkedInStatus, setLinkedInStatus] = useState<LinkedInStatus>({
    authenticated: false,
    connecting: false
  });
  const [resumeStatus, setResumeStatus] = useState<ResumeUploadStatus>({
    state: "idle",
    message: ""
  });
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [editingChatId, setEditingChatId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [accountSyncState, setAccountSyncState] =
    useState<AccountSyncState>("idle");
  const [accountSyncError, setAccountSyncError] = useState<string | null>(null);
  const editInputRef = useRef<HTMLInputElement>(null);
  const authGenerationRef = useRef(0);
  const authRequestAbortRef = useRef<AbortController | null>(null);
  const accountChatsAbortRef = useRef<AbortController | null>(null);
  // A document-scoped ID gives every reload or new tab its own chat. Keeping it
  // in a ref (rather than storage) also makes status retries idempotent without
  // causing two tabs to share the same active conversation.
  const anonymousEntryReviewRef = useRef(initialBrowserSession.reviews[0]);
  const accountEntryChatIdRef = useRef(initialBrowserSession.activeChatId);
  const accountEntryChatCreatedRef = useRef(false);

  const linkedInStatusUrl = `/api/linkedin/connect/status?name=${encodeURIComponent(userId)}`;

  const refreshLinkedInStatus = useCallback(async () => {
    try {
      const response = await fetch(`${linkedInStatusUrl}&t=${Date.now()}`, {
        cache: "no-store"
      });
      const payload = (await response.json()) as {
        data?: { authenticated?: boolean; url?: string | null };
        error?: { message?: string };
      };
      if (!response.ok) {
        throw new Error(
          payload.error?.message || "Unable to inspect LinkedIn login status."
        );
      }
      const authenticated = Boolean(
        payload.data?.authenticated ||
        /linkedin\.com\/(feed|jobs|mynetwork|messaging|in)\b/i.test(
          payload.data?.url || ""
        )
      );
      setLinkedInStatus((current) => ({
        ...current,
        authenticated,
        error: undefined
      }));
      return authenticated;
    } catch (error) {
      setLinkedInStatus((current) => ({
        ...current,
        error:
          error instanceof Error
            ? error.message
            : "Unable to inspect LinkedIn login status."
      }));
      return null;
    }
  }, [linkedInStatusUrl]);

  const connectLinkedIn = useCallback(async () => {
    setLinkedInStatus({ authenticated: false, connecting: true });
    // Open synchronously from the user click so browsers grant us a closeable
    // popup handle after the asynchronous session-creation request completes.
    const liveViewWindow = window.open(
      "about:blank",
      "aitherpath-linkedin-login"
    );
    try {
      const response = await fetch(
        `/api/linkedin/connect/start?name=${encodeURIComponent(userId)}`,
        { method: "POST" }
      );
      const payload = (await response.json()) as {
        data?: { liveViewUrl?: string | null };
        error?: { message?: string };
      };
      if (!response.ok || !payload.data?.liveViewUrl) {
        throw new Error(
          payload.error?.message ||
            "LinkedIn login is not configured on this deployment."
        );
      }
      if (!liveViewWindow) {
        throw new Error(
          "The LinkedIn login window was blocked. Allow pop-ups for aitherpath-workinghelper.com and try again."
        );
      }
      if (liveViewWindow)
        liveViewWindow.location.href = payload.data.liveViewUrl;
      const startedAt = Date.now();
      const poll = window.setInterval(async () => {
        const authenticated = await refreshLinkedInStatus();
        const timedOut = Date.now() - startedAt > 90_000;
        if (authenticated === true || timedOut) {
          window.clearInterval(poll);
          if (authenticated === true && !liveViewWindow.closed)
            liveViewWindow.close();
          setLinkedInStatus(
            authenticated === true
              ? { authenticated: true, connecting: false }
              : {
                  authenticated: false,
                  connecting: false,
                  error:
                    "LinkedIn login was not detected. Please reconnect and try again."
                }
          );
        }
      }, 3000);
    } catch (error) {
      if (liveViewWindow && !liveViewWindow.closed) liveViewWindow.close();
      setLinkedInStatus({
        authenticated: false,
        connecting: false,
        error:
          error instanceof Error ? error.message : "Unable to connect LinkedIn."
      });
    }
  }, [refreshLinkedInStatus, userId]);

  useEffect(() => {
    if (entryMode === "chat") void refreshLinkedInStatus();
  }, [entryMode, refreshLinkedInStatus]);

  useEffect(() => {
    if (!gmailStatus.connected) {
      void saveChatReviews(userId, reviews).catch((error: unknown) => {
        console.error("Unable to save chat history:", error);
      });
    }
  }, [gmailStatus.connected, userId, reviews]);

  const invalidateAuthRequests = useCallback(() => {
    authGenerationRef.current += 1;
    authRequestAbortRef.current?.abort();
    accountChatsAbortRef.current?.abort();
    authRequestAbortRef.current = null;
    accountChatsAbortRef.current = null;
    return authGenerationRef.current;
  }, []);

  const restoreAnonymousChats = useCallback(() => {
    const anonymousSession = beginFreshBrowserChatSession(
      loadChatReviews(userId),
      () => anonymousEntryReviewRef.current,
      CHAT_REVIEW_LIMIT
    );
    setReviews(anonymousSession.reviews);
    setActiveChatId(anonymousSession.activeChatId);
    setChatDirectoryReady(true);
    setAccountChatsLoaded(false);
    setChatDirectoryError(null);
    setAccountSyncState("idle");
    setAccountSyncError(null);
  }, [userId]);

  const loadAccountChats = useCallback(async (generation: number) => {
    accountChatsAbortRef.current?.abort();
    const controller = new AbortController();
    accountChatsAbortRef.current = controller;
    const isCurrent = () =>
      authGenerationRef.current === generation && !controller.signal.aborted;

    if (isCurrent()) {
      setChatDirectoryReady(false);
      setAccountChatsLoaded(false);
      setChatDirectoryError(null);
    }

    try {
      const startsEntryChat = !accountEntryChatCreatedRef.current;
      const entryChatId = accountEntryChatIdRef.current;
      const data = await accountChatsRequest(
        startsEntryChat ? `/${encodeURIComponent(entryChatId)}` : "",
        {
          method: startsEntryChat ? "PUT" : "GET",
          ...(startsEntryChat
            ? { body: JSON.stringify({ title: "New chat" }) }
            : {}),
          signal: controller.signal
        }
      );
      if (startsEntryChat) {
        if (data.review?.id !== entryChatId) {
          throw new Error("Unable to initialize a fresh account chat.");
        }
        accountEntryChatCreatedRef.current = true;
      }
      if (!isCurrent()) return false;
      const freshEntryReview = startsEntryChat ? data.review : undefined;
      const accountSession = freshEntryReview
        ? activateFreshAccountChat(data.reviews || [], freshEntryReview)
        : null;
      const accountReviews =
        accountSession?.reviews ||
        visibleAccountChatReviews(
          data.reviews || [],
          accountEntryChatIdRef.current
        );
      if (accountReviews.length === 0) {
        throw new Error("The account chat directory is empty.");
      }
      setReviews(accountReviews);
      setActiveChatId((current) =>
        accountSession
          ? accountSession.activeChatId
          : accountReviews.some((review) => review.id === current)
            ? current
            : accountReviews[0].id
      );
      setAccountChatsLoaded(true);
      return true;
    } catch (error) {
      if (
        controller.signal.aborted ||
        authGenerationRef.current !== generation
      ) {
        return false;
      }
      setChatDirectoryError(
        error instanceof Error ? error.message : "Unable to load account chats."
      );
      return false;
    } finally {
      if (isCurrent()) setChatDirectoryReady(true);
      if (accountChatsAbortRef.current === controller) {
        accountChatsAbortRef.current = null;
      }
    }
  }, []);

  const syncAccountChats = useCallback(
    async (generation: number, signal?: AbortSignal) => {
      if (authGenerationRef.current !== generation || signal?.aborted) return;
      setAccountSyncState("syncing");
      setAccountSyncError(null);

      const migrationPayload = getLegacyChatMigrationPayload(userId);
      const migrationPending =
        localStorage.getItem(getChatMigrationPendingKey(userId)) === "1";
      const migrationComplete =
        localStorage.getItem(getChatMigrationCompleteKey(userId)) === "1";
      let migrationError: string | null = null;

      if (migrationPayload.reviews.length > 0 && !migrationComplete) {
        try {
          // The server validates this manifest against the short HttpOnly ticket
          // prepared immediately before the Google OAuth redirect.
          let migration = await chatMigrationRequest(
            "/api/chats/import-legacy",
            migrationPayload,
            signal
          );

          if (migration.data?.migration?.reason === "no_ticket") {
            // Existing signed-in browsers may first see this feature after a
            // deployment, without having passed through the new pre-OAuth step.
            // Prepare and consume a same-origin ticket in-place once.
            await chatMigrationRequest(
              "/api/chat-migration/prepare",
              migrationPayload,
              signal
            );
            localStorage.setItem(getChatMigrationPendingKey(userId), "1");
            migration = await chatMigrationRequest(
              "/api/chats/import-legacy",
              migrationPayload,
              signal
            );
          }

          if (migration.data?.migration?.reason === "no_ticket") {
            throw new Error(
              "Local chat migration authorization could not be established. Your browser chats were kept for a later retry."
            );
          }
          localStorage.setItem(getChatMigrationCompleteKey(userId), "1");
          localStorage.removeItem(getChatMigrationPendingKey(userId));
        } catch (error) {
          if (signal?.aborted || authGenerationRef.current !== generation) {
            return;
          }
          migrationError =
            error instanceof Error
              ? error.message
              : "Unable to import chats from this browser.";
        }
      } else if (migrationPending && migrationComplete) {
        localStorage.removeItem(getChatMigrationPendingKey(userId));
      }

      if (authGenerationRef.current !== generation || signal?.aborted) return;
      const loaded = await loadAccountChats(generation);
      if (authGenerationRef.current !== generation || signal?.aborted) return;

      if (loaded && !migrationError) {
        setAccountSyncState("synced");
      } else {
        setAccountSyncState("error");
        setAccountSyncError(
          migrationError || "Account chats could not be synchronized."
        );
      }
    },
    [loadAccountChats, userId]
  );

  const refreshGmailStatus = useCallback(async () => {
    const generation = invalidateAuthRequests();
    const controller = new AbortController();
    authRequestAbortRef.current = controller;

    try {
      const response = await fetch("/api/gmail/status", {
        cache: "no-store",
        signal: controller.signal
      });
      if (!response.ok) {
        throw new Error("Unable to verify the Google account session.");
      }
      const status = (await response.json()) as GmailStatus;
      if (
        controller.signal.aborted ||
        authGenerationRef.current !== generation
      ) {
        return;
      }
      setGmailStatus(status);
      if (status.connected) {
        setEntryMode("chat");
        await syncAccountChats(generation, controller.signal);
      } else {
        restoreAnonymousChats();
      }
    } catch (error) {
      if (
        controller.signal.aborted ||
        authGenerationRef.current !== generation
      ) {
        return;
      }
      console.error("Failed to load Gmail status:", error);
      setGmailStatus((current) => ({
        ...current,
        connected: false,
        email: undefined
      }));
      restoreAnonymousChats();
    } finally {
      if (authRequestAbortRef.current === controller) {
        authRequestAbortRef.current = null;
      }
    }
  }, [invalidateAuthRequests, restoreAnonymousChats, syncAccountChats]);

  useEffect(() => {
    void refreshGmailStatus();
    return () => {
      invalidateAuthRequests();
    };
  }, [invalidateAuthRequests, refreshGmailStatus]);

  useEffect(() => {
    if (editingChatId) {
      editInputRef.current?.focus();
      editInputRef.current?.select();
    }
  }, [editingChatId]);

  const loginWithGoogle = useCallback(async () => {
    const generation = invalidateAuthRequests();
    const controller = new AbortController();
    authRequestAbortRef.current = controller;
    const localReviews = gmailStatus.connected
      ? loadChatReviews(userId)
      : reviews.slice(0, CHAT_REVIEW_LIMIT);
    // Keep the complete anonymous directory in browser storage. In particular,
    // do not erase its default empty row merely because that row is excluded
    // from the server migration manifest.
    await saveChatReviews(userId, localReviews);
    const migrationPayload = getLegacyChatMigrationPayload(
      userId,
      localReviews
    );
    const migrationComplete =
      localStorage.getItem(getChatMigrationCompleteKey(userId)) === "1";

    if (!migrationComplete && migrationPayload.reviews.length > 0) {
      try {
        await chatMigrationRequest(
          "/api/chat-migration/prepare",
          migrationPayload,
          controller.signal
        );
        if (
          authGenerationRef.current === generation &&
          !controller.signal.aborted
        ) {
          localStorage.setItem(getChatMigrationPendingKey(userId), "1");
        }
      } catch (error) {
        // Login remains available if preparation fails. The legacy directory is
        // deliberately kept in localStorage so a later login can retry it.
        console.error("Unable to prepare local chat migration:", error);
      }
    }

    if (
      authGenerationRef.current === generation &&
      !controller.signal.aborted
    ) {
      window.location.assign("/auth/google");
    }
  }, [gmailStatus.connected, invalidateAuthRequests, reviews, userId]);

  const disconnectGmail = useCallback(async () => {
    const generation = invalidateAuthRequests();
    const controller = new AbortController();
    authRequestAbortRef.current = controller;
    try {
      const response = await fetch("/auth/google/logout", {
        cache: "no-store",
        signal: controller.signal
      });
      if (!response.ok) throw new Error("Unable to log out.");
      if (
        controller.signal.aborted ||
        authGenerationRef.current !== generation
      ) {
        return;
      }
      setGmailStatus((current) => ({
        ...current,
        connected: false,
        email: undefined
      }));
      restoreAnonymousChats();
      setEntryMode("welcome");
    } catch (error) {
      if (
        controller.signal.aborted ||
        authGenerationRef.current !== generation
      ) {
        return;
      }
      setChatDirectoryError(
        error instanceof Error ? error.message : "Unable to log out."
      );
    } finally {
      if (authRequestAbortRef.current === controller) {
        authRequestAbortRef.current = null;
      }
    }
  }, [invalidateAuthRequests, restoreAnonymousChats]);

  const uploadResume = useCallback(
    async (file: File) => {
      if (!gmailStatus.connected) {
        setResumeStatus({
          state: "error",
          message: "Log in with Google before uploading a resume."
        });
        return;
      }
      if (file.type !== "application/pdf") {
        setResumeStatus({
          state: "error",
          message: "Please select a PDF resume."
        });
        return;
      }
      setResumeStatus({
        state: "loading",
        message: "Extracting and indexing your resume..."
      });
      try {
        const dataUri = await fileToDataUri(file);
        const response = await fetch("/api/resume/parse", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fileData: dataUri,
            mediaType: file.type,
            fileName: file.name
          })
        });
        const payload = (await response.json()) as {
          data?: { profile?: unknown };
          error?: { message?: string };
        };
        if (!response.ok || !payload.data?.profile) {
          throw new Error(payload.error?.message || "Resume parsing failed.");
        }
        setResumeStatus({
          state: "success",
          message: "Resume saved and indexed for job matching."
        });
      } catch (error) {
        setResumeStatus({
          state: "error",
          message:
            error instanceof Error ? error.message : "Resume parsing failed."
        });
      }
    },
    [gmailStatus.connected]
  );

  const createNewChat = useCallback(async () => {
    if (gmailStatus.connected) {
      try {
        const data = await accountChatsRequest("", {
          method: "POST",
          body: JSON.stringify({ title: "New chat" })
        });
        if (!data.review) throw new Error("Unable to create account chat.");
        setReviews((current) => [
          data.review!,
          ...current.filter((review) => review.id !== data.review!.id)
        ]);
        setActiveChatId(data.review.id);
        setEditingChatId(null);
        setMobileSidebarOpen(false);
        setChatDirectoryError(null);
      } catch (error) {
        setChatDirectoryError(
          error instanceof Error
            ? error.message
            : "Unable to create account chat."
        );
      }
      return;
    }

    const review = createEmptyReview();
    setReviews((current) => [review, ...current].slice(0, CHAT_REVIEW_LIMIT));
    setActiveChatId(review.id);
    setEditingChatId(null);
    setMobileSidebarOpen(false);
  }, [gmailStatus.connected]);

  const selectChat = useCallback((chatId: string) => {
    setActiveChatId(chatId);
    setMobileSidebarOpen(false);
  }, []);

  const startEditingReview = useCallback((review: ChatReview) => {
    setEditingChatId(review.id);
    setEditingTitle(review.title);
  }, []);

  const cancelEditingReview = useCallback(() => {
    setEditingChatId(null);
    setEditingTitle("");
  }, []);

  const saveEditingReview = useCallback(async () => {
    if (!editingChatId) return;

    const title = editingTitle.replace(/\s+/g, " ").trim();
    if (!title) {
      cancelEditingReview();
      return;
    }

    if (gmailStatus.connected) {
      try {
        const data = await accountChatsRequest(
          `/${encodeURIComponent(editingChatId)}`,
          { method: "PATCH", body: JSON.stringify({ title }) }
        );
        if (!data.review) throw new Error("Unable to rename account chat.");
        setReviews((current) => [
          data.review!,
          ...current.filter((review) => review.id !== data.review!.id)
        ]);
        setChatDirectoryError(null);
      } catch (error) {
        setChatDirectoryError(
          error instanceof Error
            ? error.message
            : "Unable to rename account chat."
        );
      }
    } else {
      setReviews((current) =>
        current.map((review) =>
          review.id === editingChatId
            ? { ...review, title, updatedAt: Date.now() }
            : review
        )
      );
    }
    cancelEditingReview();
  }, [cancelEditingReview, editingChatId, editingTitle, gmailStatus.connected]);

  const deleteReview = useCallback(
    async (reviewId: string) => {
      if (gmailStatus.connected) {
        try {
          const data = await accountChatsRequest(
            `/${encodeURIComponent(reviewId)}`,
            { method: "DELETE" }
          );
          let remaining = visibleAccountChatReviews(
            data.reviews || [],
            accountEntryChatIdRef.current
          );
          if (remaining.length === 0) {
            const replacementData = await accountChatsRequest("", {
              method: "POST",
              body: JSON.stringify({ title: "New chat" })
            });
            if (!replacementData.review) {
              throw new Error("Unable to update the account chat directory.");
            }
            remaining = [
              replacementData.review,
              ...visibleAccountChatReviews(
                replacementData.reviews || [],
                accountEntryChatIdRef.current
              ).filter((review) => review.id !== replacementData.review!.id)
            ];
          }
          setReviews(remaining);
          setActiveChatId((current) =>
            current === reviewId ||
            !remaining.some((review) => review.id === current)
              ? remaining[0].id
              : current
          );
          setChatDirectoryError(null);
        } catch (error) {
          setChatDirectoryError(
            error instanceof Error
              ? error.message
              : "Unable to delete account chat."
          );
        }
        if (editingChatId === reviewId) cancelEditingReview();
        return;
      }

      await deleteStoredChatReview(userId, reviewId);
      setReviews((current) => {
        const remaining = current.filter((review) => review.id !== reviewId);

        if (remaining.length === 0) {
          const replacement = createEmptyReview();
          setActiveChatId(replacement.id);
          return [replacement];
        }

        if (reviewId === activeChatId) {
          setActiveChatId(remaining[0].id);
        }

        return remaining;
      });

      if (editingChatId === reviewId) {
        cancelEditingReview();
      }
    },
    [
      activeChatId,
      cancelEditingReview,
      editingChatId,
      gmailStatus.connected,
      userId
    ]
  );

  const updateActiveReview = useCallback(
    (text: string) => {
      const now = Date.now();
      const generatedTitle = createReviewTitle(text);
      const existing = reviews.find((review) => review.id === activeChatId);
      const title =
        existing?.title === "New chat"
          ? generatedTitle
          : existing?.title || generatedTitle;

      setReviews((current) => {
        const updated = {
          ...existing,
          id: activeChatId,
          title,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
          isDraft: false
        };

        const next = [
          updated,
          ...current.filter((review) => review.id !== activeChatId)
        ];
        return gmailStatus.connected ? next : next.slice(0, CHAT_REVIEW_LIMIT);
      });

      if (gmailStatus.connected) {
        void accountChatsRequest(`/${encodeURIComponent(activeChatId)}`, {
          method: "PATCH",
          body: JSON.stringify({
            ...(existing?.title === "New chat" ? { title } : {})
          })
        })
          .then((data) => {
            if (!data.review) return;
            setReviews((current) => [
              data.review!,
              ...current.filter((review) => review.id !== data.review!.id)
            ]);
            setChatDirectoryError(null);
          })
          .catch((error: unknown) => {
            setChatDirectoryError(
              error instanceof Error
                ? error.message
                : "Unable to update account chat."
            );
          });
      }
    },
    [activeChatId, gmailStatus.connected, reviews]
  );

  const agentName = `${userId}:${activeChatId}`;
  const gmailConnectionKey = gmailStatus.connected
    ? gmailStatus.email || "gmail-connected"
    : "gmail-disconnected";

  if (entryMode === "welcome") {
    return (
      <WelcomeScreen
        onLogin={() => void loginWithGoogle()}
        onAnonymousLogin={() => setEntryMode("chat")}
      />
    );
  }

  if (gmailStatus.connected && !accountChatsLoaded) {
    return (
      <main className="flex h-screen items-center justify-center bg-kumo-elevated p-6">
        <Surface className="w-full max-w-md rounded-2xl p-6 text-center ring ring-kumo-line">
          <Text bold as="h1" size="lg">
            {chatDirectoryReady
              ? "Unable to load account chats"
              : "Loading account chats..."}
          </Text>
          {chatDirectoryError && (
            <div className="mt-3">
              <Text variant="secondary">{chatDirectoryError}</Text>
            </div>
          )}
          {chatDirectoryReady && (
            <Button
              variant="primary"
              className="mt-5 w-full justify-center"
              onClick={() => void refreshGmailStatus()}
            >
              Retry
            </Button>
          )}
        </Surface>
      </main>
    );
  }

  return (
    <Suspense
      fallback={
        <div className="flex items-center justify-center h-screen text-kumo-inactive">
          Loading...
        </div>
      }
    >
      <div className="app-workspace flex h-screen w-full overflow-hidden bg-kumo-elevated">
        {mobileSidebarOpen && (
          <div className="fixed inset-0 z-50 md:hidden">
            <button
              type="button"
              className="absolute inset-0 bg-black/35"
              aria-label="Close chat sidebar"
              onClick={() => setMobileSidebarOpen(false)}
            />
            <aside className="mobile-career-drawer relative flex h-full w-[88vw] max-w-80 flex-col border-r border-kumo-line bg-kumo-base shadow-xl">
              <div className="mobile-career-header flex items-center justify-between border-b border-kumo-line px-4 py-3">
                <span className="mobile-career-title">
                  <span aria-hidden="true">
                    <SparkleIcon size={15} weight="fill" />
                  </span>
                  <span>
                    <strong>AitherPath</strong>
                    <small>Career workspace</small>
                  </span>
                </span>
                <Button
                  variant="ghost"
                  shape="square"
                  aria-label="Close chat sidebar"
                  icon={<XIcon size={18} />}
                  onClick={() => setMobileSidebarOpen(false)}
                />
              </div>
              <SidebarContent
                reviews={reviews}
                activeChatId={activeChatId}
                gmailStatus={gmailStatus}
                userId={userId}
                editingChatId={editingChatId}
                editingTitle={editingTitle}
                editInputRef={editInputRef}
                setEditingTitle={setEditingTitle}
                createNewChat={createNewChat}
                selectChat={selectChat}
                startEditingReview={startEditingReview}
                saveEditingReview={saveEditingReview}
                cancelEditingReview={cancelEditingReview}
                deleteReview={deleteReview}
                disconnectGmail={disconnectGmail}
                loginWithGoogle={() => void loginWithGoogle()}
                accountSyncState={accountSyncState}
                accountSyncError={accountSyncError}
                linkedInStatus={linkedInStatus}
                connectLinkedIn={connectLinkedIn}
                uploadResume={uploadResume}
                resumeStatus={resumeStatus}
              />
            </aside>
          </div>
        )}

        <aside className="desktop-career-sidebar hidden md:flex w-80 shrink-0 flex-col border-r border-kumo-line bg-kumo-base">
          <SidebarContent
            reviews={reviews}
            activeChatId={activeChatId}
            gmailStatus={gmailStatus}
            userId={userId}
            editingChatId={editingChatId}
            editingTitle={editingTitle}
            editInputRef={editInputRef}
            setEditingTitle={setEditingTitle}
            createNewChat={createNewChat}
            selectChat={selectChat}
            startEditingReview={startEditingReview}
            saveEditingReview={saveEditingReview}
            cancelEditingReview={cancelEditingReview}
            deleteReview={deleteReview}
            disconnectGmail={disconnectGmail}
            loginWithGoogle={() => void loginWithGoogle()}
            accountSyncState={accountSyncState}
            accountSyncError={accountSyncError}
            linkedInStatus={linkedInStatus}
            connectLinkedIn={connectLinkedIn}
            uploadResume={uploadResume}
            resumeStatus={resumeStatus}
          />
        </aside>

        <Chat
          key={`${activeChatId}:${gmailConnectionKey}`}
          agentName={agentName}
          accountChat={gmailStatus.connected}
          chatId={activeChatId}
          onMessageSent={updateActiveReview}
          onOpenSidebar={() => setMobileSidebarOpen(true)}
        />

        <aside
          className="desktop-workspace-sidebar"
          aria-label="Workspace setup"
        >
          <SidebarContent
            sections="setup"
            reviews={reviews}
            activeChatId={activeChatId}
            gmailStatus={gmailStatus}
            userId={userId}
            editingChatId={null}
            editingTitle={editingTitle}
            editInputRef={editInputRef}
            setEditingTitle={setEditingTitle}
            createNewChat={createNewChat}
            selectChat={selectChat}
            startEditingReview={startEditingReview}
            saveEditingReview={saveEditingReview}
            cancelEditingReview={cancelEditingReview}
            deleteReview={deleteReview}
            disconnectGmail={disconnectGmail}
            loginWithGoogle={() => void loginWithGoogle()}
            accountSyncState={accountSyncState}
            accountSyncError={accountSyncError}
            linkedInStatus={linkedInStatus}
            connectLinkedIn={connectLinkedIn}
            uploadResume={uploadResume}
            resumeStatus={resumeStatus}
          />
        </aside>
        <ApplicationInterruptPanel enabled={gmailStatus.connected} />
      </div>
    </Suspense>
  );
}
