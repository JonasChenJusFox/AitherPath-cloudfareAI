import { describe, expect, it } from "vitest";
import { buildApplicantProfile, profileValue } from "./profile";
import type { MemoryEntry } from "../agent/types";
import type { ResumeProfile } from "../resume/types";

const resume: ResumeProfile = {
  name: "Ada Lovelace",
  skills: [{ name: "TypeScript" }, { name: "Cloudflare Workers" }],
  projects: [],
  education: [
    {
      school: "Example University",
      degree: "MS",
      field: "Computer Science",
      endDate: "2026"
    }
  ],
  experience: [
    {
      company: "AitherPath",
      title: "Backend Engineer",
      description: "Built APIs",
      technologies: ["TypeScript"],
      startDate: "2024-01",
      endDate: "2026-06"
    }
  ]
};

function memory(key: string, value: string): MemoryEntry {
  return { key, value, createdAt: 1, updatedAt: 1 };
}

describe("application applicant profile", () => {
  it("exposes education and current employment from the structured resume", () => {
    const profile = buildApplicantProfile(resume, []);

    expect(profileValue(profile, "education.school")).toBe(
      "Example University"
    );
    expect(profileValue(profile, "education.degree")).toBe("MS");
    expect(profileValue(profile, "education.field")).toBe("Computer Science");
    expect(profileValue(profile, "work.currentCompany")).toBe("AitherPath");
    expect(profileValue(profile, "work.currentTitle")).toBe("Backend Engineer");
    expect(profileValue(profile, "work.startDate")).toBe("2024-01");
    expect(profileValue(profile, "work.endDate")).toBe("2026-06");
    expect(profileValue(profile, "resume.skills")).toBe(
      "TypeScript, Cloudflare Workers"
    );
  });

  it("uses only dedicated exact keys for sensitive demographics", () => {
    const profile = buildApplicantProfile(resume, [
      memory("profile:summary", "I identify as non-binary"),
      memory("profile:demographics:gender", "Non-binary")
    ]);

    expect(profileValue(profile, "demographics.gender")).toBe("Non-binary");
    expect(profileValue(profile, "demographics.raceEthnicity")).toBeUndefined();
  });

  it("does not infer a favorite language from resume skills", () => {
    const profile = buildApplicantProfile(resume, []);

    expect(
      profileValue(profile, "preferences.favoriteProgrammingLanguage")
    ).toBeUndefined();
  });

  it("uses an explicit reusable availability date without deriving one", () => {
    expect(
      profileValue(buildApplicantProfile(resume, []), "work.availableDate")
    ).toBeUndefined();
    expect(
      profileValue(
        buildApplicantProfile(resume, [
          memory("profile:work:available_date", "2026-09-01")
        ]),
        "work.availableDate"
      )
    ).toBe("2026-09-01");
  });
});
