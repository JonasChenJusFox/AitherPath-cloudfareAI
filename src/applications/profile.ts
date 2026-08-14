import type { MemoryEntry } from "../agent/types";
import type { ApplicantProfile, CanonicalProfileKey } from "./types";
import type { ResumeProfile } from "../resume/types";

function memoryValue(memories: MemoryEntry[], patterns: RegExp[]) {
  return memories.find((memory) =>
    patterns.some((pattern) => pattern.test(memory.key))
  )?.value;
}

function splitName(fullName?: string) {
  const parts = (fullName || "").trim().split(/\s+/).filter(Boolean);
  return {
    firstName: parts[0],
    lastName: parts.length > 1 ? parts.slice(1).join(" ") : undefined
  };
}

export function buildApplicantProfile(
  resume: ResumeProfile,
  memories: MemoryEntry[],
  resumeFile?: ApplicantProfile["resumeFile"]
): ApplicantProfile {
  const fullName = resume.name || memoryValue(memories, [/^profile:name$/i]);
  const names = splitName(fullName);
  return {
    identity: { fullName, ...names },
    contact: {
      email: resume.email || memoryValue(memories, [/^profile:email$/i]),
      phone:
        resume.phone || memoryValue(memories, [/^profile:(phone|telephone)$/i]),
      location:
        resume.location || memoryValue(memories, [/^profile:location$/i]),
      address: memoryValue(memories, [/^profile:address$/i]),
      city: memoryValue(memories, [/^profile:city$/i]),
      region: memoryValue(memories, [/^profile:(region|state)$/i]),
      postalCode: memoryValue(memories, [/^profile:(postal|zip)/i])
    },
    links: {
      linkedin:
        resume.links?.linkedin ||
        memoryValue(memories, [/^profile:linkedin$/i]),
      github:
        resume.links?.github || memoryValue(memories, [/^profile:github$/i]),
      portfolio:
        resume.links?.portfolio ||
        memoryValue(memories, [/^profile:(portfolio|website)$/i])
    },
    work: {
      authorization: memoryValue(memories, [/work.?authorization/i]),
      requiresSponsorship: memoryValue(memories, [/sponsorship/i]),
      salary: memoryValue(memories, [/salary/i]),
      remotePreference: memoryValue(memories, [/remote/i])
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
