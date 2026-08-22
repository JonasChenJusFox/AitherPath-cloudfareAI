import type { MemoryEntry } from "../agent/types";
import type { ApplicantProfile, CanonicalProfileKey } from "./types";
import type { ResumeProfile } from "../resume/types";

const EXPLICIT_PERMANENT_PROFILE_KEYS = new Set<CanonicalProfileKey>([
  "work.authorization",
  "work.requiresSponsorship",
  "work.salary",
  "work.remotePreference",
  "work.availableDate",
  "preferences.favoriteProgrammingLanguage",
  "preferences.favoriteProgrammingLanguageReason",
  "demographics.gender",
  "demographics.raceEthnicity",
  "demographics.disabilityStatus",
  "demographics.veteranStatus"
]);

/**
 * These fields are populated only from dedicated permanent-memory keys. They
 * are never inferred from a resume, summary, name, or fuzzy memory match.
 */
export function isExplicitPermanentProfileKey(key: CanonicalProfileKey | null) {
  return Boolean(key && EXPLICIT_PERMANENT_PROFILE_KEYS.has(key));
}

function exactMemoryValue(memories: MemoryEntry[], keys: string[]) {
  const expected = new Set(keys.map((key) => key.toLowerCase()));
  return memories
    .filter((memory) => expected.has(memory.key.toLowerCase()))
    .sort((left, right) => right.updatedAt - left.updatedAt)[0]?.value;
}

function splitName(fullName?: string) {
  const parts = (fullName || "").trim().split(/\s+/).filter(Boolean);
  return {
    firstName: parts[0],
    lastName: parts.length > 1 ? parts.slice(1).join(" ") : undefined
  };
}

const COMMON_COUNTRY_NAMES = new Set(
  [
    "australia",
    "canada",
    "china",
    "france",
    "germany",
    "india",
    "ireland",
    "japan",
    "netherlands",
    "singapore",
    "spain",
    "sweden",
    "switzerland",
    "united kingdom",
    "uk",
    "united states",
    "united states of america",
    "usa",
    "us"
  ].map((value) => value.toLowerCase())
);

/**
 * Derive only high-confidence address components from an explicit resume
 * location such as "New York, NY 10001, USA". A street address is never
 * guessed from a general location string.
 */
export function structuredLocationParts(location?: string) {
  const parts = (location || "")
    .split(",")
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const result: {
    city?: string;
    region?: string;
    postalCode?: string;
    country?: string;
  } = {};
  if (parts.length < 2 || parts.some((part) => part.length > 100)) {
    return result;
  }

  const remaining = [...parts];
  const possibleCountry = remaining.at(-1)!;
  if (COMMON_COUNTRY_NAMES.has(possibleCountry.toLowerCase())) {
    result.country = possibleCountry;
    remaining.pop();
  }
  const regionPostal = remaining
    .at(-1)
    ?.match(/^([A-Z]{2,3})(?:\s+([A-Z0-9][A-Z0-9 -]{2,11}))?$/);
  if (regionPostal) {
    result.region = regionPostal[1];
    if (regionPostal[2]) result.postalCode = regionPostal[2].trim();
    remaining.pop();
  }
  if (remaining.length === 1) result.city = remaining[0];
  return result;
}

export function buildApplicantProfile(
  resume: ResumeProfile,
  memories: MemoryEntry[],
  resumeFile?: ApplicantProfile["resumeFile"]
): ApplicantProfile {
  // Dedicated profile keys are explicit, user-verified account facts. They
  // intentionally override resume facts, which may be older. Broad profile
  // summaries and fuzzy memory matches never participate in factual filling.
  const fullName = exactMemoryValue(memories, ["profile:name"]) || resume.name;
  const names = splitName(fullName);
  // Resume parsing preserves document order. The first education and
  // experience records are therefore the safest non-inferred primary values.
  const primaryEducation = resume.education[0];
  const primaryExperience = resume.experience[0];
  const savedLocation =
    exactMemoryValue(memories, ["profile:location"]) || resume.location;
  const locationParts = structuredLocationParts(savedLocation);
  return {
    identity: { fullName, ...names },
    contact: {
      email: exactMemoryValue(memories, ["profile:email"]) || resume.email,
      phone:
        exactMemoryValue(memories, ["profile:phone", "profile:telephone"]) ||
        resume.phone,
      location: savedLocation,
      address: exactMemoryValue(memories, ["profile:address"]),
      addressLine2: exactMemoryValue(memories, [
        "profile:address_line_2",
        "profile:address2"
      ]),
      city: exactMemoryValue(memories, ["profile:city"]) || locationParts.city,
      region:
        exactMemoryValue(memories, ["profile:region", "profile:state"]) ||
        locationParts.region,
      postalCode:
        exactMemoryValue(memories, [
          "profile:postal_code",
          "profile:postal",
          "profile:zip_code",
          "profile:zipcode",
          "profile:zip"
        ]) || locationParts.postalCode,
      country:
        exactMemoryValue(memories, ["profile:country"]) || locationParts.country
    },
    links: {
      linkedin:
        exactMemoryValue(memories, ["profile:linkedin"]) ||
        resume.links?.linkedin,
      github:
        exactMemoryValue(memories, ["profile:github"]) || resume.links?.github,
      portfolio:
        exactMemoryValue(memories, ["profile:portfolio", "profile:website"]) ||
        resume.links?.portfolio
    },
    education: {
      school:
        exactMemoryValue(memories, ["profile:education:school"]) ||
        primaryEducation?.school,
      degree:
        exactMemoryValue(memories, ["profile:education:degree"]) ||
        primaryEducation?.degree,
      field:
        exactMemoryValue(memories, ["profile:education:field"]) ||
        primaryEducation?.field,
      startDate:
        exactMemoryValue(memories, ["profile:education:start_date"]) ||
        primaryEducation?.startDate,
      endDate:
        exactMemoryValue(memories, ["profile:education:end_date"]) ||
        primaryEducation?.endDate
    },
    work: {
      currentCompany:
        exactMemoryValue(memories, ["profile:work:current_company"]) ||
        primaryExperience?.company,
      currentTitle:
        exactMemoryValue(memories, ["profile:work:current_title"]) ||
        primaryExperience?.title,
      description: primaryExperience?.description,
      startDate:
        exactMemoryValue(memories, ["profile:work:start_date"]) ||
        primaryExperience?.startDate,
      endDate:
        exactMemoryValue(memories, ["profile:work:end_date"]) ||
        primaryExperience?.endDate,
      availableDate: exactMemoryValue(memories, [
        "profile:work:available_date"
      ]),
      // Legal and compensation answers must use dedicated keys written from
      // an explicit user answer; broad preference/summary matching is unsafe.
      authorization: exactMemoryValue(memories, ["profile:work:authorization"]),
      requiresSponsorship: exactMemoryValue(memories, [
        "profile:work:requires_sponsorship"
      ]),
      salary: exactMemoryValue(memories, [
        "profile:work:salary",
        // Retain compatibility with memories written by earlier deployments.
        "profile:work:salary_expectation"
      ]),
      remotePreference: exactMemoryValue(memories, [
        "profile:work:remote_preference"
      ])
    },
    preferences: {
      favoriteProgrammingLanguage: exactMemoryValue(memories, [
        "profile:preference:favorite_programming_language",
        "profile:favorite_programming_language"
      ]),
      favoriteProgrammingLanguageReason: exactMemoryValue(memories, [
        "profile:preference:favorite_programming_language_reason",
        "profile:favorite_programming_language_reason"
      ])
    },
    // These are deliberately exact-key only. Never derive sensitive identity
    // values from a profile summary, resume wording, name, or another answer.
    demographics: {
      gender: exactMemoryValue(memories, ["profile:demographics:gender"]),
      raceEthnicity: exactMemoryValue(memories, [
        "profile:demographics:race_ethnicity"
      ]),
      disabilityStatus: exactMemoryValue(memories, [
        "profile:demographics:disability_status"
      ]),
      veteranStatus: exactMemoryValue(memories, [
        "profile:demographics:veteran_status"
      ])
    },
    resumeFile,
    resume
  };
}

export function profileValue(
  profile: ApplicantProfile,
  key: CanonicalProfileKey | null
) {
  if (!key) return undefined;
  if (key === "resume.skills") {
    const skills = profile.resume.skills
      .map((skill) => skill.name.trim())
      .filter(Boolean);
    return skills.length > 0 ? skills.join(", ") : undefined;
  }
  if (key === "resume.file") {
    return profile.resumeFile ? "__aitherpath_resume_file__" : undefined;
  }
  const [group, field] = key.split(".");
  const candidate = (profile as unknown as Record<string, unknown>)[group];
  if (!candidate || typeof candidate !== "object") return undefined;
  const value = (candidate as Record<string, unknown>)[field];
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
