import { afterEach, describe, expect, it, vi } from "vitest";
import type { PersistedJobEvaluation } from "../../jobs/evaluationRecords";
import type { ResumeProfile } from "../../resume/types";
import type { AgentToolContext } from "../types";
import { createJobsTools } from "./jobs";

const returnedJob = {
  title: "Backend Engineer",
  company: "Example",
  location: "Remote",
  link: "https://jobs.lever.co/example/backend-123",
  source: "jooble" as const,
  descriptionStatus: "full" as const,
  description:
    "Build production backend services using TypeScript, SQL, APIs, observability, tests, and reliable distributed-system engineering practices."
};

const persistedEvaluation: PersistedJobEvaluation = {
  evaluationId: "1f2c149a-e4e7-4437-8691-b5fb1c725a37",
  userId: "google:user",
  jobId: "lever:backend-123",
  resumeHash: "resume-hash",
  jobContentHash: "job-hash",
  createdAt: 1,
  expiresAt: 2,
  job: returnedJob,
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
    env: { JOOBLE_API_KEY: "test-key" } as Env,
    latestUserText: "Find backend jobs",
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

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubJooble() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        jobs: [returnedJob]
      })
    )
  );
}

describe("searchJobs persisted evaluations", () => {
  it("evaluates matches only through the server context", async () => {
    stubJooble();
    const evaluateJob = vi.fn(async () => persistedEvaluation);
    const tools = createJobsTools(
      context({
        getResumeProfile: async () => ({}) as ResumeProfile,
        evaluateJob
      })
    );

    const result = await tools.searchJobs.execute!(
      { keywords: "backend engineer", evaluateMatches: true },
      { toolCallId: "search", messages: [] }
    );

    expect(evaluateJob).toHaveBeenCalledOnce();
    expect(evaluateJob).toHaveBeenCalledWith(
      expect.objectContaining({
        title: returnedJob.title,
        link: returnedJob.link,
        descriptionStatus: "snippet"
      })
    );
    expect(result).toMatchObject({
      ok: true,
      data: {
        evaluations: [
          {
            evaluationId: persistedEvaluation.evaluationId,
            status: "evaluated"
          }
        ]
      }
    });
  });

  it("does not evaluate when evaluateMatches is false", async () => {
    stubJooble();
    const evaluateJob = vi.fn(async () => persistedEvaluation);
    const tools = createJobsTools(
      context({
        getResumeProfile: async () => ({}) as ResumeProfile,
        evaluateJob
      })
    );

    const result = await tools.searchJobs.execute!(
      { keywords: "backend engineer", evaluateMatches: false },
      { toolCallId: "search", messages: [] }
    );

    expect(evaluateJob).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true });
    expect((result as { data?: unknown }).data).not.toHaveProperty(
      "evaluations"
    );
  });

  it("returns unavailable without manufacturing a Skip when no resume is saved", async () => {
    stubJooble();
    const evaluateJob = vi.fn();
    const tools = createJobsTools(
      context({ getResumeProfile: async () => null, evaluateJob })
    );

    const result = await tools.searchJobs.execute!(
      { keywords: "backend engineer", evaluateMatches: true },
      { toolCallId: "search", messages: [] }
    );

    expect(evaluateJob).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: true,
      data: {
        evaluations: [],
        evaluationStatus: {
          status: "unavailable"
        }
      }
    });
    expect(
      (result as { data: { evaluationStatus: object } }).data.evaluationStatus
    ).not.toHaveProperty("fallbackDecision");
  });
});
