import { describe, expect, it, vi } from "vitest";

vi.mock("agents/workflows", () => ({
  AgentWorkflow: class {
    reportProgress = vi.fn(async () => undefined);
  }
}));

import { ScheduledEmailWorkflow } from "./scheduledEmail";

describe("scheduled email durable delivery", () => {
  it("sleeps until the absolute time and executes the send with zero retries", async () => {
    const workflow = new ScheduledEmailWorkflow(
      {} as ExecutionContext,
      {} as Cloudflare.Env
    );
    const send = vi.fn(async () => ({ messageId: "message-1" }));
    Object.defineProperty(workflow, "agent", {
      value: { workflowSendScheduledEmail: send }
    });

    const sleepUntil = vi.fn(async () => undefined);
    const doStep = vi.fn(
      async (
        _name: string,
        _options: unknown,
        callback: () => Promise<unknown>
      ) => callback()
    );
    const reportComplete = vi.fn(async () => undefined);
    const scheduledAt = Date.parse("2026-08-20T13:30:00.000Z");

    const result = await workflow.run(
      {
        payload: { scheduleId: "schedule-1", scheduledAt }
      } as never,
      { sleepUntil, do: doStep, reportComplete } as never
    );

    expect(sleepUntil).toHaveBeenCalledWith(
      "wait-until-scheduled-email",
      scheduledAt
    );
    expect(doStep).toHaveBeenCalledWith(
      "send-scheduled-email",
      { retries: { limit: 0, delay: "1 second" } },
      expect.any(Function)
    );
    expect(send).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith({ scheduleId: "schedule-1" });
    expect(reportComplete).toHaveBeenCalledWith(result);
    expect(result).toEqual({
      scheduleId: "schedule-1",
      scheduledAt,
      delivery: { messageId: "message-1" }
    });
  });
});
