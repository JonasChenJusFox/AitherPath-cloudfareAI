import { ApiError } from "../utils/api";
import { retrieveRelevantMemories } from "../agent/memoryRag";
import { detectHumanChallenge } from "./challenge";
import { mapFormFields } from "./fieldMapper";
import { isExplicitPermanentProfileKey, profileValue } from "./profile";
import {
  applicationQuestionText,
  parseSavedAnswerMemory,
  selectSavedAnswer
} from "./savedAnswers";
import type {
  ApplicantProfile,
  ApplicationPageResult,
  ApplicationWaitingField,
  AtsKind,
  FieldMapping,
  FormFieldDescriptor,
  ResolvedField,
  SavedAnswerCandidate
} from "./types";

type Browser = Awaited<
  ReturnType<(typeof import("@cloudflare/playwright"))["launch"]>
>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;

export type BrowserStepInput = {
  url: string;
  pageIndex: number;
  profile: ApplicantProfile;
  /** Authenticated account partition used for semantic answer retrieval. */
  ownerName?: string;
  answers?: Record<string, string>;
  /** RAG candidates scoped to this authenticated user. */
  savedAnswerCandidates?: SavedAnswerCandidate[];
  browserSessionId?: string;
  advance?: boolean;
  submitApproved?: boolean;
  approvalToken?: string;
  /** Previous durable observation used to bind a reconnect to the same ATS. */
  expectedUrl?: string;
  expectedOrigin?: string;
  /** Required before a state-changing Next or Submit click. */
  expectedFingerprint?: string;
  expectedAction?: ApplicationPageResult["nextAction"];
};

async function browserRuntime() {
  return import("@cloudflare/playwright");
}

function clean(value: string | null | undefined) {
  return (value || "").replace(/\s+/g, " ").trim();
}

function hashString(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

/** Stable across rescans of the same form, unlike a DOM-array index. */
export function stableFieldId(
  field: Pick<
    FormFieldDescriptor,
    | "tag"
    | "type"
    | "name"
    | "id"
    | "label"
    | "ariaLabel"
    | "placeholder"
    | "sectionHeading"
  >,
  occurrence = 0
) {
  const identity = [
    field.tag,
    field.type,
    field.id,
    field.name,
    field.label,
    field.ariaLabel,
    field.placeholder,
    field.sectionHeading
  ]
    .map((part) => clean(part).toLowerCase())
    .join("|");
  return `field-${hashString(identity)}-${occurrence}`;
}

export function detectAts(url: string, html = ""): AtsKind {
  const source = `${url} ${html}`;
  if (/greenhouse\.io|boards\.greenhouse|gh_jid|greenhouse/i.test(source)) {
    return "greenhouse";
  }
  if (/lever\.co|jobs\.lever|lever-jobs/i.test(source)) return "lever";
  return "generic";
}

function normalizedPageUrl(value: string) {
  const url = new URL(value);
  url.hash = "";
  return url.href;
}

function assertLockedOrigin(value: string, expectedOrigin: string) {
  if (
    !isAllowedApplicationUrl(value) ||
    new URL(value).origin !== expectedOrigin
  ) {
    throw new ApiError(
      "APPLICATION_ERROR",
      "The application browser left the locked ATS origin. No further action was taken.",
      409
    );
  }
}

export function isAllowedApplicationUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    const hostname = url.hostname.toLowerCase();
    if (
      hostname === "workinghelper.com" &&
      url.pathname === "/demo/application-form"
    ) {
      return true;
    }
    return new Set([
      "boards.greenhouse.io",
      "job-boards.greenhouse.io",
      "jobs.lever.co",
      "jobs.eu.lever.co"
    ]).has(hostname);
  } catch {
    return false;
  }
}

function validatedApplicationTarget(input: BrowserStepInput) {
  if (!isAllowedApplicationUrl(input.url)) {
    throw new ApiError(
      "APPLICATION_ERROR",
      "Applications can only run on the AitherPath demo, Greenhouse, or Lever HTTPS pages.",
      400
    );
  }
  const url = new URL(input.url);
  const expectedUrl = input.expectedUrl || input.url;
  const expectedOrigin = input.expectedOrigin || url.origin;
  if (
    !isAllowedApplicationUrl(expectedUrl) ||
    new URL(expectedUrl).origin !== expectedOrigin ||
    expectedOrigin !== url.origin
  ) {
    throw new ApiError(
      "APPLICATION_ERROR",
      "The durable application target no longer matches the approved ATS origin.",
      409
    );
  }
  return { expectedUrl, expectedOrigin };
}

/** Pure page selector used to prove reconnects never choose an arbitrary tab. */
export function selectApplicationPageUrl(
  pageUrls: string[],
  expectedUrl: string,
  expectedOrigin: string
) {
  const candidates = pageUrls
    .map((value, index) => ({ value, index }))
    .filter(({ value }) => {
      try {
        return (
          value !== "about:blank" &&
          isAllowedApplicationUrl(value) &&
          new URL(value).origin === expectedOrigin
        );
      } catch {
        return false;
      }
    });
  const normalizedExpected = normalizedPageUrl(expectedUrl);
  return (
    candidates.find(
      ({ value }) => normalizedPageUrl(value) === normalizedExpected
    )?.index ?? (candidates.length === 1 ? candidates[0].index : -1)
  );
}

async function activePage(
  browser: Browser,
  requireExistingContext: boolean,
  expectedUrl: string,
  expectedOrigin: string
) {
  const contexts = browser.contexts();
  if (requireExistingContext && contexts.length === 0) {
    throw new ApiError(
      "APPLICATION_ERROR",
      "The Browser Run session no longer has its original browser context. Retry the application step to open a new session.",
      409
    );
  }
  const context = contexts[0] || (await browser.newContext());
  const pages = requireExistingContext
    ? contexts.flatMap((candidate) => candidate.pages())
    : context.pages();
  const selectedIndex = selectApplicationPageUrl(
    pages.map((item) => item.url()),
    expectedUrl,
    expectedOrigin
  );
  const page = selectedIndex >= 0 ? pages[selectedIndex] : undefined;
  if (requireExistingContext && !page) {
    throw new ApiError(
      "APPLICATION_ERROR",
      "The Browser Run session has no reusable application page. Retry to start a new browser session.",
      409
    );
  }
  return page || context.newPage();
}

export async function discoverFormFields(page: Page) {
  const raw = await page
    .locator(
      'input, textarea, select, button, [role="combobox"], [contenteditable="true"]'
    )
    .evaluateAll((elements) => {
      const visible = (element: Element) => {
        const html = element as HTMLElement;
        const style = window.getComputedStyle(html);
        const rect = html.getBoundingClientRect();
        return (
          style.visibility !== "hidden" &&
          style.display !== "none" &&
          rect.width > 0 &&
          rect.height > 0
        );
      };
      const cssEscape = (value: string) =>
        value.replace(/([ #;?%&,.+*~':"!^$[\]()=>|/@])/g, "\\$1");
      return elements
        .filter(visible)
        .slice(0, 200)
        .map((element, index) => {
          const html = element as HTMLElement & {
            value?: string;
            name?: string;
            type?: string;
            required?: boolean;
            autocomplete?: string;
            options?: HTMLOptionsCollection;
          };
          const id = html.id || undefined;
          const name = html.name || undefined;
          const labelled = id
            ? document.querySelector(`label[for="${CSS.escape(id)}"]`)
            : html.closest("label");
          const siblingLabel =
            html.previousElementSibling?.matches("label") === true
              ? html.previousElementSibling
              : html.nextElementSibling?.matches("label") === true
                ? html.nextElementSibling
                : null;
          const actionLabel =
            html.tagName === "BUTTON"
              ? html.textContent
              : html.tagName === "INPUT" &&
                  /^(?:button|submit)$/i.test(html.type || "")
                ? html.value
                : undefined;
          const heading = html
            .closest("fieldset, section, form, div")
            ?.querySelector("legend, h1, h2, h3, h4");
          const locatorHint = id
            ? `#${cssEscape(id)}`
            : name
              ? `${html.tagName.toLowerCase()}[name="${name.replace(/"/g, '\\"')}"]`
              : `[data-aitherpath-field="${index}"]`;
          if (!id && !name)
            html.setAttribute("data-aitherpath-field", String(index));
          return {
            tag: html.tagName.toLowerCase(),
            type: html.type || undefined,
            name,
            id,
            label:
              actionLabel ||
              labelled?.textContent ||
              siblingLabel?.textContent ||
              undefined,
            ariaLabel: html.getAttribute("aria-label") || undefined,
            placeholder: html.getAttribute("placeholder") || undefined,
            autocomplete: html.autocomplete || undefined,
            required:
              Boolean(html.required) ||
              html.getAttribute("aria-required") === "true",
            options: html.options
              ? Array.from(html.options).map(
                  (option) => option.textContent || ""
                )
              : undefined,
            sectionHeading: heading?.textContent || undefined,
            nearbyText:
              html.parentElement?.textContent?.slice(0, 500) || undefined,
            currentValue: html.value || undefined,
            locatorHint
          };
        });
    });

  const occurrences = new Map<string, number>();
  return raw.map((field) => {
    const descriptor = {
      ...field,
      tag: ["input", "textarea", "select", "button"].includes(field.tag)
        ? (field.tag as FormFieldDescriptor["tag"])
        : ("other" as const),
      label: clean(field.label),
      ariaLabel: clean(field.ariaLabel),
      placeholder: clean(field.placeholder),
      sectionHeading: clean(field.sectionHeading),
      nearbyText: clean(field.nearbyText),
      options: field.options?.map(clean).filter(Boolean)
    };
    const baseId = stableFieldId(descriptor);
    const occurrence = occurrences.get(baseId) || 0;
    occurrences.set(baseId, occurrence + 1);
    return {
      ...descriptor,
      fieldId: stableFieldId(descriptor, occurrence)
    };
  }) satisfies FormFieldDescriptor[];
}

function fieldLabel(field: FormFieldDescriptor) {
  return (
    field.label ||
    field.ariaLabel ||
    field.placeholder ||
    field.name ||
    field.id ||
    field.fieldId
  );
}

function waitingInputType(
  field: FormFieldDescriptor
): ApplicationWaitingField["inputType"] {
  if (field.tag === "textarea") return "textarea";
  if (field.tag === "select") return "select";
  if (field.type === "checkbox") return "checkbox";
  if (field.type === "radio") return "radio";
  return "text";
}

export function isCustomScreeningField(field: ResolvedField) {
  if (hasExplicitVerifiedValue(field)) {
    return false;
  }
  const text = [
    field.descriptor.label,
    field.descriptor.ariaLabel,
    field.descriptor.placeholder,
    field.descriptor.sectionHeading,
    field.descriptor.nearbyText
  ]
    .filter(Boolean)
    .join(" ");
  if (
    /(?:why|describe|explain|tell us|additional question|screening|motivation|experience with)/i.test(
      text
    )
  ) {
    return true;
  }
  return (
    field.descriptor.tag === "textarea" &&
    !field.mapping.canonicalKey &&
    field.mapping.requiresUser
  );
}

function hasExplicitVerifiedValue(field: ResolvedField) {
  if (!field.value?.trim()) return false;
  if (field.mapping.valueSource === "saved_answer") return true;
  return (
    field.mapping.valueSource === "profile" &&
    isExplicitPermanentProfileKey(field.mapping.canonicalKey)
  );
}

/**
 * Resolves a field in this order: current-run answer, structured resume or
 * exact permanent profile, reusable historical answer, then missing/HITL.
 * Sensitive permanent-profile values are safe here because profile.ts only
 * exposes them from dedicated exact keys and never from inferred text.
 */
export function resolveApplicationField(
  descriptor: FormFieldDescriptor,
  mapping: FieldMapping,
  currentAnswer: string | undefined,
  profileFieldValue: string | undefined,
  historicalAnswer?: string
): ResolvedField {
  const supplied =
    typeof currentAnswer === "string" && currentAnswer.trim().length > 0
      ? currentAnswer.trim()
      : undefined;
  if (supplied !== undefined) {
    return {
      descriptor,
      mapping: {
        ...mapping,
        confidence: 1,
        requiresUser: false,
        valueSource: "saved_answer"
      },
      value: supplied
    };
  }

  const profileValue = profileFieldValue?.trim() || undefined;
  if (profileValue) {
    const explicitPermanent = isExplicitPermanentProfileKey(
      mapping.canonicalKey
    );
    return {
      descriptor,
      mapping: {
        ...mapping,
        valueSource: "profile",
        // A sensitive field may auto-fill only when its value came from a
        // dedicated permanent key written from an explicit user statement.
        requiresUser: mapping.requiresUser && !explicitPermanent
      },
      value: profileValue
    };
  }

  const historical = historicalAnswer?.trim() || undefined;
  if (historical) {
    return {
      descriptor,
      mapping: {
        ...mapping,
        confidence: 1,
        requiresUser: false,
        valueSource: "saved_answer"
      },
      value: historical
    };
  }

  return {
    descriptor,
    mapping: {
      ...mapping,
      valueSource: "missing",
      requiresUser: true
    }
  };
}

export function shouldFillResolvedField(
  field: ResolvedField
): field is ResolvedField & { value: string } {
  if (!field.value || field.mapping.requiresUser) return false;
  return (
    field.mapping.valueSource === "saved_answer" ||
    field.mapping.confidence >= 0.7
  );
}

export function waitingFieldFor(
  field: ResolvedField,
  fillFailed = false
): ApplicationWaitingField | null {
  if (!fillFailed && hasExplicitVerifiedValue(field)) {
    return null;
  }
  const uncertain =
    !field.value ||
    field.mapping.requiresUser ||
    field.mapping.confidence < 0.7;
  const shouldPause =
    fillFailed ||
    (field.mapping.sensitive && !hasExplicitVerifiedValue(field)) ||
    isCustomScreeningField(field) ||
    (field.descriptor.required && uncertain);
  if (!shouldPause) return null;

  const reason = fillFailed
    ? "The required field could not be filled automatically."
    : field.mapping.sensitive
      ? "This sensitive answer requires user confirmation."
      : isCustomScreeningField(field)
        ? "This custom screening question needs your own answer."
        : field.value
          ? "The semantic mapping needs user confirmation."
          : "No verified profile value is available.";
  return {
    fieldId: field.descriptor.fieldId,
    label: fieldLabel(field.descriptor),
    reason,
    canonicalKey: field.mapping.canonicalKey,
    sensitive: field.mapping.sensitive,
    question: applicationQuestionText(field.descriptor).slice(0, 1000),
    inputType: waitingInputType(field.descriptor),
    options: field.descriptor.options,
    required: field.descriptor.required
  };
}

async function inspectHumanChallenge(page: Page) {
  const signals = await page.locator("body").evaluate((body) => {
    const visible = (element: Element) => {
      const html = element as HTMLElement;
      // reCAPTCHA v3/invisible integrations keep a badge or zero-interaction
      // widget mounted on ordinary forms. Their presence alone is not a
      // challenge and must not stop the form before fields are filled.
      if (
        html.closest(".grecaptcha-badge") ||
        html.closest('[data-size="invisible"]')
      ) {
        return false;
      }
      const style = window.getComputedStyle(html);
      const rect = html.getBoundingClientRect();
      return (
        style.visibility !== "hidden" &&
        style.display !== "none" &&
        Number(style.opacity || "1") > 0 &&
        rect.width > 0 &&
        rect.height > 0
      );
    };
    const selectors = [
      ".g-recaptcha",
      ".h-captcha",
      ".cf-turnstile",
      'iframe[src*="recaptcha"]',
      'iframe[src*="hcaptcha"]',
      'iframe[src*="challenges.cloudflare.com"]',
      'form[action*="/checkpoint/"]',
      "#challenge-running",
      ".challenge-form",
      "#cf-chl-widget"
    ];
    return {
      bodyText: (body as HTMLElement).innerText.slice(0, 100_000),
      title: document.title,
      url: window.location.href,
      iframeSources: Array.from(document.querySelectorAll("iframe"))
        .filter(visible)
        .slice(0, 50)
        .map((iframe) =>
          [
            iframe.getAttribute("src"),
            iframe.getAttribute("title"),
            iframe.getAttribute("name")
          ]
            .filter(Boolean)
            .join(" ")
        ),
      selectorSignals: selectors.filter((selector) =>
        Array.from(document.querySelectorAll(selector)).some(visible)
      ),
      completedProviders: [
        ["recaptcha", 'textarea[name="g-recaptcha-response"]'],
        ["hcaptcha", 'textarea[name="h-captcha-response"]'],
        ["turnstile", 'input[name="cf-turnstile-response"]']
      ]
        .filter(([, selector]) => {
          const field = document.querySelector(selector) as
            | HTMLInputElement
            | HTMLTextAreaElement
            | null;
          return Boolean(field?.value.trim());
        })
        .map(([provider]) => provider)
    };
  });
  return {
    signals,
    detection: detectHumanChallenge({
      ...signals,
      completedProviders: signals.completedProviders as Array<
        "recaptcha" | "hcaptcha" | "turnstile"
      >
    })
  };
}

async function fillLocator(
  env: Env,
  page: Page,
  field: FormFieldDescriptor,
  value: string,
  profile: ApplicantProfile
) {
  const locator = page.locator(field.locatorHint).first();
  if (field.type === "file") {
    if (!profile.resumeFile || value !== "__aitherpath_resume_file__") {
      throw new Error("The original resume PDF is unavailable.");
    }
    const object = await env.RESUME_FILES.get(profile.resumeFile.key);
    if (!object) throw new Error("The saved resume PDF could not be loaded.");
    await locator.setInputFiles({
      name: profile.resumeFile.name,
      mimeType: profile.resumeFile.mediaType,
      buffer: Buffer.from(await object.arrayBuffer())
    });
  } else if (field.tag === "select") {
    const options = field.options || [];
    const exact = options.find(
      (option) => option.toLowerCase() === value.toLowerCase()
    );
    await locator.selectOption({ label: exact || value });
  } else if (field.type === "checkbox" || field.type === "radio") {
    const shouldCheck = /^(yes|true|1|on)$/i.test(value);
    if (shouldCheck) await locator.check();
    else if (field.type === "checkbox") await locator.uncheck();
  } else {
    await locator.fill(value);
  }
}

export function classifyAction(fields: FormFieldDescriptor[]) {
  const buttons = fields.filter(
    (field) =>
      (field.tag === "button" ||
        (field.tag === "input" &&
          /^(submit|button)$/i.test(field.type || ""))) &&
      !/(?:accept|reject|allow|decline)\s+(?:all\s+)?cookies?|continue\s+without\s+accepting|only\s+necessary|cookie\s+(?:settings|preferences)|dismiss/i.test(
        fieldLabel(field)
      )
  );
  const submit = buttons.find((field) =>
    /submit application|apply now|finish application|confirm and submit/i.test(
      fieldLabel(field)
    )
  );
  if (submit)
    return {
      kind: "submit" as const,
      label: fieldLabel(submit),
      locatorHint: submit.locatorHint
    };
  const review = buttons.find((field) =>
    /review application/i.test(fieldLabel(field))
  );
  if (review)
    return {
      kind: "review" as const,
      label: fieldLabel(review),
      locatorHint: review.locatorHint
    };
  const next = buttons.find((field) =>
    /next|continue|save and continue|review/i.test(fieldLabel(field))
  );
  return next
    ? {
        kind: "next" as const,
        label: fieldLabel(next),
        locatorHint: next.locatorHint
      }
    : { kind: "none" as const };
}

export function sameApplicationAction(
  actual: ApplicationPageResult["nextAction"],
  expected: ApplicationPageResult["nextAction"]
) {
  return (
    actual.kind === expected.kind &&
    actual.locatorHint === expected.locatorHint &&
    clean(actual.label).toLowerCase() === clean(expected.label).toLowerCase()
  );
}

export function assertExpectedBrowserAction(input: {
  advance?: boolean;
  submitApproved?: boolean;
  currentFingerprint: string;
  currentAction: ApplicationPageResult["nextAction"];
  expectedFingerprint?: string;
  expectedAction?: ApplicationPageResult["nextAction"];
}) {
  if (!input.advance && !input.submitApproved) return;
  if (!input.expectedFingerprint || !input.expectedAction) {
    throw new ApiError(
      "APPLICATION_ERROR",
      "A state-changing browser action requires the previous page fingerprint and action.",
      409
    );
  }
  if (
    input.currentFingerprint !== input.expectedFingerprint ||
    !sameApplicationAction(input.currentAction, input.expectedAction)
  ) {
    throw new ApiError(
      "APPLICATION_ERROR",
      "The application page changed after it was reviewed. It was re-observed without clicking.",
      409
    );
  }
}

async function fingerprint(page: Page, fields: FormFieldDescriptor[]) {
  const source = JSON.stringify({
    url: page.url(),
    title: await page.title(),
    fields: fields.map((field) => [
      field.tag,
      field.name,
      field.label,
      field.type
    ])
  });
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(source)
  );
  return [...new Uint8Array(digest)]
    .slice(0, 12)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function detectSubmissionOutcome(signals: {
  bodyText?: string;
  url?: string;
  previousUrl?: string;
  submitActionStillVisible?: boolean;
}) {
  const body = clean(signals.bodyText).slice(0, 20_000);
  const source = `${signals.url || ""}\n${body}`;
  const rejected = source.match(
    /(?:submission|application).{0,100}(?:failed|could not be submitted|was not submitted)|(?:error submitting|please try submitting again)/i
  );
  if (rejected) {
    return {
      submissionOutcome: "rejected" as const,
      submissionReceipt: clean(rejected[0])
    };
  }
  const confirmationText = source.match(
    /(?:thank you for (?:applying|your application)|application (?:has been |was )?(?:submitted|received)|we(?:'ve| have) received your application|confirmation(?: number| id)?\s*[:#]?\s*[a-z0-9-]+)/i
  );
  const explicitReceipt = source.match(
    /(?:application|confirmation|reference)\s+(?:id|number)\s*[:#]?\s*[a-z0-9-]+/i
  );
  const navigatedAfterSubmit = (() => {
    if (!signals.previousUrl || !signals.url) return false;
    try {
      return (
        normalizedPageUrl(signals.previousUrl) !==
        normalizedPageUrl(signals.url)
      );
    } catch {
      return signals.previousUrl !== signals.url;
    }
  })();
  // A generic thank-you sentence may already exist in an ATS template. Treat
  // it as confirmation only when the submit action caused an observable page
  // transition. A provider reference/application ID is independently strong
  // receipt evidence.
  if (
    explicitReceipt ||
    (confirmationText &&
      (navigatedAfterSubmit || signals.submitActionStillVisible === false))
  ) {
    return {
      submissionOutcome: "confirmed" as const,
      submissionReceipt: clean(explicitReceipt?.[0] || confirmationText?.[0])
    };
  }
  return { submissionOutcome: "unknown" as const };
}

async function launchOrConnect(env: Env, sessionId?: string) {
  const { acquire, chromium, endpointURLString } = await browserRuntime();
  const connectPersistent = (existingSessionId: string) => {
    const endpoint = new URL(
      endpointURLString(env.BROWSER, { sessionId: existingSessionId })
    );
    // @cloudflare/playwright uses this marker to connectOverCDP() to the
    // acquired Browser Run session instead of launching another browser. The
    // connectOverCDP wrapper also enables the persistent/default context, so
    // disconnecting a Workflow step does not dispose its pages or form state.
    endpoint.searchParams.set("browser_session", existingSessionId);
    return chromium.connectOverCDP(endpoint.toString());
  };
  if (sessionId) {
    try {
      return {
        browser: await connectPersistent(sessionId),
        connectedExisting: true
      };
    } catch (error) {
      throw new ApiError(
        "APPLICATION_ERROR",
        `The Browser Run session expired or could not be reconnected. Retry to start a new browser session. (${error instanceof Error ? error.message : "connection failed"})`,
        409
      );
    }
  }
  // Acquire first, then attach through persistent CDP. Plain connect() plus
  // browser.newContext() creates an incognito context with disposeOnDetach,
  // which loses the page as soon as this Workflow step disconnects.
  const acquired = await acquire(env.BROWSER, { keep_alive: 600_000 });
  return {
    browser: await connectPersistent(acquired.sessionId),
    connectedExisting: false
  };
}

/** Terminal-only cleanup. Never call this while a Workflow may resume. */
export async function releaseApplicationBrowserSession(
  env: Env,
  sessionId: string | undefined
) {
  if (!sessionId) return false;
  const { connect } = await browserRuntime();
  try {
    const browser = await connect(env.BROWSER, { sessionId });
    await browser.close();
    return true;
  } catch {
    // Session expiry is equivalent to successful terminal cleanup.
    return false;
  }
}

export async function processApplicationPage(
  env: Env,
  input: BrowserStepInput
): Promise<ApplicationPageResult & { browserSessionId: string }> {
  const { browser, connectedExisting } = await launchOrConnect(
    env,
    input.browserSessionId
  );
  try {
    const target = validatedApplicationTarget(input);
    const page = await activePage(
      browser,
      connectedExisting,
      target.expectedUrl,
      target.expectedOrigin
    );
    if (!connectedExisting) {
      await page.goto(input.url, {
        waitUntil: "domcontentloaded",
        timeout: 45_000
      });
    }
    assertLockedOrigin(page.url(), target.expectedOrigin);
    const challenge = await inspectHumanChallenge(page);
    const htmlMarker = challenge.signals.bodyText || "";
    const ats = detectAts(page.url(), htmlMarker.slice(0, 4000));
    if (challenge.detection) {
      const waitingFields: ApplicationWaitingField[] = [
        {
          fieldId: "human:verification",
          label: "Human verification",
          reason: challenge.detection.reason,
          inputType: "verification",
          required: true
        }
      ];
      return {
        ats,
        url: page.url(),
        origin: target.expectedOrigin,
        title: challenge.signals.title || (await page.title()),
        pageIndex: input.pageIndex,
        fingerprint: await fingerprint(page, []),
        fields: [],
        filled: 0,
        errors: [],
        nextAction: { kind: "none" },
        waitingFields,
        interruption: {
          kind: "human_verification",
          reason: challenge.detection.reason,
          fields: waitingFields
        },
        browserSessionId: browser.sessionId()
      };
    }
    const descriptors = await discoverFormFields(page);
    const mappings = await mapFormFields(env, descriptors);
    const answers = input.answers || {};
    const candidatesById = new Map(
      (input.savedAnswerCandidates || []).map((candidate) => [
        candidate.answerId,
        candidate
      ])
    );
    if (input.ownerName) {
      // Query only unresolved questions and cap the count. A large ATS page
      // must not trigger unbounded embedding traffic; retrieval failure safely
      // falls through to Human-in-the-Loop.
      const retrievalMappings = mappings
        .filter(
          (mapping) =>
            !answers[mapping.fieldId] &&
            (mapping.requiresUser ||
              !profileValue(input.profile, mapping.canonicalKey))
        )
        .slice(0, 10);
      const retrievedGroups = await Promise.all(
        retrievalMappings.map(async (mapping) => {
          const descriptor = descriptors.find(
            (field) => field.fieldId === mapping.fieldId
          );
          const question = descriptor
            ? applicationQuestionText(descriptor)
            : "";
          if (!question) return [];
          try {
            return await retrieveRelevantMemories(
              env,
              input.ownerName!,
              `Job application question: ${question}`,
              5
            );
          } catch {
            return [];
          }
        })
      );
      for (const memory of retrievedGroups.flat()) {
        const candidate = parseSavedAnswerMemory(memory);
        if (!candidate) continue;
        const existing = candidatesById.get(candidate.answerId);
        if (
          !existing ||
          (candidate.similarity || 0) > (existing.similarity || 0)
        ) {
          candidatesById.set(candidate.answerId, candidate);
        }
      }
    }
    const savedAnswerCandidates = [...candidatesById.values()];
    const fields: ResolvedField[] = mappings.map((mapping) => {
      const descriptor = descriptors.find(
        (field) => field.fieldId === mapping.fieldId
      )!;
      const reusableAnswer = selectSavedAnswer(
        descriptor,
        mapping.canonicalKey,
        savedAnswerCandidates,
        0.84
      );
      return resolveApplicationField(
        descriptor,
        mapping,
        answers[mapping.fieldId],
        profileValue(input.profile, mapping.canonicalKey),
        // Historical answers follow the structured/exact profile and only
        // arrive after selectSavedAnswer's provenance/sensitivity checks.
        reusableAnswer?.value
      );
    });

    // Bind state-changing clicks to the page as it was observed before this
    // invocation mutates any field values. Otherwise an approved page would
    // fingerprint differently merely because the same answers were re-filled.
    const nextAction = classifyAction(descriptors);
    const observedFingerprint = await fingerprint(page, descriptors);
    assertExpectedBrowserAction({
      advance: input.advance,
      submitApproved: input.submitApproved,
      currentFingerprint: observedFingerprint,
      currentAction: nextAction,
      expectedFingerprint: input.expectedFingerprint,
      expectedAction: input.expectedAction
    });

    let filled = 0;
    const errors: string[] = [];
    const fillFailures = new Set<string>();
    for (const field of fields) {
      if (!shouldFillResolvedField(field)) continue;
      try {
        await fillLocator(
          env,
          page,
          field.descriptor,
          field.value,
          input.profile
        );
        filled += 1;
      } catch (error) {
        if (field.descriptor.required) {
          fillFailures.add(field.descriptor.fieldId);
        }
        errors.push(
          `${fieldLabel(field.descriptor)}: ${
            error instanceof Error ? error.message : "fill failed"
          }`
        );
      }
    }

    let currentFingerprint = await fingerprint(page, descriptors);
    const waitingFields = fields
      .map((field) =>
        waitingFieldFor(field, fillFailures.has(field.descriptor.fieldId))
      )
      .filter((field): field is ApplicationWaitingField => Boolean(field));
    const interruption = waitingFields.length
      ? {
          kind: "questions" as const,
          reason:
            "One or more application questions require a verified user answer.",
          fields: waitingFields
        }
      : undefined;

    let actionAtClick = nextAction;
    if (waitingFields.length === 0 && (input.advance || input.submitApproved)) {
      assertLockedOrigin(page.url(), target.expectedOrigin);
      // Filling a dynamic ATS form can replace buttons, add fields, or even
      // navigate. Re-observe immediately before the state-changing click and
      // bind the action to the previously approved fingerprint once more.
      const clickDescriptors = await discoverFormFields(page);
      actionAtClick = classifyAction(clickDescriptors);
      currentFingerprint = await fingerprint(page, clickDescriptors);
      assertExpectedBrowserAction({
        advance: input.advance,
        submitApproved: input.submitApproved,
        currentFingerprint,
        currentAction: actionAtClick,
        expectedFingerprint: input.expectedFingerprint,
        expectedAction: input.expectedAction
      });
    }

    if (
      input.advance &&
      waitingFields.length === 0 &&
      actionAtClick.kind === "next" &&
      actionAtClick.locatorHint
    ) {
      await page.locator(actionAtClick.locatorHint).first().click();
      await page.waitForTimeout(750);
      assertLockedOrigin(page.url(), target.expectedOrigin);
    }

    let submission: ReturnType<typeof detectSubmissionOutcome> | undefined;
    if (
      input.submitApproved &&
      waitingFields.length === 0 &&
      actionAtClick.kind === "submit" &&
      actionAtClick.locatorHint
    ) {
      const previousUrl = page.url();
      const submitLocator = page.locator(actionAtClick.locatorHint).first();
      await submitLocator.click();
      await page.waitForTimeout(1000);
      assertLockedOrigin(page.url(), target.expectedOrigin);
      const submitActionStillVisible = await submitLocator
        .isVisible()
        .catch(() => false);
      const postSubmitText = await page
        .locator("body")
        .innerText({ timeout: 10_000 })
        .catch(() => "");
      submission = detectSubmissionOutcome({
        bodyText: postSubmitText,
        url: page.url(),
        previousUrl,
        submitActionStillVisible
      });
    }

    return {
      ats,
      url: page.url(),
      origin: target.expectedOrigin,
      title: await page.title(),
      pageIndex: input.pageIndex,
      fingerprint: currentFingerprint,
      fields,
      filled,
      errors,
      nextAction: actionAtClick,
      waitingFields,
      interruption,
      ...submission,
      browserSessionId: browser.sessionId()
    };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(
      "APPLICATION_ERROR",
      error instanceof Error
        ? error.message
        : "Application browser step failed.",
      502
    );
  } finally {
    // This browser was always attached through persistent connectOverCDP(),
    // including directly after acquire(). close() therefore disconnects this
    // Worker while preserving the default context, pages, cookies, and form
    // state for the next durable Workflow step.
    await browser.close().catch(() => undefined);
  }
}

// Unit-testable invariant for shadow mode. Browser steps may navigate through
// Next/Continue pages, but final submission is never clicked in this module.
export function canShadowClick(action: ApplicationPageResult["nextAction"]) {
  return action.kind === "next";
}
