import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./server.ts", import.meta.url), "utf8");

function section(start: string, end: string) {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  expect(startIndex).toBeGreaterThanOrEqual(0);
  expect(endIndex).toBeGreaterThan(startIndex);
  return source.slice(startIndex, endIndex);
}

describe("application retry checkpoint safety", () => {
  it("persists and exposes only allowlisted retry diagnostics", () => {
    const sanitizer = section(
      "private sanitizeApplicationInterruptPayload",
      "private applicationList"
    );

    expect(sanitizer).toContain("browser_capacity_exhausted");
    expect(sanitizer).toContain("browser_session_unavailable");
    expect(sanitizer).toContain("browser_step_failed");
    expect(sanitizer).toContain(
      "errorCategory: retryErrorCategories[errorCode]"
    );
    expect(sanitizer).toContain("retryAttempt");
    expect(sanitizer).not.toContain("payload.error:");
    expect(sanitizer).not.toContain("error: payload.error");
  });

  it("resumes only the latest opaque retry checkpoint", () => {
    const retry = section(
      "private async retryApplication",
      "private async applicationTakeover"
    );

    expect(retry).toContain("validateApplicationInterrupt(");
    expect(retry).toContain('input.interruptId,\n      "waiting_for_retry"');
    expect(retry).toContain(
      "type: `application-retry-${runId}-${current.interruptId}`"
    );
    expect(retry).toContain("interruptId: current.interruptId");
  });

  it("keeps the real question and removes Lever machine labels", () => {
    const sanitizer = section(
      "private sanitizeApplicationInterruptPayload",
      "private applicationList"
    );

    expect(sanitizer).toContain("field.question.slice(0, 1000)");
    expect(sanitizer).toContain("machineLabel");
    expect(sanitizer).toContain('question || "Application question"');
  });

  it("keeps the full generated-draft state out of page and event persistence", () => {
    const generator = section(
      "async workflowGenerateApplicationAnswers",
      "async workflowReleaseApplicationBrowserSession"
    );

    expect(generator).toContain("generateOpenApplicationAnswers");
    expect(generator).toContain("generatedOpenAnswerDelta");
    expect(generator).not.toContain("workflowRecordApplicationPage");
    expect(generator).not.toContain("recordApplicationEvent");
  });

  it("allowlists bounded question/answer previews only for final approval", () => {
    const sanitizer = section(
      "private sanitizeApplicationInterruptPayload",
      "private applicationList"
    );
    const finalApprovalStart = sanitizer.indexOf(
      'if (kind === "final_approval")'
    );
    expect(finalApprovalStart).toBeGreaterThanOrEqual(0);
    const beforeFinalApproval = sanitizer.slice(0, finalApprovalStart);
    const finalApproval = sanitizer.slice(finalApprovalStart);

    expect(beforeFinalApproval).not.toContain("generatedAnswerPreviews");
    expect(finalApproval).toContain("payload.generatedAnswerPreviews");
    expect(finalApproval).toContain(".slice(0, 12)");
    expect(finalApproval).toContain("preview.question.trim().slice(0, 500)");
    expect(finalApproval).toContain("preview.answer.trim().slice(0, 1200)");
    expect(finalApproval).toContain("[{ question, answer }]");
    expect(finalApproval).toContain(
      "payload.generatedAnswerPreviewOmittedCount"
    );
    expect(finalApproval).toContain("Math.min(");
    expect(finalApproval).not.toContain("preview.fieldId");
    expect(finalApproval).not.toContain("preview.stateKey");
  });
});
