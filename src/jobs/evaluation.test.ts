import { describe, expect, it } from "vitest";
import {
  APPLY_SCORE_THRESHOLD,
  assessJobContent,
  decisionForScore,
  evaluateJobMatch,
  unavailableJobEvaluation
} from "./evaluation";

const completeBackendDescription = [
  "Build and maintain production backend services used by customers around the world.",
  "The engineer will design APIs, review code, monitor reliability, and improve distributed systems.",
  "The role requires Java, Spring Boot, SQL, testing, and clear collaboration with product partners.",
  "Experience operating cloud applications and troubleshooting performance issues is strongly preferred."
].join(" ");

describe("resume job evaluation", () => {
  it("keeps the Apply gate strictly above 80", () => {
    expect(APPLY_SCORE_THRESHOLD).toBe(80);
    expect(decisionForScore(80)).toBe("skip");
    expect(decisionForScore(81)).toBe("apply");
  });

  it("marks a missing job description as unavailable instead of a low-score Skip", async () => {
    const evaluation = await evaluateJobMatch(
      {} as Env,
      "test-user",
      {
        skills: [{ name: "Java" }],
        projects: [],
        education: [],
        experience: []
      },
      {
        title: "Java Engineer",
        company: "Example",
        location: "Remote",
        link: "https://example.com/job",
        source: "jooble"
      }
    );

    expect(evaluation).toMatchObject({
      status: "insufficient_job_content",
      score: null,
      decision: "unavailable"
    });
    expect(evaluation.reason).toContain("full posting");
  });

  it("detects a truncated provider snippet", () => {
    const assessment = assessJobContent({
      title: "Java Engineer",
      company: "Example",
      location: "Remote",
      link: "https://example.com/job",
      source: "jooble",
      description:
        "Join our backend team to build reliable Java services, improve APIs, and collaborate with product partners on customer-facing systems. Read more"
    });

    expect(assessment.sufficient).toBe(false);
    expect(assessment.reason).toContain("truncated");
  });

  it("constructs failed evaluations without manufacturing a score", () => {
    const evaluation = unavailableJobEvaluation(
      {
        title: "Java Engineer",
        company: "Example",
        location: "Remote",
        link: "https://example.com/job",
        source: "jooble",
        description: completeBackendDescription
      },
      "failed",
      "The evaluation provider failed."
    );

    expect(evaluation).toMatchObject({
      status: "failed",
      score: null,
      decision: "unavailable"
    });
  });

  it("returns a skip reason when the resume is not a strong match", async () => {
    const evaluation = await evaluateJobMatch(
      {} as Env,
      "test-user",
      {
        summary: "Student learning design",
        skills: [{ name: "Figma" }],
        projects: [],
        education: [],
        experience: []
      },
      {
        title: "Senior Java Backend Engineer",
        company: "Example",
        location: "Remote",
        link: "https://example.com/job",
        source: "jooble",
        description: completeBackendDescription
      }
    );

    expect(evaluation.status).toBe("evaluated");
    expect(evaluation.decision).toBe("skip");
    expect(evaluation.reason).toContain(
      "at or below the required 80-point threshold"
    );
  });

  it("does not dilute core skill matches across a long skill inventory", async () => {
    const evaluation = await evaluateJobMatch(
      {} as Env,
      "test-user",
      {
        location: "New York",
        skills: [
          { name: "Java" },
          { name: "Spring Boot" },
          { name: "SQL" },
          { name: "React" },
          { name: "Python" },
          { name: "Docker" }
        ],
        projects: [],
        education: [],
        experience: [
          {
            company: "Previous Employer",
            title: "Software Engineer",
            description: "Backend development",
            technologies: ["Java"]
          }
        ]
      },
      {
        title: "Java Backend Engineer",
        company: "Example",
        location: "New York, NY",
        link: "https://example.com/job",
        source: "jooble",
        description: `${completeBackendDescription} The primary stack also includes React for internal tools.`
      }
    );

    expect(evaluation.status).toBe("evaluated");
    expect(evaluation.score).toBeGreaterThan(80);
    expect(evaluation.decision).toBe("apply");
  });
});
