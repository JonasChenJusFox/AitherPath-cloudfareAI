import { describe, expect, it } from "vitest";
import {
  APPLY_SCORE_THRESHOLD,
  decisionForScore,
  evaluateJobMatch
} from "./evaluation";

describe("resume job evaluation", () => {
  it("keeps the Apply gate strictly above 80", () => {
    expect(APPLY_SCORE_THRESHOLD).toBe(80);
    expect(decisionForScore(80)).toBe("skip");
    expect(decisionForScore(80.01)).toBe("apply");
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
        description: "Spring Boot and distributed systems"
      }
    );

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
        description: "Java, Spring Boot, SQL, and React"
      }
    );

    expect(evaluation.score).toBeGreaterThan(80);
    expect(evaluation.decision).toBe("apply");
  });
});
