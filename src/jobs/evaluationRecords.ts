import type { ResumeProfile } from "../resume/types";
import {
  APPLY_SCORE_THRESHOLD,
  type JobEvaluation,
  type JobEvaluationStatus
} from "./evaluation";

export const JOB_EVALUATION_TTL_MS = 24 * 60 * 60 * 1000;

export type PersistedJobEvaluation = JobEvaluation & {
  evaluationId: string;
  userId: string;
  jobId: string;
  resumeHash: string;
  jobContentHash: string;
  hostedUrl?: string;
  applyUrl?: string;
  createdAt: number;
  expiresAt: number;
};

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => [key, stableValue(nested)])
  );
}

export async function sha256Hex(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(stableValue(value)));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function resumeProfileHash(profile: ResumeProfile) {
  return sha256Hex(profile);
}

/** Bind the evaluation to both parsed facts and the exact attached PDF. */
export function resumeVersionHash(
  profile: ResumeProfile,
  resumeFileHash?: string
) {
  return resumeFileHash
    ? sha256Hex({ profile, resumeFileHash })
    : resumeProfileHash(profile);
}

export function isPersistedEvaluationFresh(
  evaluation: Pick<PersistedJobEvaluation, "createdAt" | "expiresAt">,
  now = Date.now()
) {
  return evaluation.createdAt <= now && evaluation.expiresAt > now;
}

export type RecommendedEvaluationProblem =
  | "wrong_owner"
  | "not_recommended"
  | "expired"
  | "resume_changed"
  | "job_changed"
  | "url_changed";

/**
 * Pure authorization policy for the recommended application entry point.
 * The browser, model, and client are not trusted to supply any of these
 * values; the caller must load them from server-owned records first.
 */
export function recommendedEvaluationProblem(
  evaluation: PersistedJobEvaluation,
  current: {
    userId: string;
    resumeHash: string;
    jobContentHash: string;
    canonicalApplyUrl: string;
    now?: number;
  }
): RecommendedEvaluationProblem | null {
  if (evaluation.userId !== current.userId) return "wrong_owner";
  if (
    evaluation.status !== "evaluated" ||
    evaluation.decision !== "apply" ||
    evaluation.score === null ||
    evaluation.score <= APPLY_SCORE_THRESHOLD
  ) {
    return "not_recommended";
  }
  if (!isPersistedEvaluationFresh(evaluation, current.now)) return "expired";
  if (evaluation.resumeHash !== current.resumeHash) return "resume_changed";
  if (evaluation.jobContentHash !== current.jobContentHash)
    return "job_changed";
  if (evaluation.applyUrl !== current.canonicalApplyUrl) return "url_changed";
  return null;
}

export function unavailableEvaluation(
  status: Exclude<JobEvaluationStatus, "evaluated">,
  reason: string
): Pick<
  JobEvaluation,
  | "status"
  | "score"
  | "decision"
  | "matchedSkills"
  | "missingSkills"
  | "reason"
  | "evidence"
> {
  return {
    status,
    score: null,
    decision: "unavailable",
    matchedSkills: [],
    missingSkills: [],
    reason,
    evidence: []
  };
}
