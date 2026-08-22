import { describe, expect, it } from "vitest";
import { buildApplicationDashboard } from "./dashboard";

const DAY_MS = 24 * 60 * 60 * 1_000;
const NOW = Date.UTC(2026, 7, 22, 12, 0, 0);

describe("application dashboard aggregation", () => {
  it("summarizes recent runs, value-free operations, intervention, and usage", () => {
    const dashboard = buildApplicationDashboard({
      now: NOW,
      rangeDays: 30,
      runs: [
        {
          runId: "run-submitted",
          jobTitle: "Software Engineer",
          company: "Example Co",
          ats: "lever",
          status: "submitted",
          currentPage: 2,
          createdAt: NOW - 10_000,
          updatedAt: NOW - 100,
          completedAt: NOW - 1_000
        },
        {
          runId: "run-active",
          jobTitle: "Forward Deployed Engineer",
          company: "Example Labs",
          ats: "greenhouse",
          status: "running",
          currentPage: 1,
          createdAt: NOW - 5_000,
          updatedAt: NOW - 50
        },
        {
          runId: "run-too-old",
          status: "failed",
          createdAt: NOW - 45 * DAY_MS,
          updatedAt: NOW - 44 * DAY_MS
        }
      ],
      events: [
        {
          id: "event-page",
          runId: "run-submitted",
          eventType: "page:observed",
          createdAt: NOW - 8_000,
          payload: {
            pageIndex: 0,
            operations: [
              {
                operationId: "operation-fill-name",
                kind: "fill",
                controlKind: "text",
                verified: true,
                durationMs: 120
              },
              {
                operationId: "operation-address",
                kind: "fill",
                controlKind: "text",
                verified: false,
                durationMs: 80,
                failureCode: "CONTROL_VERIFICATION_FAILED"
              }
            ],
            fieldOutcomes: [
              {
                outcomeId: "outcome-name",
                canonicalKey: "identity.fullName",
                controlKind: "text",
                outcome: "auto_filled"
              },
              {
                outcomeId: "outcome-address",
                canonicalKey: "contact.address",
                controlKind: "text",
                outcome: "fill_failed",
                failureCode: "CONTROL_VERIFICATION_FAILED"
              },
              {
                outcomeId: "outcome-city",
                canonicalKey: "contact.city",
                controlKind: "text",
                outcome: "user_required"
              }
            ]
          }
        },
        {
          id: "event-answers",
          runId: "run-submitted",
          eventType: "user:answered",
          createdAt: NOW - 7_000,
          payload: { fieldIds: ["private-field-one", "private-field-two"] }
        },
        {
          id: "event-retry",
          runId: "run-submitted",
          eventType: "user:retry",
          createdAt: NOW - 6_000,
          payload: { reason: "provider response that must not be shown" }
        },
        {
          id: "event-takeover",
          runId: "run-submitted",
          eventType: "interrupt:human_verification",
          createdAt: NOW - 5_000,
          payload: { question: "secret verification prompt" }
        },
        {
          id: "event-model",
          runId: "run-submitted",
          eventType: "model:usage",
          createdAt: NOW - 4_000,
          payload: {
            requestCount: 1,
            inputTokens: 20,
            outputTokens: 10,
            totalTokens: 30,
            prompt: "private model prompt"
          }
        },
        {
          id: "event-status",
          runId: "run-submitted",
          eventType: "run:status",
          createdAt: NOW - 1_000,
          payload: {
            from: "running",
            to: "submitted",
            message: "private terminal message"
          }
        }
      ],
      pages: [
        {
          runId: "run-submitted",
          pageIndex: 0,
          operations: [
            {
              operationId: "operation-fill-name",
              kind: "fill",
              verified: true,
              durationMs: 120
            }
          ]
        },
        {
          runId: "run-active",
          pageIndex: 0,
          operations: [
            {
              operationId: "operation-fill-email",
              kind: "fill",
              controlKind: "text",
              verified: true,
              durationMs: 50
            }
          ],
          fieldOutcomes: [
            {
              outcomeId: "outcome-postal",
              canonicalKey: "contact.postalCode",
              controlKind: "text",
              outcome: "user_required"
            }
          ]
        }
      ]
    });

    expect(dashboard.summary).toMatchObject({
      totalRuns: 2,
      activeRuns: 1,
      terminalRuns: 1,
      submittedRuns: 1,
      failedRuns: 0,
      submissionRate: 1,
      verifiedOperations: 2,
      failedOperations: 1,
      verifiedFieldOperations: 2,
      failedFieldOperations: 1,
      userAnsweredFields: 2,
      autoFillRate: 0.25,
      retryCount: 1,
      takeoverCount: 1,
      medianDurationMs: 9_000,
      operationDurationMs: 250,
      modelRequests: 1,
      inputTokens: 20,
      outputTokens: 10,
      totalTokens: 30
    });
    expect(dashboard.summary.statusCounts).toMatchObject({
      running: 1,
      submitted: 1,
      failed: 0
    });
    expect(dashboard.recentRuns.map((run) => run.runId)).toEqual([
      "run-active",
      "run-submitted"
    ]);
    expect(
      dashboard.recentRuns.find((run) => run.runId === "run-submitted")
        ?.timeline
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "page_processed",
          verifiedOperations: 1,
          failedOperations: 1
        }),
        expect.objectContaining({ kind: "answers_received", fieldCount: 2 }),
        expect.objectContaining({
          kind: "status_changed",
          status: "submitted"
        })
      ])
    );
    expect(dashboard.topIssues).toEqual([
      {
        canonicalKey: "contact.address",
        controlKind: "text",
        outcome: "fill_failed",
        failureCode: "CONTROL_VERIFICATION_FAILED",
        count: 1
      },
      {
        canonicalKey: "contact.city",
        controlKind: "text",
        outcome: "user_required",
        failureCode: undefined,
        count: 1
      },
      {
        canonicalKey: "contact.postalCode",
        controlKind: "text",
        outcome: "user_required",
        failureCode: undefined,
        count: 1
      }
    ]);
  });

  it("computes autofill from the latest logical-field outcome", () => {
    const dashboard = buildApplicationDashboard({
      now: NOW,
      runs: [
        {
          runId: "run-recovered",
          status: "running",
          createdAt: NOW - 10_000,
          updatedAt: NOW - 100
        }
      ],
      events: [
        {
          id: "event-old-failure",
          runId: "run-recovered",
          eventType: "page:observed",
          createdAt: NOW - 8_000,
          payload: {
            pageIndex: 0,
            operations: [
              {
                operationId: "operation-stable-field",
                kind: "fill",
                controlKind: "text",
                verified: false,
                durationMs: 100,
                failureCode: "CONTROL_VERIFICATION_FAILED"
              }
            ],
            fieldOutcomes: [
              {
                outcomeId: "outcome-position-0",
                canonicalKey: "contact.address",
                controlKind: "text",
                outcome: "fill_failed",
                failureCode: "CONTROL_VERIFICATION_FAILED"
              }
            ]
          }
        },
        {
          id: "event-new-success",
          runId: "run-recovered",
          eventType: "page:observed",
          createdAt: NOW - 1_000,
          payload: {
            pageIndex: 0,
            operations: [
              {
                operationId: "operation-stable-field",
                kind: "fill",
                controlKind: "text",
                verified: true,
                durationMs: 80
              }
            ],
            fieldOutcomes: [
              {
                outcomeId: "outcome-position-1",
                canonicalKey: "contact.address",
                controlKind: "text",
                outcome: "auto_filled"
              }
            ]
          }
        }
      ]
    });

    expect(dashboard.summary.autoFillRate).toBe(1);
    expect(dashboard.summary.verifiedFieldOperations).toBe(1);
    expect(dashboard.summary.failedFieldOperations).toBe(0);
    expect(dashboard.topIssues).toEqual([]);
  });

  it("supplements event telemetry with persisted outcomes from other pages", () => {
    const dashboard = buildApplicationDashboard({
      now: NOW,
      runs: [
        {
          runId: "run-partial-history",
          status: "running",
          createdAt: NOW - 10_000,
          updatedAt: NOW - 100
        }
      ],
      events: [
        {
          id: "event-page-zero",
          runId: "run-partial-history",
          eventType: "page:observed",
          createdAt: NOW - 1_000,
          payload: {
            pageIndex: 0,
            fieldOutcomes: [
              {
                outcomeId: "outcome-page-zero",
                canonicalKey: "contact.address",
                controlKind: "text",
                outcome: "user_required"
              }
            ]
          }
        }
      ],
      pages: [
        {
          runId: "run-partial-history",
          pageIndex: 1,
          fieldOutcomes: [
            {
              outcomeId: "outcome-page-one",
              canonicalKey: "contact.email",
              controlKind: "text",
              outcome: "auto_filled"
            }
          ]
        }
      ]
    });

    expect(dashboard.summary.autoFillRate).toBe(0.5);
    expect(dashboard.topIssues).toEqual([
      expect.objectContaining({
        canonicalKey: "contact.address",
        outcome: "user_required",
        count: 1
      })
    ]);
  });

  it("never forwards event payload free text or private field identifiers", () => {
    const dashboard = buildApplicationDashboard({
      now: NOW,
      runs: [
        {
          runId: "safe-run",
          jobTitle: "Known role",
          status: "waiting_for_retry",
          createdAt: NOW - 1_000,
          updatedAt: NOW
        }
      ],
      events: [
        {
          id: "safe-event",
          runId: "safe-run",
          eventType: "interrupt:retry",
          createdAt: NOW - 500,
          payload: {
            message: "LEAK-ME-MESSAGE",
            reason: "LEAK-ME-REASON",
            question: "LEAK-ME-QUESTION",
            answer: "LEAK-ME-ANSWER",
            url: "https://example.test/?token=LEAK-ME-TOKEN",
            fieldIds: ["LEAK-ME-FIELD-ID"],
            failureCode: "LEAK_ME_FAILURE_CODE",
            canonicalKey: "LEAK_ME_CANONICAL_KEY"
          }
        },
        {
          id: "unknown-event",
          runId: "safe-run",
          eventType: "provider:arbitrary-free-text",
          createdAt: NOW - 400,
          payload: { raw: "LEAK-ME-RAW-PAYLOAD" }
        }
      ]
    });
    const serialized = JSON.stringify(dashboard);

    for (const secret of [
      "LEAK-ME-MESSAGE",
      "LEAK-ME-REASON",
      "LEAK-ME-QUESTION",
      "LEAK-ME-ANSWER",
      "LEAK-ME-TOKEN",
      "LEAK-ME-FIELD-ID",
      "LEAK_ME_FAILURE_CODE",
      "LEAK_ME_CANONICAL_KEY",
      "LEAK-ME-RAW-PAYLOAD",
      "provider:arbitrary-free-text"
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(dashboard.recentRuns[0].timeline.map((event) => event.kind)).toEqual(
      ["started", "retry_requested", "current_status"]
    );
    expect(dashboard.recentRuns[0].timeline[1]?.label).toBe(
      "Browser retry checkpoint created"
    );
  });

  it("deduplicates opaque event, operation, and outcome identities", () => {
    const duplicateEvent = {
      id: "event-one",
      runId: "run-one",
      eventType: "page:observed",
      createdAt: NOW - 500,
      payload: {
        operations: [
          {
            operationId: "operation-one",
            kind: "select_one",
            controlKind: "native_select",
            verified: true,
            durationMs: 75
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
    } as const;
    const dashboard = buildApplicationDashboard({
      now: NOW,
      runs: [
        {
          runId: "run-one",
          status: "running",
          createdAt: NOW - 1_000,
          updatedAt: NOW
        }
      ],
      events: [duplicateEvent, duplicateEvent],
      pages: [
        {
          runId: "run-one",
          pageIndex: 0,
          operations: duplicateEvent.payload.operations,
          fieldOutcomes: duplicateEvent.payload.fieldOutcomes
        }
      ]
    });

    expect(dashboard.summary.verifiedOperations).toBe(1);
    expect(dashboard.summary.operationDurationMs).toBe(75);
    expect(dashboard.topIssues).toEqual([
      expect.objectContaining({
        canonicalKey: "education.school",
        failureCode: "OPTION_MATCH_FAILED",
        count: 1
      })
    ]);
    expect(
      dashboard.recentRuns[0].timeline.filter(
        (event) => event.kind === "page_processed"
      )
    ).toHaveLength(1);
  });

  it("returns stable zero metrics for an empty window and keeps old active work", () => {
    const empty = buildApplicationDashboard({
      now: NOW,
      rangeDays: 30,
      runs: [
        {
          runId: "old-terminal",
          status: "blocked",
          createdAt: NOW - 60 * DAY_MS,
          updatedAt: NOW - 59 * DAY_MS
        }
      ]
    });
    expect(empty.summary).toMatchObject({
      totalRuns: 0,
      terminalRuns: 0,
      submissionRate: 0,
      autoFillRate: 0,
      totalTokens: 0
    });
    expect(empty.summary.medianDurationMs).toBeUndefined();
    expect(empty.recentRuns).toEqual([]);

    const active = buildApplicationDashboard({
      now: NOW,
      rangeDays: 30,
      runs: [
        {
          runId: "old-active",
          status: "waiting_for_answer",
          createdAt: NOW - 60 * DAY_MS,
          updatedAt: NOW
        }
      ]
    });
    expect(active.summary.totalRuns).toBe(1);
    expect(active.summary.activeRuns).toBe(1);
    expect(active.recentRuns[0].durationMs).toBeUndefined();
  });

  it("bounds recent runs and timeline entries while preserving endpoints", () => {
    const dashboard = buildApplicationDashboard({
      now: NOW,
      recentRunLimit: 1,
      timelineLimit: 3,
      runs: [
        {
          runId: "older-run",
          status: "running",
          createdAt: NOW - 2_000,
          updatedAt: NOW - 1_000
        },
        {
          runId: "newer-run",
          status: "waiting_for_answer",
          createdAt: NOW - 1_000,
          updatedAt: NOW
        }
      ],
      events: Array.from({ length: 5 }, (_, index) => ({
        id: `event-${index}`,
        runId: "newer-run",
        eventType: "page:observed",
        createdAt: NOW - 900 + index * 100,
        payload: { pageIndex: index }
      }))
    });

    expect(dashboard.recentRuns).toHaveLength(1);
    expect(dashboard.recentRuns[0].runId).toBe("newer-run");
    expect(dashboard.recentRuns[0].timeline).toHaveLength(3);
    expect(dashboard.recentRuns[0].timeline[0].kind).toBe("started");
    expect(dashboard.recentRuns[0].timeline.at(-1)?.kind).toBe(
      "current_status"
    );
    expect(dashboard.recentRuns[0].timelineOmittedCount).toBe(4);
  });

  it("rejects non-allowlisted issue dimensions instead of echoing them", () => {
    const dashboard = buildApplicationDashboard({
      now: NOW,
      runs: [
        {
          runId: "run-one",
          status: "running",
          createdAt: NOW - 1_000,
          updatedAt: NOW
        }
      ],
      pages: [
        {
          runId: "run-one",
          pageIndex: 0,
          fieldOutcomes: [
            {
              canonicalKey: "contact.address",
              outcome: "fill_failed",
              controlKind: "text",
              failureCode: "provider said the address was secret"
            },
            {
              canonicalKey: "private.custom.key",
              outcome: "fill_failed",
              controlKind: "text",
              failureCode: "CONTROL_INTERACTION_FAILED"
            },
            {
              canonicalKey: "unmapped",
              outcome: "user_required",
              controlKind: "unknown"
            }
          ]
        }
      ]
    });

    expect(dashboard.topIssues).toEqual([
      {
        canonicalKey: "contact.address",
        outcome: "fill_failed",
        controlKind: "text",
        failureCode: undefined,
        count: 1
      },
      {
        canonicalKey: "unmapped",
        outcome: "user_required",
        controlKind: "unknown",
        failureCode: undefined,
        count: 1
      }
    ]);
    expect(JSON.stringify(dashboard)).not.toContain("private.custom.key");
    expect(JSON.stringify(dashboard)).not.toContain(
      "provider said the address was secret"
    );
  });
});
