import type { JobSummary } from "./types";
import { retrieveResumeContext } from "../resume/rag";
import type { ResumeProfile } from "../resume/types";

export type JobEvaluationStatus =
  | "evaluated"
  | "insufficient_job_content"
  | "failed";

export type JobEvaluationDecision = "apply" | "skip" | "unavailable";

export type JobEvaluation = {
  job: JobSummary;
  status: JobEvaluationStatus;
  score: number | null;
  decision: JobEvaluationDecision;
  matchedSkills: string[];
  missingSkills: string[];
  reason: string;
  evidence: string[];
};

export type JobContentAssessment = {
  sufficient: boolean;
  text: string;
  characterCount: number;
  wordCount: number;
  reason?: string;
};

// The matching score is a recommendation signal, not an automatic application
// decision. Keep the required threshold at 80, but avoid penalizing a resume
// for listing many unrelated skills when the role matches its core skills.
export const APPLY_SCORE_THRESHOLD = 80;

// Search-provider snippets are not complete job descriptions. Requiring both
// a modest word count and character count prevents a title, teaser, or a few
// keywords from being presented as a meaningful resume match score.
export const MIN_JOB_DESCRIPTION_CHARACTERS = 180;
export const MIN_JOB_DESCRIPTION_WORDS = 30;

export function decisionForScore(score: number): "apply" | "skip" {
  return score > APPLY_SCORE_THRESHOLD ? "apply" : "skip";
}

function jobDescriptionText(value: string | undefined) {
  return (value || "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

export function assessJobContent(job: JobSummary): JobContentAssessment {
  const text = jobDescriptionText(job.description);
  const wordCount = text ? text.split(/\s+/).filter(Boolean).length : 0;
  const characterCount = text.length;
  const hasExplicitTruncationMarker =
    /(?:\[\s*truncated\s*\]|\b(?:read|show)\s+more)\s*$/i.test(text) ||
    (/(?:\.\.\.|…)\s*$/.test(text) &&
      (wordCount < MIN_JOB_DESCRIPTION_WORDS * 2 ||
        characterCount < MIN_JOB_DESCRIPTION_CHARACTERS * 2));

  if (!text) {
    return {
      sufficient: false,
      text,
      characterCount,
      wordCount,
      reason: "The complete job description is missing."
    };
  }

  if (hasExplicitTruncationMarker) {
    return {
      sufficient: false,
      text,
      characterCount,
      wordCount,
      reason: "The available job description appears to be truncated."
    };
  }

  if (
    characterCount < MIN_JOB_DESCRIPTION_CHARACTERS ||
    wordCount < MIN_JOB_DESCRIPTION_WORDS
  ) {
    return {
      sufficient: false,
      text,
      characterCount,
      wordCount,
      reason:
        "The available job description is too short for a reliable resume match."
    };
  }

  return { sufficient: true, text, characterCount, wordCount };
}

export function unavailableJobEvaluation(
  job: JobSummary,
  status: Exclude<JobEvaluationStatus, "evaluated">,
  reason: string
): JobEvaluation {
  return {
    job,
    status,
    score: null,
    decision: "unavailable",
    matchedSkills: [],
    missingSkills: [],
    reason,
    evidence: []
  };
}

function normalize(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9+#.]+/g, " ")
    .trim();
}

function tokens(value: string) {
  return new Set(
    normalize(value)
      .split(/\s+/)
      .filter((token) => token.length > 1)
  );
}

function containsPhrase(text: string, phrase: string) {
  return normalize(text).includes(normalize(phrase));
}

export async function evaluateJobMatch(
  env: Env,
  ownerName: string,
  profile: ResumeProfile,
  job: JobSummary
): Promise<JobEvaluation> {
  const content = assessJobContent(job);
  if (!content.sufficient) {
    return unavailableJobEvaluation(
      job,
      "insufficient_job_content",
      `${content.reason} Resolve the full posting before calculating a score.`
    );
  }

  const jobText = [job.title, job.company, job.location, content.text].join(
    ". "
  );
  const profileSkills = profile.skills
    .map((skill) => skill.name)
    .filter(Boolean);
  const matchedSkills = profileSkills.filter((skill) =>
    containsPhrase(jobText, skill)
  );
  const missingSkills = profileSkills
    .filter((skill) => !containsPhrase(jobText, skill))
    .slice(0, 8);
  const semanticContext = await retrieveResumeContext(
    env,
    ownerName,
    jobText,
    8
  ).catch(() => []);
  const evidence = semanticContext.slice(0, 4).map((chunk) => chunk.text);

  const jobTokens = tokens(jobText);
  const resumeText = [
    profile.summary || "",
    ...profileSkills,
    ...profile.projects.flatMap((project) => [
      project.name,
      project.description,
      ...project.technologies
    ]),
    ...profile.experience.flatMap((experience) => [
      experience.title,
      experience.description,
      ...experience.technologies
    ]),
    ...profile.education.flatMap((education) => [
      education.degree || "",
      education.field || ""
    ])
  ].join(" ");
  const resumeTokens = tokens(resumeText);
  const overlap = [...jobTokens].filter((token) =>
    resumeTokens.has(token)
  ).length;
  const keywordCoverage = jobTokens.size ? overlap / jobTokens.size : 0;
  // A resume often contains a broad skill inventory while a job description
  // mentions only a few of those skills. Cap the denominator so matching three
  // or four core skills can still produce a strong score.
  const coreSkillCount = Math.min(profileSkills.length, 4);
  const skillScore = profileSkills.length
    ? Math.min(60, Math.round((matchedSkills.length / coreSkillCount) * 60))
    : 0;
  const titleScore =
    matchedSkills.length > 0 || keywordCoverage >= 0.15 ? 15 : 0;
  const experienceScore = profile.experience.length > 0 ? 10 : 0;
  const locationScore =
    !profile.location ||
    !job.location ||
    containsPhrase(job.location, profile.location)
      ? 10
      : 0;
  const evidenceScore = evidence.length > 0 ? 5 : 0;
  const score = Math.min(
    100,
    skillScore + titleScore + experienceScore + locationScore + evidenceScore
  );
  const decision = decisionForScore(score);
  const reason =
    decision === "apply"
      ? `Apply recommended: the resume matches the role strongly (${score}/100) with ${matchedSkills.length} matching skill(s).`
      : `Skip recommended: the calculated match is ${score}/100, at or below the required ${APPLY_SCORE_THRESHOLD}-point threshold.`;

  return {
    job,
    status: "evaluated",
    score,
    decision,
    matchedSkills,
    missingSkills,
    reason,
    evidence
  };
}
