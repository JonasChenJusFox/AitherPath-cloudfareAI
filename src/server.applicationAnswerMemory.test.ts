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

describe("application answer memory boundaries", () => {
  it("validates AI draft opt-outs as a subset of current submitted answers", () => {
    const answer = section(
      "private async answerApplication",
      "private applicationInterruptWasAnswered"
    );

    expect(answer).toContain("input.nonReusableFieldIds");
    expect(answer).toContain("applicationInterruptWasAnswered(");
    expect(answer).toContain("nonReusableFieldIds.length > 50");
    expect(answer).toContain("!allowedFieldIds.has(fieldId)");
    expect(answer).toContain("!Object.hasOwn(answers, fieldId)");
    expect(answer).toContain("new Set(nonReusableFieldIds).size");
    expect(answer).toContain("nonReusableFieldIds,");
  });

  it("writes neither reusable nor global memory for a sensitive grouped radio", () => {
    const saver = section(
      "async workflowSaveApplicationAnswers",
      "async workflowSetApplicationApproval"
    );
    const reusableGuard = saver.indexOf(
      "if (canPersistAsReusableApplicationAnswer(field))"
    );
    const reusableWrite = saver.indexOf(
      "await this.saveMemoryForOwner(ownerName, memory.key, memory.value)"
    );
    const globalGuard = saver.indexOf(
      "canPersistAsGlobalProfileValue(field) && canonicalKey"
    );
    const globalWrite = saver.indexOf(
      "await this.saveMemoryForOwner(ownerName, profileKey, value.trim())"
    );

    expect(reusableGuard).toBeGreaterThanOrEqual(0);
    expect(reusableWrite).toBeGreaterThan(reusableGuard);
    expect(globalGuard).toBeGreaterThan(reusableWrite);
    expect(globalWrite).toBeGreaterThan(globalGuard);
  });
});
