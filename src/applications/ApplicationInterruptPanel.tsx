import { useCallback, useEffect, useMemo, useState } from "react";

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
    | "checkbox"
    | "radio"
    | "verification";
  options?: string[];
  required?: boolean;
};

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

export function ApplicationInterruptPanel({ enabled }: { enabled: boolean }) {
  const [applications, setApplications] = useState<ApplicationDetail[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [retryRequestedFor, setRetryRequestedFor] = useState<string | null>(
    null
  );

  const refresh = useCallback(async () => {
    if (!enabled) return;
    try {
      let data: { applications?: ApplicationDetail[] };
      try {
        data = await requestData<{ applications?: ApplicationDetail[] }>(
          "/api/applications"
        );
      } catch {
        // A hibernated Durable Object can briefly fail its first wake-up
        // request. GET is side-effect free, so retry it once instead of
        // surfacing a transient provider error as a broken HITL task.
        await new Promise((resolve) => window.setTimeout(resolve, 350));
        data = await requestData<{ applications?: ApplicationDetail[] }>(
          "/api/applications"
        );
      }
      setApplications(data.applications || []);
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
  const fields = useMemo(
    () => (application ? latestWaitingFields(application) : []),
    [application]
  );
  const answerKey = `${application?.run.runId || "idle"}:${application?.interrupt?.interruptId || "none"}`;

  useEffect(() => {
    setAnswers({});
    setRetryRequestedFor(null);
  }, [answerKey]);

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
  const title = application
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
            Human in the loop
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
        <div className="application-interrupt-body">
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
                    void postAction("answers", { answers });
                  }}
                >
                  {fields.map((field) => (
                    <label key={field.fieldId}>
                      <span>{field.label}</span>
                      {field.reason && <small>{field.reason}</small>}
                      {field.inputType === "select" ||
                      field.inputType === "radio" ||
                      field.inputType === "checkbox" ? (
                        <select
                          value={answers[field.fieldId] || ""}
                          onChange={(event) =>
                            setAnswers((current) => ({
                              ...current,
                              [field.fieldId]: event.target.value
                            }))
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
                          type="text"
                          value={answers[field.fieldId] || ""}
                          onChange={(event) =>
                            setAnswers((current) => ({
                              ...current,
                              [field.fieldId]: event.target.value
                            }))
                          }
                          required
                          aria-label={field.label}
                        />
                      ) : (
                        <textarea
                          value={answers[field.fieldId] || ""}
                          onChange={(event) =>
                            setAnswers((current) => ({
                              ...current,
                              [field.fieldId]: event.target.value
                            }))
                          }
                          required
                          rows={3}
                          aria-label={field.label}
                        />
                      )}
                    </label>
                  ))}
                  <small className="application-safety-note">
                    Answers resume only this application workflow. CAPTCHA codes
                    are never requested or stored.
                  </small>
                  <button
                    type="submit"
                    className="application-primary-action"
                    disabled={
                      busyAction !== null ||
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
