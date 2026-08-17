import { describe, expect, it } from "vitest";
import { resumeChunks } from "./rag";
import { normalizeResumeProfile } from "./schema";

describe("structured resume arrays", () => {
  it("preserves factual work dates and includes them in value-retrieval chunks", () => {
    const profile = normalizeResumeProfile({
      skills: [{ name: " TypeScript " }],
      projects: [],
      education: [
        {
          school: "Example University",
          startDate: "2020-09",
          endDate: "2024-05"
        }
      ],
      experience: [
        {
          company: " Example Inc. ",
          title: "Backend Engineer",
          description: "Built APIs",
          technologies: [" TypeScript "],
          startDate: "2024-06",
          endDate: "2026-08"
        }
      ]
    });

    expect(profile.experience[0]).toMatchObject({
      company: "Example Inc.",
      startDate: "2024-06",
      endDate: "2026-08"
    });
    expect(profile.skills[0]?.name).toBe("TypeScript");

    const chunks = resumeChunks(profile);
    expect(chunks.find((chunk) => chunk.kind === "experience")?.text).toContain(
      "2024-06 to 2026-08"
    );
    expect(chunks.find((chunk) => chunk.kind === "education")?.text).toContain(
      "2020-09 to 2024-05"
    );
  });
});
