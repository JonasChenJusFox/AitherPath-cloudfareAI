import {
  routeAgentRequest,
  type Connection,
  type ConnectionContext
} from "agents";
import { AIChatAgent, type OnChatMessageOptions } from "@cloudflare/ai-chat";
import { handleGoogleRoutes } from "./auth/googleRoutes";
import { handleWeek3Routes } from "./routes/week3";
import { handleApplicationRoutes } from "./routes/applications";
import { ChatDirectory, handleAccountChatRoutes } from "./chat/accountChats";
import {
  isProtectedAccountChatName,
  isProtectedDefaultAgentRoute
} from "./chat/accountChatIdentity";
import { sanitizeLegacyChatMessages } from "./chat/legacyChatMigration";
import {
  getGoogleIdentity,
  getGoogleOAuthConfig,
  refreshGoogleAccessToken
} from "./auth/googleOAuth";
import {
  getGoogleAccessToken,
  getGoogleRefreshToken
} from "./storage/cookieSession";
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  generateObject,
  pruneMessages,
  stepCountIs,
  streamText,
  type UIMessage
} from "ai";
import { z } from "zod";
import {
  memoryPostSchema,
  preferencesPatchSchema,
  resumeParseRequestSchema,
  resumeProfilePostSchema
} from "./schemas/week3";
import { ApiError, errorJson, getRequestId, successJson } from "./utils/api";
import {
  createAgentModel,
  ModelConfigurationError,
  safeModelErrorMessage
} from "./agent/model";
import { buildSystemPrompt } from "./agent/systemPrompt";
import { createToolRegistry } from "./agent/toolRegistry";
import {
  selectActiveTools,
  trustedDirectApplicationRequest,
  trustedProviderApplicationRequest
} from "./agent/intentRouter";
import { MAX_TOOL_STEPS } from "./agent/orchestration";
import {
  PendingActionService,
  type PendingAction,
  type PendingActionRepository,
  type PendingActionStatus,
  type PendingActionToolName
} from "./agent/pendingActions";
import {
  toolFailure,
  toolSuccess,
  type MemoryEntry,
  type ScheduledGmailEmailInput,
  type ScheduledGmailEmailResult
} from "./agent/types";
import { extractTimeZone } from "./agent/time";
import { validateScheduledEmailRequest } from "./agent/scheduledEmail";
import { indexMemory, retrieveRelevantMemories } from "./agent/memoryRag";
import { indexResumeProfile } from "./resume/rag";
import type { ResumeProfile } from "./resume/types";
import {
  awaitResumeMigrationOperation,
  hasMatchingResumeMigrationIdentity,
  mergeMigratedResumeLanguages,
  needsResumeLanguageMigration,
  resumeLanguageAnalysisVersionForProfile,
  resumePdfDataUrl,
  sha256ArrayBufferHex
} from "./resume/languageMigration";
import { buildApplicantProfile } from "./applications/profile";
import {
  applicationQuestionText,
  canPersistAsGlobalProfileValue,
  canPersistAsReusableApplicationAnswer,
  parseSavedAnswerMemory,
  savedAnswerFromWaitingField,
  serializeSavedAnswerMemory
} from "./applications/savedAnswers";
import {
  acquireApplicationBrowserSession,
  processApplicationPage,
  releaseApplicationBrowserSession
} from "./applications/browser";
import {
  assistedOpenAnswerRequest,
  classifyAssistedOpenApplicationQuestion,
  generateOpenApplicationAnswers,
  generatedChoiceAnswerRequest,
  generatedOpenAnswerDelta,
  generatedOpenAnswerKey,
  openAnswerQuestionIdentity,
  type GeneratedOpenAnswerRequest,
  type OpenAnswerUsage
} from "./applications/openAnswerGenerator";
import {
  buildApplicationDashboard,
  type ApplicationDashboardSnapshot
} from "./applications/dashboard";
import {
  applicationDashboardPageInput,
  applicationPageTelemetryPayload
} from "./applications/telemetry";
import type {
  ApplicantProfile,
  ApplicationPageResult,
  ApplicationRun,
  ApplicationStatus,
  ApplicationWaitingField,
  CanonicalProfileKey,
  FormFillWorkflowParams,
  GeneratedApplicationAnswerState
} from "./applications/types";
import {
  APPLY_SCORE_THRESHOLD,
  evaluateJobMatch,
  type JobEvaluation,
  type JobEvaluationStatus
} from "./jobs/evaluation";
import type { JobSummary } from "./jobs/types";
import {
  ProviderApplicationError,
  resolveProviderApplicationUrl,
  type ProviderApplicationRequest
} from "./jobs/providerApplication";
import {
  JOB_EVALUATION_TTL_MS,
  recommendedEvaluationProblem,
  resumeVersionHash,
  sha256Hex,
  type PersistedJobEvaluation
} from "./jobs/evaluationRecords";
import {
  parseJobPostingUrl,
  PostingResolutionError,
  resolveJobPostingFromUrl,
  type ResolvedJobPosting
} from "./jobs/postingResolver";
import { renderApplicationDemoPage } from "./applications/demoPage";
import {
  APPLICATION_WAIT_EXPIRED_MESSAGE,
  APPLICATION_WAIT_EXPIRY_MS
} from "./applications/expiry";
import {
  normalizeFileData,
  parseResumeText,
  ResumeParseError
} from "./agent/tools/resume";
import type { ScheduleMeetingWorkflowParams } from "./workflows/scheduleMeeting";
import {
  createCalendarEvent,
  deleteCalendarEvent,
  listCalendarEvents,
  type CreateCalendarEventInput
} from "./google/calendar";
import { searchContacts } from "./google/contacts";
import { sendGmailMessage } from "./google/gmail";
import {
  getBrowserRunSessionView,
  getLinkedInBrowserSessionStatus,
  listLinkedInBrowserSessions,
  startLinkedInBrowserSession
} from "./jobs/providers/linkedinBrowserRun";

type DirectApplicationStartResult = {
  runId: string;
  workflowId: string;
};

const DIRECT_APPLICATION_START_ERROR_MESSAGE =
  "The direct application draft could not be started. Verify that your resume is saved, then try again.";

/**
 * Emits the same tool-shaped UI state as the model-driven path while invoking
 * only the already-authorized direct workflow. Expected failures stay inside
 * the tool result so provider/internal error details never reach the client.
 */
export function createDirectApplicationStartUiStream(
  jobUrl: string,
  start: () => Promise<DirectApplicationStartResult>
) {
  return createUIMessageStream<UIMessage>({
    execute: async ({ writer }) => {
      const toolCallId = `direct-application-${crypto.randomUUID()}`;
      const textId = `direct-application-text-${crypto.randomUUID()}`;

      writer.write({ type: "start" });
      writer.write({ type: "start-step" });
      writer.write({
        type: "tool-input-available",
        toolCallId,
        toolName: "startDirectApplicationDraft",
        input: { jobUrl }
      });

      let message: string;
      try {
        const started = await start();
        writer.write({
          type: "tool-output-available",
          toolCallId,
          output: toolSuccess({
            started: true,
            ...started,
            shadowMode: true,
            message:
              "The direct draft is running and will pause before final submission."
          })
        });
        message =
          `Started the application draft in shadow mode.\n\nRun ID: ${started.runId}\n\n` +
          "I’ll pause before final submission if approval or more information is needed.";
      } catch {
        writer.write({
          type: "tool-output-available",
          toolCallId,
          output: toolFailure(
            "PROVIDER_ERROR",
            DIRECT_APPLICATION_START_ERROR_MESSAGE,
            true
          )
        });
        message = DIRECT_APPLICATION_START_ERROR_MESSAGE;
      }

      writer.write({ type: "finish-step" });
      writer.write({ type: "start-step" });
      writer.write({ type: "text-start", id: textId });
      writer.write({ type: "text-delta", id: textId, delta: message });
      writer.write({ type: "text-end", id: textId });
      writer.write({ type: "finish-step" });
      writer.write({ type: "finish", finishReason: "stop" });
    },
    onError: () => DIRECT_APPLICATION_START_ERROR_MESSAGE
  });
}

const PROVIDER_APPLICATION_START_ERROR_MESSAGE =
  "The provider application link could not be prepared for Auto Apply. Open the job details or try again.";

/** Low-latency provider-card path with only allowlisted, user-safe errors. */
export function createProviderApplicationStartUiStream(
  request: ProviderApplicationRequest,
  start: () => Promise<DirectApplicationStartResult>
) {
  return createUIMessageStream<UIMessage>({
    execute: async ({ writer }) => {
      const toolCallId = `provider-application-${crypto.randomUUID()}`;
      const textId = `provider-application-text-${crypto.randomUUID()}`;

      writer.write({ type: "start" });
      writer.write({ type: "start-step" });
      writer.write({
        type: "tool-input-available",
        toolCallId,
        toolName: "startProviderApplicationDraft",
        input: request
      });

      let message: string;
      try {
        const started = await start();
        writer.write({
          type: "tool-output-available",
          toolCallId,
          output: toolSuccess({
            started: true,
            ...started,
            shadowMode: true,
            message:
              "The provider link was verified and the application draft is running."
          })
        });
        message =
          `Verified the ${request.source} application link and started Auto Apply in shadow mode.\n\nRun ID: ${started.runId}\n\n` +
          "I’ll pause before final submission if approval or more information is needed.";
      } catch (error) {
        const safeMessage =
          error instanceof ProviderApplicationError
            ? error.message
            : PROVIDER_APPLICATION_START_ERROR_MESSAGE;
        writer.write({
          type: "tool-output-available",
          toolCallId,
          output: toolFailure(
            error instanceof ProviderApplicationError &&
              error.code === "linkedin_login_required"
              ? "AUTHENTICATION_REQUIRED"
              : "PROVIDER_ERROR",
            safeMessage,
            error instanceof ProviderApplicationError
              ? error.code !== "unsupported_application"
              : true
          )
        });
        message = safeMessage;
      }

      writer.write({ type: "finish-step" });
      writer.write({ type: "start-step" });
      writer.write({ type: "text-start", id: textId });
      writer.write({ type: "text-delta", id: textId, delta: message });
      writer.write({ type: "text-end", id: textId });
      writer.write({ type: "finish-step" });
      writer.write({ type: "finish", finishReason: "stop" });
    },
    onError: () => PROVIDER_APPLICATION_START_ERROR_MESSAGE
  });
}

type MemorySaveResult =
  | {
      status: "none";
    }
  | {
      status: "blocked";
      reason: string;
    }
  | {
      status: "saved";
      memories: MemoryEntry[];
    };

const profileMemoryExtractionSchema = z.object({
  memories: z
    .array(
      z.object({
        key: z
          .string()
          .trim()
          .regex(/^profile:[a-zA-Z0-9:_-]{1,70}$/),
        value: z.string().trim().min(1).max(500)
      })
    )
    .max(8)
});

type ProfileMemoryExtraction = z.infer<typeof profileMemoryExtractionSchema>;

const scheduledEmailPayloadSchema = z
  .object({
    to: z.email().trim().max(254),
    subject: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine((value) => !/[\r\n]/u.test(value), {
        message: "Email subject must not contain line breaks."
      }),
    body: z.string().trim().min(1).max(20_000)
  })
  .strict();

type ScheduledEmailPayload = z.infer<typeof scheduledEmailPayloadSchema>;

type ScheduledEmailStatus =
  | "scheduled"
  | "sending"
  | "sent"
  | "failed"
  | "delivery_unknown"
  | "cancelled";

const RESUME_LANGUAGE_MIGRATION_TIMEOUT_MS = 30_000;
const APPLICATION_DRAFT_WINDOW_MS = 10 * 60 * 1_000;
const APPLICATION_DASHBOARD_CACHE_MS = 10_000;
const MAX_APPLICATION_DRAFTS_PER_FIELD = 5;
// Keeps the reconstructed data URL within resumeParseRequestSchema's 16 MB
// bound (28-byte prefix plus four base64 bytes for each three raw bytes).
const RESUME_LANGUAGE_MIGRATION_MAX_PDF_BYTES = 11_999_979;

type ScheduledEmailRow = {
  schedule_id: string;
  workflow_id: string | null;
  encrypted_payload: string;
  content_hash: string;
  send_at_utc: number;
  scheduled_at: string;
  time_zone: string;
  status: ScheduledEmailStatus;
  message_id: string | null;
  thread_id: string | null;
  error_code: string | null;
  approved_at: number;
  created_at: number;
  updated_at: number;
};

type StagedResumePdf = {
  key: string;
  name: string;
  mediaType: "application/pdf";
  contentHash: string;
  updatedAt: number;
};

type ApplicationDraftRequestState = {
  windowStartedAt: number;
  count: number;
  inFlight?: Promise<{ fieldId: string; answer: string }>;
};

const APPLICATION_PROFILE_MEMORY_KEYS: Partial<
  Record<CanonicalProfileKey, string>
> = {
  "contact.email": "profile:email",
  "contact.phone": "profile:phone",
  "contact.location": "profile:location",
  "contact.address": "profile:address",
  "contact.addressLine2": "profile:address_line_2",
  "contact.city": "profile:city",
  "contact.region": "profile:region",
  "contact.postalCode": "profile:postal_code",
  "contact.country": "profile:country",
  "links.linkedin": "profile:linkedin",
  "links.github": "profile:github",
  "links.portfolio": "profile:portfolio",
  "education.school": "profile:education:school",
  "education.degree": "profile:education:degree",
  "education.field": "profile:education:field",
  "education.startDate": "profile:education:start_date",
  "education.endDate": "profile:education:end_date",
  "work.currentCompany": "profile:work:current_company",
  "work.currentTitle": "profile:work:current_title",
  "work.availableDate": "profile:work:available_date",
  "work.authorization": "profile:work:authorization",
  "work.requiresSponsorship": "profile:work:requires_sponsorship",
  "work.salary": "profile:work:salary",
  "work.remotePreference": "profile:work:remote_preference",
  "preferences.favoriteProgrammingLanguage":
    "profile:preference:favorite_programming_language",
  "preferences.favoriteProgrammingLanguageReason":
    "profile:preference:favorite_programming_language_reason",
  "demographics.gender": "profile:demographics:gender",
  "demographics.raceEthnicity": "profile:demographics:race_ethnicity",
  "demographics.disabilityStatus": "profile:demographics:disability_status",
  "demographics.veteranStatus": "profile:demographics:veteran_status"
};

const APPLICANT_PROFILE_MEMORY_KEYS = [
  "profile:name",
  "profile:email",
  "profile:phone",
  "profile:telephone",
  "profile:location",
  "profile:address",
  "profile:address_line_2",
  "profile:address2",
  "profile:city",
  "profile:region",
  "profile:state",
  "profile:country",
  "profile:postal",
  "profile:postal_code",
  "profile:zip_code",
  "profile:zip",
  "profile:zipcode",
  "profile:linkedin",
  "profile:github",
  "profile:portfolio",
  "profile:website",
  "profile:work:salary_expectation",
  "profile:favorite_programming_language",
  "profile:favorite_programming_language_reason",
  ...Object.values(APPLICATION_PROFILE_MEMORY_KEYS)
].filter((key, index, values) => values.indexOf(key) === index);

const SENSITIVE_EXACT_MEMORY_KEYS = new Set([
  "profile:work:authorization",
  "profile:work:requires_sponsorship",
  "profile:work:salary",
  "profile:work:salary_expectation",
  "profile:demographics:gender",
  "profile:demographics:race_ethnicity",
  "profile:demographics:disability_status",
  "profile:demographics:veteran_status"
]);

const AUTOMATIC_EXACT_PROFILE_KEYS = new Set([
  "profile:phone",
  "profile:location",
  "profile:address",
  "profile:address_line_2",
  "profile:city",
  "profile:region",
  "profile:state",
  "profile:country",
  "profile:postal_code",
  "profile:zip_code",
  "profile:linkedin",
  "profile:github",
  "profile:portfolio",
  "profile:education:school",
  "profile:education:degree",
  "profile:education:field",
  "profile:education:start_date",
  "profile:education:end_date",
  "profile:work:authorization",
  "profile:work:requires_sponsorship",
  "profile:work:salary",
  "profile:work:remote_preference",
  "profile:work:current_company",
  "profile:work:current_title",
  "profile:work:available_date",
  "profile:demographics:gender",
  "profile:demographics:race_ethnicity",
  "profile:demographics:disability_status",
  "profile:demographics:veteran_status"
]);

function isAllowedAutomaticProfileKey(key: string) {
  const normalized = key.toLowerCase();
  return (
    /^(?:profile:(?:name|email|phone|location|address|address_line_2|city|region|state|country|postal_code|zip_code|linkedin|github|portfolio)|profile:(?:preference|goal):[a-z0-9_-]{1,50})$/i.test(
      normalized
    ) || AUTOMATIC_EXACT_PROFILE_KEYS.has(normalized)
  );
}

function shouldIndexMemory(memory: MemoryEntry) {
  if (SENSITIVE_EXACT_MEMORY_KEYS.has(memory.key.toLowerCase())) return false;
  const savedAnswer = parseSavedAnswerMemory(memory);
  return !savedAnswer?.sensitive;
}

function encodeBase64(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function decodeBase64(value: string) {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function deriveOAuthKey(secret: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(secret)
  );
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt"
  ]);
}

function preferredTimeZoneFromMemory(memories: MemoryEntry[]) {
  for (const memory of memories) {
    // Only the dedicated, explicitly approved profile field is a default.
    // A time zone mentioned in a summary is valid for that request, but must
    // not silently become a permanent preference.
    if (memory.key.toLowerCase() !== "profile:timezone") continue;
    const direct = extractTimeZone(memory.value);
    if (direct) return direct;
  }

  return null;
}

function redirectToCanonicalUrl(request: Request) {
  const url = new URL(request.url);
  let shouldRedirect = false;
  const isLocalhost =
    url.hostname === "localhost" ||
    url.hostname === "127.0.0.1" ||
    url.hostname === "[::1]" ||
    url.hostname === "::1";

  if (url.protocol === "http:" && !isLocalhost) {
    url.protocol = "https:";
    shouldRedirect = true;
  }

  if (url.hostname === "www.workinghelper.com") {
    url.hostname = "workinghelper.com";
    shouldRedirect = true;
  }

  return shouldRedirect ? Response.redirect(url.toString(), 301) : null;
}

export class ChatAgent extends AIChatAgent<Env> {
  maxPersistedMessages = 100;
  chatRecovery = true;
  private gmailCookieHeader = "";
  private memoryOwnerName = "";
  private week3TablesReady = false;
  private resumeLanguageMigrations = new Map<string, Promise<ResumeProfile>>();
  private applicationDraftRequests = new Map<
    string,
    ApplicationDraftRequestState
  >();
  private applicationAnswersInFlight = new Set<string>();
  private applicationDashboardCache?: {
    expiresAt: number;
    snapshot: ApplicationDashboardSnapshot;
  };

  /**
   * Worker-internal Durable Object RPC used by the one-time signed migration
   * flow. It is intentionally not decorated as an Agent client-callable RPC.
   */
  async exportLegacyChatMessages(): Promise<{
    transcript: string;
    byteLength: number;
    messageCount: number;
  }> {
    const stable = await this.waitUntilStable({ timeout: 10_000 });
    if (!stable) {
      throw new Error("The legacy chat is busy and cannot be migrated yet.");
    }
    const transcript = sanitizeLegacyChatMessages(this.messages);
    return {
      transcript: JSON.stringify(transcript.messages),
      byteLength: transcript.byteLength,
      messageCount: transcript.messages.length
    };
  }

  /**
   * Copies a transcript only into an empty account-owned Agent. Existing
   * server chat history is authoritative and can never be overwritten by a
   * browser-local migration retry.
   */
  async importLegacyChatMessages(transcriptJson: string): Promise<{
    status: "imported" | "skipped_nonempty" | "empty_source";
    messageCount: number;
  }> {
    let candidate: unknown;
    try {
      candidate = JSON.parse(transcriptJson);
    } catch {
      throw new Error("The legacy chat transcript is invalid.");
    }
    const transcript = sanitizeLegacyChatMessages(candidate);
    const stable = await this.waitUntilStable({ timeout: 10_000 });
    if (!stable) {
      throw new Error("The account chat is busy and cannot be migrated yet.");
    }
    if (this.messages.length > 0) {
      return {
        status: "skipped_nonempty",
        messageCount: this.messages.length
      };
    }
    if (transcript.messages.length === 0) {
      return { status: "empty_source", messageCount: 0 };
    }
    await this.persistMessages(transcript.messages);
    return {
      status: "imported",
      messageCount: transcript.messages.length
    };
  }

  private ensureWeek3Tables() {
    if (this.week3TablesReady) return;

    this.sql`
      CREATE TABLE IF NOT EXISTS user_preferences (
        id TEXT PRIMARY KEY,
        time_zone TEXT NOT NULL,
        default_meeting_duration_minutes INTEGER NOT NULL,
        default_calendar_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `;

    this.sql`
      CREATE TABLE IF NOT EXISTS session_memory (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `;

    this.sql`
      CREATE TABLE IF NOT EXISTS agent_identity (
        id TEXT PRIMARY KEY,
        owner_name TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `;

    this.sql`
      CREATE TABLE IF NOT EXISTS pending_actions (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        normalized_arguments TEXT NOT NULL,
        preview TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        status TEXT NOT NULL
      )
    `;

    this.sql`
      CREATE TABLE IF NOT EXISTS active_workflows (
        id TEXT PRIMARY KEY,
        workflow_name TEXT NOT NULL,
        workflow_id TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )
    `;

    this.sql`
      CREATE TABLE IF NOT EXISTS scheduled_email_jobs (
        schedule_id TEXT PRIMARY KEY,
        workflow_id TEXT,
        encrypted_payload TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        send_at_utc INTEGER NOT NULL,
        scheduled_at TEXT NOT NULL,
        time_zone TEXT NOT NULL,
        status TEXT NOT NULL,
        message_id TEXT,
        thread_id TEXT,
        error_code TEXT,
        approved_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `;

    this.sql`
      CREATE TABLE IF NOT EXISTS google_credentials (
        id TEXT PRIMARY KEY,
        encrypted_refresh_token TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `;

    this.sql`
      CREATE TABLE IF NOT EXISTS linkedin_browser_session (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `;

    this.sql`
      CREATE TABLE IF NOT EXISTS resume_profiles (
        id TEXT PRIMARY KEY,
        profile_json TEXT NOT NULL,
        source_name TEXT,
        language_analysis_version INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `;

    this.sql`
      CREATE TABLE IF NOT EXISTS resume_language_migrations (
        migration_key TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        attempted_at INTEGER NOT NULL,
        completed_at INTEGER
      )
    `;

    this.sql`
      CREATE TABLE IF NOT EXISTS resume_files (
        id TEXT PRIMARY KEY,
        object_key TEXT NOT NULL,
        file_name TEXT NOT NULL,
        media_type TEXT NOT NULL,
        content_hash TEXT,
        updated_at INTEGER NOT NULL
      )
    `;

    this.sql`
      CREATE TABLE IF NOT EXISTS application_runs (
        run_id TEXT PRIMARY KEY,
        workflow_id TEXT,
        user_id TEXT NOT NULL,
        job_url TEXT NOT NULL,
        job_title TEXT NOT NULL,
        company TEXT NOT NULL,
        match_score INTEGER NOT NULL,
        ats TEXT NOT NULL,
        status TEXT NOT NULL,
        current_page INTEGER NOT NULL,
        browser_session_id TEXT,
        shadow_mode INTEGER NOT NULL,
        message TEXT,
        approval_token TEXT,
        approval_interrupt_id TEXT,
        approval_used INTEGER NOT NULL DEFAULT 0,
        job_id TEXT,
        evaluation_id TEXT,
        evaluation_status TEXT NOT NULL DEFAULT 'not_evaluated',
        initiation_type TEXT NOT NULL DEFAULT 'recommended',
        canonical_apply_url TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `;

    this.sql`
      CREATE TABLE IF NOT EXISTS job_postings (
        job_id TEXT PRIMARY KEY,
        ats TEXT,
        posting_id TEXT,
        hosted_url TEXT,
        apply_url TEXT,
        title TEXT NOT NULL,
        company TEXT NOT NULL,
        location TEXT NOT NULL,
        description TEXT,
        content_hash TEXT NOT NULL,
        resolution_status TEXT NOT NULL,
        fetched_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `;

    this.sql`
      CREATE TABLE IF NOT EXISTS job_evaluations (
        evaluation_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        job_id TEXT NOT NULL,
        resume_hash TEXT NOT NULL,
        job_content_hash TEXT NOT NULL,
        status TEXT NOT NULL,
        score INTEGER,
        decision TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      )
    `;

    this.sql`
      CREATE INDEX IF NOT EXISTS job_evaluations_job_idx
      ON job_evaluations (job_id, created_at DESC)
    `;

    this.sql`
      CREATE TABLE IF NOT EXISTS application_pages (
        run_id TEXT NOT NULL,
        page_index INTEGER NOT NULL,
        url TEXT NOT NULL,
        title TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        result_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (run_id, page_index)
      )
    `;

    this.sql`
      CREATE TABLE IF NOT EXISTS application_answers (
        run_id TEXT NOT NULL,
        field_id TEXT NOT NULL,
        value TEXT NOT NULL,
        reusable INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (run_id, field_id)
      )
    `;

    // Older builds stored HITL answers as plaintext per application run.
    // Current builds keep only account-scoped, user-confirmed memory records,
    // so remove any legacy duplicates as soon as this object is opened.
    this.sql`DELETE FROM application_answers`;

    this.sql`
      CREATE TABLE IF NOT EXISTS application_events (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )
    `;

    // Durable Object SQLite survives Worker deployments. Some users may have
    // application tables created by an earlier form-fill implementation, and
    // CREATE TABLE IF NOT EXISTS does not add columns introduced later. Keep
    // these migrations additive so existing resume/application data remains
    // usable across deployments.
    const runColumns = new Set(
      this.sql<{ name: string }>`PRAGMA table_info(application_runs)`.map(
        (column) => column.name
      )
    );
    if (!runColumns.has("workflow_id")) {
      this.sql`ALTER TABLE application_runs ADD COLUMN workflow_id TEXT`;
    }
    if (!runColumns.has("browser_session_id")) {
      this.sql`ALTER TABLE application_runs ADD COLUMN browser_session_id TEXT`;
    }
    if (!runColumns.has("shadow_mode")) {
      this
        .sql`ALTER TABLE application_runs ADD COLUMN shadow_mode INTEGER NOT NULL DEFAULT 1`;
    }
    if (!runColumns.has("message")) {
      this.sql`ALTER TABLE application_runs ADD COLUMN message TEXT`;
    }
    if (!runColumns.has("approval_token")) {
      this.sql`ALTER TABLE application_runs ADD COLUMN approval_token TEXT`;
    }
    if (!runColumns.has("approval_interrupt_id")) {
      this
        .sql`ALTER TABLE application_runs ADD COLUMN approval_interrupt_id TEXT`;
    }
    if (!runColumns.has("approval_used")) {
      this
        .sql`ALTER TABLE application_runs ADD COLUMN approval_used INTEGER NOT NULL DEFAULT 0`;
    }
    if (!runColumns.has("job_id")) {
      this.sql`ALTER TABLE application_runs ADD COLUMN job_id TEXT`;
    }
    if (!runColumns.has("evaluation_id")) {
      this.sql`ALTER TABLE application_runs ADD COLUMN evaluation_id TEXT`;
    }
    if (!runColumns.has("evaluation_status")) {
      this
        .sql`ALTER TABLE application_runs ADD COLUMN evaluation_status TEXT NOT NULL DEFAULT 'not_evaluated'`;
    }
    if (!runColumns.has("initiation_type")) {
      this
        .sql`ALTER TABLE application_runs ADD COLUMN initiation_type TEXT NOT NULL DEFAULT 'recommended'`;
    }
    if (!runColumns.has("canonical_apply_url")) {
      this
        .sql`ALTER TABLE application_runs ADD COLUMN canonical_apply_url TEXT`;
    }

    const resumeFileColumns = new Set(
      this.sql<{ name: string }>`PRAGMA table_info(resume_files)`.map(
        (column) => column.name
      )
    );
    if (!resumeFileColumns.has("content_hash")) {
      this.sql`ALTER TABLE resume_files ADD COLUMN content_hash TEXT`;
    }

    const resumeProfileColumns = new Set(
      this.sql<{ name: string }>`PRAGMA table_info(resume_profiles)`.map(
        (column) => column.name
      )
    );
    if (!resumeProfileColumns.has("language_analysis_version")) {
      this
        .sql`ALTER TABLE resume_profiles ADD COLUMN language_analysis_version INTEGER NOT NULL DEFAULT 0`;
    }

    const pageColumns = new Set(
      this.sql<{ name: string }>`PRAGMA table_info(application_pages)`.map(
        (column) => column.name
      )
    );
    if (!pageColumns.has("fingerprint")) {
      this
        .sql`ALTER TABLE application_pages ADD COLUMN fingerprint TEXT NOT NULL DEFAULT ''`;
    }
    if (!pageColumns.has("result_json")) {
      this
        .sql`ALTER TABLE application_pages ADD COLUMN result_json TEXT NOT NULL DEFAULT '{}'`;
    }
    if (!pageColumns.has("updated_at")) {
      this
        .sql`ALTER TABLE application_pages ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0`;
    }

    this.week3TablesReady = true;
  }

  private applicationRow(runId: string): ApplicationRun | null {
    this.ensureWeek3Tables();
    const row = this.sql<{
      run_id: string;
      workflow_id: string | null;
      user_id: string;
      job_url: string;
      job_title: string;
      company: string;
      match_score: number;
      ats: "greenhouse" | "lever" | "generic";
      status: ApplicationStatus;
      current_page: number;
      browser_session_id: string | null;
      job_id: string | null;
      evaluation_id: string | null;
      evaluation_status:
        | "not_evaluated"
        | "resolving"
        | "evaluated"
        | "insufficient_job_content"
        | "failed";
      initiation_type: "recommended" | "user_direct" | "demo";
      canonical_apply_url: string | null;
      message: string | null;
      created_at: number;
      updated_at: number;
    }>`SELECT * FROM application_runs WHERE run_id = ${runId} LIMIT 1`[0];
    const validStatuses = new Set<ApplicationStatus>([
      "created",
      "running",
      "waiting_for_answer",
      "waiting_for_takeover",
      "waiting_for_retry",
      "waiting_for_approval",
      "ready_for_review",
      "submitted",
      "blocked",
      "failed",
      "cancelled"
    ]);
    const validAts = new Set(["greenhouse", "lever", "generic"]);
    const validEvaluationStatuses = new Set([
      "not_evaluated",
      "resolving",
      "evaluated",
      "insufficient_job_content",
      "failed"
    ]);
    const validInitiationTypes = new Set([
      "recommended",
      "user_direct",
      "demo"
    ]);
    if (
      row &&
      (!validStatuses.has(row.status) ||
        !validAts.has(row.ats) ||
        !validEvaluationStatuses.has(row.evaluation_status) ||
        !validInitiationTypes.has(row.initiation_type))
    ) {
      return null;
    }
    return row
      ? {
          runId: row.run_id,
          workflowId: row.workflow_id || undefined,
          userId: row.user_id,
          jobUrl: row.canonical_apply_url || row.job_url,
          jobTitle: row.job_title,
          company: row.company,
          matchScore:
            row.evaluation_status === "evaluated" ? row.match_score : undefined,
          evaluationId: row.evaluation_id || undefined,
          evaluationStatus: row.evaluation_status,
          initiationType: row.initiation_type,
          jobId: row.job_id || undefined,
          ats: row.ats,
          status: row.status,
          currentPage: row.current_page,
          browserSessionId: row.browser_session_id || undefined,
          shadowMode: true,
          message: row.message || undefined,
          createdAt: row.created_at,
          updatedAt: row.updated_at
        }
      : null;
  }

  /**
   * Reconcile checkpoints whose Workflow timeout callback did not get a
   * chance to persist its terminal state (for example during a Worker
   * restart). Browser Run cannot safely be resumed after this window, so a
   * stale row must never remain actionable in the HITL panel.
   */
  private expireStaleApplicationWaits(now = Date.now()) {
    this.ensureWeek3Tables();
    const cutoff = now - APPLICATION_WAIT_EXPIRY_MS;
    const expired = this.sql<{
      run_id: string;
      browser_session_id: string | null;
    }>`
      UPDATE application_runs
      SET status = ${"blocked"},
          approval_token = ${null},
          approval_interrupt_id = ${null},
          approval_used = ${1},
          message = ${APPLICATION_WAIT_EXPIRED_MESSAGE},
          updated_at = ${now}
      WHERE status IN (
        ${"waiting_for_answer"},
        ${"waiting_for_takeover"},
        ${"waiting_for_retry"},
        ${"waiting_for_approval"}
      )
        AND updated_at <= ${cutoff}
      RETURNING run_id, browser_session_id
    `;
    for (const row of expired) {
      this.recordApplicationEvent(row.run_id, "workflow:wait-expired", {
        reason: "human_input_timeout"
      });
      if (row.browser_session_id) {
        // Keep the capability in SQLite until remote Browser.close succeeds or
        // the provider confirms that it has already expired. The async cleanup
        // uses CAS, so it cannot clear a later replacement session.
        this.ctx.waitUntil(
          this.workflowReleaseApplicationBrowserSession(
            row.run_id,
            row.browser_session_id
          ).catch(() => undefined)
        );
      }
    }
  }

  private applicationDetail(runId: string) {
    this.expireStaleApplicationWaits();
    const run = this.applicationRow(runId);
    if (!run) return null;
    const pages = this.sql<{ result_json: string }>`
      SELECT result_json FROM application_pages
      WHERE run_id = ${runId} ORDER BY page_index ASC
    `.flatMap((row) => {
      try {
        return [
          this.redactApplicationPage(
            JSON.parse(row.result_json) as ApplicationPageResult
          )
        ];
      } catch {
        return [];
      }
    });
    const approval =
      run.status === "waiting_for_approval"
        ? this.sql<{ approval_token: string | null }>`
            SELECT approval_token FROM application_runs
            WHERE run_id = ${runId}
              AND approval_used = ${0}
              AND approval_interrupt_id = (
                SELECT id FROM application_events
                WHERE run_id = ${runId}
                  AND event_type = ${"interrupt:final_approval"}
                ORDER BY created_at DESC, rowid DESC LIMIT 1
              )
            LIMIT 1
          `[0]?.approval_token || undefined
        : undefined;
    const interruptRow = this.sql<{
      id: string;
      event_type: string;
      payload_json: string;
      created_at: number;
    }>`
      SELECT id, event_type, payload_json, created_at
      FROM application_events
      WHERE run_id = ${runId} AND event_type LIKE ${"interrupt:%"}
      ORDER BY created_at DESC, rowid DESC LIMIT 1
    `[0];
    let interrupt:
      | {
          interruptId: string;
          kind: string;
          status: ApplicationStatus;
          payload: Record<string, unknown>;
          createdAt: number;
        }
      | undefined;
    if (interruptRow) {
      try {
        const kind = interruptRow.event_type.slice("interrupt:".length);
        interrupt = {
          interruptId: interruptRow.id,
          kind,
          status: run.status,
          payload: this.sanitizeApplicationInterruptPayload(
            kind,
            JSON.parse(interruptRow.payload_json) as Record<string, unknown>
          ),
          createdAt: interruptRow.created_at
        };
      } catch {
        interrupt = undefined;
      }
    }
    // The browser session is an internal capability, not application UI data.
    // Keep it server-side so a compromised authenticated client cannot attach
    // to or disclose the Browser Run session. The Durable Object name already
    // enforces ownership, so the stored user ID is likewise unnecessary here.
    const {
      browserSessionId: _browserSessionId,
      userId: _userId,
      jobUrl: _jobUrl,
      ...publicRun
    } = run;
    return { run: publicRun, pages, approvalToken: approval, interrupt };
  }

  /** Never expose applicant values, session IDs, or provider diagnostics. */
  private redactApplicationPage(
    result: ApplicationPageResult & { browserSessionId?: string }
  ) {
    const { browserSessionId: _browserSessionId, ...publicResult } = result;
    const operations = (result.operations ?? []).map((operation) => ({
      operationId: operation.operationId,
      kind: operation.kind,
      controlKind: operation.controlKind,
      fieldId: operation.fieldId,
      verified: operation.verified,
      durationMs: operation.durationMs,
      failureCode: operation.failureCode
    }));
    return {
      ...publicResult,
      url: this.safeApplicationUrl(result.url),
      fields: result.fields.map((field) => {
        const {
          currentValue: _currentValue,
          selectedValues: _selectedValues,
          checked: _checked,
          optionDetails,
          ...descriptor
        } = field.descriptor;
        const { value: _value, ...safeField } = field;
        return {
          ...safeField,
          descriptor: {
            ...descriptor,
            optionDetails: optionDetails?.map(
              ({ selected: _selected, ...option }) => option
            )
          }
        };
      }),
      operations,
      errors: result.errors.map(() => "A form field could not be processed.")
    } as ApplicationPageResult;
  }

  /** Strip credentials, query parameters, and fragments from ATS audit URLs. */
  private safeApplicationUrl(value: string) {
    try {
      const url = new URL(value);
      url.username = "";
      url.password = "";
      url.search = "";
      url.hash = "";
      return url.toString();
    } catch {
      return "";
    }
  }

  private sanitizeApplicationInterruptPayload(
    kind: string,
    payload: Record<string, unknown>
  ) {
    const pageIndex =
      typeof payload.pageIndex === "number" ? payload.pageIndex : undefined;
    const waitingFields = Array.isArray(payload.waitingFields)
      ? payload.waitingFields.slice(0, 50).flatMap((candidate) => {
          if (!candidate || typeof candidate !== "object") return [];
          const field = candidate as Record<string, unknown>;
          if (typeof field.fieldId !== "string") return [];
          const question =
            typeof field.question === "string"
              ? field.question.slice(0, 1000)
              : undefined;
          const rawLabel =
            typeof field.label === "string" ? field.label.slice(0, 500) : "";
          const inputType =
            typeof field.inputType === "string"
              ? field.inputType.slice(0, 40)
              : undefined;
          const options = Array.isArray(field.options)
            ? field.options
                .filter(
                  (option): option is string => typeof option === "string"
                )
                .slice(0, 100)
                .map((option) => option.slice(0, 300))
            : undefined;
          const sensitive = field.sensitive === true;
          const aiAutoEligible =
            field.aiAutoEligible === true &&
            !sensitive &&
            Boolean(question) &&
            classifyAssistedOpenApplicationQuestion({
              fieldId: field.fieldId,
              questionText: question || "",
              controlKind:
                inputType === "text" ||
                inputType === "textarea" ||
                inputType === "multiselect"
                  ? inputType
                  : undefined,
              inputType,
              options
            }).eligible;
          // Lever names custom questions with internal capabilities such as
          // cards[uuid][field0]. They are useful for locating a control but
          // are not a user-facing label and must never leak into HITL UI.
          const machineLabel =
            /^(?:cards|questions?)\[[^\]]+\](?:\[[^\]]+\])+$/i.test(
              rawLabel.trim()
            );
          return [
            {
              fieldId: field.fieldId.slice(0, 200),
              label:
                !rawLabel || machineLabel
                  ? question || "Application question"
                  : rawLabel,
              question,
              reason:
                typeof field.reason === "string"
                  ? field.reason.slice(0, 500)
                  : undefined,
              inputType,
              options,
              sensitive,
              ...(aiAutoEligible ? { aiAutoEligible: true } : {}),
              required: field.required === true
            }
          ];
        })
      : undefined;
    if (kind === "questions" || kind === "human_verification") {
      return {
        pageIndex,
        reason:
          typeof payload.reason === "string"
            ? payload.reason.slice(0, 500)
            : undefined,
        waitingFields
      };
    }
    if (kind === "retry") {
      // Derive category from a strict code allowlist. This method runs both
      // before persistence and before API serialization, so legacy or forged
      // payloads can never surface raw provider diagnostics.
      const retryErrorCategories = {
        browser_capacity_exhausted: "capacity",
        browser_session_unavailable: "session",
        browser_step_timed_out: "timeout",
        workflow_resource_limit: "resource",
        form_mapping_failed: "form",
        page_navigation_failed: "navigation",
        browser_step_failed: "unknown"
      } as const;
      const requestedErrorCode =
        typeof payload.errorCode === "string" ? payload.errorCode : "";
      const errorCode = Object.hasOwn(retryErrorCategories, requestedErrorCode)
        ? (requestedErrorCode as keyof typeof retryErrorCategories)
        : "browser_step_failed";
      const retryAttempt =
        typeof payload.retryAttempt === "number" &&
        Number.isSafeInteger(payload.retryAttempt) &&
        payload.retryAttempt > 0
          ? Math.min(payload.retryAttempt, 1_000)
          : undefined;
      return {
        pageIndex,
        phase:
          payload.phase === "observe_and_fill" ||
          payload.phase === "next_click" ||
          payload.phase === "add_repeat"
            ? payload.phase
            : undefined,
        mayHaveActed: payload.mayHaveActed === true,
        retryAttempt,
        errorCode,
        errorCategory: retryErrorCategories[errorCode]
      };
    }
    if (kind === "final_approval") {
      const action =
        payload.action && typeof payload.action === "object"
          ? (payload.action as Record<string, unknown>)
          : undefined;
      // Final approval is the sole client-visible exception for generated
      // drafts. Rebuild every entry from a strict question/answer allowlist so
      // workflow state keys, field IDs, identities, and injected properties
      // cannot cross the persistence/API boundary.
      const generatedAnswerPreviews = Array.isArray(
        payload.generatedAnswerPreviews
      )
        ? payload.generatedAnswerPreviews.slice(0, 12).flatMap((candidate) => {
            if (!candidate || typeof candidate !== "object") return [];
            const preview = candidate as Record<string, unknown>;
            const question =
              typeof preview.question === "string"
                ? preview.question.trim().slice(0, 500)
                : "";
            const answer =
              typeof preview.answer === "string"
                ? preview.answer.trim().slice(0, 1200)
                : "";
            return question && answer ? [{ question, answer }] : [];
          })
        : [];
      const generatedAnswerPreviewOmittedCount =
        typeof payload.generatedAnswerPreviewOmittedCount === "number" &&
        Number.isSafeInteger(payload.generatedAnswerPreviewOmittedCount) &&
        payload.generatedAnswerPreviewOmittedCount > 0
          ? Math.min(payload.generatedAnswerPreviewOmittedCount, 1_000)
          : 0;
      return {
        pageIndex,
        action: action
          ? {
              kind: action.kind === "submit" ? "submit" : undefined,
              label:
                typeof action.label === "string"
                  ? action.label.slice(0, 300)
                  : undefined
            }
          : undefined,
        ...(generatedAnswerPreviews.length > 0
          ? { generatedAnswerPreviews }
          : {}),
        ...(generatedAnswerPreviewOmittedCount > 0
          ? { generatedAnswerPreviewOmittedCount }
          : {})
      };
    }
    return {};
  }

  private applicationList() {
    this.expireStaleApplicationWaits();
    this.ensureWeek3Tables();
    const terminalStatuses: ApplicationStatus[] = [
      "ready_for_review",
      "submitted",
      "failed",
      "blocked",
      "cancelled"
    ];
    const rows = this.sql<{ run_id: string }>`
      SELECT run_id FROM application_runs
      WHERE status NOT IN (${terminalStatuses[0]}, ${terminalStatuses[1]}, ${terminalStatuses[2]}, ${terminalStatuses[3]}, ${terminalStatuses[4]})
      ORDER BY updated_at DESC LIMIT 10
    `;
    return rows.flatMap((row) => {
      const detail = this.applicationDetail(row.run_id);
      return detail ? [detail] : [];
    });
  }

  /** Account-local, value-free application activity for the Insights panel. */
  private applicationDashboard(now = Date.now()) {
    this.ensureWeek3Tables();
    if (
      this.applicationDashboardCache &&
      this.applicationDashboardCache.expiresAt > now
    ) {
      return this.applicationDashboardCache.snapshot;
    }
    const cutoff = now - 30 * 24 * 60 * 60 * 1_000;
    const activeStatuses: ApplicationStatus[] = [
      "created",
      "running",
      "waiting_for_answer",
      "waiting_for_takeover",
      "waiting_for_retry",
      "waiting_for_approval"
    ];
    const runs = this.sql<{
      run_id: string;
      job_title: string;
      company: string;
      ats: string;
      status: string;
      current_page: number;
      created_at: number;
      updated_at: number;
    }>`
      SELECT run_id, job_title, company, ats, status, current_page,
             created_at, updated_at
      FROM application_runs
      WHERE created_at >= ${cutoff}
         OR status IN (
           ${activeStatuses[0]}, ${activeStatuses[1]}, ${activeStatuses[2]},
           ${activeStatuses[3]}, ${activeStatuses[4]}, ${activeStatuses[5]}
         )
      ORDER BY updated_at DESC
      LIMIT 200
    `.map((row) => ({
      runId: row.run_id,
      jobTitle: row.job_title,
      company: row.company,
      ats: row.ats,
      status: row.status,
      currentPage: row.current_page,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }));
    const events = this.sql<{
      id: string;
      run_id: string;
      event_type: string;
      payload_json: string;
      created_at: number;
    }>`
      SELECT id, run_id, event_type, payload_json, created_at
      FROM application_events
      WHERE created_at >= ${cutoff}
      ORDER BY created_at DESC, rowid DESC
      LIMIT 2000
    `.flatMap((row) => {
      try {
        return [
          {
            id: row.id,
            runId: row.run_id,
            eventType: row.event_type,
            payload: JSON.parse(row.payload_json) as unknown,
            createdAt: row.created_at
          }
        ];
      } catch {
        return [];
      }
    });
    const pages = this.sql<{
      run_id: string;
      page_index: number;
      result_json: string;
      updated_at: number;
    }>`
      SELECT run_id, page_index, result_json, updated_at
      FROM application_pages
      ORDER BY updated_at DESC
      LIMIT 500
    `.flatMap((row) => {
      try {
        const result = JSON.parse(row.result_json) as ApplicationPageResult;
        return [
          {
            ...applicationDashboardPageInput(row.run_id, result),
            updatedAt: row.updated_at
          }
        ];
      } catch {
        return [];
      }
    });
    const snapshot = buildApplicationDashboard({ runs, events, pages, now });
    this.applicationDashboardCache = {
      expiresAt: now + APPLICATION_DASHBOARD_CACHE_MS,
      snapshot
    };
    return snapshot;
  }

  private recordApplicationEvent(
    runId: string,
    eventType: string,
    payload: Record<string, unknown> = {},
    id = crypto.randomUUID()
  ) {
    this.ensureWeek3Tables();
    this.sql`
      INSERT OR IGNORE INTO application_events (
        id, run_id, event_type, payload_json, created_at
      ) VALUES (
        ${id}, ${runId}, ${eventType}, ${JSON.stringify(payload)}, ${Date.now()}
      )
    `;
    return id;
  }

  private recordApplicationModelUsage(runId: string, usage: OpenAnswerUsage) {
    this.recordApplicationEvent(runId, "model:usage", usage);
  }

  private latestApplicationInterrupt(runId: string) {
    return this.applicationDetail(runId)?.interrupt;
  }

  private validateApplicationInterrupt(
    runId: string,
    interruptId: unknown,
    expectedStatus:
      | "waiting_for_answer"
      | "waiting_for_takeover"
      | "waiting_for_retry"
      | "waiting_for_approval"
  ): {
    run: ApplicationRun;
    workflowId: string;
    current: NonNullable<ReturnType<ChatAgent["latestApplicationInterrupt"]>>;
  } {
    this.expireStaleApplicationWaits();
    const run = this.applicationRow(runId);
    if (!run?.workflowId) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "Application run was not found.",
        404
      );
    }
    if (run.status !== expectedStatus) {
      throw new ApiError(
        "VALIDATION_ERROR",
        `The application is not currently ${expectedStatus.replaceAll("_", " ")}.`,
        409
      );
    }
    const current = this.latestApplicationInterrupt(runId);
    const expectedKind: Record<
      | "waiting_for_answer"
      | "waiting_for_takeover"
      | "waiting_for_retry"
      | "waiting_for_approval",
      string
    > = {
      waiting_for_answer: "questions",
      waiting_for_takeover: "human_verification",
      waiting_for_retry: "retry",
      waiting_for_approval: "final_approval"
    };
    if (!current || current.kind !== expectedKind[expectedStatus]) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "The current application checkpoint is unavailable. Refresh the task before continuing.",
        409
      );
    }
    if (
      typeof interruptId !== "string" ||
      interruptId !== current.interruptId
    ) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "This application prompt is stale. Refresh and respond to the current prompt.",
        409
      );
    }
    return { run, workflowId: run.workflowId, current };
  }

  private evaluationRow(evaluationId: string): PersistedJobEvaluation | null {
    this.ensureWeek3Tables();
    const row = this.sql<{
      evaluation_id: string;
      user_id: string;
      job_id: string;
      resume_hash: string;
      job_content_hash: string;
      status: JobEvaluationStatus;
      score: number | null;
      decision: "apply" | "skip" | "unavailable";
      result_json: string;
      created_at: number;
      expires_at: number;
    }>`SELECT * FROM job_evaluations WHERE evaluation_id = ${evaluationId} LIMIT 1`[0];
    if (!row) return null;
    try {
      const stored = JSON.parse(row.result_json) as JobEvaluation & {
        hostedUrl?: string;
        applyUrl?: string;
      };
      return {
        ...stored,
        evaluationId: row.evaluation_id,
        userId: row.user_id,
        jobId: row.job_id,
        resumeHash: row.resume_hash,
        jobContentHash: row.job_content_hash,
        status: row.status,
        score: row.score,
        decision: row.decision,
        createdAt: row.created_at,
        expiresAt: row.expires_at
      };
    } catch {
      return null;
    }
  }

  private async persistJobEvaluation(input: JobSummary) {
    this.ensureWeek3Tables();
    const profile = this.getResumeProfileLocal();
    if (!profile) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "Upload and save a resume before evaluating jobs.",
        409
      );
    }

    const baseJob: JobSummary = {
      title: input.title.trim().slice(0, 240),
      company: input.company.trim().slice(0, 240),
      location: input.location.trim().slice(0, 240),
      description: input.description?.trim().slice(0, 40_000),
      descriptionStatus: input.descriptionStatus,
      link: input.link.trim().slice(0, 2_000),
      source: input.source
    };
    if (!baseJob.title || !baseJob.link) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "A job title and URL are required for evaluation.",
        400
      );
    }

    let resolved: ResolvedJobPosting | undefined;
    let resolutionError: PostingResolutionError | undefined;
    let officialPosting = false;
    try {
      parseJobPostingUrl(baseJob.link);
      officialPosting = true;
      resolved = await resolveJobPostingFromUrl(this.env, baseJob.link);
    } catch (error) {
      if (error instanceof PostingResolutionError) {
        if (officialPosting || error.code !== "unsupported_ats") {
          resolutionError = error;
        }
      } else {
        throw error;
      }
    }

    const job: JobSummary = resolved
      ? {
          title: resolved.title || baseJob.title,
          company:
            resolved.company || baseJob.company || resolved.companySite || "",
          location: resolved.location || baseJob.location,
          description: resolved.description,
          descriptionStatus: "full",
          link: resolved.hostedUrl,
          source: baseJob.source
        }
      : baseJob;
    const jobContentHash =
      resolved?.contentHash ||
      (await sha256Hex({
        title: job.title,
        company: job.company,
        location: job.location,
        description: job.description || "",
        link: job.link
      }));
    const jobId = resolved
      ? `${resolved.ats}:${resolved.postingId}`
      : `external:${(await sha256Hex(job.link)).slice(0, 40)}`;
    const now = Date.now();
    const ownerId = this.name.replace(/^resume:/, "");
    const resumeHash = await resumeVersionHash(
      profile,
      this.getResumeFileLocal()?.contentHash
    );
    let evaluation: JobEvaluation;
    if (resolutionError) {
      evaluation = {
        job,
        status: "insufficient_job_content",
        score: null,
        decision: "unavailable",
        matchedSkills: [],
        missingSkills: [],
        reason: `The official posting could not be resolved (${resolutionError.code}); a reliable score was not calculated.`,
        evidence: []
      };
    } else if (!resolved && baseJob.descriptionStatus !== "full") {
      evaluation = {
        job,
        status: "insufficient_job_content",
        score: null,
        decision: "unavailable",
        matchedSkills: [],
        missingSkills: [],
        reason:
          "The provider supplied only a search-result summary, not a verified complete job description.",
        evidence: []
      };
    } else {
      evaluation = await evaluateJobMatch(
        this.env,
        ownerId,
        profile,
        job
      ).catch(() => ({
        job,
        status: "failed" as const,
        score: null,
        decision: "unavailable" as const,
        matchedSkills: [],
        missingSkills: [],
        reason: "The job evaluation could not be completed.",
        evidence: []
      }));
    }

    this.sql`
      INSERT OR REPLACE INTO job_postings (
        job_id, ats, posting_id, hosted_url, apply_url, title, company,
        location, description, content_hash, resolution_status, fetched_at,
        updated_at
      ) VALUES (
        ${jobId}, ${resolved?.ats || null}, ${resolved?.postingId || null},
        ${resolved?.hostedUrl || job.link}, ${resolved?.applyUrl || null},
        ${job.title}, ${job.company}, ${job.location},
        ${job.description || null}, ${jobContentHash},
        ${resolved ? "resolved" : resolutionError ? "failed" : "provided"},
        ${resolved ? Date.parse(resolved.fetchedAt) : now}, ${now}
      )
    `;
    const evaluationId = crypto.randomUUID();
    const expiresAt = now + JOB_EVALUATION_TTL_MS;
    const stored = {
      ...evaluation,
      hostedUrl: resolved?.hostedUrl,
      applyUrl: resolved?.applyUrl
    };
    this.sql`
      INSERT INTO job_evaluations (
        evaluation_id, user_id, job_id, resume_hash, job_content_hash,
        status, score, decision, result_json, created_at, expires_at
      ) VALUES (
        ${evaluationId}, ${ownerId}, ${jobId}, ${resumeHash},
        ${jobContentHash}, ${evaluation.status}, ${evaluation.score},
        ${evaluation.decision}, ${JSON.stringify(stored)}, ${now}, ${expiresAt}
      )
    `;
    return this.evaluationRow(evaluationId);
  }

  private async createJobEvaluation(request: Request) {
    const input = (await request.json()) as Partial<JobSummary>;
    if (
      typeof input.title !== "string" ||
      typeof input.link !== "string" ||
      (input.source !== "jooble" && input.source !== "linkedin")
    ) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "The job evaluation payload is invalid.",
        400
      );
    }
    return this.persistJobEvaluation({
      title: input.title,
      company: typeof input.company === "string" ? input.company : "",
      location: typeof input.location === "string" ? input.location : "",
      description:
        typeof input.description === "string" ? input.description : undefined,
      descriptionStatus:
        input.descriptionStatus === "full" ||
        input.descriptionStatus === "snippet" ||
        input.descriptionStatus === "missing"
          ? input.descriptionStatus
          : undefined,
      link: input.link,
      source: input.source
    });
  }

  private activeApplicationForUrl(canonicalApplyUrl: string) {
    const terminalStatuses: ApplicationStatus[] = [
      "ready_for_review",
      "submitted",
      "failed",
      "blocked",
      "cancelled"
    ];
    const row = this.sql<{ run_id: string }>`
      SELECT run_id FROM application_runs
      WHERE canonical_apply_url = ${canonicalApplyUrl}
        AND status NOT IN (
          ${terminalStatuses[0]}, ${terminalStatuses[1]},
          ${terminalStatuses[2]}, ${terminalStatuses[3]},
          ${terminalStatuses[4]}
        )
      ORDER BY created_at DESC LIMIT 1
    `[0];
    return row ? this.applicationDetail(row.run_id) : null;
  }

  private requireSavedResume() {
    const profile = this.getResumeProfileLocal();
    if (!profile) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "Upload and save a resume before starting an application.",
        409
      );
    }
    return profile;
  }

  /**
   * Reparse one pre-versioned saved PDF before creating a new application.
   * The attempt marker prevents a provider timeout or lost response from
   * charging repeatedly when the user retries the start action.
   */
  private async maybeMigrateSavedResumeLanguages(): Promise<ResumeProfile> {
    const snapshot = this.getResumeProfileSnapshotLocal();
    if (!snapshot) return this.requireSavedResume();
    if (
      !needsResumeLanguageMigration(
        snapshot.profile,
        snapshot.languageAnalysisVersion
      )
    ) {
      return snapshot.profile;
    }

    const resumeFile = this.getResumeFileLocal();
    if (!resumeFile) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "The original resume PDF is unavailable for a one-time language refresh. Re-upload the resume before starting a new application.",
        409
      );
    }

    const deadline = Date.now() + RESUME_LANGUAGE_MIGRATION_TIMEOUT_MS;
    let pdfBuffer: ArrayBuffer;
    let verifiedContentHash: string;
    let migrationKey: string;
    try {
      const object = await awaitResumeMigrationOperation(
        () => this.env.RESUME_FILES.get(resumeFile.key),
        deadline - Date.now()
      );
      if (!object) {
        throw new ApiError(
          "VALIDATION_ERROR",
          "The saved resume PDF is no longer available. Re-upload it before starting a new application.",
          409
        );
      }
      if (object.size > RESUME_LANGUAGE_MIGRATION_MAX_PDF_BYTES) {
        throw new ApiError(
          "VALIDATION_ERROR",
          "The saved resume PDF is too large to refresh safely. Re-upload a smaller PDF before starting a new application.",
          409
        );
      }
      pdfBuffer = await awaitResumeMigrationOperation(
        () => object.arrayBuffer(),
        deadline - Date.now()
      );
      verifiedContentHash = await awaitResumeMigrationOperation(
        () => sha256ArrayBufferHex(pdfBuffer),
        deadline - Date.now()
      );
      if (
        resumeFile.contentHash &&
        resumeFile.contentHash !== verifiedContentHash
      ) {
        throw new ApiError(
          "VALIDATION_ERROR",
          "The saved resume PDF no longer matches its profile. Re-upload it before starting a new application.",
          409
        );
      }
      migrationKey = await awaitResumeMigrationOperation(
        () =>
          sha256Hex({
            profileJson: snapshot.profileJson,
            profileUpdatedAt: snapshot.updatedAt,
            resumeFileUpdatedAt: resumeFile.updatedAt,
            resumeFileHash: verifiedContentHash
          }),
        deadline - Date.now()
      );
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(
        "VALIDATION_ERROR",
        "The saved resume could not be loaded for its language refresh. Re-upload it before starting a new application.",
        409
      );
    }

    const latest = this.getResumeProfileSnapshotLocal();
    const latestFile = this.getResumeFileLocal();
    if (
      !latest ||
      !latestFile ||
      latest.profileJson !== snapshot.profileJson ||
      latest.updatedAt !== snapshot.updatedAt ||
      latest.languageAnalysisVersion !== snapshot.languageAnalysisVersion ||
      latestFile.key !== resumeFile.key ||
      latestFile.contentHash !== resumeFile.contentHash ||
      latestFile.updatedAt !== resumeFile.updatedAt
    ) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "The resume changed before its language refresh began. Start the application again with the current resume.",
        409
      );
    }

    const pending = this.resumeLanguageMigrations.get(migrationKey);
    if (pending) return pending;

    const migration = this.runSavedResumeLanguageMigration(
      migrationKey,
      snapshot,
      resumeFile,
      pdfBuffer,
      verifiedContentHash,
      deadline
    );
    this.resumeLanguageMigrations.set(migrationKey, migration);
    try {
      return await migration;
    } finally {
      if (this.resumeLanguageMigrations.get(migrationKey) === migration) {
        this.resumeLanguageMigrations.delete(migrationKey);
      }
    }
  }

  private async runSavedResumeLanguageMigration(
    migrationKey: string,
    snapshot: NonNullable<
      ReturnType<ChatAgent["getResumeProfileSnapshotLocal"]>
    >,
    resumeFile: NonNullable<ReturnType<ChatAgent["getResumeFileLocal"]>>,
    pdfBuffer: ArrayBuffer,
    verifiedContentHash: string,
    deadline: number
  ) {
    const previous = this.sql<{ status: string }>`
      SELECT status FROM resume_language_migrations
      WHERE migration_key = ${migrationKey} LIMIT 1
    `[0];
    if (previous?.status === "complete") return snapshot.profile;
    if (previous) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "The saved resume could not be refreshed automatically. Re-upload it before starting a new application.",
        409
      );
    }

    this.sql`
      INSERT INTO resume_language_migrations (
        migration_key, status, attempted_at, completed_at
      ) VALUES (${migrationKey}, ${"started"}, ${Date.now()}, ${null})
    `;

    try {
      const fileData = resumePdfDataUrl(pdfBuffer);
      const parseTimeout = deadline - Date.now();
      if (parseTimeout <= 0) {
        throw new Error("Resume language migration deadline exceeded.");
      }
      const reparsed = await awaitResumeMigrationOperation(
        () =>
          parseResumeText(
            this.env,
            {
              fileData,
              fileName: resumeFile.name,
              mediaType: resumeFile.mediaType
            },
            { signal: AbortSignal.timeout(parseTimeout) }
          ),
        parseTimeout
      );
      if (!hasMatchingResumeMigrationIdentity(snapshot.profile, reparsed)) {
        throw new ApiError(
          "VALIDATION_ERROR",
          "The saved resume PDF could not be verified against its profile. Re-upload it before starting a new application.",
          409
        );
      }
      const migrated = mergeMigratedResumeLanguages(snapshot.profile, reparsed);

      const latest = this.getResumeProfileSnapshotLocal();
      const latestFile = this.getResumeFileLocal();
      if (
        !latest ||
        !latestFile ||
        latest.profileJson !== snapshot.profileJson ||
        latest.updatedAt !== snapshot.updatedAt ||
        latest.languageAnalysisVersion !== snapshot.languageAnalysisVersion ||
        latestFile.key !== resumeFile.key ||
        latestFile.contentHash !== resumeFile.contentHash ||
        latestFile.updatedAt !== resumeFile.updatedAt
      ) {
        this.sql`
          UPDATE resume_language_migrations
          SET status = ${"superseded"}, completed_at = ${Date.now()}
          WHERE migration_key = ${migrationKey} AND status = ${"started"}
        `;
        throw new ApiError(
          "VALIDATION_ERROR",
          "The resume changed during its language refresh. Start the application again with the current resume.",
          409
        );
      }

      this.ctx.storage.transactionSync(() => {
        if (!resumeFile.contentHash) {
          const updated = this.sql<{ id: string }>`
            UPDATE resume_files SET content_hash = ${verifiedContentHash}
            WHERE id = ${"default"}
              AND object_key = ${resumeFile.key}
              AND updated_at = ${resumeFile.updatedAt}
              AND content_hash IS NULL
            RETURNING id
          `;
          if (updated.length !== 1) {
            throw new ApiError(
              "VALIDATION_ERROR",
              "The resume changed during its language refresh. Start the application again with the current resume.",
              409
            );
          }
        }
        this.writeResumeProfileRowLocal(
          migrated,
          snapshot.sourceName,
          Date.now()
        );
        this.sql`
          UPDATE resume_language_migrations
          SET status = ${"complete"}, completed_at = ${Date.now()}
          WHERE migration_key = ${migrationKey} AND status = ${"started"}
        `;
      });
      return migrated;
    } catch (error) {
      this.sql`
        UPDATE resume_language_migrations
        SET status = ${"failed"}, completed_at = ${Date.now()}
        WHERE migration_key = ${migrationKey} AND status = ${"started"}
      `;
      if (error instanceof ApiError) throw error;
      throw new ApiError(
        "VALIDATION_ERROR",
        "The saved resume could not be refreshed automatically. Re-upload it before starting a new application.",
        409
      );
    }
  }

  private async createRecommendedApplicationRun(request: Request) {
    const input = (await request.json()) as { evaluationId?: string };
    if (
      typeof input.evaluationId !== "string" ||
      !/^[0-9a-f-]{36}$/i.test(input.evaluationId)
    ) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "A valid server evaluation ID is required.",
        400
      );
    }
    const evaluation = this.evaluationRow(input.evaluationId);
    const ownerId = this.name.replace(/^resume:/, "");
    if (!evaluation) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "The saved job evaluation was not found for this account.",
        404
      );
    }
    let profile = this.requireSavedResume();
    const currentResumeHash = await resumeVersionHash(
      profile,
      this.getResumeFileLocal()?.contentHash
    );
    const posting = this.sql<{
      apply_url: string | null;
      hosted_url: string | null;
      content_hash: string;
      title: string;
      company: string;
    }>`SELECT apply_url, hosted_url, content_hash, title, company FROM job_postings WHERE job_id = ${evaluation.jobId} LIMIT 1`[0];
    if (!posting?.apply_url) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "The posting content or application URL no longer matches this evaluation.",
        409
      );
    }
    const canonical = parseJobPostingUrl(posting.apply_url);
    const policyErrors = {
      wrong_owner: {
        message: "The saved job evaluation was not found for this account.",
        status: 404
      },
      not_recommended: {
        message: `Only a trusted evaluation strictly above ${APPLY_SCORE_THRESHOLD} can start a recommended application.`,
        status: 409
      },
      expired: {
        message:
          "The saved job evaluation has expired. Evaluate the current posting again.",
        status: 409
      },
      resume_changed: {
        message:
          "The resume changed after this evaluation. Evaluate the job again.",
        status: 409
      },
      job_changed: {
        message:
          "The posting content no longer matches this evaluation. Evaluate it again.",
        status: 409
      },
      url_changed: {
        message: "The evaluation is not bound to the current application URL.",
        status: 409
      }
    } as const;
    const assertEvaluationPolicy = (resumeHash: string) => {
      const policyProblem = recommendedEvaluationProblem(evaluation, {
        userId: ownerId,
        resumeHash,
        jobContentHash: posting.content_hash,
        canonicalApplyUrl: canonical.applyUrl
      });
      if (policyProblem) {
        const failure = policyErrors[policyProblem];
        throw new ApiError("VALIDATION_ERROR", failure.message, failure.status);
      }
    };
    assertEvaluationPolicy(currentResumeHash);
    // recommendedEvaluationProblem already enforces this invariant; retain an
    // explicit narrowing guard before passing the value into workflow state.
    if (evaluation.score === null) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "The saved recommendation has no trusted score.",
        409
      );
    }
    const existing = this.activeApplicationForUrl(canonical.applyUrl);
    if (existing) return existing;

    profile = await this.maybeMigrateSavedResumeLanguages();
    const migratedResumeHash = await resumeVersionHash(
      profile,
      this.getResumeFileLocal()?.contentHash
    );
    // A recovered language claim changes the evaluation-bound resume. Never
    // continue from the validation performed against the pre-migration hash.
    assertEvaluationPolicy(migratedResumeHash);

    let currentPosting: ResolvedJobPosting;
    try {
      currentPosting = await resolveJobPostingFromUrl(
        this.env,
        posting.hosted_url || canonical.hostedUrl
      );
    } catch {
      throw new ApiError(
        "VALIDATION_ERROR",
        "The current posting could not be revalidated. Evaluate it again before applying.",
        409
      );
    }
    if (
      currentPosting.contentHash !== evaluation.jobContentHash ||
      currentPosting.applyUrl !== canonical.applyUrl
    ) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "The posting changed after this evaluation. Evaluate it again before applying.",
        409
      );
    }

    const finalResume = this.getResumeProfileSnapshotLocal();
    if (!finalResume) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "The saved resume is no longer available. Upload it again before applying.",
        409
      );
    }
    const finalResumeFile = this.getResumeFileLocal();
    const finalResumeHash = await resumeVersionHash(
      finalResume.profile,
      finalResumeFile?.contentHash
    );
    const confirmedResume = this.getResumeProfileSnapshotLocal();
    const confirmedResumeFile = this.getResumeFileLocal();
    if (
      !confirmedResume ||
      confirmedResume.profileJson !== finalResume.profileJson ||
      confirmedResume.updatedAt !== finalResume.updatedAt ||
      confirmedResume.languageAnalysisVersion !==
        finalResume.languageAnalysisVersion ||
      confirmedResumeFile?.key !== finalResumeFile?.key ||
      confirmedResumeFile?.contentHash !== finalResumeFile?.contentHash ||
      confirmedResumeFile?.updatedAt !== finalResumeFile?.updatedAt
    ) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "The resume changed while the application was being prepared. Start the application again with the current resume.",
        409
      );
    }
    assertEvaluationPolicy(finalResumeHash);

    const concurrentExisting = this.activeApplicationForUrl(canonical.applyUrl);
    if (concurrentExisting) return concurrentExisting;
    const runId = crypto.randomUUID();
    await this.startApplicationWorkflow({
      runId,
      userId: ownerId,
      ownerName: ownerId,
      jobUrl: canonical.applyUrl,
      jobTitle: posting.title,
      company: posting.company,
      matchScore: evaluation.score,
      evaluationId: evaluation.evaluationId,
      evaluationStatus: "evaluated",
      initiationType: "recommended",
      jobId: evaluation.jobId
    });
    return this.applicationDetail(runId);
  }

  private async createDirectApplicationRun(request: Request) {
    const input = (await request.json()) as { jobUrl?: string };
    if (typeof input.jobUrl !== "string") {
      throw new ApiError(
        "VALIDATION_ERROR",
        "A supported Lever or Greenhouse application URL is required.",
        400
      );
    }
    this.requireSavedResume();
    let canonical;
    try {
      canonical = parseJobPostingUrl(input.jobUrl);
    } catch (error) {
      if (error instanceof PostingResolutionError) {
        throw new ApiError("VALIDATION_ERROR", error.message, 400);
      }
      throw error;
    }
    const existing = this.activeApplicationForUrl(canonical.applyUrl);
    if (existing) return existing;
    await this.maybeMigrateSavedResumeLanguages();
    const resolved = await resolveJobPostingFromUrl(
      this.env,
      canonical.hostedUrl
    ).catch(() => null);
    const concurrentExisting = this.activeApplicationForUrl(canonical.applyUrl);
    if (concurrentExisting) return concurrentExisting;
    const ownerId = this.name.replace(/^resume:/, "");
    const runId = crypto.randomUUID();
    await this.startApplicationWorkflow({
      runId,
      userId: ownerId,
      ownerName: ownerId,
      jobUrl: canonical.applyUrl,
      jobTitle: resolved?.title || "Application draft",
      company: resolved?.company || canonical.companySite,
      evaluationStatus: "not_evaluated",
      initiationType: "user_direct",
      jobId: `${canonical.ats}:${canonical.postingId}`
    });
    return this.applicationDetail(runId);
  }

  private async createDemoApplicationRun() {
    const existing = this.activeApplicationForUrl(
      "https://workinghelper.com/demo/application-form"
    );
    if (existing) return existing;
    const ownerId = this.name.replace(/^resume:/, "");
    const runId = crypto.randomUUID();
    await this.startApplicationWorkflow({
      runId,
      userId: ownerId,
      ownerName: ownerId,
      jobUrl: "https://workinghelper.com/demo/application-form",
      jobTitle: "Blocked-application takeover lab",
      company: "AitherPath Demo",
      matchScore: 100,
      evaluationStatus: "evaluated",
      initiationType: "demo",
      jobId: "demo:blocked-application"
    });
    return this.applicationDetail(runId);
  }

  async startApplicationWorkflow(
    params: FormFillWorkflowParams,
    createdAt = Date.now()
  ) {
    this.ensureWeek3Tables();
    const isDemo =
      params.initiationType === "demo" &&
      params.jobUrl === "https://workinghelper.com/demo/application-form" &&
      params.company === "AitherPath Demo";
    const expectedOwner = this.name.replace(/^resume:/, "");
    if (params.userId !== expectedOwner || params.ownerName !== expectedOwner) {
      throw new Error("The application owner does not match this account.");
    }

    let canonicalApplyUrl = params.jobUrl;
    let ats: "greenhouse" | "lever" | "generic" = "generic";
    if (isDemo) {
      if (
        params.evaluationStatus !== "evaluated" ||
        params.matchScore !== 100
      ) {
        throw new Error("The application demo parameters are invalid.");
      }
    } else {
      const posting = parseJobPostingUrl(params.jobUrl);
      canonicalApplyUrl = posting.applyUrl;
      ats = posting.ats;
      if (params.initiationType === "recommended") {
        if (
          params.evaluationStatus !== "evaluated" ||
          !params.evaluationId ||
          !Number.isInteger(params.matchScore) ||
          (params.matchScore as number) < 0 ||
          (params.matchScore as number) > 100 ||
          (params.matchScore as number) <= APPLY_SCORE_THRESHOLD
        ) {
          throw new Error(
            `A recommended application requires a trusted evaluation strictly above ${APPLY_SCORE_THRESHOLD}.`
          );
        }
      } else if (params.initiationType === "user_direct") {
        if (
          params.evaluationStatus !== "not_evaluated" ||
          params.evaluationId !== undefined ||
          params.matchScore !== undefined
        ) {
          throw new Error(
            "A direct application must not depend on an evaluation or match score."
          );
        }
      } else {
        throw new Error("The application initiation type is invalid.");
      }
    }
    const existing = this.applicationRow(params.runId);
    if (existing?.workflowId) {
      return { runId: existing.runId, workflowId: existing.workflowId };
    }
    if (existing) {
      throw new Error(
        "This application run already exists but has no durable workflow. Start a new draft."
      );
    }
    const savedResume = isDemo ? null : this.getResumeProfileLocal();
    if (!isDemo && !savedResume) {
      throw new Error(
        "Upload and save a resume before starting an application."
      );
    }
    if (savedResume?.naturalLanguages === undefined) {
      throw new Error(
        "Resume language analysis is unavailable. Re-upload the resume before starting Auto Apply."
      );
    }
    this.sql`
      INSERT INTO application_runs (
        run_id, user_id, job_url, job_title, company, match_score, ats,
        status, current_page, shadow_mode, workflow_id, job_id,
        evaluation_id, evaluation_status, initiation_type,
        canonical_apply_url, created_at, updated_at
      ) VALUES (
        ${params.runId}, ${params.userId}, ${canonicalApplyUrl},
        ${params.jobTitle}, ${params.company}, ${params.matchScore ?? 0},
        ${ats}, ${"created"}, ${0}, ${1}, ${params.runId},
        ${params.jobId || null}, ${params.evaluationId || null},
        ${params.evaluationStatus}, ${params.initiationType},
        ${canonicalApplyUrl}, ${createdAt}, ${createdAt}
      )
    `;
    // Use the application run ID as the durable workflow instance ID and
    // persist it before starting the workflow. Workflows can invoke Agent RPC
    // callbacks immediately, so assigning the ID up front prevents the first
    // checkpoint from racing the post-start UPDATE below.
    const workflowId = params.runId;
    try {
      const startedWorkflowId = await this.runWorkflow(
        "FORM_FILL_WORKFLOW",
        params,
        {
          id: workflowId,
          metadata: {
            runId: params.runId,
            userId: params.userId,
            ownerName: params.ownerName
          }
        }
      );
      if (startedWorkflowId !== workflowId) {
        throw new Error("The application workflow returned an unexpected ID.");
      }
    } catch (error) {
      // workflow.create() may have accepted the deterministic instance before
      // a later tracking write failed. Best-effort termination prevents that
      // orphan from continuing after this run is marked failed.
      await this.terminateWorkflow(workflowId).catch(() => undefined);
      this.sql`
        UPDATE application_runs SET
          status = ${"failed"},
          workflow_id = ${null},
          message = ${"The durable application workflow could not start. Retry from the application control."},
          updated_at = ${Date.now()}
        WHERE run_id = ${params.runId}
      `;
      throw error;
    }
    return { runId: params.runId, workflowId };
  }

  private async evaluateSharedJob(job: JobSummary) {
    const agent = this.env.ChatAgent.get(
      this.env.ChatAgent.idFromName(this.applicationStorageName())
    );
    const response = await agent.fetch(
      new Request("https://workinghelper.com/internal/job-evaluations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-WorkingHelper-Internal": "applications"
        },
        body: JSON.stringify(job)
      })
    );
    const payload = await response.json<{
      data?: PersistedJobEvaluation;
      error?: { message?: string };
    }>();
    if (!response.ok || !payload.data?.evaluationId) {
      throw new Error(
        payload.error?.message || "The job evaluation could not be persisted."
      );
    }
    return payload.data;
  }

  private async getSharedLinkedInSessionId() {
    const owner = this.name.split(":")[0] || "anonymous";
    const agent = this.env.ChatAgent.get(
      this.env.ChatAgent.idFromName(`linkedin:${owner}`)
    );
    const response = await agent.fetch(
      new Request("https://workinghelper.com/internal/linkedin/session", {
        headers: { "X-WorkingHelper-Internal": "linkedin" }
      })
    );
    const payload = await response.json<{
      data?: { sessionId?: string | null };
    }>();
    return payload.data?.sessionId || null;
  }

  private async startProviderApplicationWorkflow(
    request: ProviderApplicationRequest
  ) {
    const linkedinSessionId =
      request.source === "linkedin"
        ? await this.getSharedLinkedInSessionId()
        : null;
    const applyUrl = await resolveProviderApplicationUrl(
      this.env,
      request,
      linkedinSessionId
    );
    return this.startSharedApplicationWorkflow("direct", { jobUrl: applyUrl });
  }

  private async startSharedApplicationWorkflow(
    path: "recommended" | "direct",
    body: { evaluationId: string } | { jobUrl: string }
  ) {
    const agent = this.env.ChatAgent.get(
      this.env.ChatAgent.idFromName(this.applicationStorageName())
    );
    const response = await agent.fetch(
      new Request(`https://workinghelper.com/internal/applications/${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-WorkingHelper-Internal": "applications"
        },
        body: JSON.stringify(body)
      })
    );
    const payload = await response.json<{
      data?: { run?: ApplicationRun };
      error?: { message?: string };
    }>();
    if (!response.ok || !payload.data?.run?.workflowId) {
      throw new Error(
        payload.error?.message || "Application Workflow could not be started."
      );
    }
    return {
      runId: payload.data.run.runId,
      workflowId: payload.data.run.workflowId
    };
  }

  private async sharedApplicationRequest<T>(
    runId: string,
    action?: "answers" | "approve" | "cancel",
    body?: unknown
  ) {
    const agent = this.env.ChatAgent.get(
      this.env.ChatAgent.idFromName(this.applicationStorageName())
    );
    let requestBody = body;
    if (action === "answers" || action === "approve") {
      const statusResponse = await agent.fetch(
        new Request(
          `https://workinghelper.com/internal/applications/${encodeURIComponent(runId)}`,
          {
            headers: { "X-WorkingHelper-Internal": "applications" }
          }
        )
      );
      const statusPayload = await statusResponse.json<{
        data?: { interrupt?: { interruptId?: string } };
      }>();
      const interruptId = statusPayload.data?.interrupt?.interruptId;
      if (!statusResponse.ok || !interruptId) {
        throw new Error(
          "The current application checkpoint is unavailable. Refresh its status before continuing."
        );
      }
      requestBody = {
        ...(body && typeof body === "object"
          ? (body as Record<string, unknown>)
          : {}),
        interruptId
      };
    }
    const response = await agent.fetch(
      new Request(
        `https://workinghelper.com/internal/applications/${encodeURIComponent(runId)}${
          action ? `/${action}` : ""
        }`,
        {
          method: action ? "POST" : "GET",
          headers: {
            "Content-Type": "application/json",
            "X-WorkingHelper-Internal": "applications"
          },
          body: action ? JSON.stringify(requestBody || {}) : undefined
        }
      )
    );
    const payload = await response.json<{
      data?: T;
      error?: { message?: string };
    }>();
    if (!response.ok || !payload.data) {
      throw new Error(payload.error?.message || "Application request failed.");
    }
    return payload.data;
  }

  private async answerApplication(runId: string, request: Request) {
    const input = (await request.json()) as {
      answers?: Record<string, string>;
      interruptId?: string;
      nonReusableFieldIds?: unknown;
    };
    const { workflowId, current } = this.validateApplicationInterrupt(
      runId,
      input.interruptId,
      "waiting_for_answer"
    );
    if (this.applicationInterruptWasAnswered(runId, current.interruptId)) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "This application prompt has already been answered. Refresh the task before answering again.",
        409
      );
    }
    const answers: Record<string, string> = {};
    for (const [rawFieldId, rawValue] of Object.entries(input.answers || {})) {
      if (typeof rawValue !== "string") continue;
      const fieldId = rawFieldId.trim();
      const value = rawValue.trim();
      if (fieldId && value) answers[fieldId] = value;
    }
    if (Object.keys(answers).length === 0) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "At least one answer is required.",
        400
      );
    }
    if (
      Object.keys(answers).length > 50 ||
      Object.entries(answers).some(
        ([fieldId, value]) => fieldId.length > 200 || value.length > 5000
      )
    ) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "Application answers exceed the allowed size.",
        400
      );
    }
    const allowedFieldIds = new Set(
      Array.isArray(current?.payload?.waitingFields)
        ? (current.payload.waitingFields as Array<{ fieldId?: unknown }>)
            .map((field) => field.fieldId)
            .filter((fieldId): fieldId is string => typeof fieldId === "string")
        : []
    );
    if (allowedFieldIds.size === 0) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "The current application question list is unavailable. Refresh before answering.",
        409
      );
    }
    if (Object.keys(answers).some((fieldId) => !allowedFieldIds.has(fieldId))) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "One or more answers do not belong to the current application page.",
        409
      );
    }
    if (
      input.nonReusableFieldIds !== undefined &&
      !Array.isArray(input.nonReusableFieldIds)
    ) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "The AI draft field list is invalid.",
        400
      );
    }
    const nonReusableFieldIds = (
      Array.isArray(input.nonReusableFieldIds) ? input.nonReusableFieldIds : []
    ).map((fieldId) => (typeof fieldId === "string" ? fieldId.trim() : ""));
    if (
      nonReusableFieldIds.length > 50 ||
      nonReusableFieldIds.some(
        (fieldId) =>
          !fieldId ||
          fieldId.length > 200 ||
          !allowedFieldIds.has(fieldId) ||
          !Object.hasOwn(answers, fieldId)
      ) ||
      new Set(nonReusableFieldIds).size !== nonReusableFieldIds.length
    ) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "One or more AI draft fields do not belong to these application answers.",
        400
      );
    }
    const deliveryKey = `${runId}:${current.interruptId}`;
    if (this.applicationAnswersInFlight.has(deliveryKey)) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "These application answers are already being delivered.",
        409
      );
    }
    this.applicationAnswersInFlight.add(deliveryKey);
    try {
      await this.sendWorkflowEvent("FORM_FILL_WORKFLOW", workflowId, {
        type: `application-answer-${runId}-${current.interruptId}`,
        payload: {
          answers,
          nonReusableFieldIds,
          interruptId: current.interruptId
        }
      });
      this.recordApplicationEvent(runId, "user:answered", {
        interruptId: current.interruptId,
        fieldIds: Object.keys(answers),
        nonReusableCount: nonReusableFieldIds.length
      });
    } finally {
      this.applicationAnswersInFlight.delete(deliveryKey);
    }
    return { accepted: true, runId };
  }

  private applicationInterruptWasAnswered(runId: string, interruptId: string) {
    if (this.applicationAnswersInFlight.has(`${runId}:${interruptId}`)) {
      return true;
    }
    return this.sql<{ payload_json: string }>`
      SELECT payload_json FROM application_events
      WHERE run_id = ${runId} AND event_type = ${"user:answered"}
      ORDER BY created_at DESC, rowid DESC LIMIT 20
    `.some((row) => {
      try {
        const payload = JSON.parse(row.payload_json) as {
          interruptId?: unknown;
        };
        return payload.interruptId === interruptId;
      } catch {
        return false;
      }
    });
  }

  /**
   * Generates an ephemeral, editable answer for one current question. The
   * client supplies only opaque IDs; question text, control metadata, profile,
   * and job context are reconstructed inside this account-owned object.
   */
  private async draftApplicationAnswer(runId: string, request: Request) {
    const input = (await request.json().catch(() => null)) as {
      interruptId?: unknown;
      fieldId?: unknown;
    } | null;
    if (
      !input ||
      typeof input.fieldId !== "string" ||
      !input.fieldId.trim() ||
      input.fieldId.length > 200
    ) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "Choose a current open application question for AI Auto.",
        400
      );
    }
    const fieldId = input.fieldId.trim();
    const { run, current } = this.validateApplicationInterrupt(
      runId,
      input.interruptId,
      "waiting_for_answer"
    );
    if (this.applicationInterruptWasAnswered(runId, current.interruptId)) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "This application prompt has already been answered. Refresh the task before requesting a draft.",
        409
      );
    }

    const resolveTrustedField = (checkpoint: typeof current) => {
      const waitingFields = Array.isArray(checkpoint.payload.waitingFields)
        ? (checkpoint.payload.waitingFields as Array<Record<string, unknown>>)
        : [];
      const matchingWaitingFields = waitingFields.filter(
        (field) => field.fieldId === fieldId
      );
      if (
        matchingWaitingFields.length !== 1 ||
        matchingWaitingFields[0].aiAutoEligible !== true
      ) {
        throw new ApiError(
          "VALIDATION_ERROR",
          "AI Auto is not available for this application question.",
          422
        );
      }
      const pageIndex = checkpoint.payload.pageIndex;
      if (
        typeof pageIndex !== "number" ||
        !Number.isSafeInteger(pageIndex) ||
        pageIndex < 0
      ) {
        throw new ApiError(
          "VALIDATION_ERROR",
          "The current application page is unavailable. Refresh the task before requesting a draft.",
          409
        );
      }
      const pageRow = this.sql<{ result_json: string }>`
        SELECT result_json FROM application_pages
        WHERE run_id = ${runId} AND page_index = ${pageIndex}
        LIMIT 1
      `[0];
      let page: ApplicationPageResult;
      try {
        page = JSON.parse(pageRow?.result_json || "") as ApplicationPageResult;
      } catch {
        throw new ApiError(
          "VALIDATION_ERROR",
          "The current application page is unavailable. Refresh the task before requesting a draft.",
          409
        );
      }
      const fields = Array.isArray(page.fields)
        ? page.fields.filter((field) => field?.descriptor?.fieldId === fieldId)
        : [];
      const pageWaitingFields = Array.isArray(page.waitingFields)
        ? page.waitingFields.filter((field) => field?.fieldId === fieldId)
        : [];
      const trustedWaitingField = pageWaitingFields[0];
      const groupedChoice =
        trustedWaitingField?.inputType === "multiselect" &&
        trustedWaitingField.aiAutoEligible === true &&
        trustedWaitingField.sensitive !== true;
      if (
        pageWaitingFields.length !== 1 ||
        (!groupedChoice &&
          (fields.length !== 1 || fields[0].mapping?.sensitive === true))
      ) {
        throw new ApiError(
          "VALIDATION_ERROR",
          "AI Auto is not available for this application question.",
          422
        );
      }
      const draftRequest = groupedChoice
        ? generatedChoiceAnswerRequest(pageIndex, trustedWaitingField)
        : assistedOpenAnswerRequest(pageIndex, fields[0]);
      const targetFieldIndex = page.fields.findIndex(
        (field) => field?.descriptor?.fieldId === fieldId
      );
      const surroundingQuestions = page.fields
        .flatMap((field, index) => {
          if (index === targetFieldIndex) return [];
          const request = assistedOpenAnswerRequest(pageIndex, field);
          return request ? [{ index, questionText: request.questionText }] : [];
        })
        .sort((left, right) => {
          const leftDistance = Math.abs(left.index - targetFieldIndex);
          const rightDistance = Math.abs(right.index - targetFieldIndex);
          return leftDistance - rightDistance || left.index - right.index;
        })
        .slice(0, 4)
        .sort((left, right) => left.index - right.index)
        .map(({ questionText }) => questionText);
      const waitingQuestion = matchingWaitingFields[0].question;
      const pageWaitingQuestion = trustedWaitingField?.question;
      const descriptorQuestion = groupedChoice
        ? pageWaitingQuestion
        : applicationQuestionText(fields[0].descriptor).slice(0, 1000);
      if (
        !draftRequest ||
        typeof waitingQuestion !== "string" ||
        typeof pageWaitingQuestion !== "string" ||
        typeof descriptorQuestion !== "string" ||
        openAnswerQuestionIdentity(waitingQuestion) !==
          openAnswerQuestionIdentity(pageWaitingQuestion) ||
        openAnswerQuestionIdentity(waitingQuestion) !==
          openAnswerQuestionIdentity(descriptorQuestion)
      ) {
        throw new ApiError(
          "VALIDATION_ERROR",
          "AI Auto is not available for this application question.",
          422
        );
      }
      return { draftRequest, page, surroundingQuestions };
    };

    const trusted = resolveTrustedField(current);
    const requestKey = `${runId}:${current.interruptId}:${fieldId}`;
    const now = Date.now();
    for (const [key, state] of this.applicationDraftRequests) {
      if (
        !state.inFlight &&
        now - state.windowStartedAt >= APPLICATION_DRAFT_WINDOW_MS
      ) {
        this.applicationDraftRequests.delete(key);
      }
    }
    let state = this.applicationDraftRequests.get(requestKey);
    if (!state || now - state.windowStartedAt >= APPLICATION_DRAFT_WINDOW_MS) {
      state = { windowStartedAt: now, count: 0 };
    }
    if (state.inFlight) return state.inFlight;
    if (state.count >= MAX_APPLICATION_DRAFTS_PER_FIELD) {
      throw new ApiError(
        "APPLICATION_ERROR",
        "AI Auto has reached the retry limit for this question. You can edit the existing draft or answer it manually.",
        429
      );
    }
    state.count += 1;

    const operation = (async () => {
      let answer: string | undefined;
      try {
        const profile = await this.applicationWorkflowProfile(run.userId, run);
        const answers = await generateOpenApplicationAnswers(this.env, {
          fields: [trusted.draftRequest],
          profile,
          company: run.company,
          jobTitle: run.jobTitle,
          page: {
            pageIndex: trusted.page.pageIndex,
            pageTitle: trusted.page.title,
            ats: trusted.page.ats,
            surroundingQuestions: trusted.surroundingQuestions
          },
          onUsage: (usage) => this.recordApplicationModelUsage(runId, usage),
          mode: "assisted"
        });
        answer = answers.get(fieldId)?.trim();
      } catch {
        throw new ApiError(
          "APPLICATION_ERROR",
          "AI Auto could not create a draft right now. Please try again.",
          503
        );
      }
      const latest = this.validateApplicationInterrupt(
        runId,
        current.interruptId,
        "waiting_for_answer"
      ).current;
      resolveTrustedField(latest);
      if (this.applicationInterruptWasAnswered(runId, current.interruptId)) {
        throw new ApiError(
          "VALIDATION_ERROR",
          "The application question changed while AI Auto was drafting. Refresh the task before continuing.",
          409
        );
      }
      if (!answer) {
        throw new ApiError(
          "APPLICATION_ERROR",
          "AI Auto could not produce a resume-grounded draft for this question. You can answer it manually.",
          422
        );
      }
      return { fieldId, answer };
    })();
    state.inFlight = operation;
    this.applicationDraftRequests.set(requestKey, state);
    try {
      return await operation;
    } finally {
      const latestState = this.applicationDraftRequests.get(requestKey);
      if (latestState?.inFlight === operation) {
        latestState.inFlight = undefined;
      }
    }
  }

  private async approveApplication(runId: string, request: Request) {
    const input = (await request.json()) as {
      approved?: boolean;
      approvalToken?: string;
      interruptId?: string;
    };
    const { workflowId, current } = this.validateApplicationInterrupt(
      runId,
      input.interruptId,
      "waiting_for_approval"
    );
    const approvalToken = input.approvalToken?.trim();
    if (!approvalToken) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "The submission approval token is invalid or already used.",
        409
      );
    }
    // Atomically consume the capability before attempting delivery. A second
    // request for the same checkpoint cannot pass this UPDATE, even if the
    // first request is still waiting for a Workflow event acknowledgement.
    const claimed = this.sql<{ run_id: string }>`
      UPDATE application_runs
      SET approval_used = ${1}, updated_at = ${Date.now()}
      WHERE run_id = ${runId}
        AND status = ${"waiting_for_approval"}
        AND approval_used = ${0}
        AND approval_token = ${approvalToken}
        AND approval_interrupt_id = ${current.interruptId}
        AND approval_interrupt_id = (
          SELECT id FROM application_events
          WHERE run_id = ${runId} AND event_type LIKE ${"interrupt:%"}
          ORDER BY created_at DESC, rowid DESC LIMIT 1
        )
      RETURNING run_id
    `;
    if (!claimed[0]) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "The submission approval token is invalid or already used.",
        409
      );
    }
    try {
      await this.sendWorkflowEvent("FORM_FILL_WORKFLOW", workflowId, {
        type: `application-approval-${runId}-${current.interruptId}`,
        payload: {
          approved: Boolean(input.approved),
          approvalToken,
          interruptId: current.interruptId
        }
      });
    } catch {
      // Event delivery is an exactly-once safety boundary. The Workflow may
      // have received the approval even when its acknowledgement was lost, so
      // never restore this token to an unused state or allow Submit to replay.
      this.recordApplicationEvent(runId, "user:approval-delivery-ambiguous", {
        interruptId: current.interruptId
      });
      throw new ApiError(
        "APPLICATION_ERROR",
        "Approval delivery could not be confirmed. Refresh the application status before taking any further action.",
        409
      );
    }
    this.recordApplicationEvent(runId, "user:approval", {
      interruptId: current.interruptId,
      approved: Boolean(input.approved)
    });
    return { accepted: true, approved: Boolean(input.approved) };
  }

  private async completeApplicationTakeover(runId: string, request: Request) {
    const input = (await request.json().catch(() => ({}))) as {
      interruptId?: string;
    };
    const { workflowId, current } = this.validateApplicationInterrupt(
      runId,
      input.interruptId,
      "waiting_for_takeover"
    );
    await this.sendWorkflowEvent("FORM_FILL_WORKFLOW", workflowId, {
      type: `application-takeover-${runId}-${current.interruptId}`,
      payload: {
        completed: true,
        interruptId: current.interruptId
      }
    });
    this.recordApplicationEvent(runId, "user:takeover-complete", {
      interruptId: current.interruptId
    });
    return { accepted: true, runId };
  }

  private async retryApplication(runId: string, request: Request) {
    const input = (await request.json().catch(() => ({}))) as {
      interruptId?: string;
    };
    const { workflowId, current } = this.validateApplicationInterrupt(
      runId,
      input.interruptId,
      "waiting_for_retry"
    );
    await this.sendWorkflowEvent("FORM_FILL_WORKFLOW", workflowId, {
      type: `application-retry-${runId}-${current.interruptId}`,
      payload: { retry: true, interruptId: current.interruptId }
    });
    this.recordApplicationEvent(runId, "user:retry", {
      interruptId: current.interruptId
    });
    return { accepted: true, runId };
  }

  private async applicationTakeover(runId: string) {
    const run = this.applicationRow(runId);
    if (!run?.browserSessionId) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "The application has no active Browser Run session yet.",
        409
      );
    }
    if (
      run.status !== "waiting_for_takeover" &&
      run.status !== "waiting_for_approval"
    ) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "Live View is available only while the application is paused for manual input or review.",
        409
      );
    }
    const latestPage = this.sql<{ url: string }>`
      SELECT url FROM application_pages
      WHERE run_id = ${runId}
      ORDER BY page_index DESC, updated_at DESC LIMIT 1
    `[0];
    const preferredUrl = latestPage?.url || run.jobUrl;
    const expectedOrigin = new URL(run.jobUrl).origin;
    const view = await getBrowserRunSessionView(
      this.env,
      run.browserSessionId,
      preferredUrl,
      expectedOrigin
    );
    this.recordApplicationEvent(runId, "user:takeover-opened", {
      status: run.status
    });
    return view;
  }

  private async cancelApplication(runId: string) {
    const run = this.applicationRow(runId);
    if (!run)
      throw new ApiError(
        "VALIDATION_ERROR",
        "Application run was not found.",
        404
      );
    if (
      [
        "ready_for_review",
        "submitted",
        "cancelled",
        "failed",
        "blocked"
      ].includes(run.status)
    ) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "This application task has already finished and cannot be cancelled.",
        409
      );
    }
    // Persist cancellation before terminating the Workflow. Its error callback
    // can race termination, and must observe this terminal state rather than
    // overwrite it with `failed`.
    await this.workflowUpdateApplication(runId, {
      status: "cancelled",
      message:
        "Cancellation was requested. No new action will start; if an external action was already in flight, verify its outcome with the destination."
    });
    if (run.workflowId) {
      await this.terminateWorkflow(run.workflowId).catch(() => undefined);
    }
    if (run.browserSessionId) {
      await this.workflowReleaseApplicationBrowserSession(
        runId,
        run.browserSessionId
      ).catch(() => undefined);
    }
    return { cancelled: true, runId };
  }

  private getResumeProfileSnapshotLocal() {
    this.ensureWeek3Tables();
    const row = this.sql<{
      profile_json: string;
      source_name: string | null;
      language_analysis_version: number;
      updated_at: number;
    }>`
      SELECT profile_json, source_name, language_analysis_version, updated_at
      FROM resume_profiles WHERE id = ${"default"} LIMIT 1
    `[0];
    if (!row) return null;
    try {
      return {
        profile: JSON.parse(row.profile_json) as ResumeProfile,
        profileJson: row.profile_json,
        sourceName: row.source_name || undefined,
        languageAnalysisVersion: row.language_analysis_version,
        updatedAt: row.updated_at
      };
    } catch {
      return null;
    }
  }

  private getResumeProfileLocal(): ResumeProfile | null {
    return this.getResumeProfileSnapshotLocal()?.profile || null;
  }

  private writeResumeProfileRowLocal(
    profile: ResumeProfile,
    sourceName: string | undefined,
    updatedAt: number
  ) {
    const existing = this.sql<{ created_at: number }>`
      SELECT created_at FROM resume_profiles WHERE id = ${"default"} LIMIT 1
    `;
    this.sql`
      INSERT OR REPLACE INTO resume_profiles (
        id, profile_json, source_name, language_analysis_version,
        created_at, updated_at
      ) VALUES (
        ${"default"}, ${JSON.stringify(profile)}, ${sourceName || null},
        ${resumeLanguageAnalysisVersionForProfile(profile)},
        ${existing[0]?.created_at || updatedAt}, ${updatedAt}
      )
    `;
    return profile;
  }

  private saveResumeProfileLocal(profile: ResumeProfile, sourceName?: string) {
    this.ensureWeek3Tables();
    return this.ctx.storage.transactionSync(() =>
      this.writeResumeProfileRowLocal(profile, sourceName, Date.now())
    );
  }

  private getResumeFileLocal() {
    const row = this.sql<{
      object_key: string;
      file_name: string;
      media_type: string;
      content_hash: string | null;
      updated_at: number;
    }>`SELECT object_key, file_name, media_type, content_hash, updated_at FROM resume_files WHERE id = ${"default"} LIMIT 1`[0];
    return row && row.media_type === "application/pdf"
      ? {
          key: row.object_key,
          name: row.file_name,
          mediaType: "application/pdf" as const,
          contentHash: row.content_hash || undefined,
          updatedAt: row.updated_at
        }
      : undefined;
  }

  private async stageResumePdfLocal(input: {
    fileData: string;
    fileName?: string;
    mediaType?: string;
  }): Promise<StagedResumePdf> {
    if ((input.mediaType || "application/pdf") !== "application/pdf") {
      throw new Error("Only PDF resume files can be saved.");
    }
    const bytes = Uint8Array.from(
      atob(normalizeFileData(input.fileData)),
      (character) => character.charCodeAt(0)
    );
    const ownerDigest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(this.name)
    );
    const ownerHash = [...new Uint8Array(ownerDigest)]
      .slice(0, 16)
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    const fileDigest = await crypto.subtle.digest("SHA-256", bytes);
    const contentHash = [...new Uint8Array(fileDigest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    // Never overwrite the object referenced by the committed SQLite snapshot.
    // A failed upload can leave an unreferenced immutable object, but it cannot
    // change the PDF attached to the previously committed resume.
    const objectKey = `${ownerHash}/resumes/${contentHash}.pdf`;
    const fileName = (input.fileName || "resume.pdf").replace(
      /[^a-zA-Z0-9._ -]/g,
      "_"
    );
    await this.env.RESUME_FILES.put(objectKey, bytes, {
      httpMetadata: { contentType: "application/pdf" },
      customMetadata: { originalName: fileName }
    });
    return {
      key: objectKey,
      name: fileName,
      mediaType: "application/pdf",
      contentHash,
      updatedAt: Date.now()
    };
  }

  private commitParsedResumeSnapshotLocal(
    profile: ResumeProfile,
    sourceName: string | undefined,
    file: StagedResumePdf
  ) {
    this.ensureWeek3Tables();
    return this.ctx.storage.transactionSync(() => {
      const saved = this.writeResumeProfileRowLocal(
        profile,
        sourceName,
        file.updatedAt
      );
      this.sql`
        INSERT OR REPLACE INTO resume_files (
          id, object_key, file_name, media_type, content_hash, updated_at
        ) VALUES (
          ${"default"}, ${file.key}, ${file.name}, ${file.mediaType},
          ${file.contentHash}, ${file.updatedAt}
        )
      `;
      return saved;
    });
  }

  private resumeOwnerName() {
    return this.currentMemoryOwnerName() || this.name || "anonymous";
  }

  /**
   * Auth sync happens on an HTTP request, while later chat/tool requests may
   * run after the Durable Object has hibernated. Keep the opaque Google owner
   * key in SQLite so resume/application routing does not fall back to a
   * transient chat object after hibernation.
   */
  private currentMemoryOwnerName() {
    if (this.memoryOwnerName) return this.memoryOwnerName;
    this.ensureWeek3Tables();
    const owner = this.sql<{ owner_name: string }>`
      SELECT owner_name FROM agent_identity WHERE id = ${"default"} LIMIT 1
    `[0]?.owner_name;
    if (owner) this.memoryOwnerName = owner;
    return owner || "";
  }

  private saveMemoryOwnerName(ownerName: string) {
    this.ensureWeek3Tables();
    this.memoryOwnerName = ownerName;
    this.sql`
      INSERT OR REPLACE INTO agent_identity (id, owner_name, updated_at)
      VALUES (${"default"}, ${ownerName}, ${Date.now()})
    `;
    return ownerName;
  }

  private applicationStorageName() {
    const ownerName = this.currentMemoryOwnerName();
    return ownerName ? `resume:${ownerName}` : this.name;
  }

  private async getSharedResumeProfile() {
    const ownerName = this.currentMemoryOwnerName();
    if (!ownerName) return this.getResumeProfileLocal();
    const agent = this.env.ChatAgent.get(
      this.env.ChatAgent.idFromName(`resume:${ownerName}`)
    );
    const response = await agent.fetch(
      new Request("https://workinghelper.com/internal/week3/resume/profile", {
        headers: { "X-WorkingHelper-Internal": "week3" }
      })
    );
    const payload = await response.json<{
      data?: { profile?: ResumeProfile | null };
    }>();
    return payload.data?.profile || null;
  }

  private async saveSharedResumeProfile(
    profile: ResumeProfile,
    sourceName?: string
  ) {
    const ownerName = this.currentMemoryOwnerName();
    if (!ownerName) {
      const saved = this.saveResumeProfileLocal(profile, sourceName);
      await indexResumeProfile(this.env, this.resumeOwnerName(), saved).catch(
        () => false
      );
      return saved;
    }
    const agent = this.env.ChatAgent.get(
      this.env.ChatAgent.idFromName(`resume:${ownerName}`)
    );
    const response = await agent.fetch(
      new Request("https://workinghelper.com/internal/week3/resume/profile", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "X-WorkingHelper-Internal": "week3"
        },
        body: JSON.stringify({ ...profile, sourceName })
      })
    );
    const payload = await response.json<{
      data?: { profile?: ResumeProfile };
    }>();
    const saved = payload.data?.profile || profile;
    await indexResumeProfile(this.env, ownerName, saved).catch(() => false);
    return saved;
  }

  private getLinkedInSessionId() {
    this.ensureWeek3Tables();
    return (
      this.sql<{ session_id: string }>`
      SELECT session_id FROM linkedin_browser_session WHERE id = ${"default"} LIMIT 1
    `[0]?.session_id || null
    );
  }

  private saveLinkedInSessionId(sessionId: string) {
    this.ensureWeek3Tables();
    this.sql`
      INSERT OR REPLACE INTO linkedin_browser_session (id, session_id, updated_at)
      VALUES (${"default"}, ${sessionId}, ${Date.now()})
    `;
    return sessionId;
  }

  private clearLinkedInSessionId() {
    this.ensureWeek3Tables();
    this.sql`DELETE FROM linkedin_browser_session WHERE id = ${"default"}`;
  }

  private pendingActionRepository(): PendingActionRepository {
    this.ensureWeek3Tables();

    return {
      insertIfAbsent: (action) => {
        this.sql`
          INSERT OR IGNORE INTO pending_actions (
            id,
            session_id,
            tool_name,
            normalized_arguments,
            preview,
            created_at,
            expires_at,
            status
          ) VALUES (
            ${action.id},
            ${action.sessionId},
            ${action.toolName},
            ${action.normalizedArguments},
            ${action.preview},
            ${action.createdAt},
            ${action.expiresAt},
            ${action.status}
          )
        `;
      },
      get: (id) => {
        const rows = this.sql<{
          id: string;
          session_id: string;
          tool_name: string;
          normalized_arguments: string;
          preview: string;
          created_at: number;
          expires_at: number;
          status: string;
        }>`SELECT * FROM pending_actions WHERE id = ${id} LIMIT 1`;
        const row = rows[0];
        if (!row) return null;

        return {
          id: row.id,
          sessionId: row.session_id,
          toolName: row.tool_name as PendingActionToolName,
          normalizedArguments: row.normalized_arguments,
          preview: row.preview,
          createdAt: row.created_at,
          expiresAt: row.expires_at,
          status: row.status as PendingActionStatus
        } satisfies PendingAction;
      },
      cancelPendingForTool: (toolName, exceptId) => {
        this.sql`
          UPDATE pending_actions
          SET status = ${"cancelled"}
          WHERE tool_name = ${toolName}
            AND id <> ${exceptId}
            AND status = ${"pending"}
        `;
      },
      transition: (id, from, to) => {
        const rows = this.sql<{ id: string }>`
          UPDATE pending_actions
          SET status = ${to}
          WHERE id = ${id} AND status = ${from}
          RETURNING id
        `;
        return rows.length === 1;
      }
    };
  }

  private getPreferences() {
    this.ensureWeek3Tables();
    const rows = this.sql<{
      time_zone: string;
      default_meeting_duration_minutes: number;
      default_calendar_id: string;
      created_at: number;
      updated_at: number;
    }>`SELECT * FROM user_preferences WHERE id = ${"default"} LIMIT 1`;

    if (rows[0]) {
      return {
        timeZone: rows[0].time_zone,
        defaultMeetingDurationMinutes: rows[0].default_meeting_duration_minutes,
        defaultCalendarId: rows[0].default_calendar_id,
        createdAt: rows[0].created_at,
        updatedAt: rows[0].updated_at
      };
    }

    const now = Date.now();
    this.sql`
      INSERT INTO user_preferences (
        id,
        time_zone,
        default_meeting_duration_minutes,
        default_calendar_id,
        created_at,
        updated_at
      )
      VALUES (${"default"}, ${"UTC"}, ${30}, ${"primary"}, ${now}, ${now})
    `;

    return {
      timeZone: "UTC",
      defaultMeetingDurationMinutes: 30,
      defaultCalendarId: "primary",
      createdAt: now,
      updatedAt: now
    };
  }

  private async patchPreferences(request: Request) {
    const current = this.getPreferences();
    const input = preferencesPatchSchema.parse(await request.json());
    const updated = {
      timeZone: input.timeZone ?? current.timeZone,
      defaultMeetingDurationMinutes:
        input.defaultMeetingDurationMinutes ??
        current.defaultMeetingDurationMinutes,
      defaultCalendarId: input.defaultCalendarId ?? current.defaultCalendarId,
      createdAt: current.createdAt,
      updatedAt: Date.now()
    };

    this.sql`
      UPDATE user_preferences
      SET
        time_zone = ${updated.timeZone},
        default_meeting_duration_minutes = ${updated.defaultMeetingDurationMinutes},
        default_calendar_id = ${updated.defaultCalendarId},
        updated_at = ${updated.updatedAt}
      WHERE id = ${"default"}
    `;

    return updated;
  }

  private listMemory(key?: string) {
    this.ensureWeek3Tables();
    if (key) {
      return this.sql<{
        key: string;
        value: string;
        created_at: number;
        updated_at: number;
      }>`SELECT key, value, created_at, updated_at FROM session_memory WHERE key = ${key} LIMIT 1`.map(
        (row) => ({
          key: row.key,
          value: row.value,
          createdAt: row.created_at,
          updatedAt: row.updated_at
        })
      );
    }

    return this.sql<{
      key: string;
      value: string;
      created_at: number;
      updated_at: number;
    }>`SELECT key, value, created_at, updated_at FROM session_memory ORDER BY updated_at DESC LIMIT 100`.map(
      (row) => ({
        key: row.key,
        value: row.value,
        createdAt: row.created_at,
        updatedAt: row.updated_at
      })
    );
  }

  private listMemoryKeys(keys: string[]) {
    const uniqueKeys = [
      ...new Set(keys.map((key) => key.trim()).filter(Boolean))
    ];
    return uniqueKeys.flatMap((key) => this.listMemory(key));
  }

  private async upsertMemory(request: Request) {
    this.ensureWeek3Tables();
    const input = memoryPostSchema.parse(await request.json());
    return this.saveMemoryValue(input.key, input.value);
  }

  private saveMemoryValue(key: string, value: string) {
    this.ensureWeek3Tables();
    const existing = this.sql<{ created_at: number }>`
      SELECT created_at FROM session_memory WHERE key = ${key} LIMIT 1
    `;
    const now = Date.now();
    const createdAt = existing[0]?.created_at ?? now;

    this.sql`
      INSERT OR REPLACE INTO session_memory (key, value, created_at, updated_at)
      VALUES (${key}, ${value}, ${createdAt}, ${now})
    `;

    return {
      key,
      value,
      createdAt,
      updatedAt: now
    };
  }

  private async listSharedMemory(key?: string) {
    const ownerName = this.currentMemoryOwnerName();
    if (!ownerName) {
      return this.listMemory(key);
    }

    const agentId = this.env.ChatAgent.idFromName(`memory:${ownerName}`);
    const agent = this.env.ChatAgent.get(agentId);
    const memoryUrl = new URL(
      "https://workinghelper.com/internal/week3/memory"
    );
    if (key) memoryUrl.searchParams.set("key", key);
    const response = await agent.fetch(
      new Request(memoryUrl, {
        headers: {
          "X-WorkingHelper-Internal": "week3"
        }
      })
    );
    const payload = await response.json<{
      data?: { memories?: MemoryEntry[] };
    }>();

    return payload.data?.memories || [];
  }

  private async saveSharedMemoryValue(key: string, value: string) {
    const ownerName = this.currentMemoryOwnerName();
    if (!ownerName) {
      const memory = this.saveMemoryValue(key, value);
      if (shouldIndexMemory(memory)) {
        await indexMemory(this.env, "anonymous", memory).catch(() => false);
      }
      return memory;
    }

    return this.saveMemoryForOwner(ownerName, key, value);
  }

  /** Save directly into an authenticated account's shared memory partition. */
  private async saveMemoryForOwner(
    ownerName: string,
    key: string,
    value: string
  ) {
    if (!ownerName.trim() || ownerName === "anonymous") {
      const memory = this.saveMemoryValue(key, value);
      if (shouldIndexMemory(memory)) {
        await indexMemory(this.env, "anonymous", memory).catch(() => false);
      }
      return memory;
    }

    const agentId = this.env.ChatAgent.idFromName(`memory:${ownerName}`);
    const agent = this.env.ChatAgent.get(agentId);
    const response = await agent.fetch(
      new Request("https://workinghelper.com/internal/week3/memory", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-WorkingHelper-Internal": "week3"
        },
        body: JSON.stringify({ key, value })
      })
    );
    const payload = await response.json<{
      data?: MemoryEntry;
    }>();

    if (!response.ok || !payload.data) {
      throw new Error("The account memory could not be updated.");
    }
    const memory = payload.data;
    if (shouldIndexMemory(memory)) {
      await indexMemory(this.env, ownerName, memory).catch(() => false);
    }
    return memory;
  }

  private async retrieveMemoryContext(query: string) {
    try {
      const ownerName = this.currentMemoryOwnerName() || "anonymous";
      const memories = await retrieveRelevantMemories(
        this.env,
        ownerName,
        query,
        5
      );
      if (memories.length > 0) return this.memoryContext(memories);

      // One-time-friendly migration path: legacy SQLite memories are used to
      // seed the vector index when a user has no indexed matches yet.
      const legacyMemories = await this.listSharedMemory();
      await Promise.all(
        legacyMemories
          .filter(shouldIndexMemory)
          .map((memory) =>
            indexMemory(this.env, ownerName, memory).catch(() => false)
          )
      );
      return this.memoryContext(legacyMemories.slice(0, 5));
    } catch {
      return "No relevant saved user memory found.";
    }
  }

  private async persistRefreshToken(refreshToken: string) {
    const secret = this.env.OAUTH_TOKEN_ENCRYPTION_KEY?.trim();
    if (!secret || !refreshToken) return;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveOAuthKey(secret);
    const encrypted = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      new TextEncoder().encode(refreshToken)
    );
    this.ensureWeek3Tables();
    this.sql`
      INSERT OR REPLACE INTO google_credentials (id, encrypted_refresh_token, updated_at)
      VALUES (${"default"}, ${`${encodeBase64(iv)}.${encodeBase64(new Uint8Array(encrypted))}`}, ${Date.now()})
    `;
  }

  private async getPersistedRefreshToken() {
    const secret = this.env.OAUTH_TOKEN_ENCRYPTION_KEY?.trim();
    if (!secret) return null;
    this.ensureWeek3Tables();
    const rows = this.sql<{ encrypted_refresh_token: string }>`
      SELECT encrypted_refresh_token FROM google_credentials WHERE id = ${"default"} LIMIT 1
    `;
    const encoded = rows[0]?.encrypted_refresh_token;
    if (!encoded) return null;
    try {
      const [ivEncoded, ciphertextEncoded] = encoded.split(".");
      const key = await deriveOAuthKey(secret);
      const decrypted = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: decodeBase64(ivEncoded) },
        key,
        decodeBase64(ciphertextEncoded)
      );
      return new TextDecoder().decode(decrypted);
    } catch {
      return null;
    }
  }

  private scheduledEmailRow(scheduleId: string) {
    this.ensureWeek3Tables();
    return this.sql<ScheduledEmailRow>`
      SELECT schedule_id, workflow_id, encrypted_payload, content_hash,
        send_at_utc, scheduled_at, time_zone, status, message_id, thread_id,
        error_code, approved_at, created_at, updated_at
      FROM scheduled_email_jobs
      WHERE schedule_id = ${scheduleId}
      LIMIT 1
    `[0];
  }

  private async encryptScheduledEmailPayload(payload: ScheduledEmailPayload) {
    const secret = this.env.OAUTH_TOKEN_ENCRYPTION_KEY?.trim();
    if (!secret) {
      throw new ApiError(
        "STORAGE_ERROR",
        "Scheduled email requires encrypted credential storage.",
        503
      );
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveOAuthKey(`${secret}:scheduled-email:v1`);
    const encrypted = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      new TextEncoder().encode(JSON.stringify(payload))
    );
    return `${encodeBase64(iv)}.${encodeBase64(new Uint8Array(encrypted))}`;
  }

  private async decryptScheduledEmailPayload(encryptedPayload: string) {
    const secret = this.env.OAUTH_TOKEN_ENCRYPTION_KEY?.trim();
    if (!secret || encryptedPayload === "purged") {
      throw new ApiError(
        "STORAGE_ERROR",
        "The scheduled email payload is unavailable.",
        500
      );
    }
    try {
      const [ivEncoded, ciphertextEncoded] = encryptedPayload.split(".");
      if (!ivEncoded || !ciphertextEncoded) throw new Error("Invalid payload");
      const key = await deriveOAuthKey(`${secret}:scheduled-email:v1`);
      const decrypted = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: decodeBase64(ivEncoded) },
        key,
        decodeBase64(ciphertextEncoded)
      );
      return scheduledEmailPayloadSchema.parse(
        JSON.parse(new TextDecoder().decode(decrypted))
      );
    } catch {
      throw new ApiError(
        "STORAGE_ERROR",
        "The scheduled email payload could not be decrypted.",
        500
      );
    }
  }

  private scheduledEmailResult(
    row: Pick<
      ScheduledEmailRow,
      "schedule_id" | "workflow_id" | "scheduled_at" | "time_zone"
    >
  ): ScheduledGmailEmailResult {
    return {
      scheduled: true,
      scheduleId: row.schedule_id,
      workflowId: row.workflow_id || row.schedule_id,
      scheduledAt: row.scheduled_at,
      timeZone: row.time_zone
    };
  }

  private async cancelActiveWorkflowForIntentChange(text: string) {
    if (
      !/calendar|meeting|appointment|schedule|instead|actually|contact/i.test(
        text
      )
    ) {
      return;
    }
    this.ensureWeek3Tables();
    const active = this.sql<{ id: string; workflow_id: string }>`
      SELECT id, workflow_id FROM active_workflows
      WHERE workflow_name = ${"SCHEDULE_MEETING_WORKFLOW"}
      LIMIT 1
    `;
    if (!active[0]) return;
    await this.terminateWorkflow(active[0].workflow_id).catch(() => undefined);
    this.sql`DELETE FROM active_workflows WHERE id = ${active[0].id}`;
  }

  private memoryContext(memories: MemoryEntry[]) {
    if (memories.length === 0) {
      return "No saved user memory yet.";
    }

    return memories
      .map((memory) => `- ${memory.key}: ${memory.value}`)
      .join("\n");
  }

  private messageText(message: unknown) {
    const candidate = message as {
      role?: string;
      content?: unknown;
      parts?: Array<{ type?: string; text?: string }>;
    };

    if (typeof candidate.content === "string") {
      return candidate.content;
    }

    if (Array.isArray(candidate.parts)) {
      return candidate.parts
        .map((part) => (part.type === "text" ? part.text || "" : ""))
        .join("")
        .trim();
    }

    return "";
  }

  private latestUserMessageText() {
    for (const message of [...this.messages].reverse()) {
      const candidate = message as { role?: string };

      if (candidate.role === "user") {
        return this.messageText(message);
      }
    }

    return "";
  }

  private async autoSaveExplicitMemory(
    text: string
  ): Promise<MemorySaveResult> {
    const cleanText = text.trim();
    if (!/\b(remember|save this|save that|keep this)\b/i.test(cleanText)) {
      return { status: "none" };
    }

    if (
      /\b(password|secret|token|api key|access token|refresh token)\b/i.test(
        cleanText
      )
    ) {
      return {
        status: "blocked",
        reason:
          "The user asked to save sensitive or secret information. Do not store it, and clearly tell the user it was not saved."
      };
    }

    const rememberedText = cleanText
      .replace(/^(please\s+)?remember\s+(that\s+)?/i, "")
      .replace(/^(please\s+)?save\s+(this|that)\s*:?/i, "")
      .trim();

    const saved = [
      await this.saveSharedMemoryValue(
        "profile:summary",
        rememberedText || cleanText
      )
    ];

    const nameMatch = rememberedText.match(
      /\bmy name is\s+([A-Za-z][A-Za-z\s.'-]{1,80})/i
    );
    if (nameMatch?.[1]) {
      saved.push(
        await this.saveSharedMemoryValue("profile:name", nameMatch[1].trim())
      );
    }

    return { status: "saved", memories: saved };
  }

  private async autoExtractProfileMemory(
    model: ReturnType<typeof createAgentModel>,
    text: string
  ): Promise<MemoryEntry[]> {
    const cleanText = text.trim();
    if (!cleanText) return [];

    try {
      const result = await generateObject({
        model: model.model,
        providerOptions: model.providerOptions,
        schema: profileMemoryExtractionSchema,
        schemaName: "user_profile_memory",
        schemaDescription:
          "Explicit, durable user profile facts extracted from the latest message.",
        system: `You extract durable personal profile facts from a user's latest message.
Return only facts the user explicitly stated, not guesses or temporary task details.
Save useful facts such as name, email, location, education, job-role preferences, work preferences, work authorization, sponsorship needs, recurring goals, and answers the user clearly gives for future job applications.
Use only these key formats:
- profile:name, profile:email, profile:phone, profile:location
- profile:address, profile:address_line_2, profile:city, profile:region, profile:country, profile:postal_code
- profile:linkedin, profile:github, profile:portfolio
- profile:preference:<short_name>, profile:goal:<short_name>
- profile:education:school|degree|field|start_date|end_date
- profile:work:authorization|requires_sponsorship|salary|remote_preference|current_company|current_title|available_date
- profile:demographics:gender|race_ethnicity|disability_status|veteran_status
Demographic and disability values may be saved only when the user clearly and directly states their own answer. Never infer them from a name, resume, location, writing, or another fact. Do not create a diagnosis or broaden the user's wording.
Never extract or save a default time zone here. An explicitly supplied IANA time zone is handled by a separate user-approval action. Do not save passwords, API keys, tokens, financial-account data, government IDs, medical records, or other secrets.
If there is no durable profile fact, return an empty memories array.`,
        prompt: cleanText,
        // Profile extraction is advisory and must not delay the user's main
        // request when the model provider is saturated.
        abortSignal: AbortSignal.timeout(8_000)
      });

      const extracted = result.object as ProfileMemoryExtraction;
      const saved: MemoryEntry[] = [];
      for (const candidate of extracted.memories) {
        // Default time-zone persistence is an explicit, approval-gated action.
        // Keep this defense even though the allowlist also excludes the key so
        // a model response can never bypass the confirmation popup.
        if (candidate.key.toLowerCase() === "profile:timezone") continue;
        if (!isAllowedAutomaticProfileKey(candidate.key)) continue;
        if (
          /password|secret|token|api.?key|access.?token|refresh.?token|oauth|social.?security|passport|credit.?card/i.test(
            `${candidate.key} ${candidate.value}`
          )
        ) {
          continue;
        }

        saved.push(
          await this.saveSharedMemoryValue(candidate.key, candidate.value)
        );
      }
      return saved;
    } catch {
      // Memory extraction must never prevent the main chat response.
      return [];
    }
  }

  override async fetch(request: Request) {
    const url = new URL(request.url);

    if (url.pathname === "/demo/application-form" && request.method === "GET") {
      return new Response(renderApplicationDemoPage(), {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Robots-Tag": "noindex, nofollow"
        }
      });
    }
    const requestId = getRequestId(request);

    if (url.pathname === "/internal/auth-sync") {
      if (request.headers.get("X-WorkingHelper-Internal") !== "auth-sync") {
        return errorJson(
          new ApiError("AUTHENTICATION_REQUIRED", "Internal route only.", 401),
          requestId
        );
      }

      this.gmailCookieHeader = request.headers.get("Cookie") || "";
      const refreshToken = getGoogleRefreshToken(request);
      if (refreshToken) await this.persistRefreshToken(refreshToken);
      const accessToken = getGoogleAccessToken(request);
      const identity = accessToken
        ? await getGoogleIdentity(accessToken).catch(() => null)
        : null;
      const agentOwner = this.name.split(":")[0] || "anonymous";
      const verifiedOwner = request.headers.get(
        "X-WorkingHelper-Verified-Owner"
      );
      this.saveMemoryOwnerName(
        verifiedOwner && /^google:[A-Za-z0-9_-]+$/.test(verifiedOwner)
          ? verifiedOwner
          : identity?.sub
            ? `google:${identity.sub}`
            : `anonymous:${agentOwner}`
      );
      return successJson({ synced: Boolean(this.gmailCookieHeader) });
    }

    if (url.pathname === "/internal/linkedin/session") {
      if (request.headers.get("X-WorkingHelper-Internal") !== "linkedin") {
        return errorJson(
          new ApiError("AUTHENTICATION_REQUIRED", "Internal route only.", 401),
          requestId
        );
      }
      if (request.method === "GET")
        return successJson({ sessionId: this.getLinkedInSessionId() });
      if (request.method === "PUT") {
        const body = (await request.json()) as { sessionId?: string };
        if (!body.sessionId?.trim()) {
          return errorJson(
            new ApiError("VALIDATION_ERROR", "Session ID is required.", 400),
            requestId
          );
        }
        return successJson({
          sessionId: this.saveLinkedInSessionId(body.sessionId.trim())
        });
      }
      if (request.method === "DELETE") {
        this.clearLinkedInSessionId();
        return successJson({ sessionId: null });
      }
    }

    if (url.pathname.startsWith("/internal/week3/")) {
      if (request.headers.get("X-WorkingHelper-Internal") !== "week3") {
        return errorJson(
          new ApiError("AUTHENTICATION_REQUIRED", "Internal route only.", 401),
          requestId
        );
      }

      try {
        if (
          url.pathname === "/internal/week3/preferences" &&
          request.method === "GET"
        ) {
          return successJson(this.getPreferences());
        }

        if (
          url.pathname === "/internal/week3/preferences" &&
          request.method === "PATCH"
        ) {
          return successJson(await this.patchPreferences(request));
        }

        if (
          url.pathname === "/internal/week3/memory" &&
          request.method === "GET"
        ) {
          const requestedKeys = url.searchParams.getAll("key");
          return successJson({
            memories:
              requestedKeys.length > 0
                ? this.listMemoryKeys(requestedKeys)
                : this.listMemory()
          });
        }

        if (
          url.pathname === "/internal/week3/memory" &&
          request.method === "POST"
        ) {
          return successJson(await this.upsertMemory(request), { status: 201 });
        }

        if (
          url.pathname === "/internal/week3/resume/profile" &&
          request.method === "GET"
        ) {
          return successJson({ profile: this.getResumeProfileLocal() });
        }

        if (
          url.pathname === "/internal/week3/resume/profile" &&
          (request.method === "PUT" || request.method === "POST")
        ) {
          const input = resumeProfilePostSchema.parse(await request.json());
          const { sourceName, ...profile } = input;
          const saved = this.saveResumeProfileLocal(profile, sourceName);
          await indexResumeProfile(
            this.env,
            this.resumeOwnerName(),
            saved
          ).catch(() => false);
          return successJson({ profile: saved }, { status: 201 });
        }

        if (
          url.pathname === "/internal/week3/resume/parse" &&
          request.method === "POST"
        ) {
          try {
            const input = resumeParseRequestSchema.parse(await request.json());
            const profile = await parseResumeText(this.env, input);
            let saved: ResumeProfile;
            try {
              if (input.fileData) {
                const stagedFile = await this.stageResumePdfLocal({
                  fileData: input.fileData,
                  fileName: input.fileName,
                  mediaType: input.mediaType
                });
                saved = this.commitParsedResumeSnapshotLocal(
                  profile,
                  input.fileName,
                  stagedFile
                );
              } else {
                saved = this.saveResumeProfileLocal(profile, input.fileName);
              }
              // Vectorize is a derived index. Run it only after the source of
              // truth (profile + PDF pointer) has committed atomically.
              await indexResumeProfile(
                this.env,
                this.resumeOwnerName(),
                saved
              ).catch(() => false);
            } catch (error) {
              console.error("Resume profile storage failed", error);
              return errorJson(
                new ApiError(
                  "STORAGE_ERROR",
                  "The resume was parsed, but the profile could not be saved.",
                  500
                ),
                requestId
              );
            }
            return successJson({ profile: saved }, { status: 201 });
          } catch (error) {
            console.error("Resume parsing failed", error);
            if (error instanceof z.ZodError) {
              return errorJson(
                new ApiError(
                  "VALIDATION_ERROR",
                  "The resume upload is invalid. Please upload a readable PDF.",
                  400
                ),
                requestId
              );
            }
            if (error instanceof ResumeParseError) {
              return errorJson(
                new ApiError("INTERNAL_ERROR", error.message, error.statusCode),
                requestId
              );
            }
            return errorJson(
              new ApiError(
                "INTERNAL_ERROR",
                "Resume parsing failed. Please try a smaller, text-readable PDF or try again later.",
                502
              ),
              requestId
            );
          }
        }

        return errorJson(
          new ApiError("VALIDATION_ERROR", "Unsupported storage route.", 404),
          requestId
        );
      } catch {
        return errorJson(
          new ApiError(
            "STORAGE_ERROR",
            "Unable to access session storage.",
            500
          ),
          requestId
        );
      }
    }

    if (url.pathname.startsWith("/internal/job-evaluations")) {
      if (request.headers.get("X-WorkingHelper-Internal") !== "applications") {
        return errorJson(
          new ApiError("AUTHENTICATION_REQUIRED", "Internal route only.", 401),
          requestId
        );
      }
      try {
        if (
          url.pathname === "/internal/job-evaluations" &&
          request.method === "POST"
        ) {
          return successJson(await this.createJobEvaluation(request), {
            status: 201
          });
        }
        const match = url.pathname.match(
          /^\/internal\/job-evaluations\/([0-9a-f-]{36})$/i
        );
        if (match && request.method === "GET") {
          const evaluation = this.evaluationRow(match[1]);
          return evaluation
            ? successJson(evaluation)
            : errorJson(
                new ApiError(
                  "VALIDATION_ERROR",
                  "The saved job evaluation was not found.",
                  404
                ),
                requestId
              );
        }
        return errorJson(
          new ApiError(
            "VALIDATION_ERROR",
            "Unsupported job evaluation route.",
            404
          ),
          requestId
        );
      } catch (error) {
        return errorJson(
          error instanceof ApiError
            ? error
            : new ApiError(
                "APPLICATION_ERROR",
                "The job evaluation could not be completed.",
                500
              ),
          requestId
        );
      }
    }

    if (url.pathname.startsWith("/internal/applications")) {
      if (request.headers.get("X-WorkingHelper-Internal") !== "applications") {
        return errorJson(
          new ApiError("AUTHENTICATION_REQUIRED", "Internal route only.", 401),
          requestId
        );
      }
      try {
        if (
          url.pathname === "/internal/applications/recommended" &&
          request.method === "POST"
        ) {
          return successJson(
            await this.createRecommendedApplicationRun(request),
            { status: 201 }
          );
        }
        if (
          url.pathname === "/internal/applications/direct" &&
          request.method === "POST"
        ) {
          return successJson(await this.createDirectApplicationRun(request), {
            status: 201
          });
        }
        const match = url.pathname.match(
          /^\/internal\/applications(?:\/([^/]+))?(?:\/(answer-draft|answers|approve|cancel|takeover|takeover-complete|retry))?$/
        );
        if (!match) {
          throw new ApiError(
            "VALIDATION_ERROR",
            "Unsupported application route.",
            404
          );
        }
        const runId = match?.[1] ? decodeURIComponent(match[1]) : null;
        const action = match?.[2] || null;
        if (runId === "demo" && !action && request.method === "POST") {
          return successJson(await this.createDemoApplicationRun(), {
            status: 201
          });
        }
        if (!runId && request.method === "POST") {
          throw new ApiError(
            "VALIDATION_ERROR",
            "Choose the direct or recommended application endpoint. Client-provided match scores are not accepted.",
            400
          );
        }
        if (!runId && request.method === "GET") {
          const applications = this.applicationList();
          return successJson({
            applications,
            dashboard: this.applicationDashboard()
          });
        }
        if (runId && !action && request.method === "GET") {
          const detail = this.applicationDetail(runId);
          return detail
            ? successJson(detail)
            : errorJson(
                new ApiError(
                  "VALIDATION_ERROR",
                  "Application run was not found.",
                  404
                ),
                requestId
              );
        }
        if (runId && action === "answers" && request.method === "POST") {
          return successJson(await this.answerApplication(runId, request));
        }
        if (runId && action === "answer-draft" && request.method === "POST") {
          return successJson(await this.draftApplicationAnswer(runId, request));
        }
        if (runId && action === "approve" && request.method === "POST") {
          return successJson(await this.approveApplication(runId, request));
        }
        if (runId && action === "cancel" && request.method === "POST") {
          return successJson(await this.cancelApplication(runId));
        }
        if (runId && action === "takeover" && request.method === "GET") {
          return successJson(await this.applicationTakeover(runId));
        }
        if (
          runId &&
          action === "takeover-complete" &&
          request.method === "POST"
        ) {
          return successJson(
            await this.completeApplicationTakeover(runId, request)
          );
        }
        if (runId && action === "retry" && request.method === "POST") {
          return successJson(await this.retryApplication(runId, request));
        }
        return errorJson(
          new ApiError(
            "VALIDATION_ERROR",
            "Unsupported application route.",
            404
          ),
          requestId
        );
      } catch (error) {
        return errorJson(
          error instanceof ApiError
            ? error
            : new ApiError(
                "APPLICATION_ERROR",
                error instanceof Error
                  ? error.message
                  : "Application operation failed.",
                500
              ),
          requestId
        );
      }
    }

    return super.fetch(request);
  }

  onConnect(_connection: Connection, ctx: ConnectionContext) {
    // The WebSocket upgrade carries the same HttpOnly cookies as normal requests.
    this.gmailCookieHeader = ctx.request.headers.get("Cookie") || "";
  }

  private async getGmailAccessToken() {
    const request = new Request("https://workinghelper.com", {
      headers: {
        Cookie: this.gmailCookieHeader
      }
    });

    const accessToken = getGoogleAccessToken(request);
    if (accessToken) return accessToken;

    const refreshToken = getGoogleRefreshToken(request);
    const config = getGoogleOAuthConfig(this.env);
    const persistedRefreshToken =
      refreshToken || (await this.getPersistedRefreshToken());
    if (!persistedRefreshToken || !config) return null;

    // Refresh only on the server so the browser never sees the Google client secret.
    const tokens = await refreshGoogleAccessToken(
      config,
      persistedRefreshToken
    );
    if (tokens.refresh_token)
      await this.persistRefreshToken(tokens.refresh_token);
    return tokens.access_token;
  }

  async onChatMessage(_onFinish: unknown, options?: OnChatMessageOptions) {
    const latestUserText = this.latestUserMessageText();
    const directApplication = trustedDirectApplicationRequest(latestUserText);
    if (directApplication) {
      return createUIMessageStreamResponse({
        stream: createDirectApplicationStartUiStream(
          directApplication.jobUrl,
          () =>
            this.startSharedApplicationWorkflow("direct", {
              jobUrl: directApplication.jobUrl
            })
        )
      });
    }
    const providerApplication =
      trustedProviderApplicationRequest(latestUserText);
    if (providerApplication) {
      return createUIMessageStreamResponse({
        stream: createProviderApplicationStartUiStream(
          providerApplication,
          () => this.startProviderApplicationWorkflow(providerApplication)
        )
      });
    }

    let agentModel;

    try {
      agentModel = createAgentModel(this.env, this.sessionAffinity);
    } catch (error) {
      const message =
        error instanceof ModelConfigurationError
          ? error.message
          : "The model provider is not configured correctly.";
      return new Response(message, { status: 503 });
    }

    const memorySaveResult = await this.autoSaveExplicitMemory(latestUserText);
    await this.cancelActiveWorkflowForIntentChange(latestUserText);
    const automaticallyExtractedMemories = await this.autoExtractProfileMemory(
      agentModel,
      latestUserText
    );
    // An explicit zone overrides the saved default for this turn, but does not
    // become a permanent preference until setDefaultTimeZone is approved.
    const explicitTimeZone = extractTimeZone(latestUserText);
    const timeZoneMemories = await this.listSharedMemory("profile:timezone");
    const memoryTimeZone = preferredTimeZoneFromMemory(timeZoneMemories);
    const memoryContext = await this.retrieveMemoryContext(latestUserText);
    const memorySaveInstruction =
      memorySaveResult.status === "saved"
        ? `The server saved the explicitly requested memory keys: ${memorySaveResult.memories
            .map((memory) => memory.key)
            .join(
              ", "
            )}. Confirm this briefly without calling the memory tool again.`
        : memorySaveResult.status === "blocked"
          ? memorySaveResult.reason
          : automaticallyExtractedMemories.length > 0
            ? `The server automatically saved these explicit profile facts: ${automaticallyExtractedMemories
                .map((memory) => memory.key)
                .join(
                  ", "
                )}. Mention this naturally only if relevant; do not call the memory tool again.`
            : "No profile memory was extracted for this request.";

    const pendingActions = new PendingActionService(
      this.pendingActionRepository(),
      this.sessionAffinity
    );
    const tools = createToolRegistry({
      env: this.env,
      latestUserText,
      getLinkedInSessionId: async () => {
        return this.getSharedLinkedInSessionId();
      },
      getGoogleAccessToken: () => this.getGmailAccessToken(),
      saveMemory: (key, value) => this.saveSharedMemoryValue(key, value),
      getResumeProfile: () => this.getSharedResumeProfile(),
      saveResumeProfile: (profile, sourceName) =>
        this.saveSharedResumeProfile(profile, sourceName),
      evaluateJob: (job) => this.evaluateSharedJob(job),
      getResumeOwnerName: () => this.resumeOwnerName(),
      startMeetingWorkflow: (params) => this.startMeetingWorkflow(params),
      startScheduledEmailWorkflow: (input) =>
        this.startScheduledEmailWorkflow(input),
      startRecommendedApplicationWorkflow: (evaluationId) =>
        this.startSharedApplicationWorkflow("recommended", { evaluationId }),
      startDirectApplicationWorkflow: (jobUrl) =>
        this.startSharedApplicationWorkflow("direct", { jobUrl }),
      startProviderApplicationWorkflow: (source, jobUrl) =>
        this.startProviderApplicationWorkflow({ source, jobUrl }),
      getApplicationStatus: (runId) =>
        this.sharedApplicationRequest<{
          run: ApplicationRun;
          pages: ApplicationPageResult[];
          approvalToken?: string;
        }>(runId),
      answerApplication: (runId, answers) =>
        this.sharedApplicationRequest(runId, "answers", { answers }),
      approveApplication: (runId, approvalToken, approved) =>
        this.sharedApplicationRequest(runId, "approve", {
          approvalToken,
          approved
        }),
      cancelApplication: (runId) =>
        this.sharedApplicationRequest(runId, "cancel"),
      pendingActions
    });

    const result = streamText({
      model: agentModel.model,
      providerOptions: agentModel.providerOptions,
      system: buildSystemPrompt({
        now: new Date(),
        timeZone: memoryTimeZone,
        explicitTimeZone,
        memoryContext,
        memorySaveInstruction
      }),
      messages: pruneMessages({
        messages: await convertToModelMessages(this.messages),
        toolCalls: "before-last-2-messages"
      }),
      tools,
      activeTools: selectActiveTools(latestUserText),
      stopWhen: stepCountIs(MAX_TOOL_STEPS),
      abortSignal: options?.abortSignal,
      timeout: { totalMs: 60_000 }
    });

    return result.toUIMessageStreamResponse({
      sendReasoning: false,
      onError: safeModelErrorMessage
    });
  }

  async startMeetingWorkflow(params: ScheduleMeetingWorkflowParams) {
    this.ensureWeek3Tables();
    const active = this.sql<{ id: string; workflow_id: string }>`
      SELECT id, workflow_id FROM active_workflows
      WHERE workflow_name = ${"SCHEDULE_MEETING_WORKFLOW"}
      LIMIT 1
    `;
    if (active[0]) {
      await this.terminateWorkflow(active[0].workflow_id).catch(
        () => undefined
      );
      this.sql`DELETE FROM active_workflows WHERE id = ${active[0].id}`;
    }

    const workflowId = await this.runWorkflow(
      "SCHEDULE_MEETING_WORKFLOW",
      params,
      {
        metadata: { memoryOwnerName: this.currentMemoryOwnerName() }
      }
    );
    this.sql`
      INSERT OR REPLACE INTO active_workflows (id, workflow_name, workflow_id, created_at)
      VALUES (${"schedule-meeting"}, ${"SCHEDULE_MEETING_WORKFLOW"}, ${workflowId}, ${Date.now()})
    `;
    return workflowId;
  }

  async startScheduledEmailWorkflow(input: ScheduledGmailEmailInput) {
    this.ensureWeek3Tables();

    const parsedPayload = scheduledEmailPayloadSchema.safeParse({
      to: input.to,
      subject: input.subject,
      body: input.body
    });
    if (!parsedPayload.success) {
      throw new ApiError(
        "VALIDATION_ERROR",
        parsedPayload.error.issues[0]?.message ||
          "The scheduled email content is invalid.",
        400
      );
    }
    const timing = validateScheduledEmailRequest(input);
    const ownerName = this.currentMemoryOwnerName();
    if (!ownerName.startsWith("google:")) {
      throw new ApiError(
        "AUTHENTICATION_REQUIRED",
        "Log in with Google before scheduling an email.",
        401
      );
    }

    // A delayed Workflow cannot depend on the browser still being open. Copy
    // the current HttpOnly refresh credential into encrypted Agent storage and
    // verify that a server-side refresh path is available before queueing.
    const cookieRequest = new Request("https://workinghelper.com", {
      headers: { Cookie: this.gmailCookieHeader }
    });
    const cookieRefreshToken = getGoogleRefreshToken(cookieRequest);
    if (cookieRefreshToken) {
      await this.persistRefreshToken(cookieRefreshToken);
    }
    if (!(await this.getPersistedRefreshToken())) {
      throw new ApiError(
        "REAUTHORIZATION_REQUIRED",
        "Google must be reconnected before an email can be scheduled.",
        401
      );
    }
    if (!(await this.getGmailAccessToken())) {
      throw new ApiError(
        "REAUTHORIZATION_REQUIRED",
        "Google authorization expired. Please log in again.",
        401
      );
    }

    const contentHash = await sha256Hex({
      ownerName,
      payload: parsedPayload.data,
      scheduledAt: timing.scheduledAt,
      timeZone: timing.timeZone
    });
    const scheduleId = `scheduled_email_${contentHash.slice(0, 48)}`;
    const workflowId = scheduleId;
    const existing = this.scheduledEmailRow(scheduleId);
    if (existing) {
      if (["scheduled", "sending", "sent"].includes(existing.status)) {
        return this.scheduledEmailResult(existing);
      }
      throw new ApiError(
        "GMAIL_API_ERROR",
        existing.status === "delivery_unknown"
          ? "The prior delivery result is unknown, so it will not be sent again automatically."
          : "This scheduled email could not be queued again safely.",
        409
      );
    }

    const now = Date.now();
    const encryptedPayload = await this.encryptScheduledEmailPayload(
      parsedPayload.data
    );
    this.sql`
      INSERT INTO scheduled_email_jobs (
        schedule_id, workflow_id, encrypted_payload, content_hash,
        send_at_utc, scheduled_at, time_zone, status, message_id,
        thread_id, error_code, approved_at, created_at, updated_at
      ) VALUES (
        ${scheduleId}, ${workflowId}, ${encryptedPayload}, ${contentHash},
        ${timing.sendAtMs}, ${timing.scheduledAt}, ${timing.timeZone},
        ${"scheduled"}, ${null}, ${null}, ${null}, ${now}, ${now}, ${now}
      )
    `;

    try {
      const startedWorkflowId = await this.runWorkflow(
        "SCHEDULED_EMAIL_WORKFLOW",
        { scheduleId, scheduledAt: timing.sendAtMs },
        {
          id: workflowId,
          metadata: { scheduleId, memoryOwnerName: ownerName }
        }
      );
      if (startedWorkflowId !== workflowId) {
        throw new Error(
          "The scheduled email workflow returned an unexpected ID."
        );
      }
      this.sql`
        INSERT OR REPLACE INTO active_workflows (
          id, workflow_name, workflow_id, created_at
        ) VALUES (
          ${`scheduled-email:${scheduleId}`},
          ${"SCHEDULED_EMAIL_WORKFLOW"}, ${workflowId}, ${now}
        )
      `;
    } catch {
      await this.terminateWorkflow(workflowId).catch(() => undefined);
      this.sql`
        UPDATE scheduled_email_jobs SET
          encrypted_payload = ${"purged"},
          status = ${"failed"},
          error_code = ${"workflow_start_failed"},
          updated_at = ${Date.now()}
        WHERE schedule_id = ${scheduleId} AND status = ${"scheduled"}
      `;
      throw new ApiError(
        "INTERNAL_ERROR",
        "The scheduled email workflow could not start. No message was sent.",
        503
      );
    }

    return this.scheduledEmailResult(
      this.scheduledEmailRow(scheduleId) || {
        schedule_id: scheduleId,
        workflow_id: workflowId,
        scheduled_at: timing.scheduledAt,
        time_zone: timing.timeZone
      }
    );
  }

  async workflowSearchContact(query: string) {
    const token = await this.getGmailAccessToken();
    if (!token) throw new Error("Google is not connected.");
    const contacts = await searchContacts(token, query, 10);
    if (contacts.length === 0)
      throw new Error(`No contact found for ${query}.`);
    if (contacts.length > 1)
      throw new Error(`Multiple contacts matched ${query}.`);
    const email = contacts[0].emails[0];
    if (!email) throw new Error(`Contact ${query} has no email address.`);
    return { displayName: contacts[0].displayName, email };
  }

  async workflowCheckAvailability(input: {
    startDateTime: string;
    endDateTime: string;
    timeZone: string;
  }) {
    const token = await this.getGmailAccessToken();
    if (!token) throw new Error("Google is not connected.");
    const result = await listCalendarEvents(token, {
      timeMin: new Date(input.startDateTime).toISOString(),
      timeMax: new Date(input.endDateTime).toISOString(),
      timeZone: input.timeZone,
      maxResults: 50
    });
    const start = new Date(input.startDateTime).getTime();
    const end = new Date(input.endDateTime).getTime();
    return result.events.filter((event) => {
      const eventStart = new Date(event.start).getTime();
      const eventEnd = new Date(event.end).getTime();
      return eventStart < end && eventEnd > start;
    });
  }

  async workflowCreateMeeting(input: {
    event: CreateCalendarEventInput;
    conflicts: Array<{ id: string }>;
    overwriteExisting: boolean;
  }) {
    const token = await this.getGmailAccessToken();
    if (!token) throw new Error("Google is not connected.");
    if (input.conflicts.length > 0 && !input.overwriteExisting) {
      throw new Error("The selected time overlaps an existing event.");
    }
    if (input.overwriteExisting) {
      for (const conflict of input.conflicts) {
        if (conflict.id) await deleteCalendarEvent(token, conflict.id);
      }
    }
    return createCalendarEvent(token, input.event);
  }

  async workflowSendNotification(input: {
    to: string;
    subject: string;
    body: string;
  }) {
    const token = await this.getGmailAccessToken();
    if (!token) throw new Error("Google is not connected.");
    return sendGmailMessage(token, input);
  }

  async workflowSendScheduledEmail(input: { scheduleId: string }) {
    this.ensureWeek3Tables();
    const claimed = this.sql<ScheduledEmailRow>`
      UPDATE scheduled_email_jobs SET
        status = ${"sending"},
        updated_at = ${Date.now()}
      WHERE schedule_id = ${input.scheduleId} AND status = ${"scheduled"}
      RETURNING schedule_id, workflow_id, encrypted_payload, content_hash,
        send_at_utc, scheduled_at, time_zone, status, message_id, thread_id,
        error_code, approved_at, created_at, updated_at
    `[0];

    if (!claimed) {
      const existing = this.scheduledEmailRow(input.scheduleId);
      if (existing?.status === "sent" && existing.message_id) {
        return {
          sent: true,
          messageId: existing.message_id,
          threadId: existing.thread_id || ""
        };
      }
      throw new Error(
        existing?.status === "delivery_unknown"
          ? "Scheduled email delivery is already in an unknown state."
          : "Scheduled email delivery was not eligible to run."
      );
    }

    let payload: ScheduledEmailPayload;
    let token: string | null;
    try {
      payload = await this.decryptScheduledEmailPayload(
        claimed.encrypted_payload
      );
      token = await this.getGmailAccessToken();
      if (!token) {
        throw new ApiError(
          "REAUTHORIZATION_REQUIRED",
          "Google authorization expired. Please log in again.",
          401
        );
      }
    } catch {
      this.sql`
        UPDATE scheduled_email_jobs SET
          encrypted_payload = ${"purged"},
          status = ${"failed"},
          error_code = ${"pre_send_failed"},
          updated_at = ${Date.now()}
        WHERE schedule_id = ${input.scheduleId} AND status = ${"sending"}
      `;
      throw new Error(
        "The scheduled email could not be prepared for delivery."
      );
    }

    try {
      const result = await sendGmailMessage(token, payload);
      this.sql`
        UPDATE scheduled_email_jobs SET
          encrypted_payload = ${"purged"},
          status = ${"sent"},
          message_id = ${result.id},
          thread_id = ${result.threadId},
          error_code = ${null},
          updated_at = ${Date.now()}
        WHERE schedule_id = ${input.scheduleId} AND status = ${"sending"}
      `;
      return {
        sent: true,
        messageId: result.id,
        threadId: result.threadId
      };
    } catch (error) {
      // An HTTP response from Gmail is a definitive failure. A transport-level
      // exception can occur after Gmail accepted the message, so mark it
      // unknown and never retry automatically.
      const status = error instanceof ApiError ? "failed" : "delivery_unknown";
      this.sql`
        UPDATE scheduled_email_jobs SET
          encrypted_payload = ${"purged"},
          status = ${status},
          error_code = ${
            status === "delivery_unknown"
              ? "provider_response_unknown"
              : "provider_rejected"
          },
          updated_at = ${Date.now()}
        WHERE schedule_id = ${input.scheduleId} AND status = ${"sending"}
      `;
      throw new Error(
        status === "delivery_unknown"
          ? "Gmail delivery could not be confirmed and will not be retried automatically."
          : "Gmail rejected the scheduled message."
      );
    }
  }

  async workflowEnsureApplicationBrowserSession(runId: string) {
    const existing = this.applicationRow(runId);
    if (!existing) throw new Error("Application run was not found.");
    if (existing.browserSessionId) return existing.browserSessionId;
    if (
      [
        "ready_for_review",
        "submitted",
        "cancelled",
        "failed",
        "blocked"
      ].includes(existing.status)
    ) {
      throw new Error("A completed application cannot acquire a browser.");
    }

    // Acquire and bind the capability in one Agent RPC. The page-processing
    // step is not allowed to start until this ID is durable, so a later parse,
    // model, or RPC failure can never orphan an untracked Browser Run.
    const candidate = await acquireApplicationBrowserSession(this.env);
    try {
      const current = this.applicationRow(runId);
      if (!current) throw new Error("Application run was not found.");
      if (current.browserSessionId) {
        await releaseApplicationBrowserSession(this.env, candidate);
        return current.browserSessionId;
      }
      if (
        [
          "ready_for_review",
          "submitted",
          "cancelled",
          "failed",
          "blocked"
        ].includes(current.status)
      ) {
        throw new Error("A completed application cannot acquire a browser.");
      }
      const bound = this.sql<{ run_id: string }>`
        UPDATE application_runs
        SET browser_session_id = ${candidate}, updated_at = ${Date.now()}
        WHERE run_id = ${runId}
          AND browser_session_id IS NULL
          AND status NOT IN (
            ${"ready_for_review"}, ${"submitted"}, ${"cancelled"},
            ${"failed"}, ${"blocked"}
          )
        RETURNING run_id
      `[0];
      if (!bound) {
        const winner = this.applicationRow(runId)?.browserSessionId;
        await releaseApplicationBrowserSession(this.env, candidate);
        if (winner) return winner;
        throw new Error("The Browser Run session could not be bound.");
      }
    } catch (error) {
      // If the candidate was not bound, never leave it running without a DB
      // reference. If it was bound, a replay sees and reuses it above.
      if (this.applicationRow(runId)?.browserSessionId !== candidate) {
        await releaseApplicationBrowserSession(this.env, candidate).catch(
          () => undefined
        );
      }
      throw error;
    }
    this.recordApplicationEvent(runId, "browser:acquired");
    return candidate;
  }

  private async applicationWorkflowProfile(
    ownerName: string,
    applicationRun: ApplicationRun | null
  ): Promise<ApplicantProfile> {
    const isDemo =
      applicationRun?.jobUrl ===
      "https://workinghelper.com/demo/application-form";
    const resume: ResumeProfile | null = isDemo
      ? {
          name: "AitherPath Demo Applicant",
          email: "demo@example.com",
          location: "New York, NY",
          naturalLanguages: [],
          skills: [
            { name: "TypeScript" },
            { name: "Cloudflare Workers" },
            { name: "Java" }
          ],
          projects: [],
          education: [
            {
              school: "AitherPath University",
              degree: "Master of Science",
              field: "Computer Science",
              startDate: "2023-09-01",
              endDate: "2025-05-20"
            },
            {
              school: "Example State University",
              degree: "Bachelor of Science",
              field: "Software Engineering",
              startDate: "2019-09-01",
              endDate: "2023-05-20"
            }
          ],
          experience: [
            {
              company: "AitherPath",
              title: "Backend Engineer",
              description: "Built reliable TypeScript APIs on Cloudflare.",
              technologies: ["TypeScript", "Cloudflare Workers"],
              startDate: "2025-06-01",
              endDate: "2026-08-01"
            },
            {
              company: "Example Systems",
              title: "Software Engineering Intern",
              description: "Developed Java services and automated tests.",
              technologies: ["Java", "SQL"],
              startDate: "2024-06-01",
              endDate: "2024-08-31"
            }
          ]
        }
      : this.getResumeProfileLocal();
    if (!resume) throw new Error("The resume profile is unavailable.");
    if (!isDemo && resume.naturalLanguages === undefined) {
      throw new Error(
        "Resume language analysis is unavailable. Re-upload the resume and start a fresh Auto Apply draft."
      );
    }

    const memoryAgent = this.env.ChatAgent.get(
      this.env.ChatAgent.idFromName(`memory:${ownerName}`)
    );
    const memoryUrl = new URL(
      "https://workinghelper.com/internal/week3/memory"
    );
    for (const key of APPLICANT_PROFILE_MEMORY_KEYS) {
      memoryUrl.searchParams.append("key", key);
    }
    const memoryResponse = await memoryAgent.fetch(
      new Request(memoryUrl, {
        headers: { "X-WorkingHelper-Internal": "week3" }
      })
    );
    const memoryPayload = await memoryResponse.json<{
      data?: { memories?: MemoryEntry[] };
    }>();
    const profile = buildApplicantProfile(
      resume,
      isDemo ? [] : memoryPayload.data?.memories || [],
      isDemo ? undefined : this.getResumeFileLocal()
    );
    if (isDemo) {
      profile.work.authorization = "Yes";
      profile.work.requiresSponsorship = "No";
      profile.work.remotePreference = "Remote";
      profile.work.availableDate = "2026-09-01";
      profile.preferences.favoriteProgrammingLanguage = "TypeScript";
    }
    return profile;
  }

  async workflowProcessApplicationPage(input: {
    runId: string;
    ownerName: string;
    url: string;
    pageIndex: number;
    browserSessionId?: string;
    initializeBrowserSession?: boolean;
    answers?: Record<string, string>;
    generatedAnswers?: GeneratedApplicationAnswerState;
    advance?: boolean;
    submitApproved?: boolean;
    approvalToken?: string;
    approvalInterruptId?: string;
    expectedUrl?: string;
    expectedOrigin?: string;
    expectedFingerprint?: string;
    expectedAction?: ApplicationPageResult["nextAction"];
  }) {
    const applicationRun = this.applicationRow(input.runId);
    if (input.submitApproved) {
      const run = this.sql<{
        approval_token: string | null;
        approval_interrupt_id: string | null;
        approval_used: number;
      }>`
        SELECT approval_token, approval_interrupt_id, approval_used
        FROM application_runs
        WHERE run_id = ${input.runId}
          AND status = ${"waiting_for_approval"}
          AND approval_token = ${input.approvalToken || ""}
          AND approval_interrupt_id = ${input.approvalInterruptId || ""}
          AND approval_interrupt_id = (
            SELECT id FROM application_events
            WHERE run_id = ${input.runId}
              AND event_type LIKE ${"interrupt:%"}
            ORDER BY created_at DESC, rowid DESC LIMIT 1
          )
        LIMIT 1
      `[0];
      if (
        !run?.approval_token ||
        !run.approval_interrupt_id ||
        !run.approval_used
      ) {
        throw new Error("Final submission has not been explicitly approved.");
      }
    }
    const profile = await this.applicationWorkflowProfile(
      input.ownerName,
      applicationRun
    );
    return processApplicationPage(this.env, {
      ...input,
      profile,
      company: applicationRun?.company,
      jobTitle: applicationRun?.jobTitle
    });
  }

  async workflowGenerateApplicationAnswers(input: {
    runId: string;
    ownerName: string;
    pageIndex: number;
    fields: GeneratedOpenAnswerRequest[];
    pageTitle?: string;
    sectionHeading?: string;
    ats?: string;
  }): Promise<GeneratedApplicationAnswerState> {
    const run = this.applicationRow(input.runId);
    if (!run?.workflowId || run.workflowId !== input.runId) {
      throw new Error("Application run was not found.");
    }
    if (["submitted", "failed", "blocked", "cancelled"].includes(run.status)) {
      return {};
    }
    const fields = input.fields.slice(0, 18).map((field) => ({
      ...field,
      stateKey: generatedOpenAnswerKey(input.pageIndex, field.fieldId),
      questionIdentity: openAnswerQuestionIdentity(field.questionText)
    }));
    const profile = await this.applicationWorkflowProfile(input.ownerName, run);
    const answers = await generateOpenApplicationAnswers(this.env, {
      fields,
      profile,
      company: run.company,
      jobTitle: run.jobTitle,
      page: {
        pageIndex: input.pageIndex,
        pageTitle: input.pageTitle,
        sectionHeading: input.sectionHeading,
        ats: input.ats
      },
      onUsage: (usage) => this.recordApplicationModelUsage(input.runId, usage)
    });
    return generatedOpenAnswerDelta(fields, answers);
  }

  async workflowReleaseApplicationBrowserSession(
    runId: string,
    sessionId: string
  ) {
    const run = this.applicationRow(runId);
    if (!run || run.browserSessionId !== sessionId) return;
    const released = await releaseApplicationBrowserSession(
      this.env,
      sessionId
    );
    if (!released) return;
    const cleared = this.sql<{ run_id: string }>`
      UPDATE application_runs
      SET browser_session_id = ${null}, updated_at = ${Date.now()}
      WHERE run_id = ${runId} AND browser_session_id = ${sessionId}
      RETURNING run_id
    `[0];
    if (cleared) this.recordApplicationEvent(runId, "browser:released");
  }

  async workflowRecordApplicationPage(
    runId: string,
    result: ApplicationPageResult & { browserSessionId?: string }
  ) {
    this.ensureWeek3Tables();
    const persistedResult = this.redactApplicationPage(result);
    const telemetry = applicationPageTelemetryPayload(result);
    this.sql`
      INSERT OR REPLACE INTO application_pages (
        run_id, page_index, url, title, fingerprint, result_json, updated_at
      ) VALUES (
        ${runId}, ${result.pageIndex}, ${persistedResult.url}, ${result.title},
        ${result.fingerprint}, ${JSON.stringify(persistedResult)}, ${Date.now()}
      )
    `;
    this.sql`
      UPDATE application_runs
      SET ats = ${result.ats}, current_page = ${result.pageIndex},
          browser_session_id = ${result.browserSessionId || null},
          updated_at = ${Date.now()}
      WHERE run_id = ${runId}
    `;
    this.recordApplicationEvent(runId, "page:observed", telemetry);
  }

  async workflowCreateApplicationInterrupt(
    runId: string,
    kind: "questions" | "human_verification" | "retry" | "final_approval",
    payload: Record<string, unknown>
  ) {
    const run = this.applicationRow(runId);
    // startApplicationWorkflow assigns and persists the deterministic workflow
    // ID before execution starts, so every callback must already be attached
    // to that exact workflow instance.
    if (!run?.workflowId || run.workflowId !== runId) {
      throw new Error("Application run was not found.");
    }
    if (
      [
        "ready_for_review",
        "submitted",
        "cancelled",
        "failed",
        "blocked"
      ].includes(run.status)
    ) {
      throw new Error(
        "A completed application cannot create a new checkpoint."
      );
    }
    const interruptId = crypto.randomUUID();
    const storedPayload = this.sanitizeApplicationInterruptPayload(
      kind,
      payload
    );
    this.recordApplicationEvent(
      runId,
      `interrupt:${kind}`,
      storedPayload,
      interruptId
    );
    return interruptId;
  }

  async workflowUpdateApplication(
    runId: string,
    update: {
      status?: ApplicationStatus;
      currentPage?: number;
      browserSessionId?: string | null;
      message?: string;
    }
  ): Promise<ApplicationStatus> {
    this.ensureWeek3Tables();
    const run = this.applicationRow(runId);
    if (!run) throw new Error("Application run was not found.");
    const terminal = new Set<ApplicationStatus>([
      "ready_for_review",
      "submitted",
      "failed",
      "blocked",
      "cancelled"
    ]);
    if (
      terminal.has(run.status) &&
      update.status &&
      update.status !== run.status
    ) {
      return run.status;
    }
    const effectiveStatus = update.status || run.status;
    this.sql`
      UPDATE application_runs SET
        status = ${effectiveStatus},
        current_page = ${update.currentPage ?? run.currentPage},
        browser_session_id = ${
          update.browserSessionId === undefined
            ? run.browserSessionId || null
            : update.browserSessionId
        },
        message = ${update.message || run.message || null},
        updated_at = ${Date.now()}
      WHERE run_id = ${runId}
    `;
    this.broadcast(
      JSON.stringify({ type: "application-progress", runId, ...update })
    );
    return effectiveStatus;
  }

  async workflowSaveApplicationAnswers(
    runId: string,
    answers: Record<string, string>,
    waitingFields: ApplicationWaitingField[],
    ownerName: string,
    sourceUrl: string
  ) {
    this.ensureWeek3Tables();
    // The Workflow durably carries field-id answers for this run. Cross-run
    // reuse is stored in the authenticated memory partition by semantic
    // question/canonical key, never in the application event log.
    this.sql`DELETE FROM application_answers WHERE run_id = ${runId}`;
    const sourceOrigin = (() => {
      try {
        return new URL(sourceUrl).origin;
      } catch {
        return undefined;
      }
    })();
    const fieldsById = new Map(
      waitingFields.map((field) => [field.fieldId, field] as const)
    );
    const savedKeys: string[] = [];
    for (const [fieldId, value] of Object.entries(answers)) {
      const field = fieldsById.get(fieldId);
      if (!field || !value.trim()) continue;
      const canonicalKey = field.canonicalKey ?? null;
      if (canPersistAsReusableApplicationAnswer(field)) {
        try {
          const savedAnswer = savedAnswerFromWaitingField(field, value, {
            sourceOrigin
          });
          const memory = await serializeSavedAnswerMemory(savedAnswer);
          await this.saveMemoryForOwner(ownerName, memory.key, memory.value);
          savedKeys.push(memory.key);
        } catch {
          // A persistence/embedding outage must not trap an already-confirmed
          // answer inside the workflow. The current run still resumes safely.
        }
      }

      // Standard facts receive an exact profile key as well, so a repeated
      // ATS can fill them even when Vectorize retrieval is temporarily down.
      const profileKey =
        canPersistAsGlobalProfileValue(field) && canonicalKey
          ? APPLICATION_PROFILE_MEMORY_KEYS[canonicalKey]
          : undefined;
      if (profileKey) {
        try {
          await this.saveMemoryForOwner(ownerName, profileKey, value.trim());
          savedKeys.push(profileKey);
        } catch {
          // See the best-effort persistence note above.
        }
      }
    }
    this.recordApplicationEvent(runId, "answers:saved-to-account-memory", {
      fieldIds: Object.keys(answers),
      memoryCount: savedKeys.length
    });
  }

  async workflowSetApplicationApproval(
    runId: string,
    approvalToken: string,
    interruptId: string
  ) {
    this.ensureWeek3Tables();
    const run = this.applicationRow(runId);
    const current = this.latestApplicationInterrupt(runId);
    if (
      !run ||
      run.status !== "waiting_for_approval" ||
      !approvalToken.trim() ||
      !interruptId.trim() ||
      current?.kind !== "final_approval" ||
      current.interruptId !== interruptId
    ) {
      throw new Error("The application is not eligible for final approval.");
    }
    // Bind the one-time capability to the latest durable checkpoint. Replaying
    // this RPC with the same token is idempotent, while a different token for
    // the same checkpoint or any stale checkpoint fails closed.
    const prepared = this.sql<{ run_id: string }>`
      UPDATE application_runs
      SET approval_token = ${approvalToken},
          approval_interrupt_id = ${interruptId},
          approval_used = ${0},
          updated_at = ${Date.now()}
      WHERE run_id = ${runId}
        AND status = ${"waiting_for_approval"}
        AND EXISTS (
          SELECT 1 FROM application_events
          WHERE id = ${interruptId}
            AND run_id = ${runId}
            AND event_type = ${"interrupt:final_approval"}
        )
        AND ${interruptId} = (
          SELECT id FROM application_events
          WHERE run_id = ${runId} AND event_type LIKE ${"interrupt:%"}
          ORDER BY created_at DESC, rowid DESC LIMIT 1
        )
        AND (
          approval_interrupt_id IS NULL
          OR approval_interrupt_id <> ${interruptId}
          OR (
            approval_interrupt_id = ${interruptId}
            AND approval_used = ${0}
            AND (approval_token IS NULL OR approval_token = ${approvalToken})
          )
        )
      RETURNING run_id
    `;
    if (!prepared[0]) {
      throw new Error(
        "The final approval capability is stale or has already been consumed."
      );
    }
  }

  async onWorkflowProgress(
    workflowName: string,
    instanceId: string,
    progress: unknown
  ) {
    this.broadcast(
      JSON.stringify({
        type: "workflow-progress",
        workflowName,
        instanceId,
        progress
      })
    );
  }

  async onWorkflowComplete(
    workflowName: string,
    instanceId: string,
    result?: unknown
  ) {
    this.sql`DELETE FROM active_workflows WHERE workflow_id = ${instanceId}`;
    this.broadcast(
      JSON.stringify({
        type: "workflow-complete",
        workflowName,
        instanceId,
        result
      })
    );
  }

  async onWorkflowError(
    workflowName: string,
    instanceId: string,
    _error: unknown
  ) {
    this.sql`DELETE FROM active_workflows WHERE workflow_id = ${instanceId}`;
    if (workflowName === "SCHEDULED_EMAIL_WORKFLOW") {
      this.sql`
        UPDATE scheduled_email_jobs SET
          encrypted_payload = ${"purged"},
          status = CASE
            WHEN status = ${"sending"} THEN ${"delivery_unknown"}
            WHEN status = ${"scheduled"} THEN ${"failed"}
            ELSE status
          END,
          error_code = CASE
            WHEN status = ${"sending"} THEN ${"workflow_delivery_unknown"}
            WHEN status = ${"scheduled"} THEN ${"workflow_failed_before_send"}
            ELSE error_code
          END,
          updated_at = ${Date.now()}
        WHERE workflow_id = ${instanceId}
          AND status IN (${"scheduled"}, ${"sending"})
      `;
    }
    if (workflowName === "FORM_FILL_WORKFLOW") {
      const run = this.sql<{ run_id: string; status: ApplicationStatus }>`
        SELECT run_id, status FROM application_runs
        WHERE workflow_id = ${instanceId} LIMIT 1
      `[0];
      if (
        run &&
        ![
          "ready_for_review",
          "submitted",
          "cancelled",
          "blocked",
          "failed"
        ].includes(run.status)
      ) {
        const application = this.applicationRow(run.run_id);
        if (application?.browserSessionId) {
          await this.workflowReleaseApplicationBrowserSession(
            run.run_id,
            application.browserSessionId
          ).catch(() => undefined);
        }
        this.sql`
          UPDATE application_runs SET
            status = ${"failed"},
            message = ${"The application workflow stopped unexpectedly. No final submission was attempted; start a new draft or retry after reviewing the error."},
            updated_at = ${Date.now()}
          WHERE run_id = ${run.run_id}
            AND status NOT IN (${"ready_for_review"}, ${"submitted"}, ${"cancelled"}, ${"blocked"}, ${"failed"})
        `;
        this.recordApplicationEvent(run.run_id, "workflow:error", {
          workflowName,
          instanceId
        });
      }
    }
    this.broadcast(
      JSON.stringify({
        type: "workflow-error",
        workflowName,
        instanceId,
        error: {
          code: "WORKFLOW_EXECUTION_FAILED",
          message: "The workflow stopped unexpectedly."
        }
      })
    );
  }
}

export { ScheduleMeetingWorkflow } from "./workflows/scheduleMeeting";
export { FormFillWorkflow } from "./workflows/formFill";
export { ScheduledEmailWorkflow } from "./workflows/scheduledEmail";
export { ChatDirectory };

export default {
  async fetch(request: Request, env: Env) {
    const canonicalRedirect = redirectToCanonicalUrl(request);
    if (canonicalRedirect) return canonicalRedirect;

    const url = new URL(request.url);

    // This deterministic form is a top-level Worker route. Keeping it here
    // makes the workflow's public URL reachable without first routing through
    // a named Agent Durable Object (which would otherwise fall through to the
    // static asset handler and return 404).
    if (url.pathname === "/demo/application-form") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method not allowed", {
          status: 405,
          headers: { Allow: "GET, HEAD" }
        });
      }
      const body =
        request.method === "HEAD" ? null : renderApplicationDemoPage();
      return new Response(body, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Robots-Tag": "noindex, nofollow",
          "Content-Security-Policy":
            "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
        }
      });
    }

    // Agent-internal routes are callable only through a same-Worker Durable
    // Object stub. Reject them before routeAgentRequest so a public caller
    // cannot forge one of the fixed internal marker headers.
    const isPublicInternalRoute =
      url.pathname === "/internal" ||
      url.pathname.startsWith("/internal/") ||
      /^\/agents\/[^/]+\/[^/]+\/internal(?:\/|$)/.test(url.pathname);
    if (isPublicInternalRoute) {
      return errorJson(
        new ApiError("AUTHENTICATION_REQUIRED", "Internal route only.", 404),
        getRequestId(request)
      );
    }

    // Account-owned chat instances are selected only after verifying the
    // Google OAuth cookies in the custom route. Never allow a caller to skip
    // that check by addressing a Durable Object through /agents/... directly.
    if (isProtectedDefaultAgentRoute(url.pathname)) {
      return errorJson(
        new ApiError("AUTHENTICATION_REQUIRED", "Chat not found.", 404),
        getRequestId(request)
      );
    }

    const accountChatResponse = await handleAccountChatRoutes(request, env);
    if (accountChatResponse) return accountChatResponse;

    // User-facing LinkedIn connection flow. The browser session is keyed by
    // the signed-in/anonymous app user, so users never need to copy a session
    // ID from a terminal or the Cloudflare dashboard.
    if (
      url.pathname === "/api/linkedin/connect/start" &&
      request.method === "POST"
    ) {
      const agentName = url.searchParams.get("name")?.trim();
      if (!agentName) {
        return errorJson(
          new ApiError("VALIDATION_ERROR", "User name is required.", 400),
          getRequestId(request)
        );
      }
      try {
        const session = await startLinkedInBrowserSession(env);
        const owner = agentName.split(":")[0] || agentName;
        const agent = env.ChatAgent.get(
          env.ChatAgent.idFromName(`linkedin:${owner}`)
        );
        const saved = await agent.fetch(
          new Request("https://workinghelper.com/internal/linkedin/session", {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              "X-WorkingHelper-Internal": "linkedin"
            },
            body: JSON.stringify({ sessionId: session.sessionId })
          })
        );
        if (!saved.ok) {
          throw new ApiError(
            "JOB_SEARCH_ERROR",
            "Unable to bind the LinkedIn session to this user.",
            502
          );
        }
        return successJson(session);
      } catch (error) {
        return errorJson(
          error instanceof ApiError
            ? error
            : new ApiError(
                "JOB_SEARCH_ERROR",
                "Unable to start the LinkedIn login session.",
                502
              ),
          getRequestId(request)
        );
      }
    }

    if (
      url.pathname === "/api/linkedin/connect/status" &&
      request.method === "GET"
    ) {
      const agentName = url.searchParams.get("name")?.trim();
      if (!agentName) {
        return errorJson(
          new ApiError("VALIDATION_ERROR", "User name is required.", 400),
          getRequestId(request)
        );
      }
      try {
        const owner = agentName.split(":")[0] || agentName;
        const agent = env.ChatAgent.get(
          env.ChatAgent.idFromName(`linkedin:${owner}`)
        );
        const response = await agent.fetch(
          new Request("https://workinghelper.com/internal/linkedin/session", {
            headers: { "X-WorkingHelper-Internal": "linkedin" }
          })
        );
        const payload = await response.json<{
          data?: { sessionId?: string | null };
        }>();
        const sessionId = payload.data?.sessionId || null;
        if (!sessionId)
          return successJson({ sessionId: null, authenticated: false });
        return successJson(
          await getLinkedInBrowserSessionStatus(env, sessionId)
        );
      } catch (error) {
        // A Browser Run session is ephemeral. Treat an expired/not-found
        // session as a normal disconnected state and remove the stale binding
        // so the client does not keep polling an ID that will always return
        // 404/410.
        if (
          error instanceof ApiError &&
          (error.status === 404 || error.status === 410)
        ) {
          const owner = agentName.split(":")[0] || agentName;
          const agent = env.ChatAgent.get(
            env.ChatAgent.idFromName(`linkedin:${owner}`)
          );
          await agent.fetch(
            new Request("https://workinghelper.com/internal/linkedin/session", {
              method: "DELETE",
              headers: { "X-WorkingHelper-Internal": "linkedin" }
            })
          );
          return successJson({
            sessionId: null,
            authenticated: false,
            expired: true
          });
        }
        return errorJson(
          error instanceof ApiError
            ? error
            : new ApiError(
                "JOB_SEARCH_ERROR",
                "Unable to inspect the LinkedIn login session.",
                502
              ),
          getRequestId(request)
        );
      }
    }

    if (
      url.pathname === "/api/linkedin/session/start" &&
      request.method === "POST"
    ) {
      const expectedToken = env.LINKEDIN_BROWSER_API_TOKEN?.trim();
      if (
        !expectedToken ||
        request.headers.get("Authorization") !== `Bearer ${expectedToken}`
      ) {
        return errorJson(
          new ApiError(
            "AUTHENTICATION_REQUIRED",
            "LinkedIn browser session authorization is required.",
            401
          ),
          getRequestId(request)
        );
      }
      try {
        return successJson(await startLinkedInBrowserSession(env));
      } catch {
        return errorJson(
          new ApiError(
            "JOB_SEARCH_ERROR",
            "Unable to start a Browser Run session.",
            502
          ),
          getRequestId(request)
        );
      }
    }

    if (
      url.pathname === "/api/linkedin/session/status" &&
      request.method === "GET"
    ) {
      const expectedToken = env.LINKEDIN_BROWSER_API_TOKEN?.trim();
      if (
        !expectedToken ||
        request.headers.get("Authorization") !== `Bearer ${expectedToken}`
      ) {
        return errorJson(
          new ApiError(
            "AUTHENTICATION_REQUIRED",
            "LinkedIn browser session authorization is required.",
            401
          ),
          getRequestId(request)
        );
      }
      try {
        return successJson({
          configuredSessionId: env.LINKEDIN_BROWSER_SESSION_ID || null,
          activeSessions: await listLinkedInBrowserSessions(env)
        });
      } catch {
        return errorJson(
          new ApiError(
            "JOB_SEARCH_ERROR",
            "Unable to inspect Browser Run sessions.",
            502
          ),
          getRequestId(request)
        );
      }
    }

    if (url.pathname === "/api/agent/auth-sync" && request.method === "POST") {
      const agentName = url.searchParams.get("name");
      if (!agentName) {
        return errorJson(
          new ApiError("VALIDATION_ERROR", "Agent name is required.", 400),
          getRequestId(request)
        );
      }
      if (isProtectedAccountChatName(agentName)) {
        return errorJson(
          new ApiError("AUTHENTICATION_REQUIRED", "Chat not found.", 404),
          getRequestId(request)
        );
      }

      const agentId = env.ChatAgent.idFromName(agentName);
      const agent = env.ChatAgent.get(agentId);
      const syncUrl = new URL(request.url);
      syncUrl.pathname = "/internal/auth-sync";
      return agent.fetch(
        new Request(syncUrl.toString(), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: request.headers.get("Cookie") || "",
            "X-WorkingHelper-Internal": "auth-sync"
          },
          body: JSON.stringify({})
        })
      );
    }

    const googleResponse = await handleGoogleRoutes(request, env);
    if (googleResponse) return googleResponse;

    const week3Response = await handleWeek3Routes(request, env);
    if (week3Response) return week3Response;

    const applicationResponse = await handleApplicationRoutes(request, env);
    if (applicationResponse) return applicationResponse;

    const agentResponse = await routeAgentRequest(request, env);
    if (agentResponse) return agentResponse;

    if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth/")) {
      return new Response("Not found", { status: 404 });
    }

    return env.ASSETS.fetch(request);
  }
} satisfies ExportedHandler<Env>;
