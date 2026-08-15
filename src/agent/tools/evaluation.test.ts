import { describe, expect, it, vi } from "vitest";
import type { PersistedJobEvaluation } from "../../jobs/evaluationRecords";
import type { ResumeProfile } from "../../resume/types";
import type { AgentToolContext } from "../types";
import { createEvaluationTools } from "./evaluation";

const job = {
  title: "Backend Engineer",
  company: "Example",
  location: "Remote",
  description:
    "Build and operate reliable backend services with TypeScript, SQL, APIs, observability, testing, incident response, and collaborative engineering practices across a distributed production platform.",
  link: "https://jobs.lever.co/example/backend-123",
  source: "jooble" as const
};

const persistedEvaluation: PersistedJobEvaluation = {
  evaluationId: "1f2c149a-e4e7-4437-8691-b5fb1c725a37",
  userId: "google:user",
  jobId: "lever:backend-123",
  resumeHash: "resume-hash",
  jobContentHash: "job-hash",
  createdAt: 1,
  expiresAt: 2,
  job,
  status: "evaluated",
  score: 92,
  decision: "apply",
  matchedSkills: ["TypeScript"],
  missingSkills: [],
  reason: "Strong match",
  evidence: []
};

function context(overrides: Partial<AgentToolContext>): AgentToolContext {
  return {
    env: {} as Env,
    latestUserText: "",
    getGoogleAccessToken: async () => null,
    saveMemory: async (key, value) => ({
      key,
      value,
      createdAt: 1,
      updatedAt: 1
    }),
    pendingActions: {} as AgentToolContext["pendingActions"],
    ...overrides
  };
}

describe("evaluateJobMatch tool", () => {
  it("uses the server evaluation service and returns its persisted ID/status", async () => {
    const evaluateJob = vi.fn(async () => persistedEvaluation);
    const tools = createEvaluationTools(
      context({
        getResumeProfile: async () => ({}) as ResumeProfile,
        evaluateJob
      })
    );

    const result = await tools.evaluateJobMatch.execute!(job, {
      toolCallId: "evaluate",
      messages: []
    });

    expect(evaluateJob).toHaveBeenCalledOnce();
    expect(evaluateJob).toHaveBeenCalledWith(job);
    expect(result).toMatchObject({
      ok: true,
      data: {
        evaluationId: persistedEvaluation.evaluationId,
        status: "evaluated"
      }
    });
  });

  it("returns unavailable without manufacturing a Skip when no resume exists", async () => {
    const evaluateJob = vi.fn();
    const tools = createEvaluationTools(
      context({ getResumeProfile: async () => null, evaluateJob })
    );

    const result = await tools.evaluateJobMatch.execute!(job, {
      toolCallId: "evaluate",
      messages: []
    });

    expect(evaluateJob).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: true,
      data: {
        evaluationId: null,
        status: "unavailable",
        decision: "unavailable",
        score: null
      }
    });
    expect(
      (result as { data: Record<string, unknown> }).data
    ).not.toHaveProperty("fallbackDecision");
  });
});
