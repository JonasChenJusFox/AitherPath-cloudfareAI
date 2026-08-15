import { parseJobPostingUrl } from "./postingResolver";

export type JobCardStatus =
  | "evaluated"
  | "insufficient_job_content"
  | "unavailable"
  | "not_evaluated";

export type JobCardRecommendation =
  | "recommended"
  | "skip"
  | "unavailable"
  | "not_evaluated";

export type JobResultCard = {
  title: string;
  company: string;
  location: string;
  source?: string;
  viewUrl?: string;
  applyUrl?: string;
  evaluationId?: string;
  status: JobCardStatus;
  score: number | null;
  recommendation: JobCardRecommendation;
  reason?: string;
  matchedSkills: string[];
  missingSkills: string[];
};

export type ParsedJobToolResult = {
  cards: JobResultCard[];
  summaryReason?: string;
};

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : undefined;
}

function asString(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asStringArray(value: unknown) {
  return Array.isArray(value)
    ? value
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter(Boolean)
    : [];
}

function jobKey(value: UnknownRecord) {
  const link = asString(value.link);
  if (link) return `link:${link}`;
  return [
    asString(value.title)?.toLowerCase(),
    asString(value.company)?.toLowerCase(),
    asString(value.location)?.toLowerCase()
  ].join("|");
}

function officialApplyUrl(...values: unknown[]) {
  for (const value of values) {
    const candidate = asString(value);
    if (!candidate) continue;
    try {
      return parseJobPostingUrl(candidate).applyUrl;
    } catch {
      // Search-provider redirects and arbitrary URLs are never application
      // actions. Only the fixed Lever/Greenhouse allowlist is accepted.
    }
  }
  return undefined;
}

function normalizeStatus(value: unknown): JobCardStatus {
  if (value === "evaluated") return "evaluated";
  if (value === "insufficient_job_content") {
    return "insufficient_job_content";
  }
  if (value === "unavailable" || value === "failed") return "unavailable";
  return "not_evaluated";
}

function unwrapToolData(output: unknown) {
  const envelope = asRecord(output);
  if (!envelope) return undefined;
  if (envelope.ok === false) return undefined;
  return asRecord(envelope.data) || envelope;
}

function parseCard(
  evaluationValue: unknown,
  fallbackJobValue?: unknown,
  fallbackStatusValue?: unknown
): JobResultCard | undefined {
  const evaluation = asRecord(evaluationValue) || {};
  const job =
    asRecord(evaluation.job) || asRecord(fallbackJobValue) || evaluation;
  const title = asString(job.title);
  if (!title) return undefined;

  const normalizedStatus = normalizeStatus(
    evaluation.status || fallbackStatusValue
  );
  const rawScore = evaluation.score;
  const score =
    normalizedStatus === "evaluated" &&
    typeof rawScore === "number" &&
    Number.isFinite(rawScore)
      ? rawScore
      : null;
  // A legacy or malformed record must never turn "evaluated + no score" into
  // a Skip recommendation. Treat it as unavailable and invite re-evaluation.
  const status: JobCardStatus =
    normalizedStatus === "evaluated" && score === null
      ? "unavailable"
      : normalizedStatus;
  const recommendation: JobCardRecommendation =
    status === "evaluated"
      ? score !== null && score > 80
        ? "recommended"
        : "skip"
      : status === "not_evaluated"
        ? "not_evaluated"
        : "unavailable";
  const viewUrl =
    asString(evaluation.hostedUrl) ||
    asString(job.hostedUrl) ||
    asString(job.link) ||
    asString(evaluation.applyUrl);

  return {
    title,
    company: asString(job.company) || "Unknown company",
    location: asString(job.location) || "Location not provided",
    source: asString(job.source),
    viewUrl,
    applyUrl: officialApplyUrl(
      evaluation.applyUrl,
      job.applyUrl,
      evaluation.hostedUrl,
      job.hostedUrl,
      job.link
    ),
    evaluationId: asString(evaluation.evaluationId),
    status,
    score,
    recommendation,
    reason: asString(evaluation.reason),
    matchedSkills: asStringArray(evaluation.matchedSkills),
    missingSkills: asStringArray(evaluation.missingSkills)
  };
}

export function parseJobToolResult(
  toolName: string,
  output: unknown,
  input?: unknown
): ParsedJobToolResult | null {
  if (toolName !== "searchJobs" && toolName !== "evaluateJobMatch") {
    return null;
  }
  const data = unwrapToolData(output);
  if (!data) return { cards: [] };

  if (toolName === "evaluateJobMatch") {
    const card = parseCard(data, input);
    return { cards: card ? [card] : [], summaryReason: asString(data.reason) };
  }

  const jobs = Array.isArray(data.jobs)
    ? data.jobs.map(asRecord).filter((job): job is UnknownRecord => !!job)
    : [];
  const evaluations = Array.isArray(data.evaluations)
    ? data.evaluations
        .map(asRecord)
        .filter((evaluation): evaluation is UnknownRecord => !!evaluation)
    : [];
  const evaluationsByJob = new Map<string, UnknownRecord>();
  for (const evaluation of evaluations) {
    const job = asRecord(evaluation.job);
    if (job) evaluationsByJob.set(jobKey(job), evaluation);
  }
  const evaluationStatus = asRecord(data.evaluationStatus);
  const fallbackStatus = evaluationStatus?.status;

  return {
    cards: jobs
      .map((job) =>
        parseCard(evaluationsByJob.get(jobKey(job)), job, fallbackStatus)
      )
      .filter((card): card is JobResultCard => !!card),
    summaryReason: asString(evaluationStatus?.reason)
  };
}

export function recommendedApplicationPrompt(card: JobResultCard) {
  if (!card.evaluationId || !card.applyUrl) return null;
  // Do not include the ATS URL here: a recommendation is authorized only by
  // its opaque server evaluation ID. Including the URL would make the intent
  // router classify this user click as the scoreless direct-entry path.
  return `Apply to the recommended job "${card.title}" at "${card.company}" using server evaluationId ${card.evaluationId}.`;
}

export function directApplicationPrompt(card: JobResultCard) {
  return card.applyUrl ? `Apply to ${card.applyUrl}` : null;
}

export function jobEvaluationPrompt(card: JobResultCard) {
  if (!card.viewUrl) return null;
  return `Evaluate this job against my saved resume using the complete job description before recommending an application: ${card.title} at ${card.company}. Job URL: ${card.viewUrl}`;
}
