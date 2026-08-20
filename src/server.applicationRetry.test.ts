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
});
