import { describe, expect, it, vi } from "vitest";
import type { ApplicationPageResult } from "../applications/types";

vi.mock("agents/workflows", () => ({
  AgentWorkflow: class {}
}));

import {
  INTERRUPT_TIMEOUT,
  approvalContext,
  hasConfirmedSubmission,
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

  it.each([
    "Resume profile is unavailable.",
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
