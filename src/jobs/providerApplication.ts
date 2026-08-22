import { ApiError } from "../utils/api";
import { parseJobPostingUrl, PostingResolutionError } from "./postingResolver";
import { resolveLinkedInApplicationUrl } from "./providers/linkedinBrowserRun";
import type { JobSource } from "./types";

type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>;

export type ProviderApplicationRequest = {
  source: JobSource;
  jobUrl: string;
};

export class ProviderApplicationError extends Error {
  constructor(
    readonly code:
      | "invalid_provider_url"
      | "linkedin_login_required"
      | "unsupported_application"
      | "provider_unavailable",
    message: string
  ) {
    super(message);
    this.name = "ProviderApplicationError";
  }
}

function isJoobleHost(hostname: string) {
  const host = hostname.toLowerCase();
  return host === "jooble.org" || host.endsWith(".jooble.org");
}

function isLinkedInHost(hostname: string) {
  const host = hostname.toLowerCase();
  return host === "linkedin.com" || host.endsWith(".linkedin.com");
}

export function normalizeProviderJobUrl(source: JobSource, input: string) {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new ProviderApplicationError(
      "invalid_provider_url",
      "The provider job URL is invalid."
    );
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) {
    throw new ProviderApplicationError(
      "invalid_provider_url",
      "The provider job URL must be a normal HTTPS page."
    );
  }
  if (source === "jooble" && !isJoobleHost(url.hostname)) {
    throw new ProviderApplicationError(
      "invalid_provider_url",
      "The Auto Apply action is not bound to this Jooble result."
    );
  }
  if (
    source === "linkedin" &&
    (!isLinkedInHost(url.hostname) ||
      !/^\/jobs\/view\/\d+(?:\/)?$/iu.test(url.pathname))
  ) {
    throw new ProviderApplicationError(
      "invalid_provider_url",
      "The Auto Apply action is not bound to a LinkedIn job detail page."
    );
  }
  url.hash = "";
  return url.toString();
}

function officialApplyUrl(candidate: string) {
  try {
    return parseJobPostingUrl(candidate).applyUrl;
  } catch (error) {
    if (
      error instanceof PostingResolutionError &&
      error.code === "unsupported_ats"
    ) {
      return undefined;
    }
    return undefined;
  }
}

function joobleLinksFromHtml(html: string) {
  const decoded = html
    .replace(/&amp;/giu, "&")
    .replace(/&quot;|&#34;/giu, '"')
    .replace(/\\\//gu, "/");
  return [
    ...decoded.matchAll(
      /https:\/\/(?:jobs(?:\.eu)?\.lever\.co|boards\.greenhouse\.io|job-boards\.greenhouse\.io)\/[^\s"'<>\\]+/giu
    )
  ].map((match) => match[0]);
}

async function readBoundedText(response: Response, maxBytes: number) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return undefined;
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

/**
 * Follow only Jooble-owned redirect hops. A destination is accepted without
 * another fetch only when the fixed Lever/Greenhouse parser recognizes it.
 * This keeps provider links useful without turning the Worker into an SSRF
 * proxy for arbitrary employer URLs.
 */
export async function resolveJoobleApplicationUrl(
  input: string,
  options: {
    fetcher?: FetchLike;
    timeoutMs?: number;
    maxRedirects?: number;
    maxHtmlBytes?: number;
  } = {}
) {
  const fetcher = options.fetcher || fetch;
  const timeoutMs = options.timeoutMs ?? 6_000;
  const maxRedirects = options.maxRedirects ?? 4;
  const maxHtmlBytes = options.maxHtmlBytes ?? 400_000;
  let current = normalizeProviderJobUrl("jooble", input);

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    let response: Response;
    try {
      response = await fetcher(current, {
        method: "GET",
        redirect: "manual",
        headers: {
          Accept: "text/html,application/xhtml+xml"
        },
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch {
      throw new ProviderApplicationError(
        "provider_unavailable",
        "Jooble could not resolve this application link. Try again or open the job details."
      );
    }

    const responseApplyUrl = officialApplyUrl(response.url);
    if (responseApplyUrl) return responseApplyUrl;

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) break;
      let next: string;
      try {
        next = new URL(location, current).toString();
      } catch {
        break;
      }
      const applyUrl = officialApplyUrl(next);
      if (applyUrl) return applyUrl;
      let nextUrl: URL;
      try {
        nextUrl = new URL(next);
      } catch {
        break;
      }
      if (!isJoobleHost(nextUrl.hostname)) break;
      current = normalizeProviderJobUrl("jooble", next);
      continue;
    }

    if (!response.ok) {
      throw new ProviderApplicationError(
        "provider_unavailable",
        "Jooble could not resolve this application link. Try again or open the job details."
      );
    }

    const declaredLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > maxHtmlBytes) {
      break;
    }
    const html = await readBoundedText(response, maxHtmlBytes);
    if (html === undefined) break;
    const candidates = new Set(
      joobleLinksFromHtml(html)
        .map(officialApplyUrl)
        .filter((value): value is string => Boolean(value))
    );
    if (candidates.size === 1) return [...candidates][0];
    break;
  }

  throw new ProviderApplicationError(
    "unsupported_application",
    "This Jooble result does not expose a supported Lever or Greenhouse application page. Open the job details to continue manually."
  );
}

export async function resolveProviderApplicationUrl(
  env: Env,
  request: ProviderApplicationRequest,
  linkedinSessionId?: string | null
) {
  const jobUrl = normalizeProviderJobUrl(request.source, request.jobUrl);
  if (request.source === "jooble") {
    return resolveJoobleApplicationUrl(jobUrl);
  }
  if (!linkedinSessionId) {
    throw new ProviderApplicationError(
      "linkedin_login_required",
      "Connect LinkedIn, then retry Auto Apply for this job."
    );
  }
  try {
    return await resolveLinkedInApplicationUrl(env, linkedinSessionId, jobUrl);
  } catch (error) {
    if (error instanceof ProviderApplicationError) throw error;
    if (error instanceof ApiError && error.status === 409) {
      throw new ProviderApplicationError(
        "linkedin_login_required",
        "Reconnect LinkedIn, then retry Auto Apply for this job."
      );
    }
    if (
      error instanceof PostingResolutionError &&
      error.code === "unsupported_ats"
    ) {
      throw new ProviderApplicationError(
        "unsupported_application",
        "This LinkedIn job does not expose a supported Lever or Greenhouse application page. LinkedIn Easy Apply and other ATS providers still need manual handling."
      );
    }
    throw new ProviderApplicationError(
      "provider_unavailable",
      "LinkedIn could not resolve this application link. Reconnect LinkedIn or open the job details."
    );
  }
}
