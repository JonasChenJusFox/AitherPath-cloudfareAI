import { describe, expect, it } from "vitest";
import { ApiError } from "../utils/api";
import {
  validateScheduledEmailRequest,
  validateScheduledEmailWorkflowParams
} from "./scheduledEmail";

const NOW = Date.parse("2026-08-20T00:00:00.000Z");

function expectValidationError(callback: () => unknown, message: string) {
  expect(callback).toThrowError(ApiError);
  expect(callback).toThrowError(message);
}

describe("scheduled email request validation", () => {
  it("normalizes an offset timestamp into an absolute Workflow wake time", () => {
    expect(
      validateScheduledEmailRequest(
        {
          scheduledAt: "2026-08-20T09:30:00-04:00",
          timeZone: " America/New_York "
        },
        NOW
      )
    ).toEqual({
      scheduledAt: "2026-08-20T13:30:00.000Z",
      timeZone: "America/New_York",
      sendAtMs: Date.parse("2026-08-20T13:30:00.000Z")
    });
  });

  it("accepts UTC when it represents the requested time zone's wall clock", () => {
    expect(
      validateScheduledEmailRequest(
        {
          scheduledAt: "2026-08-20T13:30:00Z",
          timeZone: "UTC"
        },
        NOW
      ).scheduledAt
    ).toBe("2026-08-20T13:30:00.000Z");
  });

  it.each([
    [
      { scheduledAt: "2026-08-20T09:30:00", timeZone: "America/New_York" },
      "explicit UTC offset"
    ],
    [
      {
        scheduledAt: "2026-02-30T09:30:00-05:00",
        timeZone: "America/New_York"
      },
      "valid RFC3339"
    ],
    [
      {
        scheduledAt: "2026-08-20T09:30:00-07:00",
        timeZone: "America/New_York"
      },
      "does not match timeZone"
    ],
    [
      { scheduledAt: "2027-08-20T09:30:00-04:00", timeZone: "Mars/Olympus" },
      "valid IANA"
    ],
    [
      {
        scheduledAt: "2026-08-19T09:30:00-04:00",
        timeZone: "America/New_York"
      },
      "must be in the future"
    ]
  ])("rejects unsafe schedule input %#", (input, message) => {
    expectValidationError(
      () => validateScheduledEmailRequest(input, NOW),
      message
    );
  });

  it("rejects a nonexistent DST wall-clock time", () => {
    expectValidationError(
      () =>
        validateScheduledEmailRequest(
          {
            scheduledAt: "2027-03-14T02:30:00-05:00",
            timeZone: "America/New_York"
          },
          NOW
        ),
      "does not match timeZone"
    );
  });
});

describe("scheduled email Workflow parameter validation", () => {
  it("accepts a persisted timestamp without rechecking whether it is future", () => {
    expect(
      validateScheduledEmailWorkflowParams({
        scheduleId: "scheduled_email_6ce8f8e4-5073-4d17-9309-219a5e3559bb",
        scheduledAt: 1
      })
    ).toEqual({
      scheduleId: "scheduled_email_6ce8f8e4-5073-4d17-9309-219a5e3559bb",
      scheduledAt: 1
    });
  });

  it.each([
    [{ scheduleId: "../email", scheduledAt: NOW }, "ID is invalid"],
    [{ scheduleId: "email", scheduledAt: 1.5 }, "timestamp is invalid"],
    [{ scheduleId: "email", scheduledAt: Number.NaN }, "timestamp is invalid"]
  ])("rejects malformed durable input %#", (input, message) => {
    expectValidationError(
      () => validateScheduledEmailWorkflowParams(input),
      message
    );
  });
});
