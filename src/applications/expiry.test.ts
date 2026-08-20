import { describe, expect, it } from "vitest";
import { APPLICATION_WAIT_EXPIRY_MS, isExpiredApplicationWait } from "./expiry";

describe("application human-wait expiry", () => {
  const now = 1_800_000_000_000;

  it("expires every human checkpoint after the workflow and browser grace window", () => {
    for (const status of [
      "waiting_for_answer",
      "waiting_for_takeover",
      "waiting_for_retry",
      "waiting_for_approval"
    ] as const) {
      expect(
        isExpiredApplicationWait(status, now - APPLICATION_WAIT_EXPIRY_MS, now)
      ).toBe(true);
    }
  });

  it("keeps a recent checkpoint active", () => {
    expect(
      isExpiredApplicationWait(
        "waiting_for_takeover",
        now - APPLICATION_WAIT_EXPIRY_MS + 1,
        now
      )
    ).toBe(false);
  });

  it("does not expire running or terminal work through the human-wait policy", () => {
    expect(isExpiredApplicationWait("running", 0, now)).toBe(false);
    expect(isExpiredApplicationWait("submitted", 0, now)).toBe(false);
    expect(isExpiredApplicationWait("blocked", 0, now)).toBe(false);
  });
});
