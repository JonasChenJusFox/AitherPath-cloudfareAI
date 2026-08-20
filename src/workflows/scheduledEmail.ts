import { AgentWorkflow } from "agents/workflows";
import type { AgentWorkflowEvent, AgentWorkflowStep } from "agents/workflows";
import type { ChatAgent } from "../server";
import {
  validateScheduledEmailWorkflowParams,
  type ScheduledEmailWorkflowParams
} from "../agent/scheduledEmail";

type ScheduledEmailAgent = ChatAgent & {
  workflowSendScheduledEmail(input: { scheduleId: string }): Promise<unknown>;
};

export const SCHEDULED_EMAIL_SEND_STEP_OPTIONS = {
  retries: { limit: 0, delay: "1 second" }
} as const;

export class ScheduledEmailWorkflow extends AgentWorkflow<
  ScheduledEmailAgent,
  ScheduledEmailWorkflowParams
> {
  async run(
    event: AgentWorkflowEvent<ScheduledEmailWorkflowParams>,
    step: AgentWorkflowStep
  ) {
    const input = validateScheduledEmailWorkflowParams(event.payload);

    await this.reportProgress({
      step: "scheduled",
      status: "running",
      message: "Email is waiting for its scheduled delivery time.",
      percent: 0.1
    });
    await step.sleepUntil("wait-until-scheduled-email", input.scheduledAt);

    await this.reportProgress({
      step: "send",
      status: "running",
      message: "Sending the scheduled email.",
      percent: 0.8
    });

    // This is an external side effect. Automatic retries are deliberately
    // disabled so an ambiguous provider response cannot send a duplicate.
    // The Agent method must claim the persisted schedule atomically and is the
    // final idempotency boundary for manual recovery.
    const delivery = await step.do(
      "send-scheduled-email",
      SCHEDULED_EMAIL_SEND_STEP_OPTIONS,
      () =>
        this.agent.workflowSendScheduledEmail({
          scheduleId: input.scheduleId
        })
    );

    const result = {
      scheduleId: input.scheduleId,
      scheduledAt: input.scheduledAt,
      delivery
    };
    await step.reportComplete(result);
    await this.reportProgress({
      step: "complete",
      status: "complete",
      message: "Scheduled email delivery completed.",
      percent: 1
    });
    return result;
  }
}

export type { ScheduledEmailWorkflowParams };
