import { tool } from "ai";
import { z } from "zod";
import {
  normalizeProviderJobUrl,
  type ProviderApplicationRequest
} from "../../jobs/providerApplication";
import { trustedProviderApplicationRequest } from "../intentRouter";
import {
  parseJobPostingUrl,
  type ParsedJobPostingUrl
} from "../../jobs/postingResolver";
import { safeToolExecution } from "../toolErrors";
import type { AgentToolContext } from "../types";

export const recommendedApplicationSchema = z
  .object({
    evaluationId: z.uuid()
  })
  .strict();

export const directApplicationSchema = z
  .object({
    jobUrl: z.url().superRefine((url, refinement) => {
      try {
        parseJobPostingUrl(url);
      } catch {
        refinement.addIssue({
          code: "custom",
          message: "Use an official HTTPS Lever or Greenhouse job-posting URL."
        });
      }
    })
  })
  .strict();

export const providerApplicationSchema = z
  .object({
    source: z.enum(["jooble", "linkedin"]),
    jobUrl: z.url()
  })
  .strict()
  .superRefine((input, refinement) => {
    try {
      normalizeProviderJobUrl(input.source, input.jobUrl);
    } catch {
      refinement.addIssue({
        code: "custom",
        message: "Use the exact LinkedIn or Jooble job-detail URL."
      });
    }
  });

const runSchema = z.object({ runId: z.uuid() }).strict();
const answerSchema = z
  .object({
    runId: z.uuid(),
    answers: z
      .record(
        z.string().trim().min(1).max(200),
        z.string().trim().min(1).max(5000)
      )
      .refine(
        (answers) => Object.keys(answers).length > 0,
        "At least one answer is required."
      )
      .refine(
        (answers) => Object.keys(answers).length <= 50,
        "At most 50 answers can be sent at once."
      )
  })
  .strict();
const approvalSchema = z
  .object({
    runId: z.uuid(),
    approvalToken: z.uuid(),
    approved: z.boolean()
  })
  .strict();

const DIRECT_APPLICATION_INTENT =
  /(?:\bapply(?:ing)?\b|\bfill(?:ing)?(?:\s+(?:in|out))?\b|申请|投递|填写)/iu;
const MESSAGE_URL = /https:\/\/[^\s<>"'`]+/giu;

function postingIdentity(posting: ParsedJobPostingUrl) {
  return `${posting.ats}:${posting.region}:${posting.companySite}:${posting.postingId}`;
}

function trimUrlPunctuation(url: string) {
  return url.replace(/[),.;!?\]}]+$/u, "");
}

function supportedUrlsInMessage(message: string) {
  return [...message.matchAll(MESSAGE_URL)].flatMap((match) => {
    const candidate = trimUrlPunctuation(match[0]);
    try {
      return [{ raw: candidate, parsed: parseJobPostingUrl(candidate) }];
    } catch {
      return [];
    }
  });
}

function isCanonicalApplyUrl(raw: string, parsed: ParsedJobPostingUrl) {
  const url = new URL(raw);
  if (url.search) return false;
  const pathname = url.pathname.replace(/\/$/u, "");
  const normalized = `${url.origin}${pathname}${url.hash}`;
  return (
    normalized === parsed.applyUrl ||
    (pathname.endsWith("/apply") && url.hash === "")
  );
}

/**
 * Authorizes the direct-fill path from server-owned conversation state, never
 * from a model-supplied boolean. The requested URL must identify the same
 * allowlisted ATS posting that appeared in the latest user message.
 */
export function hasTrustedDirectApplicationIntent(
  latestUserText: string,
  requestedJobUrl: string
) {
  let requested: ParsedJobPostingUrl;
  try {
    requested = parseJobPostingUrl(requestedJobUrl);
  } catch {
    return false;
  }

  const supportedUrls = supportedUrlsInMessage(latestUserText);
  // An apply verb next to multiple postings is ambiguous. Ask the user to
  // choose one instead of allowing the model to select a URL on their behalf.
  if (supportedUrls.length !== 1) return false;
  const matching = supportedUrls.find(
    ({ parsed }) => postingIdentity(parsed) === postingIdentity(requested)
  );
  if (!matching) return false;

  const intentText = latestUserText.replace(MESSAGE_URL, " ");
  if (DIRECT_APPLICATION_INTENT.test(intentText)) return true;

  const trimmedMessage = latestUserText.trim();
  return (
    supportedUrls.length === 1 &&
    trimmedMessage === matching.raw &&
    isCanonicalApplyUrl(matching.raw, matching.parsed)
  );
}

export function hasTrustedRecommendedApplicationIntent(latestUserText: string) {
  const intentText = latestUserText.replace(MESSAGE_URL, " ");
  return DIRECT_APPLICATION_INTENT.test(intentText);
}

function hasTrustedProviderApplicationIntent(
  latestUserText: string,
  request: ProviderApplicationRequest
) {
  const trusted = trustedProviderApplicationRequest(latestUserText);
  if (!trusted || trusted.source !== request.source) return false;
  try {
    return (
      normalizeProviderJobUrl(trusted.source, trusted.jobUrl) ===
      normalizeProviderJobUrl(request.source, request.jobUrl)
    );
  } catch {
    return false;
  }
}

export function createApplicationTools(context: AgentToolContext) {
  return {
    startRecommendedApplicationDraft: tool({
      description:
        "Start a durable application draft from a server-persisted recommendation. Pass only the evaluationId returned by an evaluated match. The server owns and verifies the job URL, resume version, content hash, freshness, and score strictly above 80; never supply or invent a score.",
      inputSchema: recommendedApplicationSchema,
      execute: async ({ evaluationId }) =>
        safeToolExecution(async () => {
          if (!hasTrustedRecommendedApplicationIntent(context.latestUserText)) {
            return {
              started: false,
              reason:
                "Recommended application requires an explicit apply/fill request in the latest user message."
            };
          }
          if (!context.startRecommendedApplicationWorkflow) {
            return {
              started: false,
              reason: "Application Workflow is not configured."
            };
          }
          const started =
            await context.startRecommendedApplicationWorkflow(evaluationId);
          return {
            started: true,
            ...started,
            shadowMode: true,
            message:
              "The draft is running and will pause before final submission."
          };
        }, "The application draft could not be started.")
    }),
    startDirectApplicationDraft: tool({
      description:
        "Start a shadow-mode draft for an explicit user-directed official Lever or Greenhouse application URL. This direct path does not require a job evaluation or match score. Use it only when the latest user message explicitly asks to apply/fill that same URL, or consists solely of its canonical apply URL. It still pauses for missing answers, verification, and final submission approval.",
      inputSchema: directApplicationSchema,
      execute: async ({ jobUrl }) =>
        safeToolExecution(async () => {
          const posting = parseJobPostingUrl(jobUrl);
          if (
            !hasTrustedDirectApplicationIntent(context.latestUserText, jobUrl)
          ) {
            return {
              started: false,
              reason:
                "Direct application requires an explicit apply/fill request containing this same supported ATS URL."
            };
          }
          if (!context.startDirectApplicationWorkflow) {
            return {
              started: false,
              reason: "Application Workflow is not configured."
            };
          }
          const started = await context.startDirectApplicationWorkflow(
            posting.applyUrl
          );
          return {
            started: true,
            ...started,
            shadowMode: true,
            message:
              "The direct draft is running and will pause before final submission."
          };
        }, "The direct application draft could not be started.")
    }),
    startProviderApplicationDraft: tool({
      description:
        "Resolve one explicit LinkedIn or Jooble result to a supported official application page and start its shadow-mode Auto Apply draft. The latest user message must be the exact one-job action generated by the result card.",
      inputSchema: providerApplicationSchema,
      execute: async ({ source, jobUrl }) =>
        safeToolExecution(async () => {
          if (
            !hasTrustedProviderApplicationIntent(context.latestUserText, {
              source,
              jobUrl
            })
          ) {
            return {
              started: false,
              reason:
                "Provider Auto Apply requires an explicit action from this exact result card."
            };
          }
          if (!context.startProviderApplicationWorkflow) {
            return {
              started: false,
              reason: "Provider Auto Apply is not configured."
            };
          }
          const started = await context.startProviderApplicationWorkflow(
            source,
            jobUrl
          );
          return {
            started: true,
            ...started,
            shadowMode: true,
            message:
              "The provider link was verified and the draft is running. It will pause before final submission."
          };
        }, "The provider application link could not be prepared for Auto Apply.")
    }),
    getApplicationStatus: tool({
      description:
        "Read an existing application draft's current page, missing fields, errors, and whether final approval is required. Call this only with the runId returned by a successful recommended, direct, or provider start call; a job URL or evaluationId is not a runId.",
      inputSchema: runSchema,
      execute: async ({ runId }) =>
        safeToolExecution(async () => {
          const detail = await context.getApplicationStatus?.(runId);
          return detail || { found: false, runId };
        }, "The application status could not be loaded.")
    }),
    answerApplicationFields: tool({
      description:
        "Resume a paused application with answers explicitly supplied by the user. Field IDs must come from getApplicationStatus. Never invent legal, demographic, sponsorship, salary, or screening answers.",
      inputSchema: answerSchema,
      execute: async ({ runId, answers }) =>
        safeToolExecution(async () => {
          if (!context.answerApplication) {
            return {
              accepted: false,
              reason: "Application Workflow is not configured."
            };
          }
          return context.answerApplication(runId, answers);
        }, "The confirmed application answers could not be saved.")
    }),
    approveApplicationSubmission: tool({
      description:
        "Approve or decline the one-time final Submit action. This changes external state and requires the server approval preview. Use only the token from getApplicationStatus.",
      inputSchema: approvalSchema,
      needsApproval: true,
      execute: async ({ runId, approvalToken, approved }) =>
        safeToolExecution(async () => {
          if (!context.approveApplication) {
            return {
              accepted: false,
              reason: "Application Workflow is not configured."
            };
          }
          return context.approveApplication(runId, approvalToken, approved);
        }, "The final application decision could not be recorded.")
    }),
    cancelApplicationDraft: tool({
      description: "Cancel an application draft without submitting it.",
      inputSchema: runSchema,
      execute: async ({ runId }) =>
        safeToolExecution(async () => {
          if (!context.cancelApplication) {
            return {
              cancelled: false,
              reason: "Application Workflow is not configured."
            };
          }
          return context.cancelApplication(runId);
        }, "The application draft could not be cancelled.")
    })
  };
}
