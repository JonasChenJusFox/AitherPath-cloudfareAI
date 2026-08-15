export type SupportedPostingAts = "lever" | "greenhouse";

export type ResolvedJobPosting = {
  ats: SupportedPostingAts;
  postingId: string;
  companySite?: string;
  title?: string;
  company?: string;
  location?: string;
  description?: string;
  hostedUrl: string;
  applyUrl: string;
  contentHash?: string;
  fetchedAt: string;
};

export type ParsedJobPostingUrl = {
  ats: SupportedPostingAts;
  postingId: string;
  companySite: string;
  region: "global" | "eu";
  hostedUrl: string;
  applyUrl: string;
  apiUrl: string;
};

export type PostingResolutionErrorCode =
  | "invalid_url"
  | "unsupported_ats"
  | "timeout"
  | "response_too_large"
  | "http_error"
  | "invalid_response";

export class PostingResolutionError extends Error {
  constructor(
    readonly code: PostingResolutionErrorCode,
    message: string,
    readonly status?: number
  ) {
    super(message);
    this.name = "PostingResolutionError";
  }
}

type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>;

export type PostingResolverOptions = {
  fetcher?: FetchLike;
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxDescriptionChars?: number;
  now?: () => Date;
};

export const POSTING_RESOLVER_DEFAULTS = {
  timeoutMs: 8_000,
  maxResponseBytes: 1_000_000,
  maxDescriptionChars: 40_000
} as const;

const LEVER_HOSTS = new Map([
  ["jobs.lever.co", { region: "global" as const, api: "api.lever.co" }],
  ["jobs.eu.lever.co", { region: "eu" as const, api: "api.eu.lever.co" }]
]);

const GREENHOUSE_HOSTS = new Set([
  "boards.greenhouse.io",
  "job-boards.greenhouse.io"
]);

const SAFE_SITE = "[A-Za-z0-9][A-Za-z0-9_-]{0,99}";
const SAFE_POSTING_ID = "[A-Za-z0-9][A-Za-z0-9_-]{0,127}";
const LEVER_PATH = new RegExp(
  `^/(${SAFE_SITE})/(${SAFE_POSTING_ID})(?:/apply)?/?$`
);
const GREENHOUSE_PATH = new RegExp(
  `^/(${SAFE_SITE})/jobs/([0-9]{1,20})(?:/apply)?/?$`
);

/**
 * Parses only official hosted ATS URLs. The public API target is derived from
 * fixed host constants and validated path segments, never from response data.
 */
export function parseJobPostingUrl(inputUrl: string): ParsedJobPostingUrl {
  let url: URL;
  try {
    url = new URL(inputUrl);
  } catch {
    throw new PostingResolutionError("invalid_url", "Invalid job posting URL.");
  }

  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== ""
  ) {
    throw new PostingResolutionError(
      "invalid_url",
      "Job posting URLs must use HTTPS without credentials or a custom port."
    );
  }

  const hostname = url.hostname.toLowerCase();
  const leverHost = LEVER_HOSTS.get(hostname);
  if (leverHost) {
    const match = LEVER_PATH.exec(url.pathname);
    if (!match) {
      throw new PostingResolutionError(
        "invalid_url",
        "The Lever URL must identify one published posting."
      );
    }
    const [, companySite, postingId] = match;
    const hostedUrl = `https://${hostname}/${companySite}/${postingId}`;
    return {
      ats: "lever",
      postingId,
      companySite,
      region: leverHost.region,
      hostedUrl,
      applyUrl: `${hostedUrl}/apply`,
      apiUrl: `https://${leverHost.api}/v0/postings/${companySite}/${postingId}`
    };
  }

  if (GREENHOUSE_HOSTS.has(hostname)) {
    const match = GREENHOUSE_PATH.exec(url.pathname);
    if (!match) {
      throw new PostingResolutionError(
        "invalid_url",
        "The Greenhouse URL must identify one published posting."
      );
    }
    const [, companySite, postingId] = match;
    const hostedUrl = `https://${hostname}/${companySite}/jobs/${postingId}`;
    return {
      ats: "greenhouse",
      postingId,
      companySite,
      region: "global",
      hostedUrl,
      applyUrl: `${hostedUrl}#application`,
      apiUrl: `https://boards-api.greenhouse.io/v1/boards/${companySite}/jobs/${postingId}`
    };
  }

  throw new PostingResolutionError(
    "unsupported_ats",
    "Only official Lever and Greenhouse job-board hosts are supported."
  );
}

function decodeHtmlEntities(value: string) {
  const named: Record<string, string> = {
    amp: "&",
    apos: "'",
    gt: ">",
    lt: "<",
    nbsp: " ",
    quot: '"'
  };
  return value.replace(
    /&(#(?:x[0-9a-f]+|[0-9]+)|amp|apos|gt|lt|nbsp|quot);/gi,
    (entity, encoded: string) => {
      if (encoded[0] !== "#") return named[encoded.toLowerCase()] || entity;
      const hexadecimal = encoded[1]?.toLowerCase() === "x";
      const codePoint = Number.parseInt(
        encoded.slice(hexadecimal ? 2 : 1),
        hexadecimal ? 16 : 10
      );
      if (
        !Number.isInteger(codePoint) ||
        codePoint <= 0 ||
        codePoint > 0x10ffff
      ) {
        return " ";
      }
      try {
        return String.fromCodePoint(codePoint);
      } catch {
        return " ";
      }
    }
  );
}

/** Converts the limited HTML returned by public ATS APIs to bounded plain text. */
export function postingHtmlToText(value: string) {
  let text = value;
  // Greenhouse content may contain encoded HTML, so run a small fixed number
  // of decode-and-strip passes rather than evaluating it in a DOM.
  for (let pass = 0; pass < 3; pass += 1) {
    text = text
      .replace(/<!--[^]*?-->/g, " ")
      .replace(/<(script|style|noscript)\b[^>]*>[^]*?(?:<\/\1\s*>|$)/gi, " ")
      .replace(/<\s*br\s*\/?\s*>/gi, "\n")
      .replace(/<\/(?:p|div|li|ul|ol|h[1-6]|section)\s*>/gi, "\n")
      .replace(/<[^>]+>/g, " ");
    text = decodeHtmlEntities(text);
  }
  return text
    .replace(/\r/g, "\n")
    .replace(/[\t\f\v ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function optionalString(
  record: Record<string, unknown>,
  key: string
): string | undefined {
  const value = record[key];
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") {
    throw new PostingResolutionError(
      "invalid_response",
      `The posting API returned an invalid ${key} field.`
    );
  }
  return value;
}

function requiredString(record: Record<string, unknown>, key: string) {
  const value = optionalString(record, key);
  if (!value) {
    throw new PostingResolutionError(
      "invalid_response",
      `The posting API response is missing ${key}.`
    );
  }
  return value;
}

function objectRecord(value: unknown, label: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new PostingResolutionError(
      "invalid_response",
      `The posting API returned invalid ${label}.`
    );
  }
  return value as Record<string, unknown>;
}

function addUniquePart(parts: string[], raw: string | undefined) {
  if (!raw) return;
  const value = postingHtmlToText(raw);
  if (!value) return;
  const normalized = value.toLowerCase();
  if (parts.some((part) => part.toLowerCase().includes(normalized))) return;
  parts.push(value);
}

function leverDescription(record: Record<string, unknown>) {
  const parts: string[] = [];
  addUniquePart(parts, optionalString(record, "descriptionPlain"));
  addUniquePart(parts, optionalString(record, "openingPlain"));

  const lists = record.lists;
  if (lists !== undefined && !Array.isArray(lists)) {
    throw new PostingResolutionError(
      "invalid_response",
      "The posting API returned invalid lists."
    );
  }
  for (const item of lists || []) {
    const list = objectRecord(item, "list content");
    const heading = optionalString(list, "text");
    const content = optionalString(list, "content");
    addUniquePart(
      parts,
      [heading, content].filter(Boolean).join(heading && content ? ": " : "")
    );
  }
  addUniquePart(parts, optionalString(record, "additionalPlain"));

  const categoriesValue = record.categories;
  if (categoriesValue !== undefined && categoriesValue !== null) {
    const categories = objectRecord(categoriesValue, "categories");
    for (const [label, key] of [
      ["Location", "location"],
      ["Commitment", "commitment"],
      ["Team", "team"],
      ["Department", "department"],
      ["Level", "level"]
    ] as const) {
      const value = optionalString(categories, key);
      if (value) addUniquePart(parts, `${label}: ${value}`);
    }
    const allLocations = categories.allLocations;
    if (allLocations !== undefined) {
      if (
        !Array.isArray(allLocations) ||
        allLocations.some((value) => typeof value !== "string")
      ) {
        throw new PostingResolutionError(
          "invalid_response",
          "The posting API returned invalid location categories."
        );
      }
      if (allLocations.length > 0) {
        addUniquePart(parts, `All locations: ${allLocations.join(", ")}`);
      }
    }
  }

  const workplaceType = optionalString(record, "workplaceType");
  if (workplaceType) addUniquePart(parts, `Workplace type: ${workplaceType}`);
  return parts.join("\n\n");
}

function parseContentLength(response: Response) {
  const raw = response.headers.get("content-length");
  if (!raw) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

async function readBoundedBody(response: Response, maxBytes: number) {
  const declaredLength = parseContentLength(response);
  if (declaredLength !== undefined && declaredLength > maxBytes) {
    throw new PostingResolutionError(
      "response_too_large",
      "The posting API response exceeded the allowed size."
    );
  }
  if (!response.body) {
    throw new PostingResolutionError(
      "invalid_response",
      "The posting API returned an empty response."
    );
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new PostingResolutionError(
          "response_too_large",
          "The posting API response exceeded the allowed size."
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

async function fetchPostingJson(
  parsed: ParsedJobPostingUrl,
  options: Required<
    Pick<PostingResolverOptions, "fetcher" | "timeoutMs" | "maxResponseBytes">
  >
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  let response: Response;
  try {
    response = await options.fetcher(parsed.apiUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
      redirect: "manual",
      signal: controller.signal
    });
  } catch (_error) {
    if (controller.signal.aborted) {
      throw new PostingResolutionError(
        "timeout",
        "The posting API request timed out."
      );
    }
    throw new PostingResolutionError(
      "http_error",
      "The posting API request failed."
    );
  } finally {
    clearTimeout(timer);
  }

  if (response.status >= 300 && response.status < 400) {
    throw new PostingResolutionError(
      "http_error",
      "The posting API returned an untrusted redirect.",
      response.status
    );
  }
  if (!response.ok) {
    throw new PostingResolutionError(
      "http_error",
      "The posting API did not return a published job.",
      response.status
    );
  }
  const contentType = response.headers.get("content-type");
  if (contentType && !contentType.toLowerCase().includes("application/json")) {
    throw new PostingResolutionError(
      "invalid_response",
      "The posting API did not return JSON."
    );
  }

  const raw = await readBoundedBody(response, options.maxResponseBytes);
  try {
    return objectRecord(JSON.parse(raw), "JSON response");
  } catch (error) {
    if (error instanceof PostingResolutionError) throw error;
    throw new PostingResolutionError(
      "invalid_response",
      "The posting API returned malformed JSON."
    );
  }
}

async function sha256(value: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Resolves public metadata without fetching a user-controlled host. `env` is
 * accepted for the Worker-facing API and future cache bindings.
 */
export async function resolveJobPostingFromUrl(
  _env: Env,
  inputUrl: string,
  options: PostingResolverOptions = {}
): Promise<ResolvedJobPosting> {
  const parsed = parseJobPostingUrl(inputUrl);
  const maxDescriptionChars =
    options.maxDescriptionChars ??
    POSTING_RESOLVER_DEFAULTS.maxDescriptionChars;
  const record = await fetchPostingJson(parsed, {
    fetcher: options.fetcher || fetch,
    timeoutMs: options.timeoutMs ?? POSTING_RESOLVER_DEFAULTS.timeoutMs,
    maxResponseBytes:
      options.maxResponseBytes ?? POSTING_RESOLVER_DEFAULTS.maxResponseBytes
  });

  let title: string;
  let company: string | undefined;
  let location: string | undefined;
  let description: string;

  if (parsed.ats === "lever") {
    const id = requiredString(record, "id");
    if (id !== parsed.postingId) {
      throw new PostingResolutionError(
        "invalid_response",
        "The posting API response did not match the requested posting."
      );
    }
    title = postingHtmlToText(requiredString(record, "text"));
    const categories = record.categories
      ? objectRecord(record.categories, "categories")
      : undefined;
    location = categories ? optionalString(categories, "location") : undefined;
    description = leverDescription(record);
  } else {
    const id = record.id;
    if (`${id}` !== parsed.postingId) {
      throw new PostingResolutionError(
        "invalid_response",
        "The posting API response did not match the requested posting."
      );
    }
    title = postingHtmlToText(requiredString(record, "title"));
    company = optionalString(record, "company_name");
    const locationRecord = record.location
      ? objectRecord(record.location, "location")
      : undefined;
    location = locationRecord
      ? optionalString(locationRecord, "name")
      : undefined;
    description = postingHtmlToText(optionalString(record, "content") || "");
  }

  description = description.slice(0, Math.max(0, maxDescriptionChars));
  const contentHash = await sha256(
    JSON.stringify({
      ats: parsed.ats,
      postingId: parsed.postingId,
      title,
      company,
      location,
      description
    })
  );

  return {
    ats: parsed.ats,
    postingId: parsed.postingId,
    companySite: parsed.companySite,
    title,
    company,
    location,
    description: description || undefined,
    hostedUrl: parsed.hostedUrl,
    applyUrl: parsed.applyUrl,
    contentHash,
    fetchedAt: (options.now || (() => new Date()))().toISOString()
  };
}
