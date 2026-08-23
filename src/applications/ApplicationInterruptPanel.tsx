import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ApplicationDashboardIssue,
  ApplicationDashboardSnapshot,
  ApplicationDashboardTimelineEntry,
  DashboardTimelineKind
} from "./dashboard";

type InterruptStatus =
  | "created"
  | "running"
  | "waiting_for_answer"
  | "waiting_for_takeover"
  | "waiting_for_retry"
  | "waiting_for_approval"
  | "ready_for_review"
  | "submitted"
  | "failed"
  | "blocked"
  | "cancelled";

type WaitingField = {
  fieldId: string;
  label: string;
  question?: string;
  reason?: string;
  inputType?:
    | "text"
    | "textarea"
    | "select"
    | "multiselect"
    | "checkbox"
    | "radio"
    | "verification";
  options?: string[];
  required?: boolean;
  /** Server-authoritative, fail-closed eligibility for resume-grounded AI. */
  aiAutoEligible?: boolean;
  sensitive?: boolean;
};

type AiAutoFieldState = {
  status: "loading" | "success" | "changed" | "error";
  message?: string;
};

export type ApplicationPanelView = "task" | "insights";

export function applicationPanelViewForAvailability(
  dashboardAvailable: boolean,
  activeTaskKey: string | null
): ApplicationPanelView {
  return dashboardAvailable && !activeTaskKey ? "insights" : "task";
}

export function applicationTaskAttentionKey(
  application: {
    run: { runId: string; status: string };
    interrupt?: { interruptId: string } | null;
  } | null
): string | null {
  return application
    ? `${application.run.runId}:${application.run.status}:${application.interrupt?.interruptId || "none"}`
    : null;
}

const MAX_AI_AUTO_ANSWER_LENGTH = 1200;

type ApplicationPage = {
  pageIndex?: number;
  waitingFields?: WaitingField[];
};

type RetryErrorCategory =
  | "capacity"
  | "session"
  | "timeout"
  | "resource"
  | "form"
  | "navigation"
  | "unknown";

export type GeneratedAnswerPreview = {
  question: string;
  answer: string;
};

type ApplicationInterrupt = {
  interruptId: string;
  kind?: string;
  status?: InterruptStatus;
  payload?: {
    waitingFields?: WaitingField[];
    fields?: WaitingField[];
    fieldId?: string;
    label?: string;
    question?: string;
    reason?: string;
    pageIndex?: number;
    phase?: "observe_and_fill" | "next_click" | "add_repeat";
    mayHaveActed?: boolean;
    retryAttempt?: number;
    errorCode?: string;
    errorCategory?: RetryErrorCategory;
    generatedAnswerPreviews?: GeneratedAnswerPreview[];
    generatedAnswerPreviewOmittedCount?: number;
  };
};

type ApplicationDetail = {
  run: {
    runId: string;
    jobTitle?: string;
    company?: string;
    status: InterruptStatus;
    message?: string;
    updatedAt?: number;
  };
  pages?: ApplicationPage[];
  approvalToken?: string;
  interrupt?: ApplicationInterrupt;
};

type ApiEnvelope<T> = {
  success?: boolean;
  data?: T;
  error?: { message?: string };
};

const ACTIVE_STATUSES = new Set<InterruptStatus>([
  "created",
  "running",
  "waiting_for_answer",
  "waiting_for_takeover",
  "waiting_for_retry",
  "waiting_for_approval"
]);

const STATUS_LABELS: Record<InterruptStatus, string> = {
  created: "Starting",
  running: "Agent working",
  waiting_for_answer: "Your answer is needed",
  waiting_for_takeover: "Manual verification needed",
  waiting_for_retry: "Ready to retry",
  waiting_for_approval: "Final approval needed",
  ready_for_review: "Ready for review",
  submitted: "Submitted",
  failed: "Failed",
  blocked: "Blocked",
  cancelled: "Cancelled"
};

const DASHBOARD_TIMELINE_LABELS: Record<DashboardTimelineKind, string> = {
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

const DASHBOARD_ISSUE_LABELS: Record<string, string> = {
  "identity.fullName": "Full name",
  "identity.firstName": "First name",
  "identity.lastName": "Last name",
  "contact.email": "Email address",
  "contact.phone": "Phone number",
  "contact.location": "Location",
  "contact.address": "Street address",
  "contact.addressLine2": "Address line 2",
  "contact.city": "City",
  "contact.region": "State or region",
  "contact.postalCode": "Postal code",
  "contact.country": "Country",
  "links.linkedin": "LinkedIn profile",
  "links.github": "GitHub profile",
  "links.portfolio": "Portfolio",
  "education.school": "School selection",
  "education.degree": "Degree",
  "education.field": "Field of study",
  "education.startDate": "Education start date",
  "education.endDate": "Education end date",
  "work.currentCompany": "Current company",
  "work.currentTitle": "Current title",
  "work.description": "Work description",
  "work.startDate": "Work start date",
  "work.endDate": "Work end date",
  "work.availableDate": "Available start date",
  "work.authorization": "Work authorization",
  "work.requiresSponsorship": "Sponsorship",
  "work.salary": "Compensation",
  "work.remotePreference": "Work-location preference",
  "preferences.favoriteProgrammingLanguage": "Programming-language preference",
  "preferences.favoriteProgrammingLanguageReason":
    "Programming-language explanation",
  "demographics.gender": "Gender response",
  "demographics.raceEthnicity": "Race or ethnicity response",
  "demographics.disabilityStatus": "Disability response",
  "demographics.veteranStatus": "Veteran response",
  "resume.skills": "Resume skills",
  "resume.file": "Resume file",
  unmapped: "Unrecognized required field"
};

const DASHBOARD_FAILURE_LABELS: Record<string, string> = {
  CONTROL_NOT_INTERACTABLE: "Control was not interactive",
  RESUME_FILE_UNAVAILABLE: "Resume file was unavailable",
  OPTION_MATCH_FAILED: "A matching option was not found",
  DATE_VALUE_INVALID: "Date format needs attention",
  CONTROL_VERIFICATION_FAILED: "Filled value could not be verified",
  CONTROL_INTERACTION_FAILED: "Control interaction failed",
  CONTROL_UNSUPPORTED: "Control requires Live View review",
  SUBMISSION_REJECTED: "Submission was rejected",
  SUBMISSION_UNCONFIRMED: "Submission could not be confirmed"
};

async function requestData<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    cache: "no-store",
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers
    }
  });
  const payload = (await response.json()) as ApiEnvelope<T>;
  if (!response.ok || payload.success === false || payload.data === undefined) {
    throw new Error(payload.error?.message || "The application task failed.");
  }
  return payload.data;
}

function isMachineApplicationLabel(value?: string) {
  return /^(?:cards|questions?)\[[^\]]+\](?:\[[^\]]+\])+$/i.test(
    value?.trim() || ""
  );
}

/** The client never infers that a question is safe from its wording alone. */
export function canUseAiAuto(field: WaitingField) {
  return (
    field.aiAutoEligible === true &&
    field.sensitive !== true &&
    (field.inputType === "text" ||
      field.inputType === "textarea" ||
      field.inputType === "multiselect")
  );
}

export function readAiAutoAnswer(
  payload: unknown,
  expectedFieldId: string
): string {
  if (!payload || typeof payload !== "object") {
    throw new Error("AI Auto returned an invalid draft. Please try again.");
  }
  const data = payload as { fieldId?: unknown; answer?: unknown };
  const answer = typeof data.answer === "string" ? data.answer.trim() : "";
  if (
    data.fieldId !== expectedFieldId ||
    !answer ||
    answer.length > MAX_AI_AUTO_ANSWER_LENGTH
  ) {
    throw new Error("AI Auto returned an invalid draft. Please try again.");
  }
  return answer;
}

export function canApplyAiAutoAnswer(input: {
  activeAnswerKey: string;
  requestAnswerKey: string;
  currentValue: string;
  startingValue: string;
}) {
  return (
    input.activeAnswerKey === input.requestAnswerKey &&
    input.currentValue === input.startingValue
  );
}

export function isAiAutoButtonDisabled(
  busyAction: string | null,
  fieldStatus?: AiAutoFieldState["status"]
) {
  return busyAction !== null || fieldStatus === "loading";
}

export function aiAutoRequestBody(interruptId: string, fieldId: string) {
  return { interruptId, fieldId };
}

export function answerStateWithField(
  current: Readonly<Record<string, string>>,
  fieldId: string,
  value: string
) {
  return { ...current, [fieldId]: value };
}

export function selectedMultiAnswer(value: string | undefined) {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

export function toggleMultiAnswer(
  value: string | undefined,
  option: string,
  checked: boolean
) {
  const selected = selectedMultiAnswer(value).filter((item) => item !== option);
  if (checked) selected.push(option);
  return selected.length > 0 ? JSON.stringify(selected) : "";
}

export function nonReusableFieldIdsForAnswers(input: {
  aiAssistedFieldIds: Iterable<string>;
  answers: Readonly<Record<string, string>>;
  maximumFieldCount: number;
}) {
  const maximumFieldCount =
    Number.isSafeInteger(input.maximumFieldCount) && input.maximumFieldCount > 0
      ? input.maximumFieldCount
      : 0;
  const fieldIds: string[] = [];
  for (const fieldId of input.aiAssistedFieldIds) {
    if (fieldIds.length >= maximumFieldCount) break;
    if (
      Object.hasOwn(input.answers, fieldId) &&
      input.answers[fieldId]?.trim()
    ) {
      fieldIds.push(fieldId);
    }
  }
  return fieldIds;
}

export function latestWaitingFields(application: ApplicationDetail) {
  const payload = application.interrupt?.payload;
  const interruptFields = payload?.waitingFields || payload?.fields;
  const latestPageFields =
    [...(application.pages || [])]
      .sort((a, b) => (b.pageIndex || 0) - (a.pageIndex || 0))[0]
      ?.waitingFields?.filter((field) => field.fieldId !== "human:challenge") ||
    [];
  if (interruptFields?.length) {
    const pageFieldsById = new Map(
      latestPageFields.map((field) => [field.fieldId, field])
    );
    return interruptFields.map((field) => {
      const pageField = pageFieldsById.get(field.fieldId);
      const question = field.question || pageField?.question;
      const unsafeOrGenericLabel =
        isMachineApplicationLabel(field.label) ||
        field.label.trim() === "Application question";
      const recoveredLabel =
        question ||
        (pageField && !isMachineApplicationLabel(pageField.label)
          ? pageField.label
          : undefined);
      return {
        ...pageField,
        ...field,
        ...(question ? { question } : {}),
        label: unsafeOrGenericLabel
          ? recoveredLabel || "Application question"
          : field.label
      };
    });
  }
  if (payload?.fieldId && (payload.question || payload.label)) {
    return [
      {
        fieldId: payload.fieldId,
        label: payload.question || payload.label || "Application question",
        reason: payload.reason
      }
    ];
  }
  return latestPageFields;
}

function interruptBody(application: ApplicationDetail) {
  const interruptId = application.interrupt?.interruptId;
  if (!interruptId) {
    throw new Error(
      "The application checkpoint is still synchronizing. Refresh before continuing."
    );
  }
  return { interruptId };
}

export function retryGuidance(
  payload: ApplicationInterrupt["payload"]
): string {
  switch (payload?.errorCategory) {
    case "capacity":
      return "Browser Run capacity is temporarily unavailable. Wait for active runs to close, then retry once; repeated clicks will not help while capacity is exhausted.";
    case "session":
      return "The checkpoint browser session is no longer usable. Retry will safely open a replacement and re-inspect the saved draft.";
    case "timeout":
      return "The site or browser step timed out. Wait a moment, then retry this checkpoint once.";
    case "resource":
      return "This form hit a processing limit. Retry once; if the same checkpoint returns, stop the task instead of creating a retry loop.";
    case "form":
      return "The form could not be interpreted safely. Retry once; if this checkpoint returns, complete this application manually or retry after form support is updated.";
    case "navigation":
      return "The application page did not load reliably. Verify that the job link opens in a normal tab, then retry this checkpoint once.";
    default:
      return "Retry will reuse the checkpoint browser session when possible. Only an unavailable session is safely replaced and reopened from the saved draft.";
  }
}

export function GeneratedAnswerPreviewList({
  previews,
  omittedCount = 0
}: {
  previews: readonly GeneratedAnswerPreview[];
  omittedCount?: number;
}) {
  if (previews.length === 0) return null;
  return (
    <section
      className="application-generated-answer-previews"
      aria-label="AI-generated answer previews"
    >
      <strong>AI-generated answers to review</strong>
      <p>
        These read-only drafts were generated from your profile. Check the
        drafts shown below before approving the external submission.
      </p>
      <dl>
        {previews.map((preview, index) => (
          <div key={index}>
            <dt>{preview.question}</dt>
            <dd>{preview.answer}</dd>
          </div>
        ))}
      </dl>
      {omittedCount > 0 && (
        <p className="application-safety-note">
          {omittedCount} additional AI-generated answer
          {omittedCount === 1 ? " is" : "s are"} not shown in this panel. Open
          Live View to review the complete form before approving.
        </p>
      )}
    </section>
  );
}

export function formatDashboardPercent(value: number) {
  const bounded = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  return `${Math.round(bounded * 100)}%`;
}

export function formatDashboardDuration(value?: number) {
  if (!Number.isFinite(value) || (value || 0) < 0) return "—";
  const totalMinutes = Math.max(0, Math.round((value || 0) / 60_000));
  if (totalMinutes < 1) return "<1m";
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}

export function dashboardTimelineLabel(kind: string) {
  return Object.hasOwn(DASHBOARD_TIMELINE_LABELS, kind)
    ? DASHBOARD_TIMELINE_LABELS[kind as DashboardTimelineKind]
    : null;
}

export function dashboardTimelineDetail(
  entry: ApplicationDashboardTimelineEntry
) {
  if (entry.kind === "page_processed") {
    const page =
      Number.isSafeInteger(entry.pageIndex) && (entry.pageIndex || 0) >= 0
        ? `Page ${(entry.pageIndex || 0) + 1}`
        : "Page";
    const verified = Number.isSafeInteger(entry.verifiedOperations)
      ? Math.max(0, entry.verifiedOperations || 0)
      : 0;
    const failed = Number.isSafeInteger(entry.failedOperations)
      ? Math.max(0, entry.failedOperations || 0)
      : 0;
    return `${page} · ${verified} verified · ${failed} failed`;
  }
  if (
    entry.kind === "answers_received" &&
    Number.isSafeInteger(entry.fieldCount)
  ) {
    return `${Math.max(0, entry.fieldCount || 0)} field(s) confirmed`;
  }
  if (entry.kind === "approval_recorded" && entry.approved !== undefined) {
    return entry.approved ? "Submission approved" : "Submission declined";
  }
  if (
    entry.kind === "model_generated" &&
    Number.isSafeInteger(entry.totalTokens)
  ) {
    return `${Math.max(0, entry.totalTokens || 0).toLocaleString()} tokens`;
  }
  if (
    (entry.kind === "status_changed" || entry.kind === "current_status") &&
    entry.status &&
    Object.hasOwn(STATUS_LABELS, entry.status)
  ) {
    return STATUS_LABELS[entry.status as InterruptStatus];
  }
  return null;
}

function dashboardIssueLabel(issue: ApplicationDashboardIssue) {
  return DASHBOARD_ISSUE_LABELS[issue.canonicalKey] || "Supported form field";
}

function dashboardIssueDetail(issue: ApplicationDashboardIssue) {
  if (
    issue.failureCode &&
    Object.hasOwn(DASHBOARD_FAILURE_LABELS, issue.failureCode)
  ) {
    return DASHBOARD_FAILURE_LABELS[issue.failureCode];
  }
  return issue.outcome === "fill_failed"
    ? "Automatic filling needs attention"
    : "Profile data or confirmation was needed";
}

function DashboardTime({ value }: { value: number }) {
  if (!Number.isSafeInteger(value) || value < 0) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return (
    <time dateTime={date.toISOString()}>
      {new Intl.DateTimeFormat(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit"
      }).format(date)}
    </time>
  );
}

export function ApplicationDashboardView({
  dashboard
}: {
  dashboard: ApplicationDashboardSnapshot;
}) {
  const summary = dashboard.summary;
  return (
    <section
      className="application-dashboard"
      aria-label="Application insights"
    >
      <div className="application-dashboard-range">
        Last {dashboard.rangeDays} days · updated{" "}
        <DashboardTime value={dashboard.generatedAt} />
      </div>

      <dl className="application-dashboard-kpis">
        <div>
          <dt>Applications</dt>
          <dd>{summary.totalRuns.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Submission rate</dt>
          <dd>{formatDashboardPercent(summary.submissionRate)}</dd>
        </div>
        <div>
          <dt>Auto-fill rate</dt>
          <dd>{formatDashboardPercent(summary.autoFillRate)}</dd>
        </div>
        <div>
          <dt>Median completion</dt>
          <dd>{formatDashboardDuration(summary.medianDurationMs)}</dd>
        </div>
      </dl>

      <div
        className="application-dashboard-assists"
        aria-label="Manual assists"
      >
        <span>
          <strong>{summary.retryCount.toLocaleString()}</strong> retries
        </span>
        <span>
          <strong>{summary.takeoverCount.toLocaleString()}</strong> manual
          takeovers
        </span>
        <span>
          <strong>{summary.activeRuns.toLocaleString()}</strong> active
        </span>
      </div>

      {summary.totalTokens > 0 && (
        <p className="application-dashboard-usage">
          Open-answer AI usage: {summary.totalTokens.toLocaleString()} tokens
          across {summary.modelRequests.toLocaleString()} request
          {summary.modelRequests === 1 ? "" : "s"}.
        </p>
      )}

      {dashboard.topIssues.length > 0 && (
        <section className="application-dashboard-section">
          <h3>Autofill gaps</h3>
          <ul className="application-dashboard-issues">
            {dashboard.topIssues.slice(0, 5).map((issue, index) => (
              <li
                key={`${issue.canonicalKey}:${issue.outcome}:${issue.failureCode || "none"}:${index}`}
              >
                <div>
                  <strong>{dashboardIssueLabel(issue)}</strong>
                  <small>{dashboardIssueDetail(issue)}</small>
                </div>
                <span aria-label={`${issue.count} occurrences`}>
                  {issue.count}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="application-dashboard-section">
        <h3>Recent applications</h3>
        {dashboard.recentRuns.length > 0 ? (
          <div className="application-dashboard-runs">
            {dashboard.recentRuns.map((run) => {
              const hasKnownStatus = Object.hasOwn(STATUS_LABELS, run.status);
              const statusLabel = hasKnownStatus
                ? STATUS_LABELS[run.status as InterruptStatus]
                : "Status unavailable";
              const safeTimeline = run.timeline.flatMap((entry) => {
                const label = dashboardTimelineLabel(entry.kind);
                return label ? [{ entry, label }] : [];
              });
              return (
                <details key={run.runId}>
                  <summary>
                    <span>
                      <strong>{run.jobTitle || "Application draft"}</strong>
                      {run.company && <small>{run.company}</small>}
                    </span>
                    <span
                      className={`application-status${hasKnownStatus ? ` application-status-${run.status}` : ""}`}
                    >
                      {statusLabel}
                    </span>
                  </summary>
                  <div className="application-dashboard-run-meta">
                    <span>
                      {run.metrics.verifiedFieldOperations} verified auto-fill
                      operation
                      {run.metrics.verifiedFieldOperations === 1 ? "" : "s"}
                    </span>
                    {run.durationMs !== undefined && (
                      <span>{formatDashboardDuration(run.durationMs)}</span>
                    )}
                  </div>
                  {safeTimeline.length > 0 && (
                    <ol
                      className="application-dashboard-timeline"
                      aria-label="Safe application execution timeline"
                    >
                      {safeTimeline.map(({ entry, label }, index) => {
                        const detail = dashboardTimelineDetail(entry);
                        return (
                          <li key={`${entry.kind}:${entry.createdAt}:${index}`}>
                            <span aria-hidden="true" />
                            <div>
                              <strong>{label}</strong>
                              {detail && <small>{detail}</small>}
                              <DashboardTime value={entry.createdAt} />
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                  {run.timelineOmittedCount > 0 && (
                    <small className="application-dashboard-omitted">
                      {run.timelineOmittedCount} earlier execution event
                      {run.timelineOmittedCount === 1 ? " was" : "s were"}
                      omitted.
                    </small>
                  )}
                </details>
              );
            })}
          </div>
        ) : (
          <p className="application-dashboard-empty">
            No application runs are available in this period yet.
          </p>
        )}
      </section>

      <p className="application-dashboard-privacy">
        This activity view contains status and value-free operation telemetry
        only. It does not show form answers, URLs, or private model reasoning.
      </p>
    </section>
  );
}

export function ApplicationInterruptPanel({ enabled }: { enabled: boolean }) {
  const [applications, setApplications] = useState<ApplicationDetail[]>([]);
  const [dashboard, setDashboard] =
    useState<ApplicationDashboardSnapshot | null>(null);
  const [activePanelView, setActivePanelView] =
    useState<ApplicationPanelView>("task");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const answersRef = useRef<Record<string, string>>({});
  const aiAssistedFieldIds = useRef<Set<string>>(new Set());
  const [aiAutoFields, setAiAutoFields] = useState<
    Record<string, AiAutoFieldState>
  >({});
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [retryRequestedFor, setRetryRequestedFor] = useState<string | null>(
    null
  );

  const refresh = useCallback(async () => {
    if (!enabled) return;
    try {
      let data: {
        applications?: ApplicationDetail[];
        dashboard?: ApplicationDashboardSnapshot;
      };
      try {
        data = await requestData<{
          applications?: ApplicationDetail[];
          dashboard?: ApplicationDashboardSnapshot;
        }>("/api/applications");
      } catch {
        // A hibernated Durable Object can briefly fail its first wake-up
        // request. GET is side-effect free, so retry it once instead of
        // surfacing a transient provider error as a broken HITL task.
        await new Promise((resolve) => window.setTimeout(resolve, 350));
        data = await requestData<{
          applications?: ApplicationDetail[];
          dashboard?: ApplicationDashboardSnapshot;
        }>("/api/applications");
      }
      setApplications(data.applications || []);
      setDashboard(data.dashboard || null);
      setError(null);
    } catch (refreshError) {
      setError(
        refreshError instanceof Error
          ? refreshError.message
          : "Unable to load application tasks."
      );
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) {
      setApplications([]);
      setDashboard(null);
      setActivePanelView("task");
      setError(null);
      return;
    }
    void refresh();
    const poll = window.setInterval(() => void refresh(), 3000);
    return () => window.clearInterval(poll);
  }, [enabled, refresh]);

  const application = useMemo(
    () =>
      applications.find((item) => ACTIVE_STATUSES.has(item.run.status)) || null,
    [applications]
  );
  const activeTaskKey = applicationTaskAttentionKey(application);
  const dashboardAvailable = dashboard !== null;
  useEffect(() => {
    // Polling replaces the response objects every three seconds. Depend on
    // stable primitives so a refresh cannot overwrite a user's tab choice.
    setActivePanelView(
      applicationPanelViewForAvailability(dashboardAvailable, activeTaskKey)
    );
  }, [activeTaskKey, dashboardAvailable]);
  const fields = useMemo(
    () => (application ? latestWaitingFields(application) : []),
    [application]
  );
  const answerKey = `${application?.run.runId || "idle"}:${application?.interrupt?.interruptId || "none"}`;
  const activeAnswerKey = useRef(answerKey);
  const mounted = useRef(true);
  activeAnswerKey.current = answerKey;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    activeAnswerKey.current = answerKey;
    answersRef.current = {};
    aiAssistedFieldIds.current = new Set();
    setAnswers({});
    setAiAutoFields({});
    setRetryRequestedFor(null);
  }, [answerKey]);

  const generateAiAutoAnswer = useCallback(
    async (field: WaitingField) => {
      if (!application || busyAction !== null || !canUseAiAuto(field)) return;
      const requestAnswerKey = answerKey;
      const startingValue = answersRef.current[field.fieldId] || "";
      setAiAutoFields((current) => ({
        ...current,
        [field.fieldId]: { status: "loading" }
      }));
      try {
        const { interruptId } = interruptBody(application);
        const data = await requestData<unknown>(
          `/api/applications/${encodeURIComponent(application.run.runId)}/answer-draft`,
          {
            method: "POST",
            body: JSON.stringify(aiAutoRequestBody(interruptId, field.fieldId))
          }
        );
        if (!mounted.current || activeAnswerKey.current !== requestAnswerKey) {
          return;
        }
        const answer = readAiAutoAnswer(data, field.fieldId);
        if (
          !canApplyAiAutoAnswer({
            activeAnswerKey: activeAnswerKey.current,
            requestAnswerKey,
            currentValue: answersRef.current[field.fieldId] || "",
            startingValue
          })
        ) {
          setAiAutoFields((current) => ({
            ...current,
            [field.fieldId]: {
              status: "changed",
              message:
                "Your input changed while AI Auto was drafting, so it was not overwritten. Click AI Auto again to regenerate."
            }
          }));
          return;
        }
        const nextAnswers = answerStateWithField(
          answersRef.current,
          field.fieldId,
          answer
        );
        answersRef.current = nextAnswers;
        aiAssistedFieldIds.current.add(field.fieldId);
        setAnswers(nextAnswers);
        setAiAutoFields((current) => ({
          ...current,
          [field.fieldId]: { status: "success" }
        }));
      } catch (generationError) {
        if (!mounted.current || activeAnswerKey.current !== requestAnswerKey) {
          return;
        }
        setAiAutoFields((current) => ({
          ...current,
          [field.fieldId]: {
            status: "error",
            message:
              generationError instanceof Error
                ? generationError.message
                : "AI Auto could not draft this answer. Please try again."
          }
        }));
      }
    },
    [answerKey, application, busyAction]
  );

  const updateAnswer = useCallback((fieldId: string, value: string) => {
    const nextAnswers = answerStateWithField(
      answersRef.current,
      fieldId,
      value
    );
    answersRef.current = nextAnswers;
    setAnswers(nextAnswers);
  }, []);

  const postAction = useCallback(
    async (action: string, body: Record<string, unknown> = {}) => {
      if (!application) return;
      setBusyAction(action);
      setError(null);
      try {
        const currentInterruptId = application.interrupt?.interruptId;
        const needsInterrupt = [
          "answers",
          "approve",
          "takeover-complete",
          "retry"
        ].includes(action);
        await requestData(
          `/api/applications/${encodeURIComponent(application.run.runId)}/${action}`,
          {
            method: "POST",
            body: JSON.stringify({
              ...(needsInterrupt ? interruptBody(application) : {}),
              ...body
            })
          }
        );
        if (action === "retry" && currentInterruptId) {
          // One accepted request per opaque checkpoint capability. A new
          // checkpoint gets a new ID and the answerKey effect unlocks it.
          setRetryRequestedFor(currentInterruptId);
        }
        await refresh();
      } catch (actionError) {
        setError(
          actionError instanceof Error
            ? actionError.message
            : "The application task could not continue."
        );
      } finally {
        setBusyAction(null);
      }
    },
    [application, refresh]
  );

  const runDemo = useCallback(async () => {
    setBusyAction("demo");
    setError(null);
    try {
      await requestData("/api/applications/demo", {
        method: "POST",
        body: JSON.stringify({})
      });
      setCollapsed(false);
      await refresh();
    } catch (demoError) {
      setError(
        demoError instanceof Error
          ? demoError.message
          : "The blocked-application demo could not start."
      );
    } finally {
      setBusyAction(null);
    }
  }, [refresh]);

  const openTakeover = useCallback(async () => {
    if (!application) return;
    const liveView = window.open(
      "about:blank",
      "aitherpath-application-takeover"
    );
    if (!liveView) {
      setError("Allow pop-ups for this site, then open Live View again.");
      return;
    }
    setBusyAction("takeover");
    setError(null);
    try {
      const data = await requestData<{ liveViewUrl?: string }>(
        `/api/applications/${encodeURIComponent(application.run.runId)}/takeover`
      );
      if (!data.liveViewUrl) throw new Error("Live View is not available yet.");
      liveView.location.href = data.liveViewUrl;
    } catch (takeoverError) {
      liveView.close();
      setError(
        takeoverError instanceof Error
          ? takeoverError.message
          : "Live View could not be opened."
      );
    } finally {
      setBusyAction(null);
    }
  }, [application]);

  if (!enabled) return null;

  const status: InterruptStatus =
    application?.interrupt?.status || application?.run.status || "created";
  const title =
    activePanelView === "insights" && dashboard
      ? "Application insights"
      : application
        ? application.run.jobTitle || "Application task"
        : "Application control";

  return (
    <aside
      className={`application-interrupt-panel${collapsed ? " is-collapsed" : ""}`}
      aria-label="Application human-in-the-loop control"
    >
      <div className="application-interrupt-header">
        <div>
          <span className="application-interrupt-eyebrow">
            {activePanelView === "insights" && dashboard
              ? "Auto apply"
              : "Human in the loop"}
          </span>
          <strong>{title}</strong>
        </div>
        <button
          type="button"
          className="application-interrupt-collapse"
          onClick={() => setCollapsed((current) => !current)}
          aria-expanded={!collapsed}
          aria-label={
            collapsed
              ? "Expand application control"
              : "Collapse application control"
          }
        >
          {collapsed ? "+" : "−"}
        </button>
      </div>

      {!collapsed && (
        <div
          className={`application-interrupt-body${
            activePanelView === "insights" && dashboard ? " is-insights" : ""
          }`}
        >
          {dashboard && (
            <div
              className="application-panel-tabs"
              role="tablist"
              aria-label="Application panel view"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activePanelView === "task"}
                className={activePanelView === "task" ? "is-active" : ""}
                onClick={() => setActivePanelView("task")}
              >
                Task
                {application && <span aria-label="Active task" />}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activePanelView === "insights"}
                className={activePanelView === "insights" ? "is-active" : ""}
                onClick={() => setActivePanelView("insights")}
              >
                Insights
              </button>
            </div>
          )}
          {activePanelView === "insights" && dashboard && (
            <ApplicationDashboardView dashboard={dashboard} />
          )}
          {application ? (
            <>
              <div className="application-interrupt-meta">
                <span
                  className={`application-status application-status-${status}`}
                >
                  {STATUS_LABELS[status] || status}
                </span>
                {application.run.company && (
                  <span>{application.run.company}</span>
                )}
              </div>
              {application.run.message && (
                <p className="application-interrupt-message">
                  {application.run.message}
                </p>
              )}

              {status === "waiting_for_answer" && (
                <form
                  className="application-answer-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const incompleteMulti = fields.find(
                      (field) =>
                        field.required &&
                        field.inputType === "multiselect" &&
                        selectedMultiAnswer(answers[field.fieldId]).length === 0
                    );
                    if (incompleteMulti) {
                      setError(
                        `Choose at least one option for ${incompleteMulti.label}.`
                      );
                      return;
                    }
                    void postAction("answers", {
                      answers,
                      nonReusableFieldIds: nonReusableFieldIdsForAnswers({
                        aiAssistedFieldIds: aiAssistedFieldIds.current,
                        answers,
                        maximumFieldCount: fields.length
                      })
                    });
                  }}
                >
                  {fields.map((field, index) => {
                    const inputId = `application-answer-${index}`;
                    const aiAutoState = aiAutoFields[field.fieldId];
                    return (
                      <div
                        className="application-answer-field"
                        key={field.fieldId}
                      >
                        <div className="application-answer-field-header">
                          <label htmlFor={inputId}>{field.label}</label>
                          {canUseAiAuto(field) && (
                            <button
                              type="button"
                              className="application-ai-auto-action"
                              onClick={() => void generateAiAutoAnswer(field)}
                              disabled={isAiAutoButtonDisabled(
                                busyAction,
                                aiAutoState?.status
                              )}
                              aria-label={`AI Auto: ${field.label}`}
                              aria-busy={aiAutoState?.status === "loading"}
                            >
                              {aiAutoState?.status === "loading"
                                ? "Drafting…"
                                : "AI Auto"}
                            </button>
                          )}
                        </div>
                        {field.reason && <small>{field.reason}</small>}
                        {field.inputType === "multiselect" ? (
                          <fieldset className="application-answer-options">
                            {(field.options || []).map((option) => (
                              <label key={option}>
                                <input
                                  type="checkbox"
                                  checked={selectedMultiAnswer(
                                    answers[field.fieldId]
                                  ).includes(option)}
                                  onChange={(event) =>
                                    updateAnswer(
                                      field.fieldId,
                                      toggleMultiAnswer(
                                        answers[field.fieldId],
                                        option,
                                        event.target.checked
                                      )
                                    )
                                  }
                                />
                                {option}
                              </label>
                            ))}
                          </fieldset>
                        ) : field.inputType === "select" ||
                          field.inputType === "radio" ||
                          field.inputType === "checkbox" ? (
                          <select
                            id={inputId}
                            value={answers[field.fieldId] || ""}
                            onChange={(event) =>
                              updateAnswer(field.fieldId, event.target.value)
                            }
                            required
                            aria-label={field.label}
                          >
                            <option value="">Choose an answer</option>
                            {(field.options?.length
                              ? field.options
                              : ["Yes", "No"]
                            ).map((option) => (
                              <option key={option} value={option}>
                                {option}
                              </option>
                            ))}
                          </select>
                        ) : field.inputType === "text" ? (
                          <input
                            id={inputId}
                            type="text"
                            value={answers[field.fieldId] || ""}
                            onChange={(event) =>
                              updateAnswer(field.fieldId, event.target.value)
                            }
                            required
                            aria-label={field.label}
                          />
                        ) : (
                          <textarea
                            id={inputId}
                            value={answers[field.fieldId] || ""}
                            onChange={(event) =>
                              updateAnswer(field.fieldId, event.target.value)
                            }
                            required
                            rows={3}
                            aria-label={field.label}
                          />
                        )}
                        {aiAutoState?.status === "success" && (
                          <output className="application-ai-auto-feedback is-success">
                            AI draft added. Review or edit it before continuing.
                          </output>
                        )}
                        {aiAutoState?.status === "error" && (
                          <small
                            className="application-ai-auto-feedback is-error"
                            role="alert"
                          >
                            {aiAutoState.message}
                          </small>
                        )}
                        {aiAutoState?.status === "changed" && (
                          <output className="application-ai-auto-feedback is-changed">
                            {aiAutoState.message}
                          </output>
                        )}
                      </div>
                    );
                  })}
                  <small className="application-safety-note">
                    Answers resume only this application workflow. CAPTCHA codes
                    are never requested or stored.
                  </small>
                  <button
                    type="submit"
                    className="application-primary-action"
                    disabled={
                      busyAction !== null ||
                      Object.values(aiAutoFields).some(
                        (field) => field.status === "loading"
                      ) ||
                      fields.length === 0 ||
                      fields.some((field) => !answers[field.fieldId]?.trim())
                    }
                  >
                    Send answers and continue
                  </button>
                </form>
              )}

              {status === "waiting_for_takeover" && (
                <div className="application-takeover-actions">
                  <p>
                    Open the same Browser Run session, complete the CAPTCHA or
                    manual verification, then return here.
                  </p>
                  <button
                    type="button"
                    className="application-primary-action"
                    onClick={() => void openTakeover()}
                    disabled={busyAction !== null}
                  >
                    Open Live View
                  </button>
                  <p className="application-safety-note">
                    This app will not close Live View or the Browser Run
                    session. Close only the Live View tab when you are finished;
                    never choose “Close Browser.”
                  </p>
                  <button
                    type="button"
                    className="application-secondary-action"
                    onClick={() => void postAction("takeover-complete")}
                    disabled={busyAction !== null}
                  >
                    I completed verification — resume
                  </button>
                </div>
              )}

              {status === "waiting_for_retry" && (
                <div className="application-takeover-actions">
                  <p>{retryGuidance(application.interrupt?.payload)}</p>
                  <small className="application-safety-note">
                    {application.interrupt?.payload?.retryAttempt
                      ? `Retry checkpoint #${application.interrupt.payload.retryAttempt}`
                      : "Current retry checkpoint"}
                    {application.interrupt?.payload?.errorCode
                      ? ` · Diagnostic: ${application.interrupt.payload.errorCode}`
                      : ""}
                  </small>
                  <button
                    type="button"
                    className="application-primary-action"
                    onClick={() => void postAction("retry")}
                    disabled={
                      busyAction !== null ||
                      retryRequestedFor === application.interrupt?.interruptId
                    }
                  >
                    {retryRequestedFor === application.interrupt?.interruptId
                      ? "Retry requested…"
                      : "Retry step"}
                  </button>
                </div>
              )}

              {status === "waiting_for_approval" && (
                <div className="application-approval-actions">
                  <GeneratedAnswerPreviewList
                    previews={
                      application.interrupt?.payload?.generatedAnswerPreviews ||
                      []
                    }
                    omittedCount={
                      application.interrupt?.payload
                        ?.generatedAnswerPreviewOmittedCount || 0
                    }
                  />
                  <p>
                    Review the application in Live View if needed. Submitting is
                    an external action and happens only after this approval.
                  </p>
                  <button
                    type="button"
                    className="application-secondary-action"
                    onClick={() => void openTakeover()}
                    disabled={busyAction !== null}
                  >
                    Open Live View for review
                  </button>
                  <button
                    type="button"
                    className="application-primary-action"
                    onClick={() =>
                      void postAction("approve", {
                        approved: true,
                        approvalToken: application.approvalToken
                      })
                    }
                    disabled={busyAction !== null || !application.approvalToken}
                  >
                    Approve final submission
                  </button>
                  <button
                    type="button"
                    className="application-secondary-action"
                    onClick={() =>
                      void postAction("approve", {
                        approved: false,
                        approvalToken: application.approvalToken
                      })
                    }
                    disabled={busyAction !== null || !application.approvalToken}
                  >
                    Decline submission
                  </button>
                </div>
              )}

              {(status === "created" || status === "running") && (
                <p className="application-interrupt-message">
                  The durable workflow is running. You can keep chatting; this
                  panel will update when input is needed.
                </p>
              )}

              <button
                type="button"
                className="application-cancel-action"
                onClick={() => void postAction("cancel")}
                disabled={busyAction !== null}
              >
                Cancel application task
              </button>
            </>
          ) : (
            <div className="application-demo-empty">
              <p>
                No application needs your attention. Run the deterministic lab
                to test a custom question, manual verification, resume, and
                final approval.
              </p>
              <button
                type="button"
                className="application-secondary-action"
                onClick={() => void runDemo()}
                disabled={busyAction !== null}
              >
                Run blocked-application demo
              </button>
            </div>
          )}

          {busyAction && <p className="application-progress">Updating task…</p>}
          {error && (
            <p className="application-interrupt-error" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </aside>
  );
}
