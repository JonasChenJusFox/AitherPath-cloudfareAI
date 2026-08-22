import type { PendingActionService } from "./pendingActions";
import type { ScheduleMeetingWorkflowParams } from "../workflows/scheduleMeeting";
import type { ResumeProfile } from "../resume/types";
import type { JobSource, JobSummary } from "../jobs/types";
import type { PersistedJobEvaluation } from "../jobs/evaluationRecords";
import type {
  ApplicationPageResult,
  ApplicationRun
} from "../applications/types";

export type ToolErrorCode =
  | "CONFIGURATION_ERROR"
  | "AUTHENTICATION_REQUIRED"
  | "REAUTHORIZATION_REQUIRED"
  | "VALIDATION_ERROR"
  | "PROVIDER_ERROR"
  | "RATE_LIMITED"
  | "TIMEOUT"
  | "CONFIRMATION_EXPIRED"
  | "CONFIRMATION_MISMATCH"
  | "ALREADY_EXECUTED";

export type ToolResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      error: {
        code: ToolErrorCode;
        message: string;
        retryable: boolean;
      };
    };

export type MemoryEntry = {
  key: string;
  value: string;
  createdAt: number;
  updatedAt: number;
  /** Vectorize similarity for retrieval results; absent for SQLite records. */
  similarity?: number;
};

export type ScheduledGmailEmailInput = {
  to: string;
  subject: string;
  body: string;
  scheduledAt: string;
  timeZone: string;
};

export type ScheduledGmailEmailResult = {
  scheduled: true;
  scheduleId: string;
  workflowId: string;
  scheduledAt: string;
  timeZone: string;
};

export type AgentToolContext = {
  env: Env;
  latestUserText: string;
  getLinkedInSessionId?: () => Promise<string | null>;
  getGoogleAccessToken: () => Promise<string | null>;
  saveMemory: (key: string, value: string) => Promise<MemoryEntry>;
  getResumeProfile?: () => Promise<ResumeProfile | null>;
  saveResumeProfile?: (
    profile: ResumeProfile,
    sourceName?: string
  ) => Promise<ResumeProfile>;
  evaluateJob?: (job: JobSummary) => Promise<PersistedJobEvaluation>;
  getResumeOwnerName?: () => string;
  startMeetingWorkflow?: (
    params: ScheduleMeetingWorkflowParams
  ) => Promise<string>;
  startScheduledEmailWorkflow?: (
    input: ScheduledGmailEmailInput
  ) => Promise<ScheduledGmailEmailResult>;
  startRecommendedApplicationWorkflow?: (
    evaluationId: string
  ) => Promise<{ runId: string; workflowId: string }>;
  startDirectApplicationWorkflow?: (
    jobUrl: string
  ) => Promise<{ runId: string; workflowId: string }>;
  startProviderApplicationWorkflow?: (
    source: JobSource,
    jobUrl: string
  ) => Promise<{ runId: string; workflowId: string }>;
  getApplicationStatus?: (runId: string) => Promise<{
    run: ApplicationRun;
    pages: ApplicationPageResult[];
    approvalToken?: string;
  } | null>;
  answerApplication?: (
    runId: string,
    answers: Record<string, string>
  ) => Promise<unknown>;
  approveApplication?: (
    runId: string,
    approvalToken: string,
    approved: boolean
  ) => Promise<unknown>;
  cancelApplication?: (runId: string) => Promise<unknown>;
  pendingActions: PendingActionService;
};

export function toolSuccess<T>(data: T): ToolResult<T> {
  return { ok: true, data };
}

export function toolFailure(
  code: ToolErrorCode,
  message: string,
  retryable = false
): ToolResult<never> {
  return { ok: false, error: { code, message, retryable } };
}
