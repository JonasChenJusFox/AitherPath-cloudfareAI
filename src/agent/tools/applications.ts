import { tool } from "ai";
import { z } from "zod";
import { APPLY_SCORE_THRESHOLD } from "../../jobs/evaluation";
import { safeToolExecution } from "../toolErrors";
import type { AgentToolContext } from "../types";

const startSchema = z
  .object({
    jobUrl: z.url().refine((url) => {
      if (!url.startsWith("https://")) return false;
      const host = new URL(url).hostname.toLowerCase();
      return (
        host === "greenhouse.io" ||
        host.endsWith(".greenhouse.io") ||
        host === "lever.co" ||
        host.endsWith(".lever.co")
      );
    }, "Use a Greenhouse or Lever HTTPS application URL."),
    jobTitle: z.string().trim().min(1).max(240),
    company: z.string().trim().min(1).max(240),
    matchScore: z.number().int().min(0).max(100)
  })
  .strict();

const runSchema = z.object({ runId: z.uuid() }).strict();
const answerSchema = z
  .object({
    runId: z.uuid(),
    answers: z
      .record(
        z.string().trim().min(1).max(200),
        z.string().trim().min(1).max(5000)
      )
      .refine(
        (answers) => Object.keys(answers).length > 0,
        "At least one answer is required."
      )
      .refine(
        (answers) => Object.keys(answers).length <= 50,
        "At most 50 answers can be sent at once."
      )
  })
  .strict();
const approvalSchema = z
  .object({
    runId: z.uuid(),
    approvalToken: z.uuid(),
    approved: z.boolean()
  })
  .strict();

export function createApplicationTools(context: AgentToolContext) {
  return {
    startApplicationDraft: tool({
      description:
        "Start a durable Greenhouse or Lever browser form-fill draft only after evaluateJobMatch returned a score strictly above 80. It fills through Next/Continue pages in shadow mode, pauses for missing or sensitive answers, and always pauses before final Submit for explicit user approval.",
      inputSchema: startSchema,
      execute: async (input) =>
        safeToolExecution(async () => {
          if (input.matchScore <= APPLY_SCORE_THRESHOLD) {
            return {
              started: false,
              reason: `Match score must be strictly above ${APPLY_SCORE_THRESHOLD}.`
            };
          }
          if (!context.startApplicationWorkflow) {
            return {
              started: false,
              reason: "Application Workflow is not configured."
            };
          }
          const runId = crypto.randomUUID();
          const started = await context.startApplicationWorkflow({
            runId,
            userId: context.getResumeOwnerName?.() || "anonymous",
            ownerName: context.getResumeOwnerName?.() || "anonymous",
            ...input
          });
          return {
            started: true,
            ...started,
            shadowMode: true,
            message:
              "The draft is running and will pause before final submission."
          };
        }, "The application draft could not be started.")
    }),
    getApplicationStatus: tool({
      description:
        "Read an existing application draft's current page, missing fields, errors, and whether final approval is required. Call this only with the runId returned by a successful startApplicationDraft call; a job URL is not a runId.",
      inputSchema: runSchema,
      execute: async ({ runId }) =>
        safeToolExecution(async () => {
          const detail = await context.getApplicationStatus?.(runId);
          return detail || { found: false, runId };
        }, "The application status could not be loaded.")
    }),
    answerApplicationFields: tool({
      description:
        "Resume a paused application with answers explicitly supplied by the user. Field IDs must come from getApplicationStatus. Never invent legal, demographic, sponsorship, salary, or screening answers.",
      inputSchema: answerSchema,
      execute: async ({ runId, answers }) =>
        safeToolExecution(async () => {
          if (!context.answerApplication) {
            return {
              accepted: false,
              reason: "Application Workflow is not configured."
            };
          }
          return context.answerApplication(runId, answers);
        }, "The confirmed application answers could not be saved.")
    }),
    approveApplicationSubmission: tool({
      description:
        "Approve or decline the one-time final Submit action. This changes external state and requires the server approval preview. Use only the token from getApplicationStatus.",
      inputSchema: approvalSchema,
      needsApproval: true,
      execute: async ({ runId, approvalToken, approved }) =>
        safeToolExecution(async () => {
          if (!context.approveApplication) {
            return {
              accepted: false,
              reason: "Application Workflow is not configured."
            };
          }
          return context.approveApplication(runId, approvalToken, approved);
        }, "The final application decision could not be recorded.")
    }),
    cancelApplicationDraft: tool({
      description: "Cancel an application draft without submitting it.",
      inputSchema: runSchema,
      execute: async ({ runId }) =>
        safeToolExecution(async () => {
          if (!context.cancelApplication) {
            return {
              cancelled: false,
              reason: "Application Workflow is not configured."
            };
          }
          return context.cancelApplication(runId);
        }, "The application draft could not be cancelled.")
    })
  };
}
