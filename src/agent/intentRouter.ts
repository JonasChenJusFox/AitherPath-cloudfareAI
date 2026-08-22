import { parseJobPostingUrl } from "../jobs/postingResolver";
import { normalizeProviderJobUrl } from "../jobs/providerApplication";
import type { JobSource } from "../jobs/types";
import { extractTimeZone } from "./time";

export const AGENT_TOOL_NAMES = [
  "searchJobs",
  "getResumeProfile",
  "saveResumeProfile",
  "evaluateJobMatch",
  "startRecommendedApplicationDraft",
  "startDirectApplicationDraft",
  "startProviderApplicationDraft",
  "getApplicationStatus",
  "answerApplicationFields",
  "approveApplicationSubmission",
  "cancelApplicationDraft",
  "listGmailInbox",
  "sendGmailEmail",
  "scheduleGmailEmail",
  "setDefaultTimeZone",
  "listTodayCalendarEvents",
  "listCalendarEventsByDate",
  "checkCalendarAvailability",
  "createCalendarEvent",
  "searchGoogleContacts",
  "listGoogleContacts",
  "saveSessionMemory",
  "scheduleMeetingWorkflow",
  "getCurrentWeather"
] as const;

export type AgentToolName = (typeof AGENT_TOOL_NAMES)[number];

const SAFE_DEFAULT_TOOL_NAMES: AgentToolName[] = [
  "searchJobs",
  "getResumeProfile",
  "evaluateJobMatch",
  "getApplicationStatus",
  "listGmailInbox",
  "listTodayCalendarEvents",
  "listCalendarEventsByDate",
  "checkCalendarAvailability",
  "searchGoogleContacts",
  "listGoogleContacts",
  "getCurrentWeather"
];

const APPLICATION_START_INTENT =
  /(?:\bapply(?:ing)?\b|\bfill(?:ing)?(?:\s+(?:in|out))?\b|申请|投递|填写)/iu;
const APPLICATION_START_NEGATION =
  /(?:\b(?:do\s+not|don't|dont|never)\b.{0,48}\b(?:apply|fill)\b|(?:不要|别|无需|不用|暂时不要).{0,16}(?:申请|投递|填写))/iu;
const APPLICATION_START_AUTHORIZATION =
  /(?:^\s*(?:(?:please|kindly)\s+)?(?:apply|fill(?:\s+(?:in|out))?|submit\s+(?:the\s+)?application)\b|^\s*(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:apply|fill(?:\s+(?:in|out))?|submit)\b|(?:请|帮我|替我|麻烦|直接|立即|现在).{0,12}(?:申请|投递|填写))/iu;
const APPLICATION_INFORMATIONAL_INTENT =
  /(?:\b(?:should|can|could|would|may)\s+i\b.{0,48}\b(?:apply|fill)\b|\b(?:explain|show|tell|advise|evaluate|review|check|how|why|whether)\b.{0,48}\b(?:apply|fill)\b|(?:我应该|我能否|我能不能|是否|怎么|如何|解释|评估).{0,20}(?:申请|投递|填写))/iu;
const APPLICATION_CONDITIONAL_INTENT =
  /(?:\b(?:only\s+if|if|unless|until|after|before|once|when)\b|(?:只有|如果|除非|等到|之后|以前).{0,24})/iu;
const SUPPORTED_POSTING_URL = /https:\/\/[^\s<>"'`]+/giu;

function trimUrlPunctuation(url: string) {
  return url.replace(/[),.;!?\]}]+$/u, "");
}

function postingUrlCandidates(message: string) {
  return [...message.matchAll(SUPPORTED_POSTING_URL)].map((match) =>
    trimUrlPunctuation(match[0])
  );
}

function supportedPostingUrls(message: string) {
  return postingUrlCandidates(message).flatMap((raw) => {
    try {
      return [{ raw, parsed: parseJobPostingUrl(raw) }];
    } catch {
      return [];
    }
  });
}

function hasSupportedPostingUrl(message: string) {
  return supportedPostingUrls(message).length > 0;
}

function isCanonicalApplyUrl(raw: string, applyUrl: string) {
  const url = new URL(raw);
  if (url.search) return false;
  const pathname = url.pathname.replace(/\/$/u, "");
  return `${url.origin}${pathname}${url.hash}` === applyUrl;
}

export type TrustedDirectApplicationRequest = {
  jobUrl: string;
};

export type TrustedProviderApplicationRequest = {
  source: JobSource;
  jobUrl: string;
};

/** Accept only the exact one-job action emitted by a rendered result card. */
export function trustedProviderApplicationRequest(
  message: string
): TrustedProviderApplicationRequest | null {
  const match =
    /^Start Auto Apply for this exact (jooble|linkedin) job:[\s\S]+ Job URL: (https:\/\/\S+)$/u.exec(
      message.trim()
    );
  if (!match || postingUrlCandidates(message).length !== 1) return null;
  const source = match[1] as JobSource;
  try {
    return {
      source,
      jobUrl: normalizeProviderJobUrl(source, trimUrlPunctuation(match[2]))
    };
  } catch {
    return null;
  }
}

/**
 * Resolves a direct-application request entirely from server-owned user text.
 * Only one allowlisted ATS posting may be present, and a listing URL needs an
 * explicit apply/fill verb. A canonical apply URL may stand alone.
 */
export function trustedDirectApplicationRequest(
  message: string
): TrustedDirectApplicationRequest | null {
  // Even an unrelated second URL makes the instruction ambiguous enough to
  // keep it on the normal model-driven path.
  if (postingUrlCandidates(message).length !== 1) return null;
  const supportedUrls = supportedPostingUrls(message);
  if (supportedUrls.length !== 1) return null;

  const [{ raw, parsed }] = supportedUrls;
  const intentText = message.replace(SUPPORTED_POSTING_URL, " ");
  if (
    !APPLICATION_START_NEGATION.test(intentText) &&
    !APPLICATION_INFORMATIONAL_INTENT.test(intentText) &&
    !APPLICATION_CONDITIONAL_INTENT.test(intentText) &&
    APPLICATION_START_AUTHORIZATION.test(intentText)
  ) {
    return { jobUrl: parsed.applyUrl };
  }

  return message.trim() === raw && isCanonicalApplyUrl(raw, parsed.applyUrl)
    ? { jobUrl: parsed.applyUrl }
    : null;
}

export function selectActiveTools(message: string): AgentToolName[] {
  const text = message.toLowerCase();
  const selected = new Set<AgentToolName>();
  const hasPostingUrl = hasSupportedPostingUrl(message);
  const intentText = message.replace(SUPPORTED_POSTING_URL, " ");
  const directApplicationRequested = trustedDirectApplicationRequest(message);
  const providerApplicationRequested =
    trustedProviderApplicationRequest(message);

  if (directApplicationRequested) {
    // The server fast path owns URL validation and invokes this one tool's
    // existing workflow directly. Do not expose unrelated reads or mutations.
    return ["startDirectApplicationDraft"];
  } else if (providerApplicationRequested) {
    return ["startProviderApplicationDraft"];
  } else if (
    /\b(job|jobs|internship|internships|role|roles|opening|hiring)\b/.test(text)
  ) {
    selected.add("searchJobs");
    selected.add("getResumeProfile");
    selected.add("evaluateJobMatch");
    if (APPLICATION_START_INTENT.test(intentText)) {
      selected.add("startRecommendedApplicationDraft");
    }
  } else if (hasPostingUrl) {
    selected.add("getResumeProfile");
    selected.add("evaluateJobMatch");
  } else if (APPLICATION_START_INTENT.test(intentText)) {
    selected.add("getResumeProfile");
    selected.add("startRecommendedApplicationDraft");
  }
  if (/\b(application|apply|form|greenhouse|lever|submission)\b/.test(text)) {
    selected.add("getApplicationStatus");
    selected.add("answerApplicationFields");
    selected.add("approveApplicationSubmission");
    selected.add("cancelApplicationDraft");
  }
  if (
    /\b(resume|cv|curriculum vitae|skills|experience|education|upload)\b/.test(
      text
    )
  ) {
    selected.add("getResumeProfile");
    selected.add("saveResumeProfile");
  }
  if (
    /\b(inbox|email|emails|gmail|mail)\b/.test(text) ||
    /(?:邮件|电邮|收件箱|邮箱)/u.test(message)
  ) {
    selected.add("listGmailInbox");
    selected.add("sendGmailEmail");
    selected.add("scheduleGmailEmail");
    selected.add("searchGoogleContacts");
  }
  if (
    extractTimeZone(message) ||
    /\b(time\s*zone|timezone|tz)\b/.test(text) ||
    /时区/u.test(message)
  ) {
    selected.add("setDefaultTimeZone");
  }
  if (
    /\b(today|tomorrow|schedule|calendar|meeting|event|class|appointment|book|arrange)\b/.test(
      text
    )
  ) {
    selected.add("listTodayCalendarEvents");
    selected.add("listCalendarEventsByDate");
    selected.add("checkCalendarAvailability");
    selected.add("createCalendarEvent");
    selected.add("searchGoogleContacts");
    selected.add("scheduleMeetingWorkflow");
  }
  if (/\b(contact|contacts|phone|email address|who is)\b/.test(text)) {
    selected.add("searchGoogleContacts");
    selected.add("listGoogleContacts");
  }
  if (/\b(remember|save this|save that|keep this|preference)\b/.test(text)) {
    selected.add("saveSessionMemory");
  }
  if (/\b(weather|forecast|temperature|rain|snow)\b/.test(text)) {
    selected.add("getCurrentWeather");
  }

  // An unclassified message must never expose write/start/approval tools. The
  // assistant can still answer conversationally or use safe read-only tools.
  return selected.size > 0 ? [...selected] : [...SAFE_DEFAULT_TOOL_NAMES];
}
