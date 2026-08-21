import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type {
  ApplicationPageResult,
  GeneratedApplicationAnswerState
} from "../applications/types";

vi.mock("agents/workflows", () => ({
  AgentWorkflow: class {}
}));

import {
  INTERRUPT_TIMEOUT,
  activeGeneratedAnswerKeysForObservation,
  approvalContext,
  browserActionMayHaveActed,
  classifyBrowserRetryError,
  currentRunApplicationAnswerAliases,
  finalApprovalGeneratedAnswerPreviews,
  hasConfirmedSubmission,
  isSamePageStructuralAction,
  isApprovalContextMismatch,
  isRecoverableBrowserError,
  isWorkflowTimeout,
  shouldReplaceBrowserSession,
  shouldReplaceBrowserSessionForRetry
} from "./formFill";

describe("form-fill workflow interrupt budget", () => {
  it("keeps human pauses inside the Browser Run keep-alive window", () => {
    expect(INTERRUPT_TIMEOUT).toBe("8 minutes");
  });
});

describe("form-fill current-run answer aliases", () => {
  it("keeps a No deadline answer after an ATS rerenders the radio controls", () => {
    expect(
      currentRunApplicationAnswerAliases(
        [
          {
            fieldId: "legacy-dynamic-radio-group-id",
            label: "Do you have any upcoming offer deadlines?",
            question: "Do you have any upcoming offer deadlines?",
            answerScope: "conditional_group"
          }
        ],
        { "legacy-dynamic-radio-group-id": "No" }
      )
    ).toEqual({ "conditional-offer-deadline-presence": "No" });
  });
});

function applicationPageResult(
  overrides: Partial<ApplicationPageResult> = {}
): ApplicationPageResult {
  return {
    ats: "greenhouse",
    url: "https://boards.greenhouse.io/example/jobs/123",
    origin: "https://boards.greenhouse.io",
    title: "Example application",
    pageIndex: 0,
    fingerprint: "page-0",
    fields: [],
    filled: 0,
    errors: [],
    nextAction: { kind: "none" },
    waitingFields: [],
    ...overrides
  };
}

describe("form-fill workflow error classification", () => {
  it.each([
    [
      new Error("Unable to create new browser: code: 429"),
      "browser_capacity_exhausted",
      "capacity"
    ],
    [
      new Error("The session no longer exists."),
      "browser_session_unavailable",
      "session"
    ],
    [
      new Error("The Workflow step result exceeded the 1 MiB limit."),
      "workflow_resource_limit",
      "resource"
    ],
    [new Error("Unexpected end of JSON input"), "form_mapping_failed", "form"],
    [
      new Error("The browser operation timed out."),
      "browser_step_timed_out",
      "timeout"
    ],
    [
      new Error("Navigation failed: net::ERR_NAME_NOT_RESOLVED"),
      "page_navigation_failed",
      "navigation"
    ],
    [new Error("A selector disappeared."), "browser_step_failed", "unknown"]
  ])(
    "maps provider failures to safe retry diagnostics: %s",
    (error, errorCode, errorCategory) => {
      expect(classifyBrowserRetryError(error)).toEqual({
        errorCode,
        errorCategory
      });
    }
  );

  it("classifies wrapped session failures without returning sensitive text", () => {
    const diagnostic = classifyBrowserRetryError(
      new Error("Workflow step failed", {
        cause: new Error(
          "Browser session expired at https://ats.example/apply?token=secret-value"
        )
      })
    );

    expect(diagnostic).toEqual({
      errorCode: "browser_session_unavailable",
      errorCategory: "session"
    });
    expect(JSON.stringify(diagnostic)).not.toContain("secret-value");
    expect(JSON.stringify(diagnostic)).not.toContain("ats.example");
  });

  it.each([
    new Error("The durable wait timed out."),
    "Workflow timeout while waiting for input",
    "The application interrupt expired",
    "The operation hit a TIME OUT"
  ])("classifies timeout and expiry messages: %s", (error) => {
    expect(isWorkflowTimeout(error)).toBe(true);
  });

  it.each([
    new Error("The browser disconnected."),
    "The workflow was cancelled",
    "A field could not be filled"
  ])("does not misclassify unrelated failures as timeouts: %s", (error) => {
    expect(isWorkflowTimeout(error)).toBe(false);
  });

  it.each([
    "The session expired while the workflow was paused.",
    new Error("The session no longer exists."),
    "The browser could not be reconnected.",
    "There is no reusable application page.",
    "The original browser context was closed."
  ])(
    "replaces a browser session only for stale-context failures: %s",
    (error) => {
      expect(shouldReplaceBrowserSession(error)).toBe(true);
    }
  );

  it.each([
    "The browser operation timed out.",
    new Error("The session disconnected."),
    "A selector disappeared from the current page."
  ])("preserves the session for other browser failures: %s", (error) => {
    expect(shouldReplaceBrowserSession(error)).toBe(false);
  });

  it("can safely restart the deterministic demo after an uncertain Next connection expires", () => {
    expect(
      shouldReplaceBrowserSessionForRetry(
        "next_click",
        new Error("The session expired."),
        true
      )
    ).toBe(true);
    expect(
      shouldReplaceBrowserSessionForRetry(
        "next_click",
        new Error("The session expired."),
        false
      )
    ).toBe(false);
  });

  it("treats Add section as an uncertain same-session action", () => {
    expect(browserActionMayHaveActed("add_repeat")).toBe(true);
    expect(
      shouldReplaceBrowserSessionForRetry(
        "add_repeat",
        new Error("The session expired."),
        false
      )
    ).toBe(false);
    expect(
      shouldReplaceBrowserSessionForRetry(
        "add_repeat",
        new Error("The session expired."),
        true
      )
    ).toBe(true);
  });

  it.each([
    "Resume profile is unavailable.",
    "Resume language analysis is unavailable. Re-upload the resume.",
    new Error("Final submission has not been explicitly approved."),
    "The approval token is invalid.",
    "Only PDF resume files can be uploaded."
  ])("treats profile and approval safety failures as final: %s", (error) => {
    expect(isRecoverableBrowserError(error)).toBe(false);
  });

  it.each([
    "The session expired.",
    new Error("The browser disconnected."),
    "The request timed out.",
    "A field could not be filled."
  ])(
    "allows operational browser failures to reach the retry pause: %s",
    (error) => {
      expect(isRecoverableBrowserError(error)).toBe(true);
    }
  );

  it("persists only classified retry diagnostics at the durable checkpoint", () => {
    const source = readFileSync(
      new URL("./formFill.ts", import.meta.url),
      "utf8"
    );
    const branch = source.slice(
      source.indexOf("const pauseForRetry"),
      source.indexOf("const pauseForManualReview")
    );

    expect(branch).toContain("classifyBrowserRetryError(error)");
    expect(branch).toContain("...diagnostic");
    expect(branch).toContain("retryAttempt: retrySequence");
    expect(branch).not.toContain("error: errorMessage(error)");
  });
});

describe("form-fill workflow submission evidence", () => {
  it("accepts a confirmed outcome with nonblank receipt evidence", () => {
    expect(
      hasConfirmedSubmission(
        applicationPageResult({
          submissionOutcome: "confirmed",
          submissionReceipt: "  Application ID: GH-123  "
        })
      )
    ).toBe(true);
  });

  it.each([
    applicationPageResult({
      submissionOutcome: "confirmed"
    }),
    applicationPageResult({
      submissionOutcome: "confirmed",
      submissionReceipt: "   "
    }),
    applicationPageResult({
      submissionOutcome: "unknown",
      submissionReceipt: "Application ID: GH-123"
    }),
    applicationPageResult({
      submissionOutcome: "rejected",
      submissionReceipt: "Application ID: GH-123"
    })
  ])("does not claim submission without both signals", (result) => {
    expect(hasConfirmedSubmission(result)).toBe(false);
  });
});

describe("form-fill workflow approval context", () => {
  it("binds approval to the exact page, origin, fingerprint, and action", () => {
    const result = applicationPageResult({
      url: "https://boards.greenhouse.io/example/jobs/123#application",
      fingerprint: "fingerprint-v1",
      nextAction: {
        kind: "submit",
        label: "Submit application",
        locatorHint: "#submit"
      }
    });

    expect(approvalContext(result)).toEqual({
      expectedUrl: "https://boards.greenhouse.io/example/jobs/123#application",
      expectedOrigin: "https://boards.greenhouse.io",
      expectedFingerprint: "fingerprint-v1",
      expectedAction: {
        kind: "submit",
        label: "Submit application",
        locatorHint: "#submit"
      }
    });
  });

  it("marks an invalid approval URL so the browser guard fails closed", () => {
    expect(
      approvalContext(
        applicationPageResult({ url: "not a valid application url" })
      ).expectedOrigin
    ).toBe("invalid:");
  });

  it("binds a repeatable-section Add to its observed count and operation key", () => {
    const result = applicationPageResult({
      nextAction: {
        kind: "add_repeat",
        label: "Add another experience",
        locatorHint: "#add-experience",
        repeatKind: "experience",
        expectedCountBefore: 1,
        expectedCount: 2,
        operationKey: "experience:add:1:2"
      }
    });

    expect(isSamePageStructuralAction(result)).toBe(true);
    expect(approvalContext(result).expectedAction).toEqual(result.nextAction);
    expect(
      isSamePageStructuralAction(
        applicationPageResult({ nextAction: { kind: "next" } })
      )
    ).toBe(false);
  });

  it.each([
    new Error("Approval context mismatch: page fingerprint changed."),
    "approval context mismatch: submit action changed"
  ])("recognizes context drift that requires a fresh approval: %s", (error) => {
    expect(isApprovalContextMismatch(error)).toBe(true);
  });

  it("does not treat an ordinary provider failure as approval drift", () => {
    expect(isApprovalContextMismatch("The browser disconnected.")).toBe(false);
  });
});

describe("form-fill repeatable-section durability regression", () => {
  it("executes Add as a zero-retry same-page durable step", () => {
    const source = readFileSync(
      new URL("./formFill.ts", import.meta.url),
      "utf8"
    );
    const branch = source.slice(
      source.indexOf("if (isSamePageStructuralAction(observed))"),
      source.indexOf('if (observed.nextAction.kind === "submit")')
    );

    expect(branch).toContain("add-repeat-once-");
    expect(branch).toContain('retries: { limit: 0, delay: "1 second" }');
    expect(branch).toContain('"add_repeat"');
    expect(branch).toContain("workflowRecordApplicationPage");
    expect(branch).not.toContain("advanced = true");
    expect(branch.trimEnd().endsWith("}")).toBe(true);
  });

  it("keeps value-free operation verification across the durable boundary", () => {
    const source = readFileSync(
      new URL("./formFill.ts", import.meta.url),
      "utf8"
    );

    expect(source).toContain("operations: value.operations");
  });
});

describe("form-fill generated-answer durability regression", () => {
  it("keeps AI drafts separate, write-once, and available to every browser action", () => {
    const source = readFileSync(
      new URL("./formFill.ts", import.meta.url),
      "utf8"
    );

    expect(source).toContain(
      "let generatedAnswers: GeneratedApplicationAnswerState = {}"
    );
    expect(source).toContain("mergeGeneratedOpenAnswers(");
    expect(source).toContain("workflowGenerateApplicationAnswers({");
    expect(source.match(/generatedAnswers,/g)?.length).toBeGreaterThanOrEqual(
      4
    );
    expect(source.indexOf("workflowGenerateApplicationAnswers({")).toBeLessThan(
      source.indexOf('createInterrupt(\n              "questions"')
    );
    const generationCandidates = source.slice(
      source.indexOf("const generationRequests"),
      source.indexOf("if (generationRequests.length > 0)")
    );
    expect(generationCandidates).toContain(
      "waitingFieldIds.has(field.descriptor.fieldId)"
    );
    expect(generationCandidates).toContain("generatedOpenAnswerRequest(");
    expect(generationCandidates).not.toContain(
      'field.mapping.valueSource === "missing"'
    );
    const saveCall = source.slice(
      source.indexOf("workflowSaveApplicationAnswers("),
      source.indexOf("workflowSaveApplicationAnswers(") + 300
    );
    expect(saveCall).toContain("reusableAnswers");
    expect(saveCall).not.toContain("generatedAnswers");
  });

  it("keeps user-confirmed AI Auto drafts out of reusable account memory", () => {
    const source = readFileSync(
      new URL("./formFill.ts", import.meta.url),
      "utf8"
    );
    const answerSection = source.slice(
      source.indexOf("const answer = await waitForInterrupt<AnswerEvent>"),
      source.indexOf("if (isSamePageStructuralAction(observed))")
    );

    expect(answerSection).toContain("answer.payload.nonReusableFieldIds");
    expect(answerSection).toContain("const reusableAnswers");
    expect(answerSection).toContain("!nonReusableFieldIds.has(fieldId)");
    expect(answerSection).toContain("...suppliedAnswers");
    expect(answerSection).toContain("currentRunApplicationAnswerAliases(");
    expect(answerSection).toContain("reusableAnswers,");
  });

  it("builds a bounded preview without exposing workflow identities or keys", () => {
    const generatedAnswers = Object.fromEntries(
      Array.from({ length: 14 }, (_, index) => [
        `${index}:private-field-id`,
        {
          value: ` ${"a".repeat(1_300)} `,
          questionText: ` ${"q".repeat(600)} `,
          questionIdentity: `internal-question-identity-${index}`,
          fieldId: `private-field-id-${index}`
        }
      ])
    ) as unknown as GeneratedApplicationAnswerState;

    const projection = finalApprovalGeneratedAnswerPreviews(
      generatedAnswers,
      Object.keys(generatedAnswers)
    );
    const previews = projection.previews;

    expect(previews).toHaveLength(12);
    expect(projection.omittedCount).toBe(2);
    expect(previews[0]).toEqual({
      question: "q".repeat(500),
      answer: "a".repeat(1_200)
    });
    expect(Object.keys(previews[0] || {}).sort()).toEqual([
      "answer",
      "question"
    ]);
    expect(JSON.stringify(previews)).not.toContain("private-field-id");
    expect(JSON.stringify(previews)).not.toContain("question-identity");
  });

  it("projects only identity-matched drafts actually used by the observation", () => {
    const generatedAnswers: GeneratedApplicationAnswerState = {
      "2:active": {
        value: "Active generated answer",
        questionText: "Describe your relevant experience.",
        questionIdentity: "describe your relevant experience."
      },
      "2:overridden": {
        value: "Must not be previewed",
        questionText: "Describe a project.",
        questionIdentity: "describe a project."
      },
      "2:stale": {
        value: "Old answer",
        questionText: "Old question",
        questionIdentity: "old question"
      }
    };
    const baseMapping = {
      canonicalKey: null,
      confidence: 0.9,
      requiresUser: false,
      sensitive: false,
      evidence: []
    };
    const fields = [
      {
        descriptor: {
          fieldId: "active",
          tag: "textarea" as const,
          controlKind: "textarea" as const,
          questionText: "Describe your relevant experience.",
          required: true,
          locatorHint: "#active"
        },
        mapping: {
          ...baseMapping,
          fieldId: "active",
          valueSource: "generated" as const
        }
      },
      {
        descriptor: {
          fieldId: "overridden",
          tag: "textarea" as const,
          controlKind: "textarea" as const,
          questionText: "Describe a project.",
          required: true,
          locatorHint: "#overridden"
        },
        mapping: {
          ...baseMapping,
          fieldId: "overridden",
          valueSource: "profile" as const
        }
      },
      {
        descriptor: {
          fieldId: "stale",
          tag: "textarea" as const,
          controlKind: "textarea" as const,
          questionText: "New question",
          required: true,
          locatorHint: "#stale"
        },
        mapping: {
          ...baseMapping,
          fieldId: "stale",
          valueSource: "generated" as const
        }
      }
    ] as ApplicationPageResult["fields"];

    const active = activeGeneratedAnswerKeysForObservation(
      2,
      fields,
      generatedAnswers
    );
    const projection = finalApprovalGeneratedAnswerPreviews(
      generatedAnswers,
      active
    );

    expect([...active]).toEqual(["2:active"]);
    expect(projection).toEqual({
      previews: [
        {
          question: "Describe your relevant experience.",
          answer: "Active generated answer"
        }
      ],
      omittedCount: 0
    });
  });
});

describe("form-fill final-approval checkpoint regression", () => {
  it("persists the checkpoint and waiting state before minting its one-time token", () => {
    const source = readFileSync(
      new URL("./formFill.ts", import.meta.url),
      "utf8"
    );
    const branch = source.slice(
      source.indexOf('if (observed.nextAction.kind === "submit")'),
      source.indexOf("browserSessionId = submission.browserSessionId")
    );
    const checkpoint = branch.indexOf(
      'createInterrupt(\n              "final_approval"'
    );
    const waitingState = branch.indexOf('status: "waiting_for_approval"');
    const token = branch.indexOf("const token = crypto.randomUUID()");
    const binding = branch.indexOf("workflowSetApplicationApproval(");

    expect(checkpoint).toBeGreaterThanOrEqual(0);
    expect(waitingState).toBeGreaterThan(checkpoint);
    expect(token).toBeGreaterThan(waitingState);
    expect(binding).toBeGreaterThan(token);
    expect(branch).toContain(
      "input.runId,\n                  token,\n                  interruptId"
    );
    expect(branch).toContain('retries: { limit: 0, delay: "1 second" }');
    expect(branch).toContain("approvalInterruptId: interruptId");
    expect(branch).toContain(
      "generatedAnswerPreviews: generatedAnswerPreview.previews"
    );
    expect(branch).toContain(
      "generatedAnswerPreviewOmittedCount:\n                  generatedAnswerPreview.omittedCount"
    );
  });
});
