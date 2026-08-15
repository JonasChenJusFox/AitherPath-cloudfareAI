import { tool } from "ai";
import { z } from "zod";
import { safeToolExecution } from "../toolErrors";
import type { AgentToolContext } from "../types";

const evaluateJobSchema = z
  .object({
    title: z.string().trim().min(1).max(240),
    company: z.string().trim().max(240).optional(),
    location: z.string().trim().max(240).optional(),
    description: z.string().trim().max(12_000).optional(),
    link: z.string().url(),
    source: z.enum(["jooble", "linkedin"]).optional()
  })
  .strict();

export function createEvaluationTools(context: AgentToolContext) {
  return {
    evaluateJobMatch: tool({
      description:
        "Resolve and compare a job with the saved resume through the server-side evaluation service. It persists the result and returns an evaluationId plus status. Only an evaluated score strictly above 80 is eligible for a recommendation; unavailable or insufficient results are not scored and never start an application.",
      inputSchema: evaluateJobSchema,
      execute: async (input) =>
        safeToolExecution(async () => {
          const profile = await context.getResumeProfile?.();
          if (!profile) {
            return {
              evaluationId: null,
              status: "unavailable" as const,
              decision: "unavailable" as const,
              score: null,
              reason:
                "No resume profile is saved yet. Upload or save a resume before evaluating jobs."
            };
          }
          if (!context.evaluateJob) {
            return {
              evaluationId: null,
              status: "unavailable" as const,
              decision: "unavailable" as const,
              score: null,
              reason:
                "The server-side job evaluation service is not configured."
            };
          }
          return context.evaluateJob({
            title: input.title,
            company: input.company || "Unknown company",
            location: input.location || "Unknown location",
            description: input.description,
            link: input.link,
            source: input.source || "jooble"
          });
        }, "The job could not be evaluated against the resume.")
    })
  };
}
