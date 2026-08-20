import { isValidTimeZone } from "./time";
import { ApiError } from "../utils/api";

export const SCHEDULED_EMAIL_MAX_ID_LENGTH = 128;
export const SCHEDULED_EMAIL_MAX_TIMESTAMP_MS = 8_640_000_000_000_000;

const SCHEDULE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const RFC3339_WITH_OFFSET_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

export type ScheduledEmailWorkflowParams = {
  scheduleId: string;
  /** Absolute Unix epoch time in milliseconds. */
  scheduledAt: number;
};

export type ValidatedScheduledEmailRequest = {
  /** Canonical UTC RFC3339 timestamp. */
  scheduledAt: string;
  /** Validated IANA time-zone identifier used for display and audit. */
  timeZone: string;
  /** Absolute Unix epoch time used by Workflow.sleepUntil. */
  sendAtMs: number;
};

function validationError(message: string): never {
  throw new ApiError("VALIDATION_ERROR", message, 400);
}

function timestampPartsInTimeZone(timestamp: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(new Date(timestamp));
  return Object.fromEntries(
    parts
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value])
  );
}

function validateCalendarParts(match: RegExpMatchArray) {
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const offset = match[8];

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > new Date(Date.UTC(year, month, 0)).getUTCDate() ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    validationError("scheduledAt must be a valid RFC3339 date-time.");
  }

  if (offset !== "Z") {
    const offsetHour = Number(offset.slice(1, 3));
    const offsetMinute = Number(offset.slice(4, 6));
    if (
      offsetHour > 14 ||
      offsetMinute > 59 ||
      (offsetHour === 14 && offsetMinute !== 0)
    ) {
      validationError("scheduledAt contains an invalid UTC offset.");
    }
  }
}

/**
 * Validate an approved request before persisting it and starting a Workflow.
 *
 * A numeric offset is required even when an IANA time zone is supplied. The
 * wall-clock components are checked against that zone at the resulting instant,
 * which catches accidental offset/time-zone mismatches and nonexistent DST
 * times before a delayed side effect is queued.
 */
export function validateScheduledEmailRequest(
  input: unknown,
  now: number | Date = Date.now()
): ValidatedScheduledEmailRequest {
  if (!input || typeof input !== "object") {
    validationError("A scheduled email request is required.");
  }
  const value = input as { scheduledAt?: unknown; timeZone?: unknown };
  if (typeof value.scheduledAt !== "string") {
    validationError(
      "scheduledAt must be an RFC3339 date-time with an explicit UTC offset."
    );
  }
  if (typeof value.timeZone !== "string") {
    validationError("timeZone must be a valid IANA time zone.");
  }

  const scheduledAt = value.scheduledAt.trim();
  const timeZone = value.timeZone.trim();
  const match = scheduledAt.match(RFC3339_WITH_OFFSET_PATTERN);
  if (!match) {
    validationError(
      "scheduledAt must be an RFC3339 date-time with an explicit UTC offset."
    );
  }
  validateCalendarParts(match);
  if (!timeZone || timeZone.length > 80 || !isValidTimeZone(timeZone)) {
    validationError("timeZone must be a valid IANA time zone.");
  }

  const sendAtMs = Date.parse(scheduledAt);
  if (
    !Number.isSafeInteger(sendAtMs) ||
    sendAtMs <= 0 ||
    sendAtMs > SCHEDULED_EMAIL_MAX_TIMESTAMP_MS
  ) {
    validationError("scheduledAt must be a valid RFC3339 date-time.");
  }
  const nowMs = now instanceof Date ? now.getTime() : now;
  if (!Number.isFinite(nowMs)) {
    throw new TypeError("now must be a valid date or timestamp.");
  }
  if (sendAtMs <= nowMs) {
    validationError("scheduledAt must be in the future.");
  }

  const zoneParts = timestampPartsInTimeZone(sendAtMs, timeZone);
  const inputParts = {
    year: match[1],
    month: match[2],
    day: match[3],
    hour: match[4],
    minute: match[5],
    second: match[6]
  };
  if (
    Object.entries(inputParts).some(
      ([key, expected]) => zoneParts[key] !== expected
    )
  ) {
    validationError(
      "scheduledAt offset does not match timeZone at the requested local time."
    );
  }

  return {
    scheduledAt: new Date(sendAtMs).toISOString(),
    timeZone,
    sendAtMs
  };
}

/**
 * Validate only the durable Workflow payload. This intentionally does not
 * require the timestamp to still be in the future: a replay after wake-up must
 * be able to resume the already-approved delivery.
 */
export function validateScheduledEmailWorkflowParams(
  input: unknown
): ScheduledEmailWorkflowParams {
  if (!input || typeof input !== "object") {
    validationError("Scheduled email workflow parameters are required.");
  }
  const value = input as { scheduleId?: unknown; scheduledAt?: unknown };
  if (
    typeof value.scheduleId !== "string" ||
    value.scheduleId.length > SCHEDULED_EMAIL_MAX_ID_LENGTH
  ) {
    validationError("The scheduled email ID is invalid.");
  }
  const scheduleId = value.scheduleId.trim();
  if (!SCHEDULE_ID_PATTERN.test(scheduleId)) {
    validationError("The scheduled email ID is invalid.");
  }
  if (
    typeof value.scheduledAt !== "number" ||
    !Number.isSafeInteger(value.scheduledAt) ||
    value.scheduledAt <= 0 ||
    value.scheduledAt > SCHEDULED_EMAIL_MAX_TIMESTAMP_MS
  ) {
    validationError("The scheduled email workflow timestamp is invalid.");
  }
  return { scheduleId, scheduledAt: value.scheduledAt };
}
