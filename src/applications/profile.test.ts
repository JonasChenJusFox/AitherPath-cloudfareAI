import { describe, expect, it } from "vitest";
import {
  buildApplicantProfile,
  profileValue,
  structuredLocationParts
} from "./profile";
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

  it("derives only high-confidence components from an explicit resume location", () => {
    expect(structuredLocationParts("New York, NY 10001, USA")).toEqual({
      city: "New York",
      region: "NY",
      postalCode: "10001",
      country: "USA"
    });
    expect(structuredLocationParts("Greater New York Area")).toEqual({});

    const profile = buildApplicantProfile(
      { ...resume, location: "New York, NY 10001, USA" },
      []
    );
    expect(profile.contact).toMatchObject({
      location: "New York, NY 10001, USA",
      city: "New York",
      region: "NY",
      postalCode: "10001",
      country: "USA"
    });
    expect(profile.contact.address).toBeUndefined();
  });

  it("prefers exact saved address components and recognizes zip aliases", () => {
    const profile = buildApplicantProfile(
      { ...resume, location: "New York, NY 10001, USA" },
      [
        memory("profile:city", "Brooklyn"),
        memory("profile:zipcode", "11201"),
        memory("profile:address_line_2", "Apartment 4B"),
        memory("profile:country", "United States")
      ]
    );

    expect(profile.contact).toMatchObject({
      city: "Brooklyn",
      postalCode: "11201",
      addressLine2: "Apartment 4B",
      country: "United States"
    });
  });
});
