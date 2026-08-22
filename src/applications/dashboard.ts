import type {
  ApplicationOperationKind,
  ApplicationStatus,
  AtsKind,
  CanonicalProfileKey,
  FormControlKind
} from "./types";

const DAY_MS = 24 * 60 * 60 * 1_000;
const DEFAULT_RANGE_DAYS = 30;
const DEFAULT_RECENT_RUN_LIMIT = 20;
const DEFAULT_TIMELINE_LIMIT = 12;
const MAX_RECENT_RUN_LIMIT = 50;
const MAX_TIMELINE_LIMIT = 30;
const MAX_EVENT_COUNT = 2_000;
const MAX_PAGE_COUNT = 500;
const MAX_OPERATION_DURATION_MS = 30 * DAY_MS;
const MAX_RUN_DURATION_MS = 365 * DAY_MS;

const APPLICATION_STATUSES: readonly ApplicationStatus[] = [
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
];

const ACTIVE_STATUSES = new Set<ApplicationStatus>([
  "created",
  "running",
  "waiting_for_answer",
  "waiting_for_takeover",
  "waiting_for_retry",
  "waiting_for_approval"
]);

const TERMINAL_STATUSES = new Set<ApplicationStatus>([
  "ready_for_review",
  "submitted",
  "blocked",
  "failed",
  "cancelled"
]);

const ATS_KINDS = new Set<AtsKind>(["greenhouse", "lever", "generic"]);

const OPERATION_KINDS = new Set<ApplicationOperationKind>([
  "fill",
  "select_one",
  "select_many",
  "check",
  "upload",
  "add_repeat",
  "next",
  "submit"
]);

const FIELD_OPERATION_KINDS = new Set<ApplicationOperationKind>([
  "fill",
  "select_one",
  "select_many",
  "check",
  "upload"
]);

const CONTROL_KINDS = new Set<FormControlKind>([
  "text",
  "textarea",
  "native_select",
  "native_multiselect",
  "checkbox",
  "radio",
  "combobox",
  "multiselect",
  "date",
  "file",
  "contenteditable",
  "button",
  "unknown"
]);

const CANONICAL_PROFILE_KEYS = new Set<CanonicalProfileKey>([
  "identity.fullName",
  "identity.firstName",
  "identity.lastName",
  "contact.email",
  "contact.phone",
  "contact.location",
  "contact.address",
  "contact.addressLine2",
  "contact.city",
  "contact.region",
  "contact.postalCode",
  "contact.country",
  "links.linkedin",
  "links.github",
  "links.portfolio",
  "education.school",
  "education.degree",
  "education.field",
  "education.startDate",
  "education.endDate",
  "work.currentCompany",
  "work.currentTitle",
  "work.description",
  "work.startDate",
  "work.endDate",
  "work.availableDate",
  "work.authorization",
  "work.requiresSponsorship",
  "work.salary",
  "work.remotePreference",
  "preferences.favoriteProgrammingLanguage",
  "preferences.favoriteProgrammingLanguageReason",
  "demographics.gender",
  "demographics.raceEthnicity",
  "demographics.disabilityStatus",
  "demographics.veteranStatus",
  "resume.skills",
  "resume.file"
]);

const FAILURE_CODES = new Set([
  "CONTROL_NOT_INTERACTABLE",
  "RESUME_FILE_UNAVAILABLE",
  "OPTION_MATCH_FAILED",
  "DATE_VALUE_INVALID",
  "CONTROL_VERIFICATION_FAILED",
  "CONTROL_INTERACTION_FAILED",
  "CONTROL_UNSUPPORTED",
  "SUBMISSION_REJECTED",
  "SUBMISSION_UNCONFIRMED"
]);

export type DashboardFieldOutcome =
  | "auto_filled"
  | "user_required"
  | "fill_failed";

const FIELD_OUTCOMES = new Set<DashboardFieldOutcome>([
  "auto_filled",
  "user_required",
  "fill_failed"
]);

export type ApplicationDashboardRunInput = {
  runId: string;
  jobTitle?: string;
  company?: string;
  ats?: AtsKind | string;
  status: ApplicationStatus | string;
  currentPage?: number;
  createdAt: number;
  updatedAt: number;
  completedAt?: number | null;
};

export type ApplicationDashboardOperationInput = {
  operationId?: string;
  kind?: ApplicationOperationKind | string;
  controlKind?: FormControlKind | string;
  verified?: boolean;
  durationMs?: number;
  failureCode?: string;
};

export type ApplicationDashboardFieldOutcomeInput = {
  outcomeId?: string;
  canonicalKey?: CanonicalProfileKey | "unmapped" | string | null;
  controlKind?: FormControlKind | string;
  outcome?: DashboardFieldOutcome | string;
  failureCode?: string;
};

export type ApplicationDashboardEventInput = {
  id?: string;
  runId: string;
  eventType: string;
  createdAt: number;
  /**
   * The payload is untrusted. Only numeric, boolean, and strict enum members
   * read by this module can affect its output; no payload string is forwarded.
   */
  payload?: unknown;
};

export type ApplicationDashboardPageInput = {
  runId: string;
  pageIndex: number;
  updatedAt?: number;
  operations?: readonly ApplicationDashboardOperationInput[];
  fieldOutcomes?: readonly ApplicationDashboardFieldOutcomeInput[];
};

export type DashboardTimelineKind =
  | "started"
  | "status_changed"
  | "browser_opened"
  | "browser_closed"
  | "page_processed"
  | "answers_requested"
  | "answers_received"
  | "answer_memory_saved"
  | "manual_verification_requested"
  | "live_view_opened"
  | "manual_verification_completed"
  | "retry_requested"
  | "retry_resumed"
  | "approval_requested"
  | "approval_recorded"
  | "approval_uncertain"
  | "model_generated"
  | "wait_expired"
  | "workflow_failed"
  | "current_status";

export type ApplicationDashboardTimelineEntry = {
  kind: DashboardTimelineKind;
  label: string;
  createdAt: number;
  status?: ApplicationStatus;
  pageIndex?: number;
  verifiedOperations?: number;
  failedOperations?: number;
  fieldCount?: number;
  approved?: boolean;
  totalTokens?: number;
};

export type ApplicationDashboardRunMetrics = {
  verifiedOperations: number;
  failedOperations: number;
  verifiedFieldOperations: number;
  failedFieldOperations: number;
  userAnsweredFields: number;
  retryCount: number;
  takeoverCount: number;
  modelRequests: number;
  totalTokens: number;
  operationDurationMs: number;
};

export type ApplicationDashboardRecentRun = {
  runId: string;
  jobTitle?: string;
  company?: string;
  ats?: AtsKind;
  status: ApplicationStatus;
  currentPage: number;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  durationMs?: number;
  metrics: ApplicationDashboardRunMetrics;
  timeline: ApplicationDashboardTimelineEntry[];
  timelineOmittedCount: number;
};

export type ApplicationDashboardIssue = {
  canonicalKey: CanonicalProfileKey | "unmapped";
  outcome: Exclude<DashboardFieldOutcome, "auto_filled">;
  controlKind?: FormControlKind;
  failureCode?: string;
  count: number;
};

export type ApplicationDashboardSummary = {
  totalRuns: number;
  activeRuns: number;
  terminalRuns: number;
  submittedRuns: number;
  readyForReviewRuns: number;
  failedRuns: number;
  blockedRuns: number;
  cancelledRuns: number;
  submissionRate: number;
  statusCounts: Record<ApplicationStatus, number>;
  verifiedOperations: number;
  failedOperations: number;
  verifiedFieldOperations: number;
  failedFieldOperations: number;
  userAnsweredFields: number;
  autoFillRate: number;
  retryCount: number;
  takeoverCount: number;
  medianDurationMs?: number;
  operationDurationMs: number;
  modelRequests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
};

export type ApplicationDashboardSnapshot = {
  generatedAt: number;
  rangeDays: number;
  summary: ApplicationDashboardSummary;
  recentRuns: ApplicationDashboardRecentRun[];
  topIssues: ApplicationDashboardIssue[];
};

export type BuildApplicationDashboardInput = {
  runs: readonly ApplicationDashboardRunInput[];
  events?: readonly ApplicationDashboardEventInput[];
  pages?: readonly ApplicationDashboardPageInput[];
  now?: number;
  rangeDays?: number;
  recentRunLimit?: number;
  timelineLimit?: number;
};

type NormalizedRun = Omit<
  ApplicationDashboardRecentRun,
  "metrics" | "timeline" | "timelineOmittedCount"
>;

type NormalizedOperation = {
  operationId?: string;
  kind: ApplicationOperationKind;
  controlKind?: FormControlKind;
  verified: boolean;
  durationMs: number;
  failureCode?: string;
};

type NormalizedFieldOutcome = NonNullable<
  ReturnType<typeof normalizeFieldOutcome>
>;

type UsageTotals = {
  modelRequests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
};

const TIMELINE_LABELS: Record<DashboardTimelineKind, string> = {
  started: "Application started",
  status_changed: "Application status changed",
  browser_opened: "Secure browser session opened",
  browser_closed: "Secure browser session closed",
  page_processed: "Application page processed",
  answers_requested: "User answers requested",
  answers_received: "User answers received",
  answer_memory_saved: "Confirmed answers saved for reuse",
  manual_verification_requested: "Manual verification requested",
  live_view_opened: "Live View opened",
  manual_verification_completed: "Manual verification completed",
  retry_requested: "Browser retry checkpoint created",
  retry_resumed: "Browser retry resumed",
  approval_requested: "Final approval requested",
  approval_recorded: "Final approval decision recorded",
  approval_uncertain: "Approval delivery needs review",
  model_generated: "Open-answer model request completed",
  wait_expired: "Human-input window expired",
  workflow_failed: "Application workflow stopped",
  current_status: "Current application status"
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function safeInteger(value: unknown, maximum = Number.MAX_SAFE_INTEGER) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? Math.min(value, maximum)
    : undefined;
}

function boundedInteger(
  value: unknown,
  fallback: number,
  maximum: number,
  minimum = 1
) {
  const candidate = safeInteger(value, maximum);
  return candidate !== undefined && candidate >= minimum ? candidate : fallback;
}

function safeTimestamp(value: unknown) {
  return safeInteger(value);
}

function safeIdentifier(value: unknown) {
  return typeof value === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value)
    ? value
    : undefined;
}

function safeDisplayText(value: unknown) {
  if (typeof value !== "string") return undefined;
  const cleaned = value
    .replace(/[\p{Cc}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned ? cleaned.slice(0, 200) : undefined;
}

function safeStatus(value: unknown): ApplicationStatus | undefined {
  return typeof value === "string" &&
    APPLICATION_STATUSES.includes(value as ApplicationStatus)
    ? (value as ApplicationStatus)
    : undefined;
}

function safeAts(value: unknown): AtsKind | undefined {
  return typeof value === "string" && ATS_KINDS.has(value as AtsKind)
    ? (value as AtsKind)
    : undefined;
}

function safeControlKind(value: unknown): FormControlKind | undefined {
  return typeof value === "string" &&
    CONTROL_KINDS.has(value as FormControlKind)
    ? (value as FormControlKind)
    : undefined;
}

function safeFailureCode(value: unknown) {
  return typeof value === "string" && FAILURE_CODES.has(value)
    ? value
    : undefined;
}

function safeCanonicalKey(
  value: unknown
): CanonicalProfileKey | "unmapped" | undefined {
  if (value === "unmapped") return "unmapped";
  return typeof value === "string" &&
    CANONICAL_PROFILE_KEYS.has(value as CanonicalProfileKey)
    ? (value as CanonicalProfileKey)
    : undefined;
}

function safeFieldOutcome(value: unknown): DashboardFieldOutcome | undefined {
  return typeof value === "string" &&
    FIELD_OUTCOMES.has(value as DashboardFieldOutcome)
    ? (value as DashboardFieldOutcome)
    : undefined;
}

function normalizeOperation(
  candidate: unknown
): NormalizedOperation | undefined {
  if (!isRecord(candidate)) return undefined;
  const kind =
    typeof candidate.kind === "string" &&
    OPERATION_KINDS.has(candidate.kind as ApplicationOperationKind)
      ? (candidate.kind as ApplicationOperationKind)
      : undefined;
  if (!kind || typeof candidate.verified !== "boolean") return undefined;
  return {
    operationId: safeIdentifier(candidate.operationId),
    kind,
    controlKind: safeControlKind(candidate.controlKind),
    verified: candidate.verified,
    durationMs:
      safeInteger(candidate.durationMs, MAX_OPERATION_DURATION_MS) ?? 0,
    failureCode: safeFailureCode(candidate.failureCode)
  };
}

function normalizeRun(candidate: ApplicationDashboardRunInput) {
  const runId = safeIdentifier(candidate.runId);
  const status = safeStatus(candidate.status);
  const createdAt = safeTimestamp(candidate.createdAt);
  const updatedAt = safeTimestamp(candidate.updatedAt);
  if (!runId || !status || createdAt === undefined || updatedAt === undefined) {
    return undefined;
  }
  const completedAt = safeTimestamp(candidate.completedAt);
  const effectiveCompletedAt =
    completedAt !== undefined && completedAt >= createdAt
      ? completedAt
      : undefined;
  const durationEnd =
    effectiveCompletedAt ??
    (TERMINAL_STATUSES.has(status)
      ? Math.max(createdAt, updatedAt)
      : undefined);
  return {
    runId,
    jobTitle: safeDisplayText(candidate.jobTitle),
    company: safeDisplayText(candidate.company),
    ats: safeAts(candidate.ats),
    status,
    currentPage: safeInteger(candidate.currentPage, 1_000) ?? 0,
    createdAt,
    updatedAt: Math.max(createdAt, updatedAt),
    completedAt: effectiveCompletedAt,
    durationMs:
      durationEnd === undefined
        ? undefined
        : Math.min(MAX_RUN_DURATION_MS, Math.max(0, durationEnd - createdAt))
  } satisfies NormalizedRun;
}

function emptyStatusCounts(): Record<ApplicationStatus, number> {
  return Object.fromEntries(
    APPLICATION_STATUSES.map((status) => [status, 0])
  ) as Record<ApplicationStatus, number>;
}

function emptyRunMetrics(): ApplicationDashboardRunMetrics {
  return {
    verifiedOperations: 0,
    failedOperations: 0,
    verifiedFieldOperations: 0,
    failedFieldOperations: 0,
    userAnsweredFields: 0,
    retryCount: 0,
    takeoverCount: 0,
    modelRequests: 0,
    totalTokens: 0,
    operationDurationMs: 0
  };
}

function ratio(numerator: number, denominator: number) {
  return denominator > 0
    ? Math.round((numerator / denominator) * 10_000) / 10_000
    : 0;
}

function median(values: number[]) {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

function eventIdentity(event: ApplicationDashboardEventInput, index: number) {
  return safeIdentifier(event.id) || `${event.createdAt}:${index}`;
}

function operationInputs(payload: Record<string, unknown>) {
  return Array.isArray(payload.operations)
    ? payload.operations.slice(0, 250)
    : [];
}

function fieldOutcomeInputs(payload: Record<string, unknown>) {
  return Array.isArray(payload.fieldOutcomes)
    ? payload.fieldOutcomes.slice(0, 250)
    : [];
}

function fieldCount(payload: Record<string, unknown>) {
  const explicit = safeInteger(payload.fieldCount, 200);
  if (explicit !== undefined) return explicit;
  return Array.isArray(payload.fieldIds)
    ? Math.min(200, payload.fieldIds.length)
    : 0;
}

function pageTimelineEntry(
  event: ApplicationDashboardEventInput,
  payload: Record<string, unknown>
): ApplicationDashboardTimelineEntry {
  const operations = operationInputs(payload)
    .map(normalizeOperation)
    .filter((operation): operation is NormalizedOperation =>
      Boolean(operation)
    );
  return {
    kind: "page_processed",
    label: TIMELINE_LABELS.page_processed,
    createdAt: event.createdAt,
    pageIndex: safeInteger(payload.pageIndex, 1_000),
    verifiedOperations:
      operations.length > 0
        ? operations.filter((operation) => operation.verified).length
        : safeInteger(payload.verifiedOperations, 1_000),
    failedOperations:
      operations.length > 0
        ? operations.filter((operation) => !operation.verified).length
        : safeInteger(payload.failedOperations, 1_000)
  };
}

function timelineEntryForEvent(
  event: ApplicationDashboardEventInput
): ApplicationDashboardTimelineEntry | undefined {
  const payload = isRecord(event.payload) ? event.payload : {};
  const base = (kind: DashboardTimelineKind) => ({
    kind,
    label: TIMELINE_LABELS[kind],
    createdAt: event.createdAt
  });
  switch (event.eventType) {
    case "browser:acquired":
      return base("browser_opened");
    case "browser:released":
      return base("browser_closed");
    case "page:observed":
      return pageTimelineEntry(event, payload);
    case "interrupt:questions":
      return base("answers_requested");
    case "user:answered":
      return {
        ...base("answers_received"),
        fieldCount: fieldCount(payload)
      };
    case "answers:saved-to-account-memory":
      return base("answer_memory_saved");
    case "interrupt:human_verification":
      return base("manual_verification_requested");
    case "user:takeover-opened":
      return base("live_view_opened");
    case "user:takeover-complete":
      return base("manual_verification_completed");
    case "interrupt:retry":
      return base("retry_requested");
    case "user:retry":
      return base("retry_resumed");
    case "interrupt:final_approval":
      return base("approval_requested");
    case "user:approval":
      return {
        ...base("approval_recorded"),
        ...(typeof payload.approved === "boolean"
          ? { approved: payload.approved }
          : {})
      };
    case "user:approval-delivery-ambiguous":
      return base("approval_uncertain");
    case "model:usage":
      return {
        ...base("model_generated"),
        totalTokens: safeInteger(payload.totalTokens, 10_000_000)
      };
    case "workflow:wait-expired":
      return base("wait_expired");
    case "workflow:error":
      return base("workflow_failed");
    case "run:status": {
      const status = safeStatus(payload.to);
      return status ? { ...base("status_changed"), status } : undefined;
    }
    default:
      return undefined;
  }
}

function usageFromPayload(payload: Record<string, unknown>): UsageTotals {
  const inputTokens = safeInteger(payload.inputTokens, 10_000_000) ?? 0;
  const outputTokens = safeInteger(payload.outputTokens, 10_000_000) ?? 0;
  return {
    modelRequests: safeInteger(payload.requestCount, 1_000) ?? 1,
    inputTokens,
    outputTokens,
    totalTokens:
      safeInteger(payload.totalTokens, 20_000_000) ?? inputTokens + outputTokens
  };
}

function normalizeFieldOutcome(candidate: unknown) {
  if (!isRecord(candidate)) return undefined;
  const canonicalKey = safeCanonicalKey(candidate.canonicalKey);
  const outcome = safeFieldOutcome(candidate.outcome);
  if (!canonicalKey || !outcome) return undefined;
  return {
    outcomeId: safeIdentifier(candidate.outcomeId),
    canonicalKey,
    outcome,
    controlKind: safeControlKind(candidate.controlKind),
    failureCode: safeFailureCode(candidate.failureCode)
  };
}

/**
 * Build an account-local, value-free application analytics snapshot.
 *
 * Event payloads are deliberately treated as hostile. The projection reads
 * only bounded numbers, booleans, and strict enum members. It never copies a
 * payload message, reason, URL, selector, field ID, question, or answer.
 */
export function buildApplicationDashboard(
  input: BuildApplicationDashboardInput
): ApplicationDashboardSnapshot {
  const now = safeTimestamp(input.now) ?? Date.now();
  const rangeDays = boundedInteger(input.rangeDays, DEFAULT_RANGE_DAYS, 365);
  const recentRunLimit = boundedInteger(
    input.recentRunLimit,
    DEFAULT_RECENT_RUN_LIMIT,
    MAX_RECENT_RUN_LIMIT
  );
  const timelineLimit = boundedInteger(
    input.timelineLimit,
    DEFAULT_TIMELINE_LIMIT,
    MAX_TIMELINE_LIMIT,
    2
  );
  const cutoff = Math.max(0, now - rangeDays * DAY_MS);

  const runsById = new Map<string, NormalizedRun>();
  for (const candidate of input.runs) {
    const run = normalizeRun(candidate);
    if (!run || (run.createdAt < cutoff && !ACTIVE_STATUSES.has(run.status))) {
      continue;
    }
    const current = runsById.get(run.runId);
    if (!current || run.updatedAt > current.updatedAt) {
      runsById.set(run.runId, run);
    }
  }
  const runs = [...runsById.values()];
  const metricsByRun = new Map(
    runs.map((run) => [run.runId, emptyRunMetrics()] as const)
  );
  const timelinesByRun = new Map<string, ApplicationDashboardTimelineEntry[]>();
  const operationMapsByRun = new Map<
    string,
    Map<string, NormalizedOperation>
  >();
  const latestEventPages = new Map<
    string,
    {
      runId: string;
      pageIndex: number;
      operations: unknown[];
      fieldOutcomes: unknown[];
      hasOperations: boolean;
      hasFieldOutcomes: boolean;
    }
  >();
  const legacyEventOperationRuns = new Set<string>();
  const legacyEventOutcomeRuns = new Set<string>();
  const outcomeMapsByRun = new Map<
    string,
    Map<string, NormalizedFieldOutcome>
  >();
  const issueCounts = new Map<string, ApplicationDashboardIssue>();
  const usage: UsageTotals = {
    modelRequests: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0
  };

  const addTimeline = (
    runId: string,
    entry: ApplicationDashboardTimelineEntry | undefined
  ) => {
    if (!entry) return;
    const entries = timelinesByRun.get(runId) || [];
    entries.push(entry);
    timelinesByRun.set(runId, entries);
  };

  const addOperation = (
    runId: string,
    operation: NormalizedOperation,
    fallbackKey: string,
    snapshotScoped = false
  ) => {
    const operations = operationMapsByRun.get(runId) || new Map();
    const key = snapshotScoped
      ? fallbackKey
      : operation.operationId || fallbackKey;
    // Chronological event processing makes the latest verified state win over
    // an earlier failure for the same opaque page/control slot.
    operations.set(key, operation);
    operationMapsByRun.set(runId, operations);
  };

  const addOutcome = (
    runId: string,
    candidate: unknown,
    fallbackKey: string,
    snapshotScoped = false
  ) => {
    const outcome = normalizeFieldOutcome(candidate);
    if (!outcome) return;
    const outcomes = outcomeMapsByRun.get(runId) || new Map();
    // Events are processed chronologically, so a later observation replaces
    // the stale failure/HITL state for the same opaque logical field.
    outcomes.set(
      snapshotScoped ? fallbackKey : outcome.outcomeId || fallbackKey,
      outcome
    );
    outcomeMapsByRun.set(runId, outcomes);
  };

  const events = [...(input.events || [])]
    .slice(0, MAX_EVENT_COUNT)
    .flatMap((event, index) => {
      const runId = safeIdentifier(event.runId);
      const createdAt = safeTimestamp(event.createdAt);
      return runId &&
        runsById.has(runId) &&
        createdAt !== undefined &&
        createdAt >= cutoff
        ? [{ ...event, runId, createdAt, inputIndex: index }]
        : [];
    })
    .sort(
      (left, right) =>
        left.createdAt - right.createdAt || left.inputIndex - right.inputIndex
    );

  const seenEventIds = new Set<string>();
  for (const event of events) {
    const eventKey = `${event.runId}:${eventIdentity(event, event.inputIndex)}`;
    if (seenEventIds.has(eventKey)) continue;
    seenEventIds.add(eventKey);
    const payload = isRecord(event.payload) ? event.payload : {};
    addTimeline(event.runId, timelineEntryForEvent(event));

    const operationCandidates = operationInputs(payload);
    const outcomeCandidates = fieldOutcomeInputs(payload);
    const pageIndex = safeInteger(payload.pageIndex, 1_000);
    if (
      event.eventType === "page:observed" &&
      pageIndex !== undefined &&
      (Array.isArray(payload.operations) ||
        Array.isArray(payload.fieldOutcomes))
    ) {
      latestEventPages.set(`${event.runId}:${pageIndex}`, {
        runId: event.runId,
        pageIndex,
        operations: operationCandidates,
        fieldOutcomes: outcomeCandidates,
        hasOperations: Array.isArray(payload.operations),
        hasFieldOutcomes: Array.isArray(payload.fieldOutcomes)
      });
    } else {
      if (operationCandidates.length > 0) {
        legacyEventOperationRuns.add(event.runId);
      }
      for (const [index, candidate] of operationCandidates.entries()) {
        const operation = normalizeOperation(candidate);
        if (operation) {
          addOperation(event.runId, operation, `event:${eventKey}:${index}`);
        }
      }
      if (outcomeCandidates.length > 0) {
        legacyEventOutcomeRuns.add(event.runId);
      }
      for (const [index, candidate] of outcomeCandidates.entries()) {
        addOutcome(event.runId, candidate, `event:${eventKey}:${index}`);
      }
    }

    const metrics = metricsByRun.get(event.runId)!;
    if (event.eventType === "user:answered") {
      metrics.userAnsweredFields += fieldCount(payload);
    } else if (event.eventType === "user:retry") {
      metrics.retryCount += 1;
    } else if (event.eventType === "interrupt:human_verification") {
      metrics.takeoverCount += 1;
    } else if (event.eventType === "model:usage") {
      const currentUsage = usageFromPayload(payload);
      metrics.modelRequests += currentUsage.modelRequests;
      metrics.totalTokens += currentUsage.totalTokens;
      usage.modelRequests += currentUsage.modelRequests;
      usage.inputTokens += currentUsage.inputTokens;
      usage.outputTokens += currentUsage.outputTokens;
      usage.totalTokens += currentUsage.totalTokens;
    }
  }

  const eventOperationPageKeys = new Set<string>();
  const eventOutcomePageKeys = new Set<string>();
  for (const [pageKey, snapshot] of latestEventPages) {
    if (snapshot.hasOperations) {
      eventOperationPageKeys.add(pageKey);
      for (const [index, candidate] of snapshot.operations.entries()) {
        const operation = normalizeOperation(candidate);
        if (operation) {
          addOperation(
            snapshot.runId,
            operation,
            `event-page:${pageKey}:operation:${index}`,
            true
          );
        }
      }
    }
    if (snapshot.hasFieldOutcomes) {
      eventOutcomePageKeys.add(pageKey);
      for (const [index, candidate] of snapshot.fieldOutcomes.entries()) {
        addOutcome(
          snapshot.runId,
          candidate,
          `event-page:${pageKey}:outcome:${index}`,
          true
        );
      }
    }
  }

  for (const [pageInputIndex, page] of (input.pages || [])
    .slice(0, MAX_PAGE_COUNT)
    .entries()) {
    const runId = safeIdentifier(page.runId);
    if (!runId || !runsById.has(runId)) continue;
    const pageIndex = safeInteger(page.pageIndex, 1_000) ?? 0;
    const pageKey = `${runId}:${pageIndex}`;
    if (
      !legacyEventOperationRuns.has(runId) &&
      !eventOperationPageKeys.has(pageKey)
    ) {
      for (const [index, candidate] of (page.operations || []).entries()) {
        const operation = normalizeOperation(candidate);
        if (operation) {
          addOperation(
            runId,
            operation,
            `page:${pageKey}:${pageInputIndex}:operation:${index}`,
            true
          );
        }
      }
    }
    if (
      !legacyEventOutcomeRuns.has(runId) &&
      !eventOutcomePageKeys.has(pageKey)
    ) {
      for (const [index, candidate] of (page.fieldOutcomes || []).entries()) {
        addOutcome(
          runId,
          candidate,
          `page:${pageKey}:${pageInputIndex}:outcome:${index}`,
          true
        );
      }
    }
  }

  for (const [runId, operations] of operationMapsByRun) {
    const metrics = metricsByRun.get(runId)!;
    for (const operation of operations.values()) {
      if (operation.verified) metrics.verifiedOperations += 1;
      else metrics.failedOperations += 1;
      if (FIELD_OPERATION_KINDS.has(operation.kind)) {
        if (operation.verified) metrics.verifiedFieldOperations += 1;
        else metrics.failedFieldOperations += 1;
      }
      metrics.operationDurationMs += operation.durationMs;
    }
  }

  let latestAutoFilledFields = 0;
  let latestObservedFields = 0;
  for (const outcomes of outcomeMapsByRun.values()) {
    for (const outcome of outcomes.values()) {
      latestObservedFields += 1;
      if (outcome.outcome === "auto_filled") {
        latestAutoFilledFields += 1;
        continue;
      }
      const issueKey = [
        outcome.canonicalKey,
        outcome.outcome,
        outcome.controlKind || "",
        outcome.failureCode || ""
      ].join(":");
      const existing = issueCounts.get(issueKey);
      if (existing) existing.count += 1;
      else {
        issueCounts.set(issueKey, {
          canonicalKey: outcome.canonicalKey,
          outcome: outcome.outcome,
          controlKind: outcome.controlKind,
          failureCode: outcome.failureCode,
          count: 1
        });
      }
    }
  }

  const statusCounts = emptyStatusCounts();
  for (const run of runs) statusCounts[run.status] += 1;
  const terminalRuns = runs.filter((run) => TERMINAL_STATUSES.has(run.status));
  const aggregateMetrics = [...metricsByRun.values()].reduce(
    (total, current) => ({
      verifiedOperations: total.verifiedOperations + current.verifiedOperations,
      failedOperations: total.failedOperations + current.failedOperations,
      verifiedFieldOperations:
        total.verifiedFieldOperations + current.verifiedFieldOperations,
      failedFieldOperations:
        total.failedFieldOperations + current.failedFieldOperations,
      userAnsweredFields: total.userAnsweredFields + current.userAnsweredFields,
      retryCount: total.retryCount + current.retryCount,
      takeoverCount: total.takeoverCount + current.takeoverCount,
      operationDurationMs:
        total.operationDurationMs + current.operationDurationMs
    }),
    {
      verifiedOperations: 0,
      failedOperations: 0,
      verifiedFieldOperations: 0,
      failedFieldOperations: 0,
      userAnsweredFields: 0,
      retryCount: 0,
      takeoverCount: 0,
      operationDurationMs: 0
    }
  );
  const completedDurations = terminalRuns.flatMap((run) =>
    run.durationMs === undefined ? [] : [run.durationMs]
  );

  const recentRuns = [...runs]
    .sort(
      (left, right) =>
        right.updatedAt - left.updatedAt ||
        left.runId.localeCompare(right.runId)
    )
    .slice(0, recentRunLimit)
    .map((run) => {
      const timeline = [
        {
          kind: "started" as const,
          label: TIMELINE_LABELS.started,
          createdAt: run.createdAt
        },
        ...(timelinesByRun.get(run.runId) || []),
        {
          kind: "current_status" as const,
          label: TIMELINE_LABELS.current_status,
          createdAt: run.completedAt ?? run.updatedAt,
          status: run.status
        }
      ].sort(
        (left, right) =>
          left.createdAt - right.createdAt ||
          (left.kind === "started" ? -1 : right.kind === "started" ? 1 : 0)
      );
      const boundedTimeline =
        timeline.length <= timelineLimit
          ? timeline
          : [timeline[0], ...timeline.slice(-(timelineLimit - 1))];
      return {
        ...run,
        metrics: metricsByRun.get(run.runId) || emptyRunMetrics(),
        timeline: boundedTimeline,
        timelineOmittedCount: Math.max(0, timeline.length - timelineLimit)
      };
    });

  const submittedRuns = statusCounts.submitted;
  const topIssues = [...issueCounts.values()]
    .sort(
      (left, right) =>
        right.count - left.count ||
        left.canonicalKey.localeCompare(right.canonicalKey) ||
        left.outcome.localeCompare(right.outcome)
    )
    .slice(0, 10);

  return {
    generatedAt: now,
    rangeDays,
    summary: {
      totalRuns: runs.length,
      activeRuns: runs.filter((run) => ACTIVE_STATUSES.has(run.status)).length,
      terminalRuns: terminalRuns.length,
      submittedRuns,
      readyForReviewRuns: statusCounts.ready_for_review,
      failedRuns: statusCounts.failed,
      blockedRuns: statusCounts.blocked,
      cancelledRuns: statusCounts.cancelled,
      submissionRate: ratio(submittedRuns, terminalRuns.length),
      statusCounts,
      verifiedOperations: aggregateMetrics.verifiedOperations,
      failedOperations: aggregateMetrics.failedOperations,
      verifiedFieldOperations: aggregateMetrics.verifiedFieldOperations,
      failedFieldOperations: aggregateMetrics.failedFieldOperations,
      userAnsweredFields: aggregateMetrics.userAnsweredFields,
      autoFillRate:
        latestObservedFields > 0
          ? ratio(latestAutoFilledFields, latestObservedFields)
          : ratio(
              aggregateMetrics.verifiedFieldOperations,
              aggregateMetrics.verifiedFieldOperations +
                aggregateMetrics.failedFieldOperations +
                aggregateMetrics.userAnsweredFields
            ),
      retryCount: aggregateMetrics.retryCount,
      takeoverCount: aggregateMetrics.takeoverCount,
      medianDurationMs: median(completedDurations),
      operationDurationMs: aggregateMetrics.operationDurationMs,
      modelRequests: usage.modelRequests,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      totalTokens: usage.totalTokens
    },
    recentRuns,
    topIssues
  };
}
