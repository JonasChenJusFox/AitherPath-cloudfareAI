import {
  canonicalNaturalLanguageName,
  strictNaturalLanguagesFromSkills,
  structuredNaturalLanguageClaims
} from "./naturalLanguages";
import type { ResumeNaturalLanguage, ResumeProfile } from "./types";

export const CURRENT_RESUME_LANGUAGE_ANALYSIS_VERSION = 1;

export function resumeLanguageAnalysisVersionForProfile(
  profile: ResumeProfile
) {
  return Array.isArray(profile.naturalLanguages)
    ? CURRENT_RESUME_LANGUAGE_ANALYSIS_VERSION
    : 0;
}

export class ResumeLanguageMigrationTimeoutError extends Error {
  constructor() {
    super("The resume language migration timed out.");
    this.name = "ResumeLanguageMigrationTimeoutError";
  }
}

export async function awaitResumeMigrationOperation<T>(
  operation: () => Promise<T>,
  timeoutMs: number
) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new ResumeLanguageMigrationTimeoutError();
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new ResumeLanguageMigrationTimeoutError()),
      timeoutMs
    );
  });
  try {
    return await Promise.race([operation(), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function sha256ArrayBufferHex(buffer: ArrayBuffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function normalizeIdentityText(value?: string) {
  return value
    ?.normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function normalizeIdentityEmail(value?: string) {
  const email = value?.normalize("NFKC").trim().toLowerCase();
  return email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email : undefined;
}

function normalizeIdentityPhone(value?: string) {
  const digits = value?.normalize("NFKC").replace(/\D/g, "");
  return digits && digits.length >= 7 ? digits : undefined;
}

function normalizeIdentityLink(
  value: string | undefined,
  expectedHost: string
) {
  const candidate = value?.normalize("NFKC").trim();
  if (!candidate) return undefined;
  try {
    const url = new URL(
      /^[a-z][a-z\d+.-]*:\/\//i.test(candidate)
        ? candidate
        : `https://${candidate}`
    );
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    if (host !== expectedHost && !host.endsWith(`.${expectedHost}`)) {
      return undefined;
    }
    const path = url.pathname.replace(/\/+$/, "").toLowerCase();
    return host ? `${host}${path}` : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Legacy profiles and PDFs were not committed as one snapshot. Before copying
 * claims from a reparse, prove that both describe the same applicant using
 * stable contact identity, never summary/skills or fuzzy semantic similarity.
 */
export function hasMatchingResumeMigrationIdentity(
  current: ResumeProfile,
  reparsed: ResumeProfile
) {
  const currentEmail = normalizeIdentityEmail(current.email);
  const reparsedEmail = normalizeIdentityEmail(reparsed.email);
  if (currentEmail && reparsedEmail) return currentEmail === reparsedEmail;

  const currentName = normalizeIdentityText(current.name);
  const reparsedName = normalizeIdentityText(reparsed.name);
  if (!currentName || !reparsedName || currentName !== reparsedName) {
    return false;
  }

  const contacts = [
    [
      normalizeIdentityPhone(current.phone),
      normalizeIdentityPhone(reparsed.phone)
    ],
    [
      normalizeIdentityLink(current.links?.linkedin, "linkedin.com"),
      normalizeIdentityLink(reparsed.links?.linkedin, "linkedin.com")
    ],
    [
      normalizeIdentityLink(current.links?.github, "github.com"),
      normalizeIdentityLink(reparsed.links?.github, "github.com")
    ]
  ].filter(
    (pair): pair is [string, string] => Boolean(pair[0]) && Boolean(pair[1])
  );

  return (
    contacts.length > 0 &&
    contacts.every(
      ([currentValue, reparsedValue]) => currentValue === reparsedValue
    )
  );
}

/**
 * Only profiles written before structured language analysis was versioned are
 * eligible. Once the field exists, a strict language skill gives the mapper a
 * deterministic compatibility path; profiles predating the field still need
 * migration because application startup will not accept an absent analysis.
 */
export function needsResumeLanguageMigration(
  profile: ResumeProfile,
  languageAnalysisVersion: number
) {
  if (languageAnalysisVersion >= CURRENT_RESUME_LANGUAGE_ANALYSIS_VERSION) {
    return false;
  }

  // Profiles saved before naturalLanguages existed have no field at all.
  // They must be reparsed even when an exact language-like skill is present:
  // application startup deliberately rejects an absent analysis instead of
  // treating it as a verified empty list.
  if (!Array.isArray(profile.naturalLanguages)) return true;

  return (
    profile.naturalLanguages.length === 0 &&
    strictNaturalLanguagesFromSkills(
      Array.isArray(profile.skills) ? profile.skills : []
    ).length === 0
  );
}

function recognizedStructuredLanguages(profile: ResumeProfile) {
  return (profile.naturalLanguages || []).flatMap((language) =>
    structuredNaturalLanguageClaims([language]).recognized
      ? [
          {
            name: language.name,
            ...(language.proficiency
              ? { proficiency: language.proficiency }
              : {})
          }
        ]
      : []
  );
}

function strictSkillLanguages(profile: ResumeProfile) {
  const names = strictNaturalLanguagesFromSkills(
    Array.isArray(profile.skills) ? profile.skills : []
  );
  return names.map<ResumeNaturalLanguage>((name) => ({
    name: canonicalNaturalLanguageName(name) || name
  }));
}

/**
 * Preserve every user-visible profile fact except language analysis. Unknown
 * model output is discarded, and skills are used only through the same exact
 * language-alias fallback as the application mapper.
 */
export function mergeMigratedResumeLanguages(
  current: ResumeProfile,
  reparsed: ResumeProfile
): ResumeProfile {
  const structured = recognizedStructuredLanguages(reparsed);
  const naturalLanguages =
    structured.length > 0 ? structured : strictSkillLanguages(reparsed);

  return {
    ...current,
    naturalLanguages
  };
}

export function resumePdfDataUrl(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 32_768;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(
      ...bytes.subarray(offset, offset + chunkSize)
    );
  }
  return `data:application/pdf;base64,${btoa(binary)}`;
}
