import { describe, expect, it } from "vitest";
import {
  isPersistedEvaluationFresh,
  recommendedEvaluationProblem,
  resumeProfileHash,
  resumeVersionHash,
  type PersistedJobEvaluation,
  unavailableEvaluation
} from "./evaluationRecords";
import type { ResumeProfile } from "../resume/types";

const trustedEvaluation: PersistedJobEvaluation = {
  evaluationId: "a1b2c3d4-e5f6-4789-8abc-def012345678",
  userId: "google:owner",
  jobId: "lever:posting",
  resumeHash: "resume-v1",
  jobContentHash: "job-v1",
  hostedUrl: "https://jobs.lever.co/acme/posting",
  applyUrl: "https://jobs.lever.co/acme/posting/apply",
  createdAt: 1_000,
  expiresAt: 3_000,
  job: {
    title: "Backend Engineer",
    company: "Acme",
    location: "Remote",
    link: "https://jobs.lever.co/acme/posting",
    source: "jooble",
    description: "A complete job description",
    descriptionStatus: "full"
  },
  status: "evaluated",
  score: 81,
  decision: "apply",
  matchedSkills: [],
  missingSkills: [],
  reason: "Strong match",
  evidence: []
};

const currentEvaluationContext = {
  userId: "google:owner",
  resumeHash: "resume-v1",
  jobContentHash: "job-v1",
  canonicalApplyUrl: "https://jobs.lever.co/acme/posting/apply",
  now: 2_000
};

describe("persisted job evaluation records", () => {
  it("binds identical parsed facts to the exact uploaded PDF version", async () => {
    const profile: ResumeProfile = {
      name: "Ada Lovelace",
      skills: [],
      projects: [],
      education: [],
      experience: []
    };

    expect(await resumeVersionHash(profile, "pdf-hash-a")).not.toBe(
      await resumeVersionHash(profile, "pdf-hash-b")
    );
    expect(await resumeVersionHash(profile)).toBe(
      await resumeProfileHash(profile)
    );
  });

  it("keeps insufficient job content distinct from a zero-score Skip", () => {
    expect(
      unavailableEvaluation(
        "insufficient_job_content",
        "The complete job description could not be resolved."
      )
    ).toEqual({
      status: "insufficient_job_content",
      score: null,
      decision: "unavailable",
      matchedSkills: [],
      missingSkills: [],
      reason: "The complete job description could not be resolved.",
      evidence: []
    });
  });

  it("treats an evaluation as fresh only inside its server TTL", () => {
    const now = 10_000;
    expect(
      isPersistedEvaluationFresh(
        { createdAt: now - 1_000, expiresAt: now + 1_000 },
        now
      )
    ).toBe(true);
    expect(
      isPersistedEvaluationFresh(
        { createdAt: now - 2_000, expiresAt: now },
        now
      )
    ).toBe(false);
    expect(
      isPersistedEvaluationFresh(
        { createdAt: now + 1, expiresAt: now + 1_000 },
        now
      )
    ).toBe(false);
  });

  it("authorizes only a fresh server recommendation strictly above 80", () => {
    expect(
      recommendedEvaluationProblem(trustedEvaluation, currentEvaluationContext)
    ).toBeNull();
    expect(
      recommendedEvaluationProblem(
        { ...trustedEvaluation, score: 80, decision: "skip" },
        currentEvaluationContext
      )
    ).toBe("not_recommended");
    expect(
      recommendedEvaluationProblem(
        { ...trustedEvaluation, score: 79, decision: "skip" },
        currentEvaluationContext
      )
    ).toBe("not_recommended");
  });

  it.each([
    ["wrong_owner", { userId: "google:other" }],
    ["expired", { now: 3_000 }],
    ["resume_changed", { resumeHash: "resume-v2" }],
    ["job_changed", { jobContentHash: "job-v2" }],
    [
      "url_changed",
      { canonicalApplyUrl: "https://jobs.lever.co/acme/other/apply" }
    ]
  ] as const)(
    "rejects a %s recommended evaluation binding",
    (issue, change) => {
      expect(
        recommendedEvaluationProblem(trustedEvaluation, {
          ...currentEvaluationContext,
          ...change
        })
      ).toBe(issue);
    }
  );
});
