import { AgentWorkflow } from "agents/workflows";
import type { AgentWorkflowEvent, AgentWorkflowStep } from "agents/workflows";
import type { ChatAgent } from "../server";
import { DEMO_APPLICATION_URL } from "../utils/site";
import { OFFER_DEADLINE_PRESENCE_ANSWER_ID } from "../applications/browser";
import {
  MAX_APPLICATION_PAGES,
  type ApplicationPageResult,
  type ApplicationStatus,
  type ApplicationWaitingField,
  type FormFillWorkflowParams,
  type GeneratedApplicationAnswerState
} from "../applications/types";
import {
  generatedChoiceAnswerRequest,
  generatedOpenAnswerRequest,
  mergeGeneratedOpenAnswers,
  type GeneratedOpenAnswerRequest
} from "../applications/openAnswerGenerator";

type BrowserResult = ApplicationPageResult & { browserSessionId: string };
type DurableBrowserResult = ReturnType<typeof durableBrowserResult>;

type InterruptEvent = {
  interruptId?: string;
};

type AnswerEvent = InterruptEvent & {
  answers: Record<string, string>;
  nonReusableFieldIds?: string[];
};

type TakeoverEvent = InterruptEvent & {
  completed: boolean;
};

type RetryEvent = InterruptEvent & {
  retry: boolean;
};

type ApprovalEvent = InterruptEvent & {
  approved: boolean;
  approvalToken: string;
};

type WorkflowOutcome = {
  runId: string;
  submitted: boolean;
  status: ApplicationStatus;
  submissionReceipt?: string;
};

type WorkflowBrowserInput = Parameters<
  ChatAgent["workflowProcessApplicationPage"]
>[0] & {
  expectedUrl?: string;
  expectedOrigin?: string;
  expectedFingerprint?: string;
  expectedAction?: ApplicationPageResult["nextAction"];
};

type WorkflowAgent = ChatAgent & {
  workflowEnsureApplicationBrowserSession: (runId: string) => Promise<string>;
  workflowProcessApplicationPage: (
    input: WorkflowBrowserInput
  ) => Promise<BrowserResult>;
  workflowGenerateApplicationAnswers: (input: {
    runId: string;
    ownerName: string;
    pageIndex: number;
    fields: GeneratedOpenAnswerRequest[];
    pageTitle?: string;
    sectionHeading?: string;
    ats?: string;
  }) => Promise<GeneratedApplicationAnswerState>;
  workflowReleaseApplicationBrowserSession: (
    runId: string,
    sessionId: string
  ) => Promise<void>;
};

const MAX_PAGE_CYCLES = 20;
const MAX_DURABLE_OPTIONS = 100;
const MAX_FINAL_APPROVAL_GENERATED_ANSWERS = 12;
const MAX_FINAL_APPROVAL_QUESTION_LENGTH = 500;
const MAX_FINAL_APPROVAL_ANSWER_LENGTH = 1200;
// Browser Run is launched with a ten-minute keep-alive. Human input must
// arrive before that reusable context can be collected.
export const INTERRUPT_TIMEOUT = "8 minutes";

/** Preserve a deadline Yes/No answer across ATS DOM/name changes in this run. */
export function currentRunApplicationAnswerAliases(
  waitingFields: Array<
    Pick<
      ApplicationWaitingField,
      "fieldId" | "label" | "question" | "answerScope"
    >
  >,
  suppliedAnswers: Record<string, string>
) {
  const aliases: Record<string, string> = {};
  for (const field of waitingFields) {
    if (
      field.answerScope !== "conditional_group" ||
      !/\boffer\s+deadlines?\b/i.test(`${field.question || ""} ${field.label}`)
    ) {
      continue;
    }
    const answer = suppliedAnswers[field.fieldId]?.trim();
    if (/^(?:yes|no)$/i.test(answer || "")) {
      aliases[OFFER_DEADLINE_PRESENCE_ANSWER_ID] = answer;
    }
  }
  return aliases;
}

export type GeneratedAnswerPreview = {
  question: string;
  answer: string;
};

export type GeneratedAnswerPreviewProjection = {
  previews: GeneratedAnswerPreview[];
  omittedCount: number;
};

/** Rebuild the page-local active set from a value-free browser observation. */
export function activeGeneratedAnswerKeysForObservation(
  pageIndex: number,
  fields: ApplicationPageResult["fields"],
  generatedAnswers: GeneratedApplicationAnswerState
) {
  return new Set(
    fields.flatMap((field) => {
      if (field.mapping.valueSource !== "generated") return [];
      const request = generatedOpenAnswerRequest(pageIndex, field);
      const draft = request && generatedAnswers[request.stateKey];
      return request && draft?.questionIdentity === request.questionIdentity
        ? [request.stateKey]
        : [];
    })
  );
}

/**
 * Build the only AI-draft shape allowed to cross the final-approval boundary.
 * Record keys and question identities are workflow-internal capabilities and
 * must not be disclosed to the client.
 */
export function finalApprovalGeneratedAnswerPreviews(
  generatedAnswers: GeneratedApplicationAnswerState,
  activeStateKeys: Iterable<string>
): GeneratedAnswerPreviewProjection {
  const validPreviews = [...new Set(activeStateKeys)]
    .flatMap((stateKey) => {
      const draft = generatedAnswers[stateKey];
      return draft ? [draft] : [];
    })
    .flatMap((draft) => {
      const question = draft.questionText
        .trim()
        .slice(0, MAX_FINAL_APPROVAL_QUESTION_LENGTH);
      const answer = draft.value
        .trim()
        .slice(0, MAX_FINAL_APPROVAL_ANSWER_LENGTH);
      return question && answer ? [{ question, answer }] : [];
    });
  return {
    previews: validPreviews.slice(0, MAX_FINAL_APPROVAL_GENERATED_ANSWERS),
    omittedCount: Math.max(
      0,
      validPreviews.length - MAX_FINAL_APPROVAL_GENERATED_ANSWERS
    )
  };
}

export type BrowserRetryPhase =
  | "observe_and_fill"
  | "next_click"
  | "add_repeat";

export type BrowserRetryErrorCategory =
  | "capacity"
  | "session"
  | "timeout"
  | "resource"
  | "form"
  | "navigation"
  | "unknown";

export type BrowserRetryErrorCode =
  | "browser_capacity_exhausted"
  | "browser_session_unavailable"
  | "browser_step_timed_out"
  | "workflow_resource_limit"
  | "form_mapping_failed"
  | "page_navigation_failed"
  | "browser_step_failed";

export type BrowserRetryDiagnostic = {
  errorCode: BrowserRetryErrorCode;
  errorCategory: BrowserRetryErrorCategory;
};

function plainJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Remove RPC proxy/dispose symbols before a Browser result enters durable state. */
function durableBrowserResult(value: BrowserResult) {
  const durableWaitingField = (
    field: ApplicationPageResult["waitingFields"][number]
  ) => ({
    ...field,
    options: field.options?.slice(0, MAX_DURABLE_OPTIONS)
  });
  return plainJson({
    ats: value.ats,
    url: value.url,
    origin: value.origin,
    title: value.title,
    pageIndex: value.pageIndex,
    fingerprint: value.fingerprint,
    // The workflow needs field metadata for decisions, not applicant values.
    // Keep user answers in the dedicated workflow answer state below and do
    // not duplicate them inside every durable browser-step result.
    fields: value.fields.map((field) => {
      const { value: _value, ...safeField } = field;
      const {
        currentValue: _currentValue,
        selectedValues: _selectedValues,
        checked: _checked,
        options,
        optionDetails,
        ...descriptor
      } = field.descriptor;
      return {
        ...safeField,
        descriptor: {
          ...descriptor,
          options: options?.slice(0, MAX_DURABLE_OPTIONS),
          optionDetails: optionDetails
            ?.slice(0, MAX_DURABLE_OPTIONS)
            .map(({ selected: _selected, ...option }) => option)
        }
      };
    }),
    filled: value.filled,
    errors: value.errors,
    operations: value.operations,
    nextAction: value.nextAction,
    waitingFields: value.waitingFields.map(durableWaitingField),
    interruption: value.interruption
      ? {
          ...value.interruption,
          fields: value.interruption.fields?.map(durableWaitingField)
        }
      : undefined,
    submissionOutcome: value.submissionOutcome,
    submissionReceipt: value.submissionReceipt,
    browserSessionId: value.browserSessionId
  });
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function errorClassificationText(
  error: unknown,
  depth = 0,
  seen = new Set<object>()
): string {
  if (depth > 4 || error === null || error === undefined) return "";
  if (typeof error === "string") return error.slice(0, 4_000);
  if (typeof error !== "object") return String(error).slice(0, 200);
  if (seen.has(error)) return "";
  seen.add(error);

  try {
    const candidate = error as {
      name?: unknown;
      message?: unknown;
      code?: unknown;
      status?: unknown;
      cause?: unknown;
      errors?: unknown;
    };
    const parts = [
      candidate.name,
      candidate.message,
      candidate.code,
      candidate.status
    ].flatMap((value) =>
      typeof value === "string" || typeof value === "number"
        ? [String(value).slice(0, 4_000)]
        : []
    );
    if (candidate.cause !== undefined) {
      parts.push(errorClassificationText(candidate.cause, depth + 1, seen));
    }
    if (Array.isArray(candidate.errors)) {
      for (const nested of candidate.errors.slice(0, 5)) {
        parts.push(errorClassificationText(nested, depth + 1, seen));
      }
    }
    return parts.filter(Boolean).join(" ");
  } catch {
    return "";
  }
}

/**
 * Convert provider diagnostics into a small, non-sensitive vocabulary before
 * anything crosses the Workflow -> Agent durable boundary. Never add raw
 * messages, URLs, selectors, form values, or provider response bodies here.
 */
export function classifyBrowserRetryError(
  error: unknown
): BrowserRetryDiagnostic {
  // This text is used only for in-memory classification and is never returned
  // from this function or copied into a durable Workflow payload.
  const message = errorClassificationText(error);
  if (
    /(?:\b429\b|too many requests|rate.?limit|browser capacity|concurren(?:cy|t)|unable to create (?:a )?new browser|daily (?:limit|quota)|quota exceeded)/i.test(
      message
    )
  ) {
    return {
      errorCode: "browser_capacity_exhausted",
      errorCategory: "capacity"
    };
  }
  if (
    /(?:session.*(?:expired|no longer|not found|closed|idle)|could not be reconnected|no reusable application page|original browser context|target page.*closed|browser.*disconnected)/i.test(
      message
    )
  ) {
    return {
      errorCode: "browser_session_unavailable",
      errorCategory: "session"
    };
  }
  if (
    /(?:1\s*mi?b|exceededcpu|cpu (?:time|limit)|memory limit|result.*too large|response.*too large|max_output_tokens|maximum output|context length|token limit|size limit)/i.test(
      message
    )
  ) {
    return {
      errorCode: "workflow_resource_limit",
      errorCategory: "resource"
    };
  }
  if (
    /(?:unexpected end of json|json(?:\.parse| parse| parsing)|invalid json|structured output|schema validation|field map|mapping response)/i.test(
      message
    )
  ) {
    return { errorCode: "form_mapping_failed", errorCategory: "form" };
  }
  if (/(?:time(?:d)?\s*out|timeout)/i.test(message)) {
    return {
      errorCode: "browser_step_timed_out",
      errorCategory: "timeout"
    };
  }
  if (
    /(?:navigation|net::err|page (?:failed|could not|did not) load|failed to load|http status|name_not_resolved)/i.test(
      message
    )
  ) {
    return {
      errorCode: "page_navigation_failed",
      errorCategory: "navigation"
    };
  }
  return { errorCode: "browser_step_failed", errorCategory: "unknown" };
}

export function isWorkflowTimeout(error: unknown) {
  return /(?:time(?:d)?\s*out|timeout|expired)/i.test(errorMessage(error));
}

export function shouldReplaceBrowserSession(error: unknown) {
  return classifyBrowserRetryError(error).errorCategory === "session";
}

export function shouldReplaceBrowserSessionForRetry(
  phase: BrowserRetryPhase,
  error: unknown,
  isDemo: boolean
) {
  return (
    shouldReplaceBrowserSession(error) &&
    (phase === "observe_and_fill" || isDemo)
  );
}

export function isSamePageStructuralAction(result: ApplicationPageResult) {
  return result.nextAction.kind === "add_repeat";
}

export function browserActionMayHaveActed(phase: BrowserRetryPhase) {
  return phase === "next_click" || phase === "add_repeat";
}

export function isRecoverableBrowserError(error: unknown) {
  return !/(?:resume profile is unavailable|resume language analysis is unavailable|final submission has not been explicitly approved|approval token|only PDF resume files)/i.test(
    errorMessage(error)
  );
}

export function isApprovalContextMismatch(error: unknown) {
  return /(?:approval context mismatch|page changed after it was reviewed)/i.test(
    errorMessage(error)
  );
}

export function approvalContext(result: ApplicationPageResult) {
  let expectedOrigin: string;
  try {
    expectedOrigin = new URL(result.url).origin;
  } catch {
    expectedOrigin = "invalid:";
  }
  return {
    expectedUrl: result.url,
    expectedOrigin,
    expectedFingerprint: result.fingerprint,
    expectedAction: plainJson(result.nextAction)
  };
}

export function hasConfirmedSubmission(result: ApplicationPageResult) {
  return (
    result.submissionOutcome === "confirmed" &&
    Boolean(result.submissionReceipt?.trim())
  );
}

export class FormFillWorkflow extends AgentWorkflow<
  ChatAgent,
  FormFillWorkflowParams
> {
  async run(
    event: AgentWorkflowEvent<FormFillWorkflowParams>,
    step: AgentWorkflowStep
  ) {
    const input = event.payload;
    let currentUrl = input.jobUrl;
    let browserSessionId: string | undefined;
    let initializeBrowserSession = false;
    let answers: Record<string, string> = {};
    let generatedAnswers: GeneratedApplicationAnswerState = {};
    // Rebuilt from cached observe-step results during Workflow replay. Each
    // successful observation replaces that page's set, so profile/user
    // overrides and changed questions cannot remain in final previews.
    const activeGeneratedAnswerKeysByPage = new Map<number, Set<string>>();
    let interruptSequence = 0;
    let retrySequence = 0;
    // Rebuilt deterministically when the workflow replays. An uncertain Add
    // action is never clicked a second time with the same observed count.
    const attemptedAddOperationKeys = new Set<string>();
    const attemptedGeneratedAnswerKeys = new Set<string>();

    const complete = async (
      status: ApplicationStatus,
      message: string,
      submitted = false,
      submissionReceipt?: string
    ): Promise<WorkflowOutcome> => {
      const effectiveStatus = await this.agent.workflowUpdateApplication(
        input.runId,
        {
          status,
          browserSessionId,
          message
        }
      );
      const effectiveSubmitted = submitted && effectiveStatus === "submitted";
      const outcome: WorkflowOutcome = {
        runId: input.runId,
        submitted: effectiveSubmitted,
        status: effectiveStatus,
        ...(effectiveSubmitted && submissionReceipt
          ? { submissionReceipt }
          : {})
      };
      if (browserSessionId) {
        try {
          await step.do(
            `release-terminal-browser-${status}`,
            {
              retries: {
                limit: 2,
                delay: "5 seconds",
                backoff: "exponential"
              }
            },
            () =>
              (
                this.agent as unknown as WorkflowAgent
              ).workflowReleaseApplicationBrowserSession(
                input.runId,
                browserSessionId!
              )
          );
        } catch {
          // Cleanup is best effort and must never change the durable outcome.
          // Browser Run's keep-alive remains the final backstop.
        }
      }
      await step.reportComplete(outcome);
      return outcome;
    };

    const waitForInterrupt = async <T extends InterruptEvent>(
      name: string,
      type: string,
      interruptId: string
    ): Promise<
      { ok: true; payload: T } | { ok: false; outcome: WorkflowOutcome }
    > => {
      try {
        const received = await step.waitForEvent<InterruptEvent>(name, {
          type,
          timeout: INTERRUPT_TIMEOUT
        });
        if (received.payload.interruptId !== interruptId) {
          return {
            ok: false,
            outcome: await complete(
              "failed",
              "The application received a stale or mismatched resume event. Start a fresh retry from the application control."
            )
          };
        }
        return { ok: true, payload: received.payload as T };
      } catch (error) {
        const timedOut = isWorkflowTimeout(error);
        return {
          ok: false,
          outcome: await complete(
            timedOut ? "blocked" : "failed",
            timedOut
              ? "The application stayed paused for eight minutes without user input. The Browser Run safety window expired, so it was blocked without submitting."
              : "The durable application interrupt failed. No submission was attempted."
          )
        };
      }
    };

    const createInterrupt = async (
      kind: "questions" | "human_verification" | "retry" | "final_approval",
      payload: Record<string, unknown>,
      pageIndex: number,
      cycle: number
    ) => {
      interruptSequence += 1;
      return step.do(
        `create-${kind}-interrupt-${pageIndex}-${cycle}-${interruptSequence}`,
        { retries: { limit: 0, delay: "1 second" } },
        () =>
          this.agent.workflowCreateApplicationInterrupt(
            input.runId,
            kind,
            payload
          )
      );
    };

    const pauseForRetry = async (
      error: unknown,
      phase: BrowserRetryPhase,
      pageIndex: number,
      cycle: number
    ): Promise<
      | { resumed: true; replaceSession: boolean }
      | { resumed: false; outcome: WorkflowOutcome }
    > => {
      retrySequence += 1;
      const diagnostic = classifyBrowserRetryError(error);
      let interruptId: string;
      try {
        interruptId = await createInterrupt(
          "retry",
          {
            pageIndex,
            phase,
            mayHaveActed: browserActionMayHaveActed(phase),
            retryAttempt: retrySequence,
            ...diagnostic
          },
          pageIndex,
          cycle
        );
      } catch {
        return {
          resumed: false,
          outcome: await complete(
            "failed",
            "The application could not create a durable retry checkpoint. No submission was attempted."
          )
        };
      }
      await this.agent.workflowUpdateApplication(input.runId, {
        status: "waiting_for_retry",
        browserSessionId,
        currentPage: pageIndex,
        message:
          phase === "next_click"
            ? "The Next action may have completed, but its result could not be confirmed. Retry will inspect the page before taking another action."
            : phase === "add_repeat"
              ? "The Add section action may have completed, but its new item count could not be confirmed. Retry will inspect the same page and will not repeat the same click blindly."
              : "The browser step failed after bounded retries. The workflow is paused and can resume from this checkpoint."
      });
      const retry = await waitForInterrupt<RetryEvent>(
        `wait-for-retry-${pageIndex}-${cycle}-${interruptId}`,
        `application-retry-${input.runId}-${interruptId}`,
        interruptId
      );
      if (!retry.ok) return { resumed: false, outcome: retry.outcome };
      if (!retry.payload.retry) {
        return {
          resumed: false,
          outcome: await complete(
            "blocked",
            "The retry checkpoint was resumed without retry consent. No submission was attempted."
          )
        };
      }
      await this.agent.workflowUpdateApplication(input.runId, {
        status: "running",
        message: "Retrying from the durable application checkpoint."
      });
      return {
        resumed: true,
        replaceSession: shouldReplaceBrowserSessionForRetry(
          phase,
          error,
          input.jobUrl === DEMO_APPLICATION_URL
        )
      };
    };

    const pauseForManualReview = async (
      reason: string,
      pageIndex: number,
      cycle: number,
      resumeAfterReview: boolean
    ): Promise<
      { resumed: true } | { resumed: false; outcome: WorkflowOutcome }
    > => {
      let interruptId: string;
      try {
        interruptId = await createInterrupt(
          "human_verification",
          {
            reason,
            pageIndex,
            manualReview: true
          },
          pageIndex,
          cycle
        );
      } catch {
        return {
          resumed: false,
          outcome: await complete(
            "failed",
            "The application could not create a durable manual-review checkpoint. No further action was attempted."
          )
        };
      }
      await this.agent.workflowUpdateApplication(input.runId, {
        status: "waiting_for_takeover",
        browserSessionId,
        currentPage: pageIndex,
        message: reason
      });
      const review = await waitForInterrupt<TakeoverEvent>(
        `wait-for-manual-review-${pageIndex}-${cycle}-${interruptId}`,
        `application-takeover-${input.runId}-${interruptId}`,
        interruptId
      );
      if (!review.ok) return { resumed: false, outcome: review.outcome };
      if (!review.payload.completed) {
        return {
          resumed: false,
          outcome: await complete(
            "blocked",
            "Manual review was not completed. No further action was attempted."
          )
        };
      }
      if (!resumeAfterReview) {
        return {
          resumed: false,
          outcome: await complete(
            "ready_for_review",
            "Manual review was completed. The workflow stopped without retrying an uncertain external action."
          )
        };
      }
      await this.agent.workflowUpdateApplication(input.runId, {
        status: "running",
        message: "Manual review completed. Re-scanning the same browser page."
      });
      return { resumed: true };
    };

    const releaseStaleBrowserSession = async (
      pageIndex: number,
      cycle: number
    ) => {
      if (!browserSessionId) return true;
      const staleSessionId = browserSessionId;
      try {
        await step.do(
          `release-stale-browser-${pageIndex}-${cycle}-${retrySequence}`,
          {
            retries: {
              limit: 2,
              delay: "5 seconds",
              backoff: "exponential"
            }
          },
          () =>
            (
              this.agent as unknown as WorkflowAgent
            ).workflowReleaseApplicationBrowserSession(
              input.runId,
              staleSessionId
            )
        );
        browserSessionId = undefined;
        initializeBrowserSession = false;
        return true;
      } catch {
        // The server keeps the DB capability when the provider still reports
        // the session active, preventing an untracked replacement session.
        return false;
      }
    };

    await this.agent.workflowUpdateApplication(input.runId, {
      status: "running",
      message: "Opening the application and identifying the ATS."
    });

    for (let pageIndex = 0; pageIndex < MAX_APPLICATION_PAGES; pageIndex += 1) {
      let advanced = false;

      for (let cycle = 0; cycle < MAX_PAGE_CYCLES; cycle += 1) {
        if (!browserSessionId) {
          try {
            browserSessionId = (await step.do(
              `ensure-browser-session-${pageIndex}-${cycle}`,
              { retries: { limit: 0, delay: "1 second" } },
              () =>
                (
                  this.agent as unknown as WorkflowAgent
                ).workflowEnsureApplicationBrowserSession(input.runId)
            )) as string;
            initializeBrowserSession = true;
          } catch (error) {
            const retry = await pauseForRetry(
              error,
              "observe_and_fill",
              pageIndex,
              cycle
            );
            if (!retry.resumed) return retry.outcome;
            continue;
          }
        }
        let observed: DurableBrowserResult;
        try {
          observed = (await step.do(
            `observe-and-fill-${pageIndex}-${cycle}`,
            { retries: { limit: 0, delay: "1 second" } },
            async () =>
              durableBrowserResult(
                await (
                  this.agent as unknown as WorkflowAgent
                ).workflowProcessApplicationPage({
                  runId: input.runId,
                  ownerName: input.ownerName,
                  url: currentUrl,
                  pageIndex,
                  browserSessionId,
                  initializeBrowserSession,
                  answers,
                  generatedAnswers,
                  advance: false
                })
              )
          )) as DurableBrowserResult;
        } catch (error) {
          if (!isRecoverableBrowserError(error)) {
            return complete(
              "failed",
              /resume language analysis is unavailable/i.test(
                errorMessage(error)
              )
                ? "This draft uses an older resume profile. Re-upload the resume, then start a fresh Auto Apply draft. No submission was attempted."
                : "The application encountered a non-recoverable profile or approval error. No submission was attempted."
            );
          }
          const retry = await pauseForRetry(
            error,
            "observe_and_fill",
            pageIndex,
            cycle
          );
          if (!retry.resumed) return retry.outcome;
          if (
            retry.replaceSession &&
            !(await releaseStaleBrowserSession(pageIndex, cycle))
          ) {
            return complete(
              "failed",
              "The expired Browser Run session could not be closed safely, so no replacement was opened. Try again after the provider releases it."
            );
          }
          continue;
        }

        browserSessionId = observed.browserSessionId;
        initializeBrowserSession = false;
        currentUrl = observed.url;
        activeGeneratedAnswerKeysByPage.set(
          pageIndex,
          activeGeneratedAnswerKeysForObservation(
            pageIndex,
            observed.fields,
            generatedAnswers
          )
        );
        const waitingFieldIds = new Set(
          (observed.interruption?.fields || observed.waitingFields).map(
            (field) => field.fieldId
          )
        );
        // A broad profile mapping (for example work.description) is not itself
        // a suitable answer to a custom narrative prompt. Eligibility is
        // determined from the actual waiting question below, so include every
        // waiting field and let the fail-closed generation policy decide.
        const generationRequests = [
          ...observed.fields
            .filter((field) => waitingFieldIds.has(field.descriptor.fieldId))
            .flatMap((field) => {
              const request = generatedOpenAnswerRequest(pageIndex, field);
              return request ? [request] : [];
            }),
          ...(observed.interruption?.fields || observed.waitingFields).flatMap(
            (field) => {
              const request = generatedChoiceAnswerRequest(pageIndex, field);
              return request ? [request] : [];
            }
          )
        ]
          .filter(
            (request, index, requests) =>
              requests.findIndex(
                (candidate) => candidate.stateKey === request.stateKey
              ) === index
          )
          .flatMap((request) => {
            const attemptKey = `${request.stateKey}:${request.questionIdentity}`;
            const existing = generatedAnswers[request.stateKey];
            return attemptedGeneratedAnswerKeys.has(attemptKey) ||
              existing?.questionIdentity === request.questionIdentity
              ? []
              : [request];
          })
          .slice(0, 18);
        if (generationRequests.length > 0) {
          let delta: GeneratedApplicationAnswerState = {};
          try {
            delta = (await step.do(
              `generate-open-answers-${pageIndex}-${cycle}`,
              { retries: { limit: 0, delay: "1 second" } },
              () =>
                (
                  this.agent as unknown as WorkflowAgent
                ).workflowGenerateApplicationAnswers({
                  runId: input.runId,
                  ownerName: input.ownerName,
                  pageIndex,
                  fields: generationRequests,
                  pageTitle: observed.title,
                  ats: observed.ats
                })
            )) as GeneratedApplicationAnswerState;
          } catch {
            // Generation is advisory. A provider outage falls through to the
            // readable HITL questions without retrying or blocking Browser Run.
          }
          for (const request of generationRequests) {
            attemptedGeneratedAnswerKeys.add(
              `${request.stateKey}:${request.questionIdentity}`
            );
          }
          const nextGeneratedAnswers = mergeGeneratedOpenAnswers(
            generatedAnswers,
            delta
          );
          if (nextGeneratedAnswers !== generatedAnswers) {
            generatedAnswers = nextGeneratedAnswers;
            await this.agent.workflowUpdateApplication(input.runId, {
              status: "running",
              message:
                "Drafting resume-grounded answers for open application questions."
            });
            continue;
          }
        }
        await this.agent.workflowRecordApplicationPage(input.runId, observed);
        await this.reportProgress({
          step: `page-${pageIndex + 1}`,
          status: observed.interruption ? "pending" : "running",
          message: observed.interruption
            ? observed.interruption.reason
            : `Filled ${observed.filled} field(s) on page ${pageIndex + 1}.`,
          percent: Math.min(0.85, (pageIndex + 1) / MAX_APPLICATION_PAGES)
        });

        if (observed.interruption?.kind === "human_verification") {
          let interruptId: string;
          try {
            interruptId = await createInterrupt(
              "human_verification",
              {
                reason: observed.interruption.reason,
                waitingFields:
                  observed.interruption.fields || observed.waitingFields,
                pageIndex
              },
              pageIndex,
              cycle
            );
          } catch {
            return complete(
              "failed",
              "The application could not create a manual-verification checkpoint. The browser was not closed and no submission was attempted."
            );
          }
          await this.agent.workflowUpdateApplication(input.runId, {
            status: "waiting_for_takeover",
            browserSessionId,
            currentPage: pageIndex,
            message:
              "Human verification is required. Complete it in this application’s Live View, close only the Live View tab, then resume here."
          });
          const takeover = await waitForInterrupt<TakeoverEvent>(
            `wait-for-takeover-${pageIndex}-${cycle}-${interruptId}`,
            `application-takeover-${input.runId}-${interruptId}`,
            interruptId
          );
          if (!takeover.ok) return takeover.outcome;
          if (!takeover.payload.completed) {
            return complete(
              "blocked",
              "Human verification was not confirmed. The application remained unsubmitted."
            );
          }
          await this.agent.workflowUpdateApplication(input.runId, {
            status: "running",
            message:
              "Rechecking the same browser session after manual verification."
          });
          // Never inject a synthetic CAPTCHA answer. The next durable observe
          // step verifies that the challenge actually disappeared.
          continue;
        }

        if (
          observed.interruption?.kind === "questions" ||
          observed.waitingFields.length > 0
        ) {
          const waitingFields =
            observed.interruption?.fields || observed.waitingFields;
          let interruptId: string;
          try {
            interruptId = await createInterrupt(
              "questions",
              {
                reason:
                  observed.interruption?.reason ||
                  "The application needs one or more verified user answers.",
                waitingFields,
                pageIndex
              },
              pageIndex,
              cycle
            );
          } catch {
            return complete(
              "failed",
              "The application could not create a durable question checkpoint. No submission was attempted."
            );
          }
          await this.agent.workflowUpdateApplication(input.runId, {
            status: "waiting_for_answer",
            browserSessionId,
            currentPage: pageIndex,
            message:
              "The application needs your answer to an unknown, custom, or sensitive question."
          });
          const answer = await waitForInterrupt<AnswerEvent>(
            `wait-for-answer-${pageIndex}-${cycle}-${interruptId}`,
            `application-answer-${input.runId}-${interruptId}`,
            interruptId
          );
          if (!answer.ok) return answer.outcome;
          if (Object.keys(answer.payload.answers || {}).length === 0) {
            return complete(
              "blocked",
              "The application resumed without a verified answer. It remained unsubmitted."
            );
          }
          const suppliedAnswers = answer.payload.answers || {};
          answers = {
            ...answers,
            ...suppliedAnswers,
            ...currentRunApplicationAnswerAliases(
              waitingFields,
              suppliedAnswers
            )
          };
          const nonReusableFieldIds = new Set(
            answer.payload.nonReusableFieldIds || []
          );
          const reusableAnswers = Object.fromEntries(
            Object.entries(answer.payload.answers).filter(
              ([fieldId]) => !nonReusableFieldIds.has(fieldId)
            )
          );
          if (Object.keys(reusableAnswers).length > 0) {
            await this.agent.workflowSaveApplicationAnswers(
              input.runId,
              reusableAnswers,
              waitingFields,
              input.ownerName,
              currentUrl
            );
          }
          await this.agent.workflowUpdateApplication(input.runId, {
            status: "running",
            message: "Resuming with the user-confirmed application answers."
          });
          continue;
        }

        if (isSamePageStructuralAction(observed)) {
          const action = observed.nextAction;
          const operationKey = action.operationKey?.trim();

          // A failed external click is ambiguous: it may have reached the ATS
          // even when its response was lost. Re-observation normally produces
          // a new count/operation key. If the exact old key remains, fail
          // closed instead of creating a duplicate education/work block.
          if (operationKey && attemptedAddOperationKeys.has(operationKey)) {
            const review = await pauseForManualReview(
              "The same Add section action is still visible after an uncertain result. Inspect the existing Live View; it will not be clicked again automatically.",
              pageIndex,
              cycle,
              false
            );
            if (!review.resumed) return review.outcome;
            continue;
          }

          try {
            if (
              !operationKey ||
              !action.locatorHint?.trim() ||
              !Number.isInteger(action.expectedCountBefore) ||
              !Number.isInteger(action.expectedCount) ||
              (action.expectedCountBefore ?? -1) < 0 ||
              action.expectedCount !== (action.expectedCountBefore || 0) + 1
            ) {
              throw new Error(
                "The repeatable section action is missing its durable count guard."
              );
            }

            attemptedAddOperationKeys.add(operationKey);
            const added = (await step.do(
              `add-repeat-once-${pageIndex}-${cycle}`,
              // Adding a repeatable block mutates an external dynamic form.
              // Zero automatic retries prevents duplicate experience or
              // education sections when a successful click loses its reply.
              { retries: { limit: 0, delay: "1 second" } },
              async () =>
                durableBrowserResult(
                  await (
                    this.agent as unknown as WorkflowAgent
                  ).workflowProcessApplicationPage({
                    runId: input.runId,
                    ownerName: input.ownerName,
                    url: currentUrl,
                    pageIndex,
                    browserSessionId,
                    answers,
                    generatedAnswers,
                    advance: true,
                    ...approvalContext(observed)
                  })
                )
            )) as DurableBrowserResult;
            browserSessionId = added.browserSessionId;
            currentUrl = added.url;
            await this.agent.workflowRecordApplicationPage(input.runId, added);
          } catch (error) {
            const retry = await pauseForRetry(
              error,
              "add_repeat",
              pageIndex,
              cycle
            );
            if (!retry.resumed) return retry.outcome;
            if (
              retry.replaceSession &&
              !(await releaseStaleBrowserSession(pageIndex, cycle))
            ) {
              return complete(
                "failed",
                "The expired Browser Run session could not be closed safely, so no replacement was opened."
              );
            }
            continue;
          }

          // Adding a block is a same-page structural mutation, not navigation.
          // Observe the rebuilt DOM and re-plan before filling or adding again.
          continue;
        }

        if (observed.nextAction.kind === "submit") {
          const context = approvalContext(observed);
          const activeGeneratedAnswerKeys = [
            ...activeGeneratedAnswerKeysByPage.entries()
          ]
            .sort(([leftPage], [rightPage]) => leftPage - rightPage)
            .flatMap(([, stateKeys]) => [...stateKeys]);
          const generatedAnswerPreview = finalApprovalGeneratedAnswerPreviews(
            generatedAnswers,
            activeGeneratedAnswerKeys
          );
          let interruptId: string;
          try {
            interruptId = await createInterrupt(
              "final_approval",
              {
                pageIndex,
                action: observed.nextAction,
                generatedAnswerPreviews: generatedAnswerPreview.previews,
                generatedAnswerPreviewOmittedCount:
                  generatedAnswerPreview.omittedCount,
                fingerprint: observed.fingerprint,
                url: context.expectedUrl,
                origin: context.expectedOrigin
              },
              pageIndex,
              cycle
            );
          } catch {
            return complete(
              "failed",
              "The application could not create the final approval checkpoint. It was not submitted."
            );
          }
          await this.agent.workflowUpdateApplication(input.runId, {
            status: "waiting_for_approval",
            browserSessionId,
            currentPage: pageIndex,
            message:
              "The form reached its final Submit action. Explicit one-time approval is required."
          });
          let approvalToken: string;
          try {
            approvalToken = (await step.do(
              `prepare-final-approval-${pageIndex}-${cycle}-${interruptId}`,
              { retries: { limit: 0, delay: "1 second" } },
              async () => {
                const token = crypto.randomUUID();
                await this.agent.workflowSetApplicationApproval(
                  input.runId,
                  token,
                  interruptId
                );
                return token;
              }
            )) as string;
          } catch {
            return complete(
              "failed",
              "The application could not bind a one-time approval to the current checkpoint. It was not submitted."
            );
          }
          const approval = await waitForInterrupt<ApprovalEvent>(
            `wait-for-approval-${pageIndex}-${cycle}-${interruptId}`,
            `application-approval-${input.runId}-${interruptId}`,
            interruptId
          );
          if (!approval.ok) return approval.outcome;
          if (approval.payload.approvalToken !== approvalToken) {
            return complete(
              "failed",
              "The final approval token did not match this application checkpoint. No submission was attempted."
            );
          }
          if (!approval.payload.approved) {
            return complete("cancelled", "The user declined final submission.");
          }

          let submission: DurableBrowserResult;
          try {
            submission = (await step.do(
              `submit-once-${pageIndex}-${cycle}-${interruptId}`,
              // Submit has external side effects. Zero automatic retries avoids
              // duplicate applications if the click succeeds but its response
              // is lost.
              { retries: { limit: 0, delay: "1 second" } },
              async () =>
                durableBrowserResult(
                  await (
                    this.agent as unknown as WorkflowAgent
                  ).workflowProcessApplicationPage({
                    runId: input.runId,
                    ownerName: input.ownerName,
                    url: currentUrl,
                    pageIndex,
                    browserSessionId,
                    answers,
                    generatedAnswers,
                    submitApproved: true,
                    approvalToken,
                    approvalInterruptId: interruptId,
                    ...context
                  })
                )
            )) as DurableBrowserResult;
          } catch (error) {
            if (isApprovalContextMismatch(error)) {
              await this.agent.workflowUpdateApplication(input.runId, {
                status: "running",
                message:
                  "The page changed after approval. The old approval was discarded; re-scanning before requesting a new one."
              });
              continue;
            }
            const review = await pauseForManualReview(
              "The approved Submit action returned an unknown result. Inspect the existing Live View before continuing; it will not be clicked again automatically.",
              pageIndex,
              cycle,
              false
            );
            if (!review.resumed) return review.outcome;
            continue;
          }
          browserSessionId = submission.browserSessionId;
          currentUrl = submission.url;
          await this.agent.workflowRecordApplicationPage(
            input.runId,
            submission
          );
          if (hasConfirmedSubmission(submission)) {
            return complete(
              "submitted",
              "The application was submitted and the destination returned confirmation evidence.",
              true,
              submission.submissionReceipt
            );
          }
          if (submission.submissionOutcome === "rejected") {
            return complete(
              "blocked",
              `The destination rejected the submission${
                submission.submissionReceipt
                  ? `: ${submission.submissionReceipt}`
                  : "."
              }`
            );
          }
          const review = await pauseForManualReview(
            "The Submit action finished without reliable confirmation evidence. Verify its result in the existing Live View; the workflow will not click Submit again.",
            pageIndex,
            cycle,
            false
          );
          if (!review.resumed) return review.outcome;
          continue;
        }

        if (observed.nextAction.kind === "review") {
          const review = await pauseForManualReview(
            "The site requires a manual review step before Submit. Complete the review in Live View, then resume this checkpoint.",
            pageIndex,
            cycle,
            true
          );
          if (!review.resumed) return review.outcome;
          continue;
        }

        if (observed.nextAction.kind === "none") {
          const review = await pauseForManualReview(
            "No safe Next or Submit action was detected. Inspect the page in Live View, then confirm the manual review.",
            pageIndex,
            cycle,
            false
          );
          if (!review.resumed) return review.outcome;
          continue;
        }

        // Next changes page state. It is a separate durable step with no
        // automatic retries; a failure pauses and re-observes before another
        // click can ever occur.
        try {
          const next = (await step.do(
            `next-once-${pageIndex}-${cycle}`,
            { retries: { limit: 0, delay: "1 second" } },
            async () =>
              durableBrowserResult(
                await (
                  this.agent as unknown as WorkflowAgent
                ).workflowProcessApplicationPage({
                  runId: input.runId,
                  ownerName: input.ownerName,
                  url: currentUrl,
                  pageIndex,
                  browserSessionId,
                  answers,
                  generatedAnswers,
                  advance: true,
                  ...approvalContext(observed)
                })
              )
          )) as DurableBrowserResult;
          browserSessionId = next.browserSessionId;
          currentUrl = next.url;
          await this.agent.workflowRecordApplicationPage(input.runId, next);
          advanced = true;
          break;
        } catch (error) {
          const retry = await pauseForRetry(
            error,
            "next_click",
            pageIndex,
            cycle
          );
          if (!retry.resumed) return retry.outcome;
          if (
            retry.replaceSession &&
            !(await releaseStaleBrowserSession(pageIndex, cycle))
          ) {
            return complete(
              "failed",
              "The expired Browser Run session could not be closed safely, so no replacement was opened."
            );
          }
          // Preserve the browser session after an uncertain Next result. The
          // next cycle observes first and discovers whether navigation already
          // happened before deciding if another click is safe. Only the
          // deterministic demo may replace a session at this boundary.
          continue;
        }
      }

      if (!advanced) {
        return complete(
          "blocked",
          "The application exceeded the per-page interruption safety limit. It remained unsubmitted."
        );
      }
    }

    return complete(
      "blocked",
      `The application exceeded the ${MAX_APPLICATION_PAGES}-page safety limit. It remained unsubmitted.`
    );
  }
}
