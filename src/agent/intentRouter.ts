import { parseJobPostingUrl } from "../jobs/postingResolver";
import { extractTimeZone } from "./time";

export const AGENT_TOOL_NAMES = [
  "searchJobs",
  "getResumeProfile",
  "saveResumeProfile",
  "evaluateJobMatch",
  "startRecommendedApplicationDraft",
  "startDirectApplicationDraft",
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
const SUPPORTED_POSTING_URL = /https:\/\/[^\s<>"'`]+/giu;

function hasSupportedPostingUrl(message: string) {
  return [...message.matchAll(SUPPORTED_POSTING_URL)].some((match) => {
    try {
      parseJobPostingUrl(match[0].replace(/[),.;!?\]}]+$/u, ""));
      return true;
    } catch {
      return false;
    }
  });
}

function isStandaloneApplyUrl(message: string) {
  const trimmed = message.trim();
  const matches = [...trimmed.matchAll(SUPPORTED_POSTING_URL)];
  if (matches.length !== 1 || matches[0]?.[0] !== trimmed) return false;
  try {
    parseJobPostingUrl(trimmed);
    const url = new URL(trimmed);
    return (
      url.pathname.replace(/\/$/u, "").endsWith("/apply") ||
      url.hash === "#application"
    );
  } catch {
    return false;
  }
}

export function selectActiveTools(message: string): AgentToolName[] {
  const text = message.toLowerCase();
  const selected = new Set<AgentToolName>();
  const hasPostingUrl = hasSupportedPostingUrl(message);
  const intentText = message.replace(SUPPORTED_POSTING_URL, " ");
  const directApplicationRequested =
    hasPostingUrl &&
    (APPLICATION_START_INTENT.test(intentText) ||
      isStandaloneApplyUrl(message));

  if (directApplicationRequested) {
    selected.add("getResumeProfile");
    selected.add("startDirectApplicationDraft");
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
