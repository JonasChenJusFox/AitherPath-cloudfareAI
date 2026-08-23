import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ApplicationDashboardView,
  ApplicationInterruptPanel,
  aiAutoRequestBody,
  applicationPanelViewForAvailability,
  applicationTaskAttentionKey,
  answerStateWithField,
  canApplyAiAutoAnswer,
  canUseAiAuto,
  dashboardTimelineDetail,
  dashboardTimelineLabel,
  formatDashboardDuration,
  formatDashboardPercent,
  GeneratedAnswerPreviewList,
  isAiAutoButtonDisabled,
  latestWaitingFields,
  nonReusableFieldIdsForAnswers,
  readAiAutoAnswer,
  retryGuidance,
  selectedMultiAnswer,
  toggleMultiAnswer
} from "./ApplicationInterruptPanel";
import { buildApplicationDashboard } from "./dashboard";

describe("application retry guidance", () => {
  it("tells users to wait instead of repeatedly consuming Browser Run capacity", () => {
    expect(retryGuidance({ errorCategory: "capacity" })).toContain(
      "Wait for active runs to close"
    );
    expect(retryGuidance({ errorCategory: "capacity" })).toContain(
      "repeated clicks will not help"
    );
  });

  it("distinguishes a safely replaceable expired session", () => {
    expect(retryGuidance({ errorCategory: "session" })).toContain(
      "safely open a replacement"
    );
  });

  it("defaults to preserving the checkpoint session", () => {
    expect(retryGuidance(undefined)).toContain(
      "reuse the checkpoint browser session"
    );
    expect(retryGuidance({ errorCategory: "unknown" })).toContain(
      "Only an unavailable session"
    );
  });
});

describe("application question presentation", () => {
  it("stores a checkbox group as a JSON multi-answer", () => {
    const first = toggleMultiAnswer(undefined, "August 1 - August 15", true);
    const second = toggleMultiAnswer(first, "August 16 - August 31", true);
    expect(selectedMultiAnswer(second)).toEqual([
      "August 1 - August 15",
      "August 16 - August 31"
    ]);
    expect(
      selectedMultiAnswer(
        toggleMultiAnswer(second, "August 1 - August 15", false)
      )
    ).toEqual(["August 16 - August 31"]);
  });

  it("recovers a Lever question for an existing raw cards interrupt", () => {
    const fields = latestWaitingFields({
      run: { runId: "run-1", status: "waiting_for_answer" },
      interrupt: {
        interruptId: "interrupt-1",
        payload: {
          waitingFields: [
            {
              fieldId: "question-1",
              label: "cards[3da58b41-acf5-40a1-945e-c7f047ef8050][field0]"
            }
          ]
        }
      },
      pages: [
        {
          pageIndex: 0,
          waitingFields: [
            {
              fieldId: "question-1",
              label: "cards[3da58b41-acf5-40a1-945e-c7f047ef8050][field0]",
              question: "Describe the most impactful UI you have built."
            }
          ]
        }
      ]
    });

    expect(fields).toEqual([
      expect.objectContaining({
        fieldId: "question-1",
        label: "Describe the most impactful UI you have built.",
        question: "Describe the most impactful UI you have built."
      })
    ]);
    expect(fields[0]?.label).not.toContain("cards[");
  });

  it("keeps a readable option label while retaining its group question", () => {
    const fields = latestWaitingFields({
      run: { runId: "run-1", status: "waiting_for_answer" },
      interrupt: {
        interruptId: "interrupt-1",
        payload: {
          waitingFields: [
            {
              fieldId: "language-eng",
              label: "English (ENG)",
              question: "Language Skill(s) (Check all that apply)"
            }
          ]
        }
      }
    });

    expect(fields[0]).toMatchObject({
      label: "English (ENG)",
      question: "Language Skill(s) (Check all that apply)"
    });
  });
});

describe("per-question AI Auto", () => {
  it("disables drafting during both field generation and workflow actions", () => {
    expect(isAiAutoButtonDisabled(null)).toBe(false);
    expect(isAiAutoButtonDisabled(null, "loading")).toBe(true);
    expect(isAiAutoButtonDisabled("answers", "success")).toBe(true);
    expect(isAiAutoButtonDisabled("cancel")).toBe(true);
  });

  it("sends only the checkpoint capability and target field", () => {
    expect(aiAutoRequestBody("interrupt-1", "why-role")).toEqual({
      interruptId: "interrupt-1",
      fieldId: "why-role"
    });
    expect(aiAutoRequestBody("interrupt-1", "why-role")).not.toHaveProperty(
      "question"
    );
    expect(aiAutoRequestBody("interrupt-1", "why-role")).not.toHaveProperty(
      "profile"
    );
  });

  it("shows only for server-approved, non-sensitive draftable controls", () => {
    expect(
      canUseAiAuto({
        fieldId: "why-role",
        label: "Why this role?",
        inputType: "textarea",
        aiAutoEligible: true,
        sensitive: false
      })
    ).toBe(true);
    expect(
      canUseAiAuto({
        fieldId: "products",
        label: "Preferred products",
        inputType: "multiselect",
        aiAutoEligible: true,
        sensitive: false
      })
    ).toBe(true);
    expect(
      canUseAiAuto({
        fieldId: "medical",
        label: "Medical history",
        inputType: "textarea",
        aiAutoEligible: true,
        sensitive: true
      })
    ).toBe(false);
    expect(
      canUseAiAuto({
        fieldId: "language",
        label: "Language",
        inputType: "select",
        aiAutoEligible: true
      })
    ).toBe(false);
    expect(
      canUseAiAuto({
        fieldId: "legacy-question",
        label: "Why this role?",
        inputType: "textarea"
      })
    ).toBe(false);
  });

  it("accepts only a non-empty draft for the requested field", () => {
    expect(
      readAiAutoAnswer(
        { fieldId: "why-role", answer: "  Resume-grounded draft.  " },
        "why-role"
      )
    ).toBe("Resume-grounded draft.");
    expect(() =>
      readAiAutoAnswer(
        { fieldId: "different-field", answer: "Wrong target" },
        "why-role"
      )
    ).toThrow("invalid draft");
    expect(() =>
      readAiAutoAnswer({ fieldId: "why-role", answer: "   " }, "why-role")
    ).toThrow("invalid draft");
    expect(() =>
      readAiAutoAnswer(
        { fieldId: "why-role", answer: "x".repeat(1201) },
        "why-role"
      )
    ).toThrow("invalid draft");
  });

  it("does not overwrite text edited while a draft request is in flight", () => {
    expect(
      canApplyAiAutoAnswer({
        activeAnswerKey: "run-1:interrupt-1",
        requestAnswerKey: "run-1:interrupt-1",
        currentValue: "",
        startingValue: ""
      })
    ).toBe(true);
    expect(
      canApplyAiAutoAnswer({
        activeAnswerKey: "run-1:interrupt-1",
        requestAnswerKey: "run-1:interrupt-1",
        currentValue: "My own edit",
        startingValue: ""
      })
    ).toBe(false);
    expect(
      canApplyAiAutoAnswer({
        activeAnswerKey: "run-1:interrupt-2",
        requestAnswerKey: "run-1:interrupt-1",
        currentValue: "",
        startingValue: ""
      })
    ).toBe(false);
  });

  it("updates only the requested answer", () => {
    const existing = {
      "first-question": "Keep this answer",
      "second-question": "Old draft"
    };
    expect(
      answerStateWithField(existing, "second-question", "New AI draft")
    ).toEqual({
      "first-question": "Keep this answer",
      "second-question": "New AI draft"
    });
    expect(existing["second-question"]).toBe("Old draft");
  });

  it("marks only answered AI-assisted field IDs as non-reusable", () => {
    const fieldIds = nonReusableFieldIdsForAnswers({
      aiAssistedFieldIds: new Set([
        "why-role",
        "empty-draft",
        "no-longer-on-page"
      ]),
      answers: {
        "why-role": "My edited version of the AI draft",
        "empty-draft": "   ",
        "manual-answer": "Keep this reusable"
      },
      maximumFieldCount: 3
    });

    expect(fieldIds).toEqual(["why-role"]);
    expect(fieldIds).not.toContain("My edited version of the AI draft");
    expect(fieldIds).not.toContain("Why are you interested in this role?");
  });

  it("caps non-reusable metadata at the current field count", () => {
    expect(
      nonReusableFieldIdsForAnswers({
        aiAssistedFieldIds: ["field-1", "field-2", "field-3"],
        answers: {
          "field-1": "One",
          "field-2": "Two",
          "field-3": "Three"
        },
        maximumFieldCount: 2
      })
    ).toEqual(["field-1", "field-2"]);
  });
});

describe("final approval generated-answer previews", () => {
  it("renders question and answer as escaped, read-only text", () => {
    const markup = renderToStaticMarkup(
      createElement(GeneratedAnswerPreviewList, {
        previews: [
          {
            question: '<img src=x onerror="steal()"> Why this role?',
            answer: "</dd><textarea>replace approval</textarea>"
          }
        ],
        omittedCount: 2
      })
    );

    expect(markup).toContain("AI-generated answers to review");
    expect(markup).toContain("&lt;img");
    expect(markup).toContain("&lt;/dd&gt;&lt;textarea&gt;");
    expect(markup).not.toContain("<img");
    expect(markup).not.toContain("<textarea");
    expect(markup).not.toContain("<input");
    expect(markup).toContain("2 additional AI-generated answers are not shown");
    expect(markup).toContain("Open Live View to review the complete form");
  });
});

describe("application insights dashboard", () => {
  it("changes the automatic tab only when task availability changes", () => {
    const firstCheckpoint = applicationTaskAttentionKey({
      run: { runId: "run-1", status: "waiting_for_answer" },
      interrupt: { interruptId: "interrupt-1" }
    });
    const equivalentPoll = applicationTaskAttentionKey({
      run: { runId: "run-1", status: "waiting_for_answer" },
      interrupt: { interruptId: "interrupt-1" }
    });
    const nextCheckpoint = applicationTaskAttentionKey({
      run: { runId: "run-1", status: "waiting_for_retry" },
      interrupt: { interruptId: "interrupt-2" }
    });

    expect(equivalentPoll).toBe(firstCheckpoint);
    expect(nextCheckpoint).not.toBe(firstCheckpoint);
    expect(applicationPanelViewForAvailability(false, null)).toBe("task");
    expect(applicationPanelViewForAvailability(true, null)).toBe("insights");
    expect(applicationPanelViewForAvailability(true, firstCheckpoint)).toBe(
      "task"
    );

    // Equivalent polling responses keep the same primitive inputs, so React's
    // effect does not run again and a manual Task/Insights choice is preserved.
    expect(applicationPanelViewForAvailability(true, null)).toBe("insights");
    expect(applicationPanelViewForAvailability(true, equivalentPoll)).toBe(
      "task"
    );

    // A new checkpoint in the same run gets a new stable key and brings the
    // task back into view without reacting to identity-only poll changes.
    expect(applicationPanelViewForAvailability(true, nextCheckpoint)).toBe(
      "task"
    );
  });

  it("formats bounded, compact metrics", () => {
    expect(formatDashboardPercent(0.742)).toBe("74%");
    expect(formatDashboardPercent(12)).toBe("100%");
    expect(formatDashboardPercent(Number.NaN)).toBe("0%");
    expect(formatDashboardDuration(undefined)).toBe("—");
    expect(formatDashboardDuration(20_000)).toBe("<1m");
    expect(formatDashboardDuration(5_460_000)).toBe("1h 31m");
  });

  it("renders summary, recent runs, issues, and only fixed timeline labels", () => {
    const now = Date.UTC(2026, 7, 22, 12, 0, 0);
    const dashboard = buildApplicationDashboard({
      now,
      runs: [
        {
          runId: "safe-run",
          jobTitle: "Platform Engineer",
          company: "Example Labs",
          status: "submitted",
          createdAt: now - 120_000,
          updatedAt: now,
          completedAt: now
        }
      ],
      events: [
        {
          runId: "safe-run",
          eventType: "page:observed",
          createdAt: now - 60_000,
          payload: {
            url: "https://secret.example/application?token=LEAK-ME-URL",
            question: "LEAK-ME-QUESTION",
            answer: "LEAK-ME-ANSWER",
            reasoning: "LEAK-ME-REASONING",
            pageIndex: 0,
            operations: [
              {
                operationId: "operation-one",
                kind: "fill",
                controlKind: "text",
                verified: true,
                durationMs: 80
              }
            ],
            fieldOutcomes: [
              {
                outcomeId: "outcome-one",
                canonicalKey: "education.school",
                controlKind: "native_select",
                outcome: "fill_failed",
                failureCode: "OPTION_MATCH_FAILED"
              }
            ]
          }
        }
      ]
    });

    const pageEvent = dashboard.recentRuns[0]?.timeline.find(
      (entry) => entry.kind === "page_processed"
    );
    if (!pageEvent) throw new Error("Expected a page timeline event");
    pageEvent.label = "LEAK-ME-SERVER-LABEL";

    const markup = renderToStaticMarkup(
      createElement(ApplicationDashboardView, { dashboard })
    );

    expect(markup).toContain("Applications");
    expect(markup).toContain("Submission rate");
    expect(markup).toContain("Auto-fill rate");
    expect(markup).toContain("Platform Engineer");
    expect(markup).toContain("Example Labs");
    expect(markup).toContain("School selection");
    expect(markup).toContain("Application page processed");
    expect(markup).toContain("value-free operation telemetry");
    for (const secret of [
      "LEAK-ME-URL",
      "LEAK-ME-QUESTION",
      "LEAK-ME-ANSWER",
      "LEAK-ME-REASONING",
      "LEAK-ME-SERVER-LABEL"
    ]) {
      expect(markup).not.toContain(secret);
    }
  });

  it("drops unknown timeline kinds and does not use arbitrary event fields", () => {
    expect(dashboardTimelineLabel("provider:private-event")).toBeNull();
    expect(
      dashboardTimelineDetail({
        kind: "retry_requested",
        createdAt: 1,
        label: "LEAK-ME-LABEL",
        arbitrary: "LEAK-ME-PAYLOAD"
      } as never)
    ).toBeNull();
  });

  it("keeps the existing task panel when the optional dashboard is absent", () => {
    const markup = renderToStaticMarkup(
      createElement(ApplicationInterruptPanel, { enabled: true })
    );

    expect(markup).toContain("Application control");
    expect(markup).toContain("Run blocked-application demo");
    expect(markup).not.toContain(">Insights<");
  });
});
