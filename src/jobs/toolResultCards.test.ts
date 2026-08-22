import { describe, expect, it } from "vitest";
import {
  autoApplicationPrompt,
  directApplicationPrompt,
  jobEvaluationPrompt,
  parseJobToolResult,
  recommendedApplicationPrompt
} from "./toolResultCards";

const officialApplyUrl =
  "https://jobs.lever.co/example/9f765bc8-0f31-4e11-a72f-02c39d4d9035/apply";
const job = {
  title: "Backend Engineer",
  company: "Example",
  location: "Remote",
  link: officialApplyUrl,
  source: "jooble"
};

function evaluation(overrides: Record<string, unknown> = {}) {
  return {
    evaluationId: "1f2c149a-e4e7-4437-8691-b5fb1c725a37",
    job,
    applyUrl: officialApplyUrl,
    status: "evaluated",
    score: 92,
    reason: "Strong match",
    matchedSkills: ["TypeScript"],
    missingSkills: [],
    ...overrides
  };
}

describe("parseJobToolResult", () => {
  it("renders an evaluated score above 80 as a persisted recommendation", () => {
    const parsed = parseJobToolResult("evaluateJobMatch", {
      ok: true,
      data: evaluation()
    });
    const card = parsed?.cards[0];

    expect(card).toMatchObject({
      status: "evaluated",
      score: 92,
      recommendation: "recommended"
    });
    expect(recommendedApplicationPrompt(card!)).toContain(
      "evaluationId 1f2c149a-e4e7-4437-8691-b5fb1c725a37"
    );
    expect(recommendedApplicationPrompt(card!)).not.toContain(officialApplyUrl);
    expect(recommendedApplicationPrompt(card!)).toContain("Backend Engineer");
  });

  it("keeps an evaluated score at or below 80 as skip while allowing direct apply", () => {
    const parsed = parseJobToolResult("evaluateJobMatch", {
      ok: true,
      data: evaluation({ score: 80, decision: "skip" })
    });
    const card = parsed?.cards[0];

    expect(card).toMatchObject({
      status: "evaluated",
      score: 80,
      recommendation: "skip"
    });
    expect(directApplicationPrompt(card!)).toBe(`Apply to ${officialApplyUrl}`);
  });

  it.each(["unavailable", "insufficient_job_content", "failed"])(
    "never presents a zero score for %s results",
    (status) => {
      const parsed = parseJobToolResult("evaluateJobMatch", {
        ok: true,
        data: evaluation({ status, score: 0, evaluationId: null })
      });
      const card = parsed?.cards[0];

      expect(card?.score).toBeNull();
      expect(card?.recommendation).toBe("unavailable");
      expect(directApplicationPrompt(card!)).toBe(
        `Apply to ${officialApplyUrl}`
      );
    }
  );

  it("treats a malformed evaluated record without a score as unavailable", () => {
    const parsed = parseJobToolResult("evaluateJobMatch", {
      ok: true,
      data: evaluation({ status: "evaluated", score: null })
    });

    expect(parsed?.cards[0]).toMatchObject({
      status: "unavailable",
      score: null,
      recommendation: "unavailable"
    });
  });

  it("offers match evaluation and direct apply for an unevaluated search result", () => {
    const parsed = parseJobToolResult("searchJobs", {
      ok: true,
      data: { jobs: [job], providers: [] }
    });
    const card = parsed?.cards[0];

    expect(card).toMatchObject({
      status: "not_evaluated",
      score: null,
      recommendation: "not_evaluated"
    });
    expect(jobEvaluationPrompt(card!)).toContain(job.link);
    expect(directApplicationPrompt(card!)).toBe(`Apply to ${officialApplyUrl}`);
  });

  it("matches persisted search evaluations to their jobs", () => {
    const parsed = parseJobToolResult("searchJobs", {
      ok: true,
      data: { jobs: [job], evaluations: [evaluation()] }
    });

    expect(parsed?.cards[0]).toMatchObject({
      evaluationId: "1f2c149a-e4e7-4437-8691-b5fb1c725a37",
      score: 92,
      recommendation: "recommended"
    });
  });

  it("does not attach an evaluation to a duplicate-titled provider listing with a different URL", () => {
    const first = {
      ...job,
      link: "https://jooble.org/jdp/first"
    };
    const second = {
      ...job,
      link: "https://jooble.org/jdp/second"
    };
    const parsed = parseJobToolResult("searchJobs", {
      ok: true,
      data: {
        jobs: [first, second],
        evaluations: [evaluation({ job: first })]
      }
    });

    expect(parsed?.cards[0].evaluationId).toBe(
      "1f2c149a-e4e7-4437-8691-b5fb1c725a37"
    );
    expect(parsed?.cards[1]).toMatchObject({
      evaluationId: undefined,
      status: "not_evaluated"
    });
  });

  it("matches an official provider result after the evaluation canonicalizes its URL", () => {
    const searchedJob = {
      ...job,
      link: "https://jobs.lever.co/example/9f765bc8-0f31-4e11-a72f-02c39d4d9035/apply?source=jooble"
    };
    const persistedEvaluation = evaluation({
      job: {
        ...job,
        link: "https://jobs.lever.co/example/9f765bc8-0f31-4e11-a72f-02c39d4d9035"
      }
    });
    const parsed = parseJobToolResult("searchJobs", {
      ok: true,
      data: { jobs: [searchedJob], evaluations: [persistedEvaluation] }
    });

    expect(parsed?.cards[0]).toMatchObject({
      evaluationId: "1f2c149a-e4e7-4437-8691-b5fb1c725a37",
      recommendation: "recommended",
      applyUrl: officialApplyUrl
    });
  });

  it("does not turn provider redirects into direct application actions", () => {
    const parsed = parseJobToolResult("searchJobs", {
      ok: true,
      data: {
        jobs: [
          {
            ...job,
            link: "https://jooble.org/jdp/123456"
          }
        ]
      }
    });
    const card = parsed?.cards[0];

    expect(card?.applyUrl).toBeUndefined();
    expect(directApplicationPrompt(card!)).toBeNull();
    expect(jobEvaluationPrompt(card!)).toContain("jooble.org/jdp/123456");
    expect(autoApplicationPrompt(card!)).toContain(
      "Start Auto Apply for this exact jooble job"
    );
    expect(autoApplicationPrompt(card!)).toContain(
      "https://jooble.org/jdp/123456"
    );
  });

  it("uses the existing low-latency path when Auto Apply has an official URL", () => {
    const parsed = parseJobToolResult("searchJobs", {
      ok: true,
      data: { jobs: [job] }
    });

    expect(autoApplicationPrompt(parsed!.cards[0])).toBe(
      `Apply to ${officialApplyUrl}`
    );
  });

  it("does not expose an unsafe provider URL as a clickable job detail", () => {
    const parsed = parseJobToolResult("searchJobs", {
      ok: true,
      data: {
        jobs: [{ ...job, link: "javascript:alert(1)" }]
      }
    });

    expect(parsed?.cards[0].viewUrl).toBeUndefined();
    expect(autoApplicationPrompt(parsed!.cards[0])).toBeNull();
  });

  it("uses tool input to label an unavailable single-job evaluation", () => {
    const parsed = parseJobToolResult(
      "evaluateJobMatch",
      {
        ok: true,
        data: {
          evaluationId: null,
          status: "unavailable",
          score: null,
          reason: "No resume profile is saved yet."
        }
      },
      job
    );

    expect(parsed?.cards[0]).toMatchObject({
      title: "Backend Engineer",
      status: "unavailable",
      score: null
    });
  });
});
