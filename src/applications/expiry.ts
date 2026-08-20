import type { ApplicationStatus } from "./types";

// Browser Run currently keeps an interactive browser alive for ten minutes,
// while the durable workflow waits for human input for eight minutes. Keep a
// small grace period for the workflow's timeout handler to persist its final
// state before a status read reconciles an orphaned checkpoint.
export const APPLICATION_HUMAN_WAIT_MS = 8 * 60 * 1000;
export const APPLICATION_WAIT_GRACE_MS = 2 * 60 * 1000;
export const APPLICATION_WAIT_EXPIRY_MS =
  APPLICATION_HUMAN_WAIT_MS + APPLICATION_WAIT_GRACE_MS;

export const APPLICATION_WAIT_EXPIRED_MESSAGE =
  "The application paused too long for human input. Its Browser Run safety window expired, so it was blocked without submitting. Start a new draft to continue.";

const HUMAN_WAIT_STATUSES = new Set<ApplicationStatus>([
  "waiting_for_answer",
  "waiting_for_takeover",
  "waiting_for_retry",
  "waiting_for_approval"
]);

export function isExpiredApplicationWait(
  status: ApplicationStatus,
  updatedAt: number,
  now = Date.now()
) {
  return (
    HUMAN_WAIT_STATUSES.has(status) &&
    Number.isFinite(updatedAt) &&
    updatedAt <= now - APPLICATION_WAIT_EXPIRY_MS
  );
}
