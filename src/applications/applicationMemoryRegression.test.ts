import { describe, expect, it } from "vitest";
import type { MemoryEntry } from "../agent/types";
import type { ResumeProfile } from "../resume/types";
import { deterministicFieldMapping } from "./fieldMapper";
import { buildApplicantProfile, profileValue } from "./profile";
import {
  normalizeApplicationQuestion,
  selectSavedAnswer
} from "./savedAnswers";
import type {
  CanonicalProfileKey,
  FormFieldDescriptor,
  SavedAnswerCandidate
} from "./types";

function field(
  label: string,
  input: Partial<FormFieldDescriptor> = {}
): FormFieldDescriptor {
  return {
    fieldId: "field-1",
    tag: "input",
    label,
    required: true,
    locatorHint: "#field-1",
    ...input
  };
}

function memory(key: string, value: string): MemoryEntry {
  return { key, value, createdAt: 1, updatedAt: 1 };
}

function blankResume(input: Partial<ResumeProfile> = {}): ResumeProfile {
  return {
    skills: [],
    projects: [],
    education: [],
    experience: [],
    ...input
  };
}

function answer(
  question: string,
  value: string,
  canonicalKey: CanonicalProfileKey | null,
  input: Partial<SavedAnswerCandidate> = {}
): SavedAnswerCandidate {
  return {
    answerId: `answer-${value}`,
    canonicalKey,
    question,
    normalizedQuestion: normalizeApplicationQuestion(question),
    value,
    sensitive:
      canonicalKey?.startsWith("demographics.") === true ||
      canonicalKey === "work.authorization" ||
      canonicalKey === "work.requiresSponsorship" ||
      canonicalKey === "work.salary",
    userConfirmed: true,
    reusable: true,
    createdAt: 1,
    updatedAt: 1,
    ...input
  };
}

describe("application memory regressions", () => {
  it("maps school dates before the broader school-name rule", () => {
    expect(
      deterministicFieldMapping(field("School start date"))?.canonicalKey
    ).toBe("education.startDate");
    expect(
      deterministicFieldMapping(field("School end date"))?.canonicalKey
    ).toBe("education.endDate");
  });

  it("uses verified account profile facts ahead of older resume facts", () => {
    const profile = buildApplicantProfile(
      blankResume({
        education: [
          {
            school: "Resume University",
            degree: "MS",
            field: "Computer Science",
            startDate: "2024",
            endDate: "2026"
          }
        ],
        experience: [
          {
            company: "Resume Company",
            title: "Backend Engineer",
            description: "Built APIs",
            technologies: ["TypeScript"]
          }
        ]
      }),
      [
        memory("profile:education:school", "Verified University"),
        memory("profile:work:current_company", "Verified Company")
      ]
    );

    expect(profileValue(profile, "education.school")).toBe(
      "Verified University"
    );
    expect(profileValue(profile, "education.startDate")).toBe("2024");
    expect(profileValue(profile, "education.endDate")).toBe("2026");
    expect(profileValue(profile, "work.currentCompany")).toBe(
      "Verified Company"
    );
    expect(profileValue(profile, "work.currentTitle")).toBe("Backend Engineer");
  });

  it("uses the newest exact verified profile value and ignores broad summaries", () => {
    const profile = buildApplicantProfile(
      blankResume({
        name: "Resume Name",
        email: "resume@example.com",
        phone: "+1 555 000 0000"
      }),
      [
        memory("profile:summary", "My email might be summary@example.com"),
        {
          ...memory("profile:email", "old@example.com"),
          updatedAt: 10
        },
        {
          ...memory("profile:email", "verified@example.com"),
          updatedAt: 20
        },
        memory("profile:name", "Verified Name")
      ]
    );

    expect(profileValue(profile, "identity.fullName")).toBe("Verified Name");
    expect(profileValue(profile, "contact.email")).toBe("verified@example.com");
    expect(profileValue(profile, "contact.phone")).toBe("+1 555 000 0000");
  });

  it("falls back to dedicated memory keys when the resume lacks those fields", () => {
    const profile = buildApplicantProfile(blankResume(), [
      memory("profile:education:school", "Saved University"),
      memory("profile:education:degree", "BS"),
      memory("profile:work:current_company", "Saved Company"),
      memory("profile:work:current_title", "Software Engineer")
    ]);

    expect(profileValue(profile, "education.school")).toBe("Saved University");
    expect(profileValue(profile, "education.degree")).toBe("BS");
    expect(profileValue(profile, "work.currentCompany")).toBe("Saved Company");
    expect(profileValue(profile, "work.currentTitle")).toBe(
      "Software Engineer"
    );
  });

  it("reads exact legal, compensation, and demographic keys written after HITL", () => {
    const profile = buildApplicantProfile(blankResume(), [
      memory("profile:work:authorization", "Yes"),
      memory("profile:work:requires_sponsorship", "No"),
      memory("profile:work:salary", "$120,000"),
      memory("profile:demographics:gender", "Non-binary"),
      memory("profile:demographics:race_ethnicity", "Asian"),
      memory("profile:demographics:disability_status", "No"),
      memory("profile:demographics:veteran_status", "Not a veteran")
    ]);

    expect(profileValue(profile, "work.authorization")).toBe("Yes");
    expect(profileValue(profile, "work.requiresSponsorship")).toBe("No");
    expect(profileValue(profile, "work.salary")).toBe("$120,000");
    expect(profileValue(profile, "demographics.gender")).toBe("Non-binary");
    expect(profileValue(profile, "demographics.raceEthnicity")).toBe("Asian");
    expect(profileValue(profile, "demographics.disabilityStatus")).toBe("No");
    expect(profileValue(profile, "demographics.veteranStatus")).toBe(
      "Not a veteran"
    );
  });

  it("reuses sensitive answers only for the exact canonical key", () => {
    const older = answer(
      "Do you have a disability?",
      "Prefer not to say",
      "demographics.disabilityStatus",
      { updatedAt: 10 }
    );
    const newest = answer(
      "Please select your disability status",
      "No",
      "demographics.disabilityStatus",
      { updatedAt: 20 }
    );

    expect(
      selectSavedAnswer(
        field("Voluntary disability self-identification"),
        "demographics.disabilityStatus",
        [older, newest]
      )?.value
    ).toBe("No");
    expect(
      selectSavedAnswer(field("Veteran status"), "demographics.veteranStatus", [
        { ...newest, similarity: 1 }
      ])
    ).toBeUndefined();
  });

  it("never semantically reuses a sensitive candidate with no target key", () => {
    const candidate = answer(
      "What is your gender identity?",
      "Non-binary",
      "demographics.gender",
      { similarity: 0.99 }
    );

    expect(
      selectSavedAnswer(field("Tell us something about yourself"), null, [
        candidate
      ])
    ).toBeUndefined();
  });

  it("honors the semantic threshold for confirmed reusable open answers", () => {
    const atThreshold = answer(
      "Why do you enjoy backend engineering?",
      "I enjoy designing reliable APIs and distributed systems.",
      null,
      { similarity: 0.88 }
    );
    const belowThreshold = answer(
      "Why do you enjoy backend engineering?",
      "I enjoy designing reliable APIs and distributed systems.",
      null,
      { similarity: 0.879 }
    );
    const target = field("What motivates you to work on backend systems?");

    expect(selectSavedAnswer(target, null, [atThreshold])?.value).toContain(
      "reliable APIs"
    );
    expect(selectSavedAnswer(target, null, [belowThreshold])).toBeUndefined();
  });

  it("does not reuse an answer unless the user confirmed reusable storage", () => {
    const unconfirmed = {
      ...answer(
        "Why do you enjoy backend engineering?",
        "I enjoy reliable systems.",
        null,
        { similarity: 0.99 }
      ),
      userConfirmed: false,
      reusable: false
    } as unknown as SavedAnswerCandidate;

    expect(
      selectSavedAnswer(field("Why do you enjoy backend work?"), null, [
        unconfirmed
      ])
    ).toBeUndefined();
  });
});
