import { describe, expect, it } from "vitest";
import { retryGuidance } from "./ApplicationInterruptPanel";

describe("application retry guidance", () => {
  it("tells users to wait instead of repeatedly consuming Browser Run capacity", () => {
    expect(retryGuidance({ errorCategory: "capacity" })).toContain(
      "Wait for active runs to close"
    );
    expect(retryGuidance({ errorCategory: "capacity" })).toContain(
      "repeated clicks will not help"
    );
  });

  it("distinguishes a safely replaceable expired session", () => {
    expect(retryGuidance({ errorCategory: "session" })).toContain(
      "safely open a replacement"
    );
  });

  it("defaults to preserving the checkpoint session", () => {
    expect(retryGuidance(undefined)).toContain(
      "reuse the checkpoint browser session"
    );
    expect(retryGuidance({ errorCategory: "unknown" })).toContain(
      "Only an unavailable session"
    );
  });
});
