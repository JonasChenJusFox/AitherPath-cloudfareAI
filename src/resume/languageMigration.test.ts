import { describe, expect, it, vi } from "vitest";
import type { ResumeProfile } from "./types";
import {
  CURRENT_RESUME_LANGUAGE_ANALYSIS_VERSION,
  ResumeLanguageMigrationTimeoutError,
  awaitResumeMigrationOperation,
  hasMatchingResumeMigrationIdentity,
  mergeMigratedResumeLanguages,
  needsResumeLanguageMigration,
  resumeLanguageAnalysisVersionForProfile,
  resumePdfDataUrl,
  sha256ArrayBufferHex
} from "./languageMigration";

function profile(overrides: Partial<ResumeProfile> = {}): ResumeProfile {
  return {
    naturalLanguages: [],
    skills: [],
    projects: [],
    education: [],
    experience: [],
    ...overrides
  };
}

describe("legacy resume language migration", () => {
  it("requires an exact stable identity before merging claims from a legacy PDF", () => {
    expect(
      hasMatchingResumeMigrationIdentity(
        profile({ email: "Candidate@Example.com" }),
        profile({ email: " candidate@example.com " })
      )
    ).toBe(true);
    expect(
      hasMatchingResumeMigrationIdentity(
        profile({ email: "first@example.com" }),
        profile({ email: "second@example.com" })
      )
    ).toBe(false);

    expect(
      hasMatchingResumeMigrationIdentity(
        profile({ name: "José Chen", phone: "+1 (212) 555-0100" }),
        profile({ name: "Jose  Chen", phone: "1-212-555-0100" })
      )
    ).toBe(true);
    expect(
      hasMatchingResumeMigrationIdentity(
        profile({
          name: "Jonas Chen",
          links: { linkedin: "https://www.linkedin.com/in/jonas/?trk=resume" }
        }),
        profile({
          name: "Jonas Chen",
          links: { linkedin: "linkedin.com/in/jonas" }
        })
      )
    ).toBe(true);
    expect(
      hasMatchingResumeMigrationIdentity(
        profile({ name: "Jonas Chen", phone: "2125550100" }),
        profile({ name: "Jonas Chen", phone: "6465550100" })
      )
    ).toBe(false);
    expect(
      hasMatchingResumeMigrationIdentity(
        profile({ name: "Jonas Chen" }),
        profile({ name: "Jonas Chen" })
      )
    ).toBe(false);
    expect(
      hasMatchingResumeMigrationIdentity(
        profile({ name: "Jonas Chen", links: { linkedin: "example.com/me" } }),
        profile({ name: "Jonas Chen", links: { linkedin: "example.com/me" } })
      )
    ).toBe(false);
  });

  it("marks only profiles that contain an explicit language analysis", () => {
    expect(
      resumeLanguageAnalysisVersionForProfile(
        profile({ naturalLanguages: undefined })
      )
    ).toBe(0);
    expect(resumeLanguageAnalysisVersionForProfile(profile())).toBe(
      CURRENT_RESUME_LANGUAGE_ANALYSIS_VERSION
    );
    expect(
      resumeLanguageAnalysisVersionForProfile(
        profile({ naturalLanguages: [{ name: "English" }] })
      )
    ).toBe(CURRENT_RESUME_LANGUAGE_ANALYSIS_VERSION);
  });

  it("migrates only an unversioned empty analysis without a strict skill fallback", () => {
    expect(needsResumeLanguageMigration(profile(), 0)).toBe(true);
    expect(
      needsResumeLanguageMigration(
        profile({ skills: [{ name: "English" }] }),
        0
      )
    ).toBe(false);
    expect(
      needsResumeLanguageMigration(
        profile({ naturalLanguages: [{ name: "English" }] }),
        0
      )
    ).toBe(false);
    expect(
      needsResumeLanguageMigration(profile({ naturalLanguages: undefined }), 0)
    ).toBe(true);
    expect(
      needsResumeLanguageMigration(
        profile({
          naturalLanguages: undefined,
          skills: [{ name: "English" }]
        }),
        0
      )
    ).toBe(true);
    expect(
      needsResumeLanguageMigration(
        profile(),
        CURRENT_RESUME_LANGUAGE_ANALYSIS_VERSION
      )
    ).toBe(false);
  });

  it("merges only recognized parsed languages without replacing other facts", () => {
    const current = profile({
      name: "Jonas Chen",
      summary: "Existing reviewed summary",
      skills: [{ name: "TypeScript" }]
    });
    const migrated = mergeMigratedResumeLanguages(
      current,
      profile({
        name: "Wrong replacement name",
        summary: "Wrong replacement summary",
        naturalLanguages: [
          {
            name: "English",
            proficiency: "Native",
            evidence: "Unneeded model-generated evidence"
          },
          { name: "English Literature" },
          { name: "Java" }
        ]
      })
    );

    expect(migrated).toEqual({
      ...current,
      naturalLanguages: [{ name: "English", proficiency: "Native" }]
    });
  });

  it("uses only exact language skills when the reparsed structured list is empty", () => {
    expect(
      mergeMigratedResumeLanguages(
        profile(),
        profile({
          skills: [
            { name: "Mandarin" },
            { name: "Java" },
            { name: "English Literature" }
          ]
        })
      ).naturalLanguages
    ).toEqual([{ name: "Mandarin" }]);
  });

  it("keeps a successful empty reparse empty instead of inventing a claim", () => {
    expect(
      mergeMigratedResumeLanguages(
        profile({ name: "No language claim" }),
        profile({ skills: [{ name: "TypeScript" }] })
      ).naturalLanguages
    ).toEqual([]);
  });

  it("encodes stored PDF bytes without relying on an unbounded spread", () => {
    expect(resumePdfDataUrl(Uint8Array.from([37, 80, 68, 70]).buffer)).toBe(
      "data:application/pdf;base64,JVBERg=="
    );
  });

  it("bounds asynchronous storage operations and hashes the exact PDF bytes", async () => {
    const expiredOperation = vi.fn(async () => "should not start");
    await expect(
      awaitResumeMigrationOperation(expiredOperation, 0)
    ).rejects.toBeInstanceOf(ResumeLanguageMigrationTimeoutError);
    expect(expiredOperation).not.toHaveBeenCalled();
    await expect(
      awaitResumeMigrationOperation(
        () => new Promise<never>(() => undefined),
        1
      )
    ).rejects.toBeInstanceOf(ResumeLanguageMigrationTimeoutError);
    await expect(
      sha256ArrayBufferHex(Uint8Array.from([37, 80, 68, 70]).buffer)
    ).resolves.toBe(
      "315d429b7714cedb6ad04ac31240145257692630457f3c88253c5beceac76027"
    );
  });
});
