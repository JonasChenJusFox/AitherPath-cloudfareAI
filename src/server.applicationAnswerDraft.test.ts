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

describe("application AI answer-draft safety", () => {
  it("derives client eligibility from server field metadata", () => {
    const sanitizer = section(
      "private sanitizeApplicationInterruptPayload",
      "private applicationList"
    );

    expect(sanitizer).toContain("field.aiAutoEligible === true");
    expect(sanitizer).toContain("!sensitive");
    expect(sanitizer).toContain("classifyAssistedOpenApplicationQuestion");
    expect(sanitizer).toContain(
      "...(aiAutoEligible ? { aiAutoEligible: true } : {})"
    );
  });

  it("accepts only IDs and reconstructs the question from the current persisted page", () => {
    const draft = section(
      "private async draftApplicationAnswer",
      "private async approveApplication"
    );

    expect(draft).toContain("input.interruptId");
    expect(draft).toContain("input.fieldId");
    expect(draft).not.toContain("input.question");
    expect(draft).not.toContain("input.profile");
    expect(draft).toContain('"waiting_for_answer"');
    expect(draft).toContain("matchingWaitingFields.length !== 1");
    expect(draft).toContain("FROM application_pages");
    expect(draft).toContain("page_index = ${pageIndex}");
    expect(draft).toContain("fields.length !== 1");
    expect(draft).toContain("fields[0].mapping?.sensitive === true");
    expect(draft).toContain("assistedOpenAnswerRequest(pageIndex, fields[0])");
    expect(draft).toContain("surroundingQuestions");
    expect(draft).toContain("pageWaitingFields.length !== 1");
    expect(draft).toContain("applicationQuestionText(");
    expect(draft).toContain("openAnswerQuestionIdentity(descriptorQuestion)");
  });

  it("revalidates after generation and keeps the draft ephemeral", () => {
    const draft = section(
      "private async draftApplicationAnswer",
      "private async approveApplication"
    );

    expect(
      draft.match(/validateApplicationInterrupt\(/g)?.length
    ).toBeGreaterThanOrEqual(2);
    expect(draft).toContain("applicationInterruptWasAnswered");
    expect(draft).toContain('mode: "assisted"');
    expect(draft).toContain("MAX_APPLICATION_DRAFTS_PER_FIELD");
    expect(draft).not.toContain("recordApplicationEvent");
    expect(draft).not.toContain("workflowRecordApplicationPage");
    expect(draft).not.toContain("saveMemoryForOwner");
    expect(draft).not.toContain("sendWorkflowEvent");
  });
});
