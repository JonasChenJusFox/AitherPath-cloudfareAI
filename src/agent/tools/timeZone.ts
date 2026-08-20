import { tool } from "ai";
import { z } from "zod";
import { safeToolExecution } from "../toolErrors";
import { extractTimeZone, timeZoneSchema } from "../time";
import { toolFailure, type AgentToolContext } from "../types";

export const setDefaultTimeZoneToolSchema = z
  .object({
    timeZone: timeZoneSchema.describe(
      "Explicit IANA time zone supplied by the user in the current request."
    )
  })
  .strict();

export function createTimeZoneTools(context: AgentToolContext) {
  return {
    setDefaultTimeZone: tool({
      description:
        "Ask whether an explicitly supplied IANA time zone should become the user's saved default. Call only when the latest user message explicitly contains that exact IANA time zone. Approval saves it; choosing Use only this time must not cancel or alter the current email/calendar operation.",
      inputSchema: setDefaultTimeZoneToolSchema,
      needsApproval: true,
      metadata: { sideEffect: true, confirmation: "required" },
      onInputAvailable: ({ input, toolCallId }) => {
        context.pendingActions.prepare(
          toolCallId,
          "setDefaultTimeZone",
          input,
          {
            title: "Set default time zone",
            timeZone: input.timeZone
          }
        );
      },
      execute: async (input, { toolCallId }) => {
        const explicitTimeZone = extractTimeZone(context.latestUserText);
        if (explicitTimeZone !== input.timeZone) {
          return toolFailure(
            "VALIDATION_ERROR",
            "A default time zone can be saved only when the user explicitly supplies that exact IANA time zone in the current request."
          );
        }

        return safeToolExecution(
          () =>
            context.pendingActions.executeOnce(
              toolCallId,
              "setDefaultTimeZone",
              input,
              async () => ({
                saved: true,
                timeZone: input.timeZone,
                memory: await context.saveMemory(
                  "profile:timezone",
                  input.timeZone
                )
              })
            ),
          "The default time zone could not be saved. Continue using it only for the current request."
        );
      }
    })
  };
}
