import { describe, expect, it } from "vitest";
import { buildApplicationDashboard } from "./dashboard";
import {
  applicationDashboardPageInput,
  applicationPageTelemetryPayload
} from "./telemetry";
import type {
  ApplicationPageResult,
  CanonicalProfileKey,
  FormControlKind,
  ResolvedField
} from "./types";

function resolvedField(input: {
  fieldId: string;
  controlKind: FormControlKind;
  canonicalKey?: CanonicalProfileKey | null;
  value?: string;
  valueSource?: "profile" | "saved_answer" | "generated" | "missing";
  requiresUser?: boolean;
  groupId?: string;
  questionText?: string;
  name?: string;
}): ResolvedField {
  return {
    descriptor: {
      fieldId: input.fieldId,
      tag: "input",
      controlKind: input.controlKind,
      type:
        input.controlKind === "checkbox" || input.controlKind === "radio"
          ? input.controlKind
          : "text",
      name: input.name,
      groupId: input.groupId,
      questionText: input.questionText,
      required: true,
      locatorHint: `[data-private-field="${input.fieldId}"]`
    },
    mapping: {
      fieldId: input.fieldId,
      canonicalKey: input.canonicalKey ?? null,
      confidence: input.requiresUser ? 0.2 : 1,
      requiresUser: input.requiresUser ?? false,
      sensitive: false,
      valueSource: input.valueSource || (input.value ? "profile" : "missing"),
      evidence: [`private evidence for ${input.fieldId}`]
    },
    value: input.value
  };
}

function pageResult(): ApplicationPageResult {
  const productsQuestion = "Private product preference question";
  const fields = [
    resolvedField({
      fieldId: "private-name-field",
      controlKind: "text",
      canonicalKey: "identity.fullName",
      value: "Private Applicant Name"
    }),
    resolvedField({
      fieldId: "private-address-field",
      controlKind: "text",
      canonicalKey: "contact.address",
      requiresUser: true
    }),
    ...["foundry", "gotham", "apollo"].map((option) =>
      resolvedField({
        fieldId: `private-product-${option}`,
        controlKind: "checkbox",
        canonicalKey: null,
        requiresUser: true,
        groupId: "private-product-group",
        name: "products[]",
        questionText: productsQuestion
      })
    )
  ];
  return {
    ats: "lever",
    url: "https://private.example/apply",
    origin: "https://private.example",
    title: "Private application title",
    pageIndex: 2,
    fingerprint: "private-page-fingerprint",
    fields,
    filled: 1,
    errors: ["Private fill error"],
    operations: [
      {
        operationId: "private-name-operation",
        kind: "fill",
        controlKind: "text",
        fieldId: "private-name-field",
        verified: true,
        durationMs: 120
      },
      {
        operationId: "private-address-operation",
        kind: "fill",
        controlKind: "text",
        fieldId: "private-address-field",
        verified: false,
        durationMs: 80,
        failureCode: "CONTROL_VERIFICATION_FAILED"
      }
    ],
    analysis: {
      durationMs: 500,
      discoveredControls: 5,
      liveOptions: 0,
      transferredOptions: 0,
      profileResolvedFields: 1,
      generatedResolvedFields: 0,
      reusedResolvedFields: 0,
      skippedUnchangedFields: 0,
      waitingFields: 4
    },
    nextAction: {
      kind: "next",
      label: "Private next button",
      locatorHint: "button.private-next"
    },
    // Model a hostile/legacy producer that emits each checkbox member. The
    // telemetry boundary must still count the logical question only once.
    waitingFields: [
      {
        fieldId: "private-address-field",
        label: "Private address question",
        reason: "Private address reason",
        canonicalKey: "contact.address",
        inputType: "text",
        required: true
      },
      ...["foundry", "gotham", "apollo"].map((option) => ({
        fieldId: `private-product-${option}`,
        label: productsQuestion,
        question: productsQuestion,
        reason: "Private checkbox reason",
        canonicalKey: null,
        answerScope: "checkbox_group" as const,
        inputType: "checkbox" as const,
        required: true
      }))
    ],
    interruption: {
      kind: "questions",
      reason: "Private interruption reason"
    }
  };
}

describe("application page telemetry projection", () => {
  it("keeps only value-free metrics and counts a checkbox question once", () => {
    const payload = applicationPageTelemetryPayload(pageResult());

    expect(payload).toMatchObject({
      pageIndex: 2,
      fieldCount: 5,
      optionCount: 3
    });
    expect(Object.keys(payload)).toEqual([
      "pageIndex",
      "fieldCount",
      "optionCount",
      "operations",
      "fieldOutcomes"
    ]);
    expect(payload.operations).toEqual([
      {
        operationId: expect.stringMatching(/^operation-[a-z0-9]+$/),
        kind: "fill",
        controlKind: "text",
        verified: true,
        durationMs: 120
      },
      {
        operationId: expect.stringMatching(/^operation-[a-z0-9]+$/),
        kind: "fill",
        controlKind: "text",
        verified: false,
        durationMs: 80,
        failureCode: "CONTROL_VERIFICATION_FAILED"
      }
    ]);

    expect(
      payload.fieldOutcomes.filter(
        (candidate) => candidate.outcome === "user_required"
      )
    ).toEqual([
      expect.objectContaining({
        canonicalKey: "unmapped",
        controlKind: "checkbox",
        outcomeId: expect.stringMatching(/^outcome-[a-z0-9]+$/)
      })
    ]);
    expect(payload.fieldOutcomes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          canonicalKey: "identity.fullName",
          controlKind: "text",
          outcome: "auto_filled"
        }),
        expect.objectContaining({
          canonicalKey: "contact.address",
          controlKind: "text",
          outcome: "fill_failed",
          failureCode: "CONTROL_VERIFICATION_FAILED"
        })
      ])
    );
  });

  it("does not copy injected URLs, text, answers, ids, reasons, or selectors", () => {
    const secret = "DO_NOT_LEAK_PRIVATE_VALUE_947";
    const malicious = {
      ats: "generic",
      url: secret,
      origin: secret,
      title: secret,
      pageIndex: 1,
      fingerprint: secret,
      fields: [
        {
          descriptor: {
            fieldId: secret,
            tag: "input",
            controlKind: secret,
            type: "text",
            name: secret,
            id: secret,
            label: secret,
            ariaLabel: secret,
            placeholder: secret,
            questionText: secret,
            nearbyText: secret,
            currentValue: secret,
            required: true,
            locatorHint: secret
          },
          mapping: {
            fieldId: secret,
            canonicalKey: secret,
            confidence: 0,
            requiresUser: true,
            sensitive: false,
            valueSource: "missing",
            evidence: [secret]
          },
          value: secret
        }
      ],
      filled: 0,
      errors: [secret],
      operations: [
        {
          operationId: secret,
          kind: "fill",
          controlKind: secret,
          fieldId: secret,
          verified: false,
          durationMs: 42,
          failureCode: secret,
          selector: secret,
          reason: secret,
          answer: secret
        }
      ],
      nextAction: { kind: "next", label: secret, locatorHint: secret },
      waitingFields: [
        {
          fieldId: secret,
          label: secret,
          question: secret,
          reason: secret,
          canonicalKey: secret,
          inputType: "text",
          options: [secret],
          required: true
        }
      ],
      interruption: { kind: "questions", reason: secret },
      submissionReceipt: secret
    } as unknown as ApplicationPageResult;

    const payload = applicationPageTelemetryPayload(malicious);
    const page = applicationDashboardPageInput("run-safe-1", malicious);
    const serialized = JSON.stringify({ payload, page });

    expect(serialized).not.toContain(secret);
    expect(payload.fieldOutcomes).toEqual([
      expect.objectContaining({
        canonicalKey: "unmapped",
        controlKind: "text",
        outcome: "fill_failed"
      })
    ]);
    expect(Object.keys(payload.operations[0]).sort()).toEqual(
      ["durationMs", "kind", "operationId", "verified"].sort()
    );
    expect(Object.keys(payload.fieldOutcomes[0]).sort()).toEqual(
      ["canonicalKey", "controlKind", "outcome", "outcomeId"].sort()
    );
    expect(() =>
      applicationDashboardPageInput(`${secret}/unsafe`, malicious)
    ).toThrow(/safe run id/i);
  });

  it("produces stable ids so repeated page results deduplicate in Dashboard", () => {
    const firstPayload = applicationPageTelemetryPayload(pageResult());
    const secondPayload = applicationPageTelemetryPayload(
      structuredClone(pageResult())
    );
    const firstPage = applicationDashboardPageInput(
      "run-telemetry",
      pageResult()
    );
    const secondPage = applicationDashboardPageInput(
      "run-telemetry",
      structuredClone(pageResult())
    );

    expect(secondPayload).toEqual(firstPayload);
    expect(secondPage).toEqual(firstPage);
    expect(secondPayload.fieldOutcomes.map((item) => item.outcomeId)).toEqual(
      firstPayload.fieldOutcomes.map((item) => item.outcomeId)
    );

    const now = Date.UTC(2026, 7, 22, 12, 0, 0);
    const dashboard = buildApplicationDashboard({
      now,
      runs: [
        {
          runId: "run-telemetry",
          status: "submitted",
          createdAt: now - 2_000,
          updatedAt: now - 100,
          completedAt: now - 100
        }
      ],
      events: [
        {
          id: "event-first",
          runId: "run-telemetry",
          eventType: "page:observed",
          createdAt: now - 1_000,
          payload: firstPayload
        },
        {
          id: "event-repeat",
          runId: "run-telemetry",
          eventType: "page:observed",
          createdAt: now - 500,
          payload: secondPayload
        }
      ],
      pages: [firstPage, secondPage]
    });

    expect(dashboard.summary.verifiedOperations).toBe(1);
    expect(dashboard.summary.failedOperations).toBe(1);
    expect(dashboard.topIssues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          canonicalKey: "contact.address",
          outcome: "fill_failed",
          count: 1
        }),
        expect.objectContaining({
          canonicalKey: "unmapped",
          outcome: "user_required",
          count: 1
        })
      ])
    );
    expect(dashboard.topIssues.every((issue) => issue.count === 1)).toBe(true);
  });
});
