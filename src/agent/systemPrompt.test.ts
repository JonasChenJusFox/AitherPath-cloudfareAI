import { describe, expect, it } from "vitest";
import { buildSystemPrompt } from "./systemPrompt";

describe("agent system prompt time-zone and email policy", () => {
  it("uses the latest explicit time zone for current relative dates", () => {
    const prompt = buildSystemPrompt({
      now: new Date("2026-08-20T02:00:00.000Z"),
      timeZone: "Asia/Shanghai",
      explicitTimeZone: "America/New_York",
      memoryContext: "None",
      memorySaveInstruction: "None"
    });

    expect(prompt).toContain(
      "Time zone for the current operation: America/New_York"
    );
    expect(prompt).toContain(
      "A valid IANA time zone explicitly stated in the latest request always overrides the saved default"
    );
    expect(prompt).toContain("Set as default or Use only this time");
  });

  it("distinguishes immediate send from durable scheduled delivery", () => {
    const prompt = buildSystemPrompt({
      now: new Date("2026-08-20T02:00:00.000Z"),
      timeZone: "Asia/Shanghai",
      memoryContext: "None",
      memorySaveInstruction: "None"
    });

    expect(prompt).toContain(
      "Use sendGmailEmail only for an immediate send. Use scheduleGmailEmail for later delivery"
    );
    expect(prompt).toContain(
      "A successful schedule means queued for future delivery, not already sent"
    );
  });
});
