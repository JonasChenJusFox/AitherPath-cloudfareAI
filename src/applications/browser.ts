import { ApiError } from "../utils/api";
import { PRODUCTION_ORIGIN } from "../utils/site";
import { retrieveRelevantMemories } from "../agent/memoryRag";
import { detectHumanChallenge } from "./challenge";
import {
  detectControlKind,
  expectedCheckState,
  matchControlOption,
  matchGeographicOption,
  matchInstitutionOption,
  normalizeDateValue,
  normalizeOptionText,
  parseMultiSelectValues,
  verifyControlState,
  type ActualControlState,
  type ControlKind,
  type ExpectedControlState
} from "./controlAdapters";
import { mapFormFields } from "./fieldMapper";
import { languageMatrixAnswer, languageMatrixTarget } from "./languageMatrix";
import {
  assistedOpenAnswerRequest,
  generatedOpenAnswerKey,
  generatedOpenAnswerValue,
  openAnswerQuestionIdentity
} from "./openAnswerGenerator";
import { isExplicitPermanentProfileKey, profileValue } from "./profile";
import {
  planRepeatableSection,
  type AddRepeatableItemAction,
  type RepeatableSectionDescriptor
} from "./repeatableSections";
import {
  applicationQuestionText,
  isPromptBoundNativeRadio,
  parseSavedAnswerMemory,
  selectSavedAnswer
} from "./savedAnswers";
import type {
  ApplicantProfile,
  ApplicationOperation,
  ApplicationPageResult,
  ApplicationWaitingField,
  AtsKind,
  FieldMapping,
  FormOptionDescriptor,
  FormFieldDescriptor,
  FormControlKind,
  GeneratedApplicationAnswerState,
  RepeatSectionKind,
  ResolvedField,
  SavedAnswerCandidate
} from "./types";

type Browser = Awaited<
  ReturnType<(typeof import("@cloudflare/playwright"))["launch"]>
>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;

export const MAX_APPLICATION_RESULT_OPTIONS = 100;
export const MAX_DISCOVERED_APPLICATION_CONTROLS = 400;
export const MAX_DISCOVERED_OPTION_PREVIEW = 80;
const MAX_LIVE_SELECT_OPTIONS = 10_000;
export const OFFER_DEADLINE_PRESENCE_ANSWER_ID =
  "conditional-offer-deadline-presence";

export type BrowserStepInput = {
  url: string;
  pageIndex: number;
  profile: ApplicantProfile;
  company?: string;
  jobTitle?: string;
  /** Authenticated account partition used for semantic answer retrieval. */
  ownerName?: string;
  answers?: Record<string, string>;
  /** RAG candidates scoped to this authenticated user. */
  savedAnswerCandidates?: SavedAnswerCandidate[];
  /** Run-scoped AI drafts kept separate from user-confirmed answers. */
  generatedAnswers?: GeneratedApplicationAnswerState;
  browserSessionId?: string;
  /** The durable Workflow acquired this session immediately before this step. */
  initializeBrowserSession?: boolean;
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

/**
 * Plan one custom-listbox choice without toggling an option that is already
 * selected.  Keeping this pure makes the idempotency rule independently
 * testable from Browser Run.
 */
export function planCustomOptionInteraction(
  requestedValue: string,
  options: FormOptionDescriptor[]
) {
  const match = matchControlOption(requestedValue, options);
  if (!match.option || match.ambiguous) {
    throw new Error("No unambiguous custom-dropdown option matched.");
  }
  return {
    index: match.index,
    label: match.option.label,
    shouldClick: options[match.index]?.selected !== true
  };
}

/** Playwright expects one option for a single select and an array for multiple. */
export function nativeSelectOptionArgument<T>(
  selected: T[],
  multiple: boolean
) {
  return multiple ? selected : selected[0];
}

/** Repeat-item suffixes vary between zero- and one-based ATS implementations. */
export function repeatIndexesInDomOrder(
  fields: Array<{
    repeatKind?: string;
    repeatItemRef?: string;
    controlKind?: FormControlKind;
  }>
) {
  const indexes = new Map<string, number>();
  return fields.map((field) => {
    if (
      (field.repeatKind !== "education" && field.repeatKind !== "experience") ||
      !field.repeatItemRef
    ) {
      return undefined;
    }
    const key = `${field.repeatKind}:${field.repeatItemRef}`;
    if (!indexes.has(key)) {
      const existing = [...indexes.keys()].filter((candidate) =>
        candidate.startsWith(`${field.repeatKind}:`)
      ).length;
      indexes.set(key, existing);
    }
    return indexes.get(key);
  });
}

/**
 * Stable across rescans of the same form, unlike a DOM-array index.
 * questionText is deliberately excluded so adding shared prompt context does
 * not invalidate answers already keyed to the underlying control.
 */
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
      url.origin === PRODUCTION_ORIGIN &&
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
      'input, textarea, select, button, [role="button"], [role="combobox"], [role="radio"], [role="checkbox"], [role="switch"], [contenteditable="true"]'
    )
    .evaluateAll(
      (elements, limits) => {
        const visible = (element: Element) => {
          const html = element as HTMLElement;
          const style = window.getComputedStyle(html);
          const rect = html.getBoundingClientRect();
          const directlyVisible =
            style.visibility !== "hidden" &&
            style.display !== "none" &&
            rect.width > 0 &&
            rect.height > 0;
          if (directlyVisible) return true;
          // Styled ATS controls commonly hide the native checkbox/radio while a
          // visible label remains interactive. Keep that native control so its
          // checked state can still be changed and verified deterministically.
          if (
            html instanceof HTMLInputElement &&
            /^(?:checkbox|radio)$/i.test(html.type)
          ) {
            const label =
              (html.id
                ? document.querySelector(`label[for="${CSS.escape(html.id)}"]`)
                : null) || html.closest("label");
            if (label) {
              const labelStyle = window.getComputedStyle(label as HTMLElement);
              const labelRect = (label as HTMLElement).getBoundingClientRect();
              return (
                labelStyle.visibility !== "hidden" &&
                labelStyle.display !== "none" &&
                labelRect.width > 0 &&
                labelRect.height > 0
              );
            }
          }
          return false;
        };
        const cssEscape = (value: string) =>
          value.replace(/([ #;?%&,.+*~':"!^$[\]()=>|/@])/g, "\\$1");
        return elements
          .filter(visible)
          .slice(0, limits.controlLimit)
          .map((element, index) => {
            const html = element as HTMLElement & {
              value?: string;
              name?: string;
              type?: string;
              required?: boolean;
              autocomplete?: string;
              maxLength?: number;
              options?: HTMLOptionsCollection;
              multiple?: boolean;
              checked?: boolean;
              disabled?: boolean;
              readOnly?: boolean;
              files?: FileList;
              checkValidity?: () => boolean;
            };
            const id = html.id || undefined;
            const name = html.name || undefined;
            const role = html.getAttribute("role") || undefined;
            const ariaControls =
              html.getAttribute("aria-controls") || undefined;
            const ariaHasPopup =
              html.getAttribute("aria-haspopup") || undefined;
            const staticText = (source: Element | null | undefined) => {
              if (!source) return "";
              const clone = source.cloneNode(true) as HTMLElement;
              clone
                .querySelectorAll(
                  'input, textarea, select, button, [role="combobox"], [role="listbox"], [contenteditable="true"], [data-aitherpath-dynamic-value]'
                )
                .forEach((candidate) => candidate.remove());
              return (clone.textContent || "").replace(/\s+/g, " ").trim();
            };
            const labelled =
              (id
                ? document.querySelector(`label[for="${CSS.escape(id)}"]`)
                : null) || html.closest("label");
            const siblingLabel =
              html.previousElementSibling?.matches("label") === true
                ? html.previousElementSibling
                : html.nextElementSibling?.matches("label") === true
                  ? html.nextElementSibling
                  : null;
            const ariaLabelledText = (
              html.getAttribute("aria-labelledby") || ""
            )
              .split(/\s+/)
              .filter(Boolean)
              .flatMap((reference) => {
                const source = document.getElementById(reference);
                // A referenced descendant is normally the trigger's mutable
                // display value (for example, "3 skills selected").
                return source && !html.contains(source)
                  ? [staticText(source)]
                  : [];
              })
              .filter(Boolean)
              .join(" ");
            const mutableDisplayControl =
              /^(?:combobox|listbox)$/i.test(role || "") ||
              /^(?:listbox|menu)$/i.test(ariaHasPopup || "") ||
              html.getAttribute("data-multiselect") === "true" ||
              html.isContentEditable;
            const actionLabel =
              html.tagName === "BUTTON" && !mutableDisplayControl
                ? html.textContent
                : html.tagName === "INPUT" &&
                    /^(?:button|submit)$/i.test(html.type || "")
                  ? html.value
                  : undefined;
            const applicationQuestion = html.closest(
              ".application-question.custom-question"
            );
            const applicationQuestionPrompt =
              applicationQuestion?.querySelector(
                ".application-label.full-width.multiple-select > .text, .application-label > .text"
              ) || applicationQuestion?.querySelector(".application-label");
            const heading = html
              .closest("fieldset, section, form, div")
              ?.querySelector("legend, h1, h2, h3, h4");
            const labelledText = staticText(labelled);
            const siblingLabelText = staticText(siblingLabel);
            const applicationQuestionPromptText = staticText(
              applicationQuestionPrompt
            );
            const groupSelector =
              'fieldset, [role="group"], [role="radiogroup"], [data-question], [data-question-id], .application-question, .custom-question, .form-group, .question, .application-field';
            const semanticGroup = html.closest(groupSelector);
            const genericPrompt = semanticGroup?.querySelector(
              "legend, [data-question-label], .question-label, .field-label, .application-label > .text, .application-label, h1, h2, h3, h4"
            );
            const genericPromptText = staticText(genericPrompt);
            const questionText =
              applicationQuestionPromptText ||
              (genericPromptText && genericPromptText !== labelledText
                ? genericPromptText
                : "");
            const groupId = (() => {
              if (!semanticGroup) return undefined;
              const explicit =
                semanticGroup.getAttribute("data-question-id") ||
                semanticGroup.getAttribute("data-question") ||
                semanticGroup.id ||
                semanticGroup.getAttribute("name");
              if (explicit) return `group-${explicit}`;
              const groups = Array.from(
                document.querySelectorAll(groupSelector)
              );
              const groupIndex = groups.indexOf(semanticGroup);
              return groupIndex >= 0 ? `group-${groupIndex}` : undefined;
            })();
            const headingText = staticText(heading);
            const staticLabel =
              labelledText ||
              siblingLabelText ||
              ariaLabelledText ||
              html.getAttribute("aria-label") ||
              actionLabel ||
              undefined;
            const safeNearbyText = [
              labelledText,
              siblingLabelText,
              ariaLabelledText,
              headingText
            ]
              .filter(Boolean)
              .filter(
                (value, position, values) => values.indexOf(value) === position
              )
              .join(" ");
            const idSelector = id ? `#${cssEscape(id)}` : undefined;
            const nameSelector = name
              ? `${html.tagName.toLowerCase()}[name="${name.replace(/"/g, '\\"')}"]`
              : undefined;
            let locatorHint = idSelector || nameSelector;
            if (!locatorHint) {
              const marker =
                html.getAttribute("data-aitherpath-field") ||
                `control-${index}`;
              html.setAttribute("data-aitherpath-field", marker);
              locatorHint = `[data-aitherpath-field="${marker}"]`;
            }
            const locatorIndex = Array.from(
              document.querySelectorAll(locatorHint)
            ).indexOf(html);
            const explicitRepeatRoot = html.closest(
              "[data-aitherpath-repeat-kind], [data-repeatable-item], [data-repeatable-section]"
            ) as HTMLElement | null;
            const declaredRepeatKind =
              html.getAttribute("data-repeatable-add") ||
              explicitRepeatRoot?.getAttribute("data-repeatable-item") ||
              explicitRepeatRoot?.getAttribute("data-repeatable-section") ||
              explicitRepeatRoot?.dataset.aitherpathRepeatKind;
            const repeatContext = [
              declaredRepeatKind,
              explicitRepeatRoot?.id,
              explicitRepeatRoot?.className,
              id,
              name,
              labelledText,
              siblingLabelText,
              headingText,
              html.getAttribute("data-testid"),
              html.getAttribute("data-qa"),
              staticLabel
            ]
              .filter(Boolean)
              .join(" ");
            const repeatKind = /education|school|college|university/i.test(
              repeatContext
            )
              ? "education"
              : /experience|employment|work\s*history|employer/i.test(
                    repeatContext
                  )
                ? "experience"
                : undefined;
            const repeatItemRoot = repeatKind
              ? (html.closest(
                  `[data-aitherpath-repeat-item], [data-repeat-item], [data-${repeatKind}-item], [data-repeatable-item="${repeatKind}"]`
                ) as HTMLElement | null)
              : null;
            const indexedRepeatItem = `${name || ""} ${id || ""}`.match(
              /(?:education|experience|employment)[^\d]*(\d+)/i
            )?.[1];
            const declaredRepeatItemIndex =
              repeatItemRoot?.getAttribute("data-item-index");
            const repeatItemRef =
              repeatItemRoot?.getAttribute("data-aitherpath-repeat-item") ||
              repeatItemRoot?.getAttribute("data-repeat-item") ||
              (repeatItemRoot
                ? `${repeatKind}-item-${declaredRepeatItemIndex || index}`
                : indexedRepeatItem
                  ? `${repeatKind}-item-${indexedRepeatItem}`
                  : undefined);
            if (repeatItemRoot && repeatItemRef) {
              repeatItemRoot.setAttribute(
                "data-aitherpath-repeat-item",
                repeatItemRef
              );
            }
            const controlledElement = ariaControls
              ? document.getElementById(ariaControls)
              : null;
            const isMultiSelect =
              Boolean(html.multiple) ||
              html.getAttribute("data-multiselect") === "true" ||
              controlledElement?.getAttribute("aria-multiselectable") ===
                "true";
            const optionCount = html.options?.length;
            const optionDetails = html.options
              ? Array.from(html.options)
                  .slice(0, limits.optionPreviewLimit)
                  .map((option) => ({
                    label: option.textContent || "",
                    value: option.value,
                    selected: option.selected,
                    disabled: option.disabled
                  }))
              : undefined;
            return {
              tag: html.tagName.toLowerCase(),
              role,
              type: html.type || undefined,
              name,
              id,
              label: staticLabel,
              ariaLabel: html.getAttribute("aria-label") || undefined,
              placeholder: html.getAttribute("placeholder") || undefined,
              autocomplete: html.autocomplete || undefined,
              maxLength:
                typeof html.maxLength === "number" && html.maxLength > 0
                  ? html.maxLength
                  : undefined,
              required:
                Boolean(html.required) ||
                html.getAttribute("aria-required") === "true",
              optionDetails,
              multiple:
                isMultiSelect ||
                html.getAttribute("aria-multiselectable") === "true",
              checked:
                typeof html.checked === "boolean"
                  ? html.checked
                  : html.getAttribute("aria-checked") === "true",
              disabled:
                Boolean(html.disabled) ||
                html.getAttribute("aria-disabled") === "true",
              readOnly:
                Boolean(html.readOnly) ||
                html.getAttribute("aria-readonly") === "true",
              ariaExpanded: html.hasAttribute("aria-expanded")
                ? html.getAttribute("aria-expanded") === "true"
                : undefined,
              ariaControls,
              ariaHasPopup,
              ariaInvalid:
                html.getAttribute("aria-invalid") === "true" ||
                (typeof html.checkValidity === "function" &&
                  Boolean(
                    /^(?:checkbox|radio)$/i.test(html.type || "")
                      ? html.checked
                      : html.value?.trim()
                  ) &&
                  !html.checkValidity()) ||
                undefined,
              contentEditable: html.isContentEditable,
              selectedValues: html.options
                ? Array.from(html.options)
                    .filter((option) => option.selected)
                    .slice(0, 50)
                    .map((option) => option.textContent || option.value)
                : undefined,
              optionCount,
              optionsTruncated:
                typeof optionCount === "number" &&
                optionCount > limits.optionPreviewLimit,
              sectionHeading: headingText || undefined,
              groupId,
              questionText: questionText || undefined,
              // Parent text can contain answers from sibling controls. Retain
              // only associated, value-free semantic text.
              nearbyText: safeNearbyText || undefined,
              currentValue: html.value || undefined,
              locatorHint,
              locatorIndex: Math.max(0, locatorIndex),
              repeatKind,
              repeatItemRef,
              repeatItemIndex:
                declaredRepeatItemIndex !== undefined &&
                declaredRepeatItemIndex !== null &&
                Number.isInteger(Number(declaredRepeatItemIndex))
                  ? Number(declaredRepeatItemIndex)
                  : undefined,
              repeatSectionId: repeatKind ? `repeat-${repeatKind}` : undefined
            };
          });
      },
      {
        controlLimit: MAX_DISCOVERED_APPLICATION_CONTROLS,
        optionPreviewLimit: MAX_DISCOVERED_OPTION_PREVIEW
      }
    );

  const occurrences = new Map<string, number>();
  const repeatOccurrences = new Map<string, number>();
  const repeatItemIndexes = repeatIndexesInDomOrder(raw);
  return raw.map((field, fieldIndex) => {
    const repeatKind: RepeatSectionKind | undefined =
      field.repeatKind === "education" || field.repeatKind === "experience"
        ? field.repeatKind
        : undefined;
    const normalizedTag =
      field.role === "button"
        ? ("button" as const)
        : field.tag === "button" &&
            /^(?:combobox|listbox|radio|checkbox|switch)$/i.test(
              field.role || ""
            )
          ? ("other" as const)
          : ["input", "textarea", "select", "button"].includes(field.tag)
            ? (field.tag as FormFieldDescriptor["tag"])
            : ("other" as const);
    const optionDetails = field.optionDetails
      ?.map((option) => ({ ...option, label: clean(option.label) }))
      .filter((option) => Boolean(option.label));
    const descriptor = {
      ...field,
      tag: normalizedTag,
      repeatKind,
      label: clean(field.label),
      ariaLabel: clean(field.ariaLabel),
      placeholder: clean(field.placeholder),
      sectionHeading: clean(field.sectionHeading),
      groupId: clean(field.groupId),
      questionText: clean(field.questionText),
      nearbyText: clean(field.nearbyText),
      options: optionDetails?.map((option) => option.label),
      optionDetails
    };
    const controlKind = descriptorControlKind(descriptor);
    const baseId = stableFieldId(descriptor);
    const occurrence = occurrences.get(baseId) || 0;
    occurrences.set(baseId, occurrence + 1);
    let repeatIndex: number | undefined;
    if (repeatKind && controlKind !== "button") {
      if (field.repeatItemRef) {
        // Numeric suffixes and data-item-index attributes are not trustworthy:
        // some ATS pages start at 0 and others at 1. DOM item order is the
        // stable zero-based index into the structured resume arrays.
        repeatIndex = repeatItemIndexes[fieldIndex];
      } else {
        const semantic = clean(
          field.label || field.ariaLabel || field.name || field.id
        )
          .toLowerCase()
          .replace(/\d+/g, "#");
        const repeatKey = `${repeatKind}:${semantic}`;
        repeatIndex = repeatOccurrences.get(repeatKey) || 0;
        repeatOccurrences.set(repeatKey, repeatIndex + 1);
      }
    }
    return {
      ...descriptor,
      controlKind,
      repeatKind,
      repeatIndex,
      repeatItemRef:
        field.repeatItemRef ||
        (repeatKind !== undefined && repeatIndex !== undefined
          ? `${repeatKind}-item-${repeatIndex}`
          : undefined),
      fieldId: stableFieldId(descriptor, occurrence)
    };
  }) satisfies FormFieldDescriptor[];
}

export function descriptorControlKind(
  field: Pick<
    FormFieldDescriptor,
    | "tag"
    | "type"
    | "role"
    | "label"
    | "ariaLabel"
    | "placeholder"
    | "ariaHasPopup"
    | "multiple"
    | "contentEditable"
  >
): FormControlKind {
  const kind = detectControlKind({
    tag: field.tag,
    type: field.type,
    role: field.role,
    label: field.label,
    ariaLabel: field.ariaLabel,
    placeholder: field.placeholder,
    ariaHasPopup: field.ariaHasPopup,
    multiple: field.multiple,
    contentEditable: field.contentEditable
  });
  if (kind === "native-select") return "native_select";
  if (kind === "multi-select") {
    return field.tag === "select" ? "native_multiselect" : "multiselect";
  }
  if (kind === "month" || kind === "date") return "date";
  if (kind === "listbox") return "combobox";
  if (kind === "radio-group") return "radio";
  if (kind === "checkbox-group") return "checkbox";
  if (
    kind === "text" ||
    kind === "textarea" ||
    kind === "checkbox" ||
    kind === "radio" ||
    kind === "combobox" ||
    kind === "file" ||
    kind === "contenteditable" ||
    kind === "button"
  ) {
    return kind;
  }
  return "unknown";
}

/** Scope custom-option discovery and verification to one controlled listbox. */
export function controlledListboxSelector(ariaControls?: string) {
  return ariaControls
    ? `[id="${ariaControls.replace(/"/g, '\\"')}"]`
    : '[role="listbox"]';
}

function fieldLabel(field: FormFieldDescriptor) {
  return (
    field.label ||
    field.ariaLabel ||
    field.questionText ||
    field.placeholder ||
    field.name ||
    field.id ||
    field.fieldId
  );
}

/**
 * Native radio options are discovered as individual controls so each option
 * can retain its stable DOM locator and field ID. Treat options that share a
 * name (or fallback locator) and question as one logical answer at the HITL
 * boundary without changing those durable control identities.
 */
function nativeRadioGroupKey(field: FormFieldDescriptor) {
  if (!isPromptBoundNativeRadio(field)) {
    return undefined;
  }
  const controlIdentity =
    clean(field.name) || clean(field.groupId) || clean(field.locatorHint);
  const questionIdentity = [field.sectionHeading, field.questionText]
    .map((value) => clean(value))
    .filter(Boolean)
    .join(" ")
    .normalize("NFKC")
    .toLowerCase();
  return controlIdentity && questionIdentity
    ? `${controlIdentity}\n${questionIdentity}`
    : undefined;
}

function nativeRadioGroupAnswerId(field: FormFieldDescriptor) {
  const groupKey = nativeRadioGroupKey(field);
  return groupKey ? `radio-group-${hashString(groupKey)}` : undefined;
}

function isOfferDeadlineController(field: FormFieldDescriptor) {
  return (
    field.type?.toLowerCase() === "radio" &&
    /\boffer\s+deadlines?\b/i.test(applicationQuestionText(field))
  );
}

export function requiresCurrentRunConditionalAnswer(
  field: Partial<FormFieldDescriptor>
) {
  return (
    field.tag === "input" &&
    field.type?.toLowerCase() === "checkbox" &&
    /\bif\s+so\b.{0,120}\bdates?\b/i.test(clean(field.questionText))
  );
}

function conditionalDateCheckboxGroupKey(field: FormFieldDescriptor) {
  if (!requiresCurrentRunConditionalAnswer(field)) return undefined;
  const controlIdentity =
    clean(field.name) || clean(field.groupId) || clean(field.questionText);
  const questionIdentity = clean(field.questionText)
    .normalize("NFKC")
    .toLowerCase();
  return controlIdentity && questionIdentity
    ? `${controlIdentity}\n${questionIdentity}`
    : undefined;
}

function conditionalDateCheckboxAnswerId(field: FormFieldDescriptor) {
  const groupKey = conditionalDateCheckboxGroupKey(field);
  return groupKey ? `checkbox-group-${hashString(groupKey)}` : undefined;
}

function nativeCheckboxGroupKey(field: FormFieldDescriptor) {
  if (
    field.tag !== "input" ||
    field.type?.toLowerCase() !== "checkbox" ||
    conditionalDateCheckboxGroupKey(field)
  ) {
    return undefined;
  }
  const questionIdentity = [field.sectionHeading, field.questionText]
    .map((value) => clean(value))
    .filter(Boolean)
    .join(" ")
    .normalize("NFKC")
    .toLowerCase();
  const groupedName = /\[\]$/.test(clean(field.name));
  const groupedPrompt =
    /\b(?:check\s+all|select\s+all|pick\s+\d|select\s+\d|choose\s+\d|preferred\b.*\bproducts?)\b/i.test(
      questionIdentity
    );
  const groupIdentity = clean(field.name) || clean(field.groupId);
  return questionIdentity && groupIdentity && (groupedName || groupedPrompt)
    ? `${groupIdentity}\n${questionIdentity}`
    : undefined;
}

function nativeCheckboxGroupAnswerId(field: FormFieldDescriptor) {
  const groupKey = nativeCheckboxGroupKey(field);
  return groupKey ? `checkbox-group-${hashString(groupKey)}` : undefined;
}

function generatedNativeCheckboxGroupAnswerValue(
  state: GeneratedApplicationAnswerState | undefined,
  pageIndex: number,
  field: FormFieldDescriptor
) {
  const answerId = nativeCheckboxGroupAnswerId(field);
  if (!answerId) return undefined;
  const draft = state?.[generatedOpenAnswerKey(pageIndex, answerId)];
  return draft?.questionIdentity ===
    openAnswerQuestionIdentity(
      clean(field.questionText) || applicationQuestionText(field)
    )
    ? draft.value.trim() || undefined
    : undefined;
}

function isProfessionalPreferenceCheckboxGroup(field: FormFieldDescriptor) {
  return Boolean(
    nativeCheckboxGroupKey(field) &&
    /\b(?:preferred|preference|most interested|product\(s\)|products?)\b/i.test(
      clean(field.questionText) || applicationQuestionText(field)
    )
  );
}

function offerDeadlineAnswer(fields: ResolvedField[]) {
  const controller = fields.find(
    (field) =>
      nativeRadioGroupKey(field.descriptor) &&
      /\boffer\s+deadlines?\b/i.test(
        applicationQuestionText(field.descriptor)
      ) &&
      field.value?.trim()
  );
  return controller?.value?.trim().toLowerCase();
}

function nativeRadioGroupOptions(fields: ResolvedField[]) {
  return fields
    .map(({ descriptor }) =>
      clean(descriptor.label || descriptor.ariaLabel || descriptor.currentValue)
    )
    .filter(
      (option, index, options) =>
        Boolean(option) &&
        options.findIndex(
          (candidate) => candidate.toLowerCase() === option.toLowerCase()
        ) === index
    );
}

/**
 * Return the prompt-bound current-run answer for every member of a native
 * radio group. Legacy per-option answers intentionally fall through to one
 * fresh grouped HITL question instead of crossing a changed legal prompt.
 */
export function currentRunAnswerForDescriptor(
  descriptor: FormFieldDescriptor,
  answers: Record<string, string>
) {
  const stableDeadlineAnswer = isOfferDeadlineController(descriptor)
    ? answers[OFFER_DEADLINE_PRESENCE_ANSWER_ID]?.trim()
    : undefined;
  if (stableDeadlineAnswer) return stableDeadlineAnswer;
  const groupAnswerId = nativeRadioGroupAnswerId(descriptor);
  const checkboxAnswerId = conditionalDateCheckboxAnswerId(descriptor);
  const nativeCheckboxAnswerId = nativeCheckboxGroupAnswerId(descriptor);
  if (!groupAnswerId && !checkboxAnswerId && !nativeCheckboxAnswerId) {
    return answers[descriptor.fieldId];
  }

  // The group ID includes the normalized shared prompt. Do not reuse legacy
  // per-option IDs here: a dynamic ATS can keep the same radio controls while
  // changing the legal question they represent.
  return (
    answers[
      groupAnswerId || checkboxAnswerId || nativeCheckboxAnswerId!
    ]?.trim() || undefined
  );
}

function waitingInputType(
  field: FormFieldDescriptor
): ApplicationWaitingField["inputType"] {
  if (
    field.controlKind === "multiselect" ||
    field.controlKind === "native_multiselect"
  )
    return "multiselect";
  if (field.controlKind === "date") return "date";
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
    field.descriptor.questionText,
    field.descriptor.nearbyText
  ]
    .filter(Boolean)
    .join(" ");
  if (
    /(?:why|describe|explain|tell us|additional question|screening|motivation|experience with|\bconfirm\b)/i.test(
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
  // Generated answers pass a deterministic non-sensitive policy and are kept
  // separate from user-confirmed memory. They may satisfy this run only.
  if (field.mapping.valueSource === "generated") {
    return !field.mapping.sensitive;
  }
  return (
    field.mapping.valueSource === "profile" &&
    isExplicitPermanentProfileKey(field.mapping.canonicalKey)
  );
}

/**
 * Resolves a field in this order: current-run answer, exact permanent profile,
 * a write-once generated draft, ordinary structured resume/profile value,
 * reusable historical answer, then missing/HITL. This lets a targeted draft
 * answer a broad narrative question instead of pasting (for example) one raw
 * work-description field into it.
 * Sensitive permanent-profile values are safe here because profile.ts only
 * exposes them from dedicated exact keys and never from inferred text.
 */
export function resolveApplicationField(
  descriptor: FormFieldDescriptor,
  mapping: FieldMapping,
  currentAnswer: string | undefined,
  profileFieldValue: string | undefined,
  historicalAnswer?: string,
  generatedAnswer?: string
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
  const explicitPermanent = isExplicitPermanentProfileKey(mapping.canonicalKey);
  if (profileValue && explicitPermanent) {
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

  const generated = generatedAnswer?.trim() || undefined;
  if (generated && !mapping.sensitive) {
    return {
      descriptor,
      mapping: {
        ...mapping,
        confidence: 0.9,
        requiresUser: false,
        valueSource: "generated"
      },
      value: generated
    };
  }

  if (profileValue) {
    return {
      descriptor,
      mapping: {
        ...mapping,
        valueSource: "profile"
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

/** A radio group is mutated by checking its selected member only. */
export function shouldApplyResolvedField(
  field: ResolvedField
): field is ResolvedField & { value: string } {
  if (!shouldFillResolvedField(field)) return false;
  const kind =
    field.descriptor.controlKind || descriptorControlKind(field.descriptor);
  return (
    kind !== "radio" ||
    expectedCheckStateForField("radio", field.descriptor, field.value)
      .checked === true
  );
}

function normalizedControlText(value?: string) {
  return clean(value).normalize("NFKC").toLowerCase();
}

/** Avoid repeating verified mutations when a durable workflow re-observes. */
export function resolvedFieldNeedsMutation(field: ResolvedField) {
  if (!shouldApplyResolvedField(field)) return false;
  const descriptor = field.descriptor;
  const kind = descriptor.controlKind || descriptorControlKind(descriptor);
  if (kind === "checkbox" || kind === "radio") {
    const expected = expectedCheckStateForField(kind, descriptor, field.value);
    return expected.checked === null || descriptor.checked !== expected.checked;
  }
  if (kind === "native_select" || kind === "combobox") {
    const selected = (descriptor.selectedValues || [])
      .map((value) => clean(value))
      .filter(Boolean);
    if (selected.length > 0) {
      const selectedOptions = selected.map((label) => ({ label }));
      const match =
        field.mapping.canonicalKey === "education.school"
          ? matchInstitutionOption(field.value, selectedOptions)
          : field.mapping.canonicalKey === "contact.country"
            ? matchGeographicOption(field.value, selectedOptions, "country")
            : field.mapping.canonicalKey === "contact.region"
              ? matchGeographicOption(field.value, selectedOptions, "region")
              : matchControlOption(field.value, selectedOptions);
      if (match.option && !match.ambiguous) return false;
    }
  }
  if (kind === "native_multiselect" || kind === "multiselect") {
    const selected = (descriptor.selectedValues || [])
      .map(normalizedControlText)
      .filter(Boolean)
      .sort();
    const requested = parseMultiSelectValues(
      field.value,
      descriptor.options || []
    )
      .map(normalizedControlText)
      .filter(Boolean)
      .sort();
    if (
      requested.length > 0 &&
      requested.length === selected.length &&
      requested.every((value, index) => value === selected[index])
    ) {
      return false;
    }
  }
  if (
    kind === "text" ||
    kind === "textarea" ||
    kind === "date" ||
    kind === "combobox"
  ) {
    if (
      normalizedControlText(descriptor.currentValue) ===
      normalizedControlText(field.value)
    ) {
      return false;
    }
  }
  return true;
}

export function descriptorHasObservedValue(field: FormFieldDescriptor) {
  const kind = field.controlKind || descriptorControlKind(field);
  if (kind === "checkbox" || kind === "radio") return field.checked === true;
  if (kind === "native_select" || kind === "native_multiselect") {
    return Boolean(
      field.selectedValues?.some(
        (value) =>
          clean(value) &&
          !/^(?:choose|select|click here|please select)\b/i.test(clean(value))
      )
    );
  }
  return Boolean(clean(field.currentValue));
}

/** Ask for a correction only while the rejected live value is still the target. */
export function shouldRequestSiteRejectedCorrection(field: ResolvedField) {
  return Boolean(
    field.descriptor.ariaInvalid &&
    descriptorHasObservedValue(field.descriptor) &&
    !resolvedFieldNeedsMutation(field)
  );
}

export function waitingFieldFor(
  field: ResolvedField,
  fillFailed = false
): ApplicationWaitingField | null {
  if (field.descriptor.disabled || field.descriptor.readOnly) return null;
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

  const hasLargeOptionSet =
    field.descriptor.optionsTruncated === true ||
    (field.descriptor.optionCount || field.descriptor.options?.length || 0) >
      MAX_APPLICATION_RESULT_OPTIONS;
  const baseReason =
    fillFailed && field.descriptor.ariaInvalid
      ? "The application rejected the saved value. Review and correct it."
      : fillFailed
        ? "The field could not be filled automatically."
        : field.mapping.sensitive
          ? "This sensitive answer requires user confirmation."
          : isCustomScreeningField(field)
            ? "This custom screening question needs your own answer."
            : field.value
              ? "The semantic mapping needs user confirmation."
              : "No verified profile value is available.";
  return {
    fieldId: field.descriptor.fieldId,
    label:
      /^(?:radio|checkbox)$/i.test(field.descriptor.type || "") &&
      clean(field.descriptor.questionText)
        ? clean(field.descriptor.questionText)
        : fieldLabel(field.descriptor),
    reason: hasLargeOptionSet
      ? `${baseReason} Type the option label shown by the application.`
      : baseReason,
    canonicalKey: field.mapping.canonicalKey,
    sensitive: field.mapping.sensitive,
    ...(!fillFailed && assistedOpenAnswerRequest(0, field)
      ? { aiAutoEligible: true as const }
      : {}),
    question: applicationQuestionText(field.descriptor).slice(0, 1000),
    // Rendering thousands of school/location options can exceed the durable
    // Workflow result limit. A typed label is matched against the full live
    // descriptor on the next browser pass.
    inputType: hasLargeOptionSet ? "text" : waitingInputType(field.descriptor),
    options: hasLargeOptionSet
      ? undefined
      : field.descriptor.options?.slice(0, MAX_APPLICATION_RESULT_OPTIONS),
    required: field.descriptor.required
  };
}

/** Collapse native radio options into one user-facing application question. */
export function waitingFieldsForResolvedFields(
  fields: ResolvedField[],
  fillFailures: ReadonlySet<string> = new Set<string>()
) {
  const waitingFields: ApplicationWaitingField[] = [];
  const visitedRadioGroups = new Set<string>();
  const visitedDateCheckboxGroups = new Set<string>();
  const visitedCheckboxGroups = new Set<string>();
  const deadlineAnswer = offerDeadlineAnswer(fields);

  for (const field of fields) {
    const dateCheckboxGroupKey = conditionalDateCheckboxGroupKey(
      field.descriptor
    );
    if (dateCheckboxGroupKey) {
      if (deadlineAnswer !== "yes") continue;
      if (visitedDateCheckboxGroups.has(dateCheckboxGroupKey)) continue;
      visitedDateCheckboxGroups.add(dateCheckboxGroupKey);
      const group = fields.filter(
        (candidate) =>
          conditionalDateCheckboxGroupKey(candidate.descriptor) ===
          dateCheckboxGroupKey
      );
      const selected = group.some(
        (candidate) =>
          candidate.value &&
          expectedCheckStateForField(
            "checkbox",
            candidate.descriptor,
            candidate.value
          ).checked === true
      );
      const failed = group.some((candidate) =>
        fillFailures.has(candidate.descriptor.fieldId)
      );
      if (selected && !failed) continue;
      const question = clean(group[0]?.descriptor.questionText);
      waitingFields.push({
        fieldId:
          conditionalDateCheckboxAnswerId(group[0].descriptor) ||
          group[0].descriptor.fieldId,
        label: question || "Offer deadline dates",
        question,
        reason: failed
          ? "The selected deadline dates could not be applied."
          : "Select every applicable offer deadline date range.",
        canonicalKey: null,
        answerScope: "conditional_group",
        sensitive: false,
        inputType: "multiselect",
        options: group
          .map((candidate) =>
            clean(
              candidate.descriptor.label || candidate.descriptor.currentValue
            )
          )
          .filter(Boolean),
        required: true
      });
      continue;
    }
    const checkboxGroupKey = nativeCheckboxGroupKey(field.descriptor);
    if (checkboxGroupKey) {
      if (visitedCheckboxGroups.has(checkboxGroupKey)) continue;
      visitedCheckboxGroups.add(checkboxGroupKey);
      const group = fields.filter(
        (candidate) =>
          nativeCheckboxGroupKey(candidate.descriptor) === checkboxGroupKey
      );
      const selected = group.some(
        (candidate) =>
          candidate.value &&
          expectedCheckStateForField(
            "checkbox",
            candidate.descriptor,
            candidate.value
          ).checked === true
      );
      const failed = group.some((candidate) =>
        fillFailures.has(candidate.descriptor.fieldId)
      );
      if (selected && !failed) continue;
      const question =
        clean(group[0].descriptor.questionText) ||
        applicationQuestionText(group[0].descriptor);
      const sensitive = group.some((candidate) => candidate.mapping.sensitive);
      const preference = group.some((candidate) =>
        isProfessionalPreferenceCheckboxGroup(candidate.descriptor)
      );
      waitingFields.push({
        fieldId:
          nativeCheckboxGroupAnswerId(group[0].descriptor) ||
          group[0].descriptor.fieldId,
        label: question || "Choose every applicable option",
        question,
        reason: failed
          ? "The selected options could not be applied."
          : "Choose every applicable option.",
        canonicalKey: null,
        answerScope: "checkbox_group",
        sensitive,
        ...(preference && !sensitive ? { aiAutoEligible: true as const } : {}),
        inputType: "multiselect",
        options: group
          .map((candidate) =>
            clean(
              candidate.descriptor.label || candidate.descriptor.currentValue
            )
          )
          .filter(Boolean),
        required:
          group.some((candidate) => candidate.descriptor.required) ||
          /\b(?:pick|select|choose|check)\b/i.test(question)
      });
      continue;
    }
    const groupKey = nativeRadioGroupKey(field.descriptor);
    if (!groupKey) {
      const waiting = waitingFieldFor(
        field,
        fillFailures.has(field.descriptor.fieldId)
      );
      if (waiting) waitingFields.push(waiting);
      continue;
    }
    if (visitedRadioGroups.has(groupKey)) continue;
    visitedRadioGroups.add(groupKey);

    const group = fields.filter(
      (candidate) => nativeRadioGroupKey(candidate.descriptor) === groupKey
    );
    const waitingGroup = group
      .map((candidate) =>
        waitingFieldFor(
          candidate,
          fillFailures.has(candidate.descriptor.fieldId)
        )
      )
      .filter((candidate): candidate is ApplicationWaitingField =>
        Boolean(candidate)
      );
    if (waitingGroup.length === 0) continue;

    // The representative supplies display metadata only. Canonical identity
    // and sensitivity are reconciled across the complete option group below.
    const representative = waitingGroup[0];
    const question = clean(group[0]?.descriptor.questionText);
    const questionIdentity = applicationQuestionText(group[0].descriptor);
    const isOfferDeadline = isOfferDeadlineController(group[0].descriptor);
    const canonicalKeys = new Set(
      group.map((candidate) => candidate.mapping.canonicalKey ?? null)
    );
    const canonicalKey =
      canonicalKeys.size === 1 ? [...canonicalKeys][0] : null;
    waitingFields.push({
      ...representative,
      fieldId:
        (isOfferDeadline ? OFFER_DEADLINE_PRESENCE_ANSWER_ID : undefined) ||
        nativeRadioGroupAnswerId(group[0].descriptor) ||
        representative.fieldId,
      label: question || representative.label,
      ...(questionIdentity ? { question: questionIdentity } : {}),
      canonicalKey,
      answerScope: isOfferDeadline ? "conditional_group" : "radio_group",
      inputType: "radio",
      options: nativeRadioGroupOptions(group),
      required: group.some((candidate) => candidate.descriptor.required),
      sensitive: group.some((candidate) => candidate.mapping.sensitive)
    });
  }

  return waitingFields;
}

/** Resolve repeatable education/work fields from the matching resume row. */
export function profileValueForDescriptor(
  profile: ApplicantProfile,
  key: FieldMapping["canonicalKey"],
  descriptor: Partial<FormFieldDescriptor>
) {
  const languageAnswer = languageMatrixAnswer(profile.resume, descriptor);
  if (languageAnswer !== undefined) return languageAnswer;
  // A global profile scalar cannot prove which prompt/jurisdiction produced
  // it. Grouped radio answers are reused only through prompt-bound memory.
  if (isPromptBoundNativeRadio(descriptor)) return undefined;
  const index = descriptor.repeatIndex;
  if (index !== undefined && descriptor.repeatKind === "education") {
    const item = profile.resume.education[index];
    if (item) {
      const value =
        key === "education.school"
          ? item.school
          : key === "education.degree"
            ? item.degree
            : key === "education.field"
              ? item.field
              : key === "education.startDate"
                ? item.startDate
                : key === "education.endDate"
                  ? item.endDate
                  : undefined;
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  }
  if (index !== undefined && descriptor.repeatKind === "experience") {
    const item = profile.resume.experience[index];
    if (item) {
      const value =
        key === "work.currentCompany"
          ? item.company
          : key === "work.currentTitle"
            ? item.title
            : key === "work.description"
              ? item.description
              : key === "work.startDate"
                ? item.startDate
                : key === "work.endDate"
                  ? item.endDate
                  : undefined;
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  }
  return profileValue(profile, key);
}

function isActionControl(field: FormFieldDescriptor) {
  return (
    field.controlKind === "button" ||
    field.tag === "button" ||
    (field.tag === "input" && /^(?:submit|button)$/i.test(field.type || ""))
  );
}

export function repeatableSectionsFromFields(
  fields: FormFieldDescriptor[]
): RepeatableSectionDescriptor[] {
  return (["experience", "education"] as const).flatMap((kind) => {
    const related = fields.filter((field) => field.repeatKind === kind);
    const itemRefs = [
      ...new Set(
        related
          .filter((field) => !isActionControl(field))
          .map((field) => field.repeatItemRef)
          .filter((value): value is string => Boolean(value))
      )
    ];
    const addControl = related.find(
      (field) =>
        isActionControl(field) &&
        /(?:add|another|new).*(?:education|school|experience|employment|work)|(?:education|school|experience|employment|work).*(?:add|another|new)/i.test(
          fieldLabel(field)
        )
    );
    if (itemRefs.length === 0 && !addControl) return [];
    return [
      {
        sectionId: `repeat-${kind}`,
        kind,
        itemRefs,
        addControl: addControl
          ? { locatorHint: addControl.locatorHint }
          : undefined
      }
    ];
  });
}

export function nextRepeatableAction(
  fields: FormFieldDescriptor[],
  profile: ApplicantProfile
) {
  for (const section of repeatableSectionsFromFields(fields)) {
    const plan = planRepeatableSection(section, profile.resume);
    const add = plan.actions.find(
      (action): action is AddRepeatableItemAction =>
        action.kind === "add_repeat"
    );
    if (add) return add;
  }
  return undefined;
}

export function countRepeatableItems(
  fields: FormFieldDescriptor[],
  kind: RepeatSectionKind
) {
  return new Set(
    fields
      .filter((field) => field.repeatKind === kind && !isActionControl(field))
      .map((field) => field.repeatItemRef)
      .filter((value): value is string => Boolean(value))
  ).size;
}

function operationKindForControl(
  kind: FormControlKind | undefined
): ApplicationOperation["kind"] {
  if (kind === "native_select" || kind === "combobox") return "select_one";
  if (kind === "native_multiselect" || kind === "multiselect")
    return "select_many";
  if (kind === "checkbox" || kind === "radio") return "check";
  if (kind === "file") return "upload";
  return "fill";
}

export function controlFailureCode(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (/disabled|read-only/i.test(message)) return "CONTROL_NOT_INTERACTABLE";
  if (/resume pdf|resume file/i.test(message)) return "RESUME_FILE_UNAVAILABLE";
  if (
    /timeout|timed out|detached|stale|execution context|navigation|target closed|intercept|not attached|not visible|not stable/i.test(
      message
    )
  ) {
    return "CONTROL_INTERACTION_FAILED";
  }
  if (/option|dropdown/i.test(message)) return "OPTION_MATCH_FAILED";
  if (/date needs|precision|ambiguous/i.test(message))
    return "DATE_VALUE_INVALID";
  if (/expected|did not|verification/i.test(message))
    return "CONTROL_VERIFICATION_FAILED";
  return "CONTROL_UNSUPPORTED";
}

/** Only failures that can plausibly succeed on a fresh DOM scan should retry. */
export function shouldRetryControlFailure(failureCode?: string) {
  return (
    failureCode === "CONTROL_VERIFICATION_FAILED" ||
    failureCode === "CONTROL_INTERACTION_FAILED"
  );
}

export function shouldRequireControlTakeover(failureCode?: string) {
  return (
    failureCode === "CONTROL_NOT_INTERACTABLE" ||
    failureCode === "RESUME_FILE_UNAVAILABLE" ||
    failureCode === "CONTROL_UNSUPPORTED"
  );
}

function failedControlOperation(
  field: FormFieldDescriptor,
  startedAt: number,
  error: unknown
): ApplicationOperation {
  const kind = field.controlKind || descriptorControlKind(field);
  return {
    operationId: `operation-${hashString(`${field.fieldId}:failure:${startedAt}`)}`,
    kind: operationKindForControl(kind),
    controlKind: kind,
    fieldId: field.fieldId,
    verified: false,
    durationMs: Math.max(0, Date.now() - startedAt),
    failureCode: controlFailureCode(error)
  };
}

/** Plan one checkable without conflating a radio answer with a boolean toggle. */
export function expectedCheckStateForField(
  kind: "checkbox" | "radio",
  field: Pick<FormFieldDescriptor, "label" | "ariaLabel" | "currentValue">,
  value: string
) {
  if (kind === "radio") {
    const normalizedValue = normalizeOptionText(value);
    const selected = [field.label, field.ariaLabel, field.currentValue]
      .filter((candidate): candidate is string => Boolean(candidate?.trim()))
      .some((candidate) => normalizeOptionText(candidate) === normalizedValue);
    return {
      checked: selected,
      reason: selected
        ? ("option-match" as const)
        : ("option-mismatch" as const)
    };
  }
  const isBooleanAnswer = /^(?:yes|no|true|false|1|0|on|off)$/i.test(
    value.trim()
  );
  const matchNamedOption = !isBooleanAnswer;
  return expectedCheckState({
    kind,
    value,
    optionLabel: matchNamedOption ? field.label || field.ariaLabel : undefined,
    optionValue: matchNamedOption ? field.currentValue : undefined
  });
}

/**
 * Resolve each native radio as one option group before browser interaction.
 * The selected value must identify exactly one option without fuzzy overlap;
 * otherwise every member is returned as missing so the group is asked once.
 */
export function normalizeResolvedNativeRadioGroups(fields: ResolvedField[]) {
  const normalized = fields.map((field) => ({
    ...field,
    mapping: { ...field.mapping }
  }));
  const indexesByGroup = new Map<string, number[]>();
  normalized.forEach((field, index) => {
    const key = nativeRadioGroupKey(field.descriptor);
    if (!key) return;
    const indexes = indexesByGroup.get(key) || [];
    indexes.push(index);
    indexesByGroup.set(key, indexes);
  });

  for (const indexes of indexesByGroup.values()) {
    const group = indexes.map((index) => normalized[index]);
    const values = group
      .map((field) => field.value?.trim())
      .filter((value): value is string => Boolean(value));
    if (values.length === 0) continue;
    const uniqueValues = values.filter(
      (value, index, all) =>
        all.findIndex(
          (candidate) =>
            normalizeOptionText(candidate) === normalizeOptionText(value)
        ) === index
    );
    const options = group.map(({ descriptor }) => ({
      label: clean(descriptor.label || descriptor.ariaLabel),
      value: descriptor.currentValue,
      disabled: descriptor.disabled
    }));
    // The shared answer must identify exactly one sibling. The generic option
    // matcher intentionally reports ambiguity only for fuzzy token overlap,
    // so evaluate every sibling independently here to also reject duplicate
    // exact labels, normalized labels, values, and boolean aliases.
    const matches =
      uniqueValues.length === 1 && group.every(shouldFillResolvedField)
        ? options.flatMap((option) => {
            const candidate = matchControlOption(uniqueValues[0], [option]);
            return candidate.option &&
              !candidate.ambiguous &&
              candidate.strategy !== "token-overlap"
              ? [candidate.option]
              : [];
          })
        : [];
    const selectedOption = matches.length === 1 ? matches[0] : undefined;
    const selectedValue = selectedOption?.label || selectedOption?.value;

    for (const index of indexes) {
      const field = normalized[index];
      normalized[index] = selectedValue
        ? { ...field, value: selectedValue }
        : {
            ...field,
            value: undefined,
            mapping: {
              ...field.mapping,
              confidence: 0,
              requiresUser: true,
              valueSource: "missing"
            }
          };
    }
  }

  return normalized;
}

/** Apply one grouped HITL answer to each conditional deadline checkbox. */
export function normalizeResolvedConditionalCheckboxGroups(
  fields: ResolvedField[]
) {
  const normalized = fields.map((field) => ({
    ...field,
    mapping: { ...field.mapping }
  }));
  const indexesByGroup = new Map<string, number[]>();
  normalized.forEach((field, index) => {
    const key = conditionalDateCheckboxGroupKey(field.descriptor);
    if (!key) return;
    const indexes = indexesByGroup.get(key) || [];
    indexes.push(index);
    indexesByGroup.set(key, indexes);
  });
  for (const indexes of indexesByGroup.values()) {
    const group = indexes.map((index) => normalized[index]);
    const sharedAnswer = group.find(
      (field) => field.mapping.valueSource === "saved_answer" && field.value
    )?.value;
    if (!sharedAnswer) continue;
    const options = group.map((field) =>
      clean(field.descriptor.label || field.descriptor.currentValue)
    );
    const selected = parseMultiSelectValues(sharedAnswer, options).map(
      normalizeOptionText
    );
    if (selected.length === 0) continue;
    for (const index of indexes) {
      const field = normalized[index];
      const option = clean(
        field.descriptor.label || field.descriptor.currentValue
      );
      normalized[index] = {
        ...field,
        value: selected.includes(normalizeOptionText(option)) ? option : "No"
      };
    }
  }
  return normalized;
}

/** Apply one grouped user/AI selection to a native checkbox option set. */
export function normalizeResolvedNativeCheckboxGroups(fields: ResolvedField[]) {
  const normalized = fields.map((field) => ({
    ...field,
    mapping: { ...field.mapping }
  }));
  const indexesByGroup = new Map<string, number[]>();
  normalized.forEach((field, index) => {
    const key = nativeCheckboxGroupKey(field.descriptor);
    if (!key) return;
    const indexes = indexesByGroup.get(key) || [];
    indexes.push(index);
    indexesByGroup.set(key, indexes);
  });
  for (const indexes of indexesByGroup.values()) {
    const group = indexes.map((index) => normalized[index]);
    const shared = group.find(
      (field) =>
        (field.mapping.valueSource === "saved_answer" ||
          field.mapping.valueSource === "generated") &&
        field.value
    );
    if (!shared?.value) continue;
    const options = group.map((field) =>
      clean(field.descriptor.label || field.descriptor.currentValue)
    );
    const selected = parseMultiSelectValues(shared.value, options).map(
      normalizeOptionText
    );
    if (selected.length === 0) continue;
    for (const index of indexes) {
      const field = normalized[index];
      const option = clean(
        field.descriptor.label || field.descriptor.currentValue
      );
      normalized[index] = {
        ...field,
        value: selected.includes(normalizeOptionText(option)) ? option : "No"
      };
    }
  }
  return normalized;
}

/**
 * Select the intended native-radio option before verifying its siblings. A
 * radio cannot be unchecked through a normal user action, so checking the
 * target first is what safely clears a previously selected sibling.
 */
export function resolvedFieldsInFillOrder(fields: ResolvedField[]) {
  const ordered = [...fields];
  const indexesByRadioGroup = new Map<string, number[]>();
  fields.forEach((field, index) => {
    const key = nativeRadioGroupKey(field.descriptor);
    if (!key) return;
    const indexes = indexesByRadioGroup.get(key) || [];
    indexes.push(index);
    indexesByRadioGroup.set(key, indexes);
  });

  for (const indexes of indexesByRadioGroup.values()) {
    const members = indexes.map((index) => fields[index]);
    members.sort((left, right) => {
      const desired = (field: ResolvedField) =>
        shouldFillResolvedField(field) &&
        expectedCheckStateForField("radio", field.descriptor, field.value)
          .checked === true
          ? 0
          : 1;
      return desired(left) - desired(right);
    });
    indexes.forEach((index, position) => {
      ordered[index] = members[position];
    });
  }

  return ordered;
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
      // Challenge copy and ATS markers occur near the page shell. Returning a
      // bounded prefix avoids transferring an entire long application form on
      // every observe/action cycle.
      bodyText: (body as HTMLElement).innerText.slice(0, 12_000),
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

export async function setNativeCheckedWithFallback(
  locator: {
    setChecked: (
      checked: boolean,
      options?: { force?: boolean }
    ) => Promise<unknown>;
  },
  checked: boolean
) {
  try {
    await locator.setChecked(checked);
  } catch {
    // Lever visually restyles native checkboxes and may temporarily intercept
    // actionability while its required-group script updates. The caller reads
    // the resulting checked state back, so this remains bounded and verified.
    await locator.setChecked(checked, { force: true });
  }
}

async function fillLocator(
  env: Env,
  page: Page,
  field: FormFieldDescriptor,
  value: string,
  profile: ApplicantProfile,
  canonicalKey?: FieldMapping["canonicalKey"]
): Promise<ApplicationOperation> {
  if (field.disabled || field.readOnly) {
    throw new Error("The control is disabled or read-only.");
  }
  const startedAt = Date.now();
  const locator = page
    .locator(field.locatorHint)
    .nth(Math.max(0, field.locatorIndex || 0));
  const kind = field.controlKind || descriptorControlKind(field);
  const adapterKind: ControlKind =
    kind === "native_select"
      ? "native-select"
      : kind === "native_multiselect" || kind === "multiselect"
        ? "multi-select"
        : kind;
  let expected: ExpectedControlState;
  let actual: ActualControlState;
  let operationKind: ApplicationOperation["kind"] = "fill";

  if (kind === "file") {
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
    operationKind = "upload";
    expected = { type: "file", fileName: profile.resumeFile.name };
    actual = {
      fileNames: await locator.evaluate((element) =>
        Array.from((element as HTMLInputElement).files || []).map(
          (file) => file.name
        )
      )
    };
  } else if (kind === "native_select" || kind === "native_multiselect") {
    // Discovery carries only a small preview for very large school/country
    // selects. Fetch the complete list once, and only when this field actually
    // has a value to apply, instead of serializing thousands of options during
    // every page scan.
    const optionDetails: FormOptionDescriptor[] = field.optionsTruncated
      ? await locator.evaluate(
          (element, optionLimit) =>
            Array.from((element as unknown as HTMLSelectElement).options)
              .slice(0, optionLimit)
              .map((option) => ({
                label: option.textContent || option.value,
                value: option.value,
                selected: option.selected,
                disabled: option.disabled
              })),
          MAX_LIVE_SELECT_OPTIONS
        )
      : field.optionDetails ||
        (field.options || []).map((label) => ({ label }));
    const requested =
      kind === "native_multiselect"
        ? parseMultiSelectValues(value, optionDetails)
        : [value];
    const matches = requested.map((item) =>
      canonicalKey === "education.school"
        ? matchInstitutionOption(item, optionDetails)
        : canonicalKey === "contact.country"
          ? matchGeographicOption(item, optionDetails, "country")
          : canonicalKey === "contact.region"
            ? matchGeographicOption(item, optionDetails, "region")
            : matchControlOption(item, optionDetails)
    );
    if (
      canonicalKey === "education.school" &&
      matches.some((match) => !match.option || match.ambiguous) &&
      /select\s+["“]?other\s*\(school\s+not\s+listed\)/i.test(
        applicationQuestionText(field)
      )
    ) {
      const other = optionDetails.findIndex((option) =>
        /^other\s*\(school\s+not\s+listed\)/i.test(option.label.trim())
      );
      if (other >= 0 && !optionDetails[other]?.disabled) {
        matches.splice(0, matches.length, {
          target: value,
          option: optionDetails[other],
          index: other,
          score: 1,
          strategy: "exact-label",
          ambiguous: false
        });
      }
    }
    if (matches.some((match) => !match.option || match.ambiguous)) {
      throw new Error("No unambiguous option matched the saved answer.");
    }
    const selected = matches.map((match) => match.option!);
    const selectOptions = selected.map((option) =>
      option.value !== undefined
        ? { value: option.value }
        : { label: option.label }
    );
    await locator.selectOption(
      nativeSelectOptionArgument(selectOptions, kind === "native_multiselect")
    );
    operationKind =
      kind === "native_multiselect" ? "select_many" : "select_one";
    expected = {
      type: "selection",
      values: selected.map((option) => option.label),
      multiple: kind === "native_multiselect"
    };
    actual = {
      selectedOptions: await locator.evaluate((element) =>
        Array.from(
          (element as unknown as HTMLSelectElement).selectedOptions
        ).map((option) => option.textContent?.trim() || option.value)
      )
    };
  } else if (kind === "checkbox" || kind === "radio") {
    const desired = expectedCheckStateForField(kind, field, value);
    if (desired.checked === null) {
      throw new Error("The saved answer did not identify a checkable option.");
    }
    const nativeCheckable =
      field.tag === "input" && /^(?:checkbox|radio)$/i.test(field.type || "");
    const before = nativeCheckable
      ? await locator.isChecked()
      : (await locator.getAttribute("aria-checked")) === "true";
    if (before !== desired.checked) {
      if (nativeCheckable) {
        if (desired.checked || kind === "checkbox") {
          await setNativeCheckedWithFallback(locator, desired.checked);
        }
      } else {
        await locator.click({ trial: true });
        await locator.click();
      }
    }
    operationKind = "check";
    expected = { type: "checked", checked: desired.checked };
    actual = {
      checked: nativeCheckable
        ? await locator.isChecked()
        : (await locator.getAttribute("aria-checked")) === "true"
    };
  } else if (kind === "combobox" || kind === "multiselect") {
    const requested =
      kind === "multiselect" ? parseMultiSelectValues(value) : [value];
    const chosen: string[] = [];
    for (const requestedValue of requested) {
      const listbox = page
        .locator(controlledListboxSelector(field.ariaControls))
        .last();
      // Multi-select widgets often remain open after a choice. Toggling the
      // trigger for every requested value would close the popup before the
      // second choice, so open it only when it is not already visible.
      if (!(await listbox.isVisible().catch(() => false))) {
        await locator.click({ trial: true });
        await locator.click();
      }
      if (field.tag === "input" && kind === "combobox") {
        await locator.fill(requestedValue);
      }
      await listbox.waitFor({ state: "visible", timeout: 5_000 });
      const optionLocator = listbox.locator(
        '[role="option"], option, [data-value]'
      );
      const optionDetails = await optionLocator.evaluateAll((options) =>
        options.map((option) => ({
          label: (option.textContent || "").trim(),
          value: option.getAttribute("data-value") || undefined,
          selected:
            option.getAttribute("aria-selected") === "true" ||
            (option as HTMLOptionElement).selected,
          disabled:
            option.getAttribute("aria-disabled") === "true" ||
            (option as HTMLOptionElement).disabled
        }))
      );
      const plan = planCustomOptionInteraction(requestedValue, optionDetails);
      if (plan.shouldClick) {
        await optionLocator.nth(plan.index).click({ trial: true });
        await optionLocator.nth(plan.index).click();
      }
      chosen.push(plan.label);
    }
    operationKind = kind === "multiselect" ? "select_many" : "select_one";
    expected = {
      type: "selection",
      values: chosen,
      multiple: kind === "multiselect"
    };
    const selectedListbox = page
      .locator(controlledListboxSelector(field.ariaControls))
      .last();
    const selectedAria = await selectedListbox
      .locator('[role="option"][aria-selected="true"]')
      .allTextContents()
      .catch(() => [] as string[]);
    const locatorValue = await locator.inputValue().catch(() => "");
    const labelledValue =
      locatorValue ||
      (await locator.getAttribute("data-value").catch(() => null)) ||
      (await locator.textContent().catch(() => null)) ||
      "";
    actual = {
      selectedOptions:
        kind === "multiselect"
          ? selectedAria.map(clean).filter(Boolean)
          : [clean(labelledValue)].filter(Boolean)
    };
  } else if (kind === "date") {
    const controlType = field.type === "month" ? "month" : "date";
    const normalized = normalizeDateValue(value, controlType);
    if (!normalized?.controlValue || normalized.ambiguous) {
      throw new Error("The date needs confirmation or more precision.");
    }
    await locator.fill(normalized.controlValue);
    expected = { type: "value", value: normalized.controlValue };
    actual = { value: await locator.inputValue() };
  } else if (kind === "contenteditable") {
    await locator.fill(value);
    expected = { type: "value", value };
    actual = { value: await locator.textContent() };
  } else {
    await locator.fill(value);
    expected = { type: "value", value };
    actual = { value: await locator.inputValue() };
  }

  const verification = verifyControlState(adapterKind, expected, actual);
  if (verification.status !== "verified") {
    throw new Error(verification.message);
  }
  return {
    operationId: `operation-${hashString(`${field.fieldId}:${operationKind}:${startedAt}`)}`,
    kind: operationKind,
    controlKind: kind,
    fieldId: field.fieldId,
    verified: true,
    durationMs: Math.max(0, Date.now() - startedAt)
  };
}

export function classifyAction(
  fields: FormFieldDescriptor[],
  repeatAction?: AddRepeatableItemAction
): ApplicationPageResult["nextAction"] {
  if (repeatAction) {
    const addControl = fields.find(
      (field) =>
        field.locatorHint === repeatAction.locatorHint &&
        field.repeatKind === repeatAction.sectionKind &&
        isActionControl(field)
    );
    return {
      kind: "add_repeat",
      label: addControl
        ? fieldLabel(addControl)
        : `Add ${repeatAction.sectionKind}`,
      locatorHint: repeatAction.locatorHint,
      repeatKind: repeatAction.sectionKind,
      expectedCountBefore: repeatAction.expectedCountBefore,
      expectedCount: repeatAction.postcondition.expectedCount,
      operationKey: repeatAction.operationKey
    };
  }
  const buttons = fields.filter(
    (field) =>
      isActionControl(field) &&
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

/**
 * Scope a repeat mutation to the exact durable page observation that produced
 * it. A workflow can encounter an "Add experience" control on more than one
 * page; a count-only key would incorrectly treat those as the same external
 * action. The scoped key is deterministic, value-free, and changes whenever
 * the page structure or logical page changes.
 */
export function scopeRepeatableAction(
  action: ApplicationPageResult["nextAction"],
  pageIndex: number,
  fingerprint: string
): ApplicationPageResult["nextAction"] {
  if (action.kind !== "add_repeat" || !action.operationKey) return action;
  return {
    ...action,
    operationKey: `repeat-${hashString(`${pageIndex}:${fingerprint}:${action.operationKey}`)}`
  };
}

export function sameApplicationAction(
  actual: ApplicationPageResult["nextAction"],
  expected: ApplicationPageResult["nextAction"]
) {
  return (
    actual.kind === expected.kind &&
    actual.locatorHint === expected.locatorHint &&
    clean(actual.label).toLowerCase() === clean(expected.label).toLowerCase() &&
    actual.repeatKind === expected.repeatKind &&
    actual.expectedCountBefore === expected.expectedCountBefore &&
    actual.expectedCount === expected.expectedCount &&
    actual.operationKey === expected.operationKey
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

export function structuralFingerprintFields(fields: FormFieldDescriptor[]) {
  return fields.map((field) => [
    field.tag,
    field.role,
    field.name,
    field.id,
    field.label,
    field.type,
    field.controlKind,
    field.repeatKind,
    field.repeatIndex,
    field.repeatItemRef,
    field.repeatSectionId,
    field.groupId,
    // Keep the control's stable field ID independent from shared prompt text,
    // but bind a state-changing approval to the actual semantic question the
    // user reviewed. Case/Unicode/whitespace-only presentation changes do not
    // invalidate the checkpoint; a different prompt does.
    clean(field.questionText).normalize("NFKC").toLowerCase()
  ]);
}

async function fingerprint(page: Page, fields: FormFieldDescriptor[]) {
  const source = JSON.stringify({
    url: page.url(),
    title: await page.title(),
    fields: structuralFingerprintFields(fields)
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

/**
 * Acquire without attaching so the caller can durably persist the capability
 * before any navigation, parsing, or model work can fail.
 */
export async function acquireApplicationBrowserSession(env: Env) {
  const { acquire } = await browserRuntime();
  const acquired = await acquire(env.BROWSER, { keep_alive: 600_000 });
  return acquired.sessionId;
}

async function launchOrConnect(
  env: Env,
  sessionId: string | undefined,
  initializeSession = false
) {
  if (!sessionId) {
    throw new ApiError(
      "APPLICATION_ERROR",
      "The application Browser Run session was not acquired before processing.",
      503
    );
  }
  const { chromium, endpointURLString } = await browserRuntime();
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
  try {
    return {
      browser: await connectPersistent(sessionId),
      // A newly acquired session has only an empty default page. Replaying the
      // initialization step is safe: activePage() selects the expected page
      // when present and otherwise opens one before goto().
      connectedExisting: !initializeSession
    };
  } catch (error) {
    throw new ApiError(
      "APPLICATION_ERROR",
      `The Browser Run session expired or could not be reconnected. Retry to start a new browser session. (${error instanceof Error ? error.message : "connection failed"})`,
      409
    );
  }
}

/** Terminal-only cleanup. Never call this while a Workflow may resume. */
export async function releaseApplicationBrowserSession(
  env: Env,
  sessionId: string | undefined
) {
  if (!sessionId) return false;
  const { connect, sessions } = await browserRuntime();
  let browser: Awaited<ReturnType<typeof connect>> | undefined;
  try {
    browser = await connect(env.BROWSER, { sessionId });
    const cdp = await browser.newBrowserCDPSession();
    await cdp.send("Browser.close");
    return true;
  } catch (closeError) {
    // Browser.close may tear down the transport before its command response is
    // delivered. The provider's active-session list is the source of truth:
    // absent means closed/already expired; present means cleanup must retry.
    const active = await sessions(env.BROWSER);
    if (!active.some((session) => session.sessionId === sessionId)) return true;
    throw closeError;
  } finally {
    // connect().close() only disconnects this Worker; Browser.close above is
    // what actually terminates the remote Browser Run.
    await browser?.close().catch(() => undefined);
  }
}

export async function processApplicationPage(
  env: Env,
  input: BrowserStepInput
): Promise<ApplicationPageResult & { browserSessionId: string }> {
  const processStartedAt = Date.now();
  const { browser, connectedExisting } = await launchOrConnect(
    env,
    input.browserSessionId,
    input.initializeBrowserSession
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
        operations: [],
        nextAction: { kind: "none" },
        waitingFields,
        analysis: {
          durationMs: Math.max(0, Date.now() - processStartedAt),
          discoveredControls: 0,
          liveOptions: 0,
          transferredOptions: 0,
          profileResolvedFields: 0,
          generatedResolvedFields: 0,
          reusedResolvedFields: 0,
          skippedUnchangedFields: 0,
          waitingFields: waitingFields.length
        },
        interruption: {
          kind: "human_verification",
          reason: challenge.detection.reason,
          fields: waitingFields
        },
        browserSessionId: browser.sessionId()
      };
    }
    const descriptors = await discoverFormFields(page);
    const descriptorById = new Map(
      descriptors.map((descriptor) => [descriptor.fieldId, descriptor])
    );
    // Deterministic ATS/profile rules cover all values that are safe to fill.
    // An LLM mapping pass adds substantial latency on every DOM rescan and
    // cannot make an unknown custom question safe, so keep it off the hot path.
    const mappings = await mapFormFields(env, descriptors, {
      useLlmFallback: false
    });
    const answers = input.answers || {};
    const baseSavedAnswerCandidates = input.savedAnswerCandidates || [];
    const retrievedCandidatesByFieldId = new Map<
      string,
      SavedAnswerCandidate[]
    >();
    if (input.ownerName) {
      // Query only unresolved questions and cap the count. A large ATS page
      // must not trigger unbounded embedding traffic; retrieval failure safely
      // falls through to Human-in-the-Loop.
      const retrievalMappings = mappings
        .filter((mapping) => {
          const descriptor = descriptorById.get(mapping.fieldId);
          if (!descriptor) return false;
          if (requiresCurrentRunConditionalAnswer(descriptor)) return false;
          const generatedField = { descriptor, mapping } as ResolvedField;
          if (
            generatedNativeCheckboxGroupAnswerValue(
              input.generatedAnswers,
              input.pageIndex,
              descriptor
            ) ||
            generatedOpenAnswerValue(
              input.generatedAnswers,
              input.pageIndex,
              generatedField
            )
          ) {
            return false;
          }
          return (
            !languageMatrixTarget(descriptor) &&
            !currentRunAnswerForDescriptor(descriptor, answers) &&
            (mapping.requiresUser ||
              !profileValueForDescriptor(
                input.profile,
                mapping.canonicalKey,
                descriptor
              ))
          );
        })
        .slice(0, 10);
      const retrievalQuestions = retrievalMappings
        .flatMap((mapping) => {
          const descriptor = descriptorById.get(mapping.fieldId);
          const question = descriptor
            ? applicationQuestionText(descriptor)
            : "";
          return question ? [question] : [];
        })
        .filter(
          (question, index, questions) => questions.indexOf(question) === index
        );
      let pageCandidates: SavedAnswerCandidate[] = [];
      if (retrievalQuestions.length > 0) {
        try {
          pageCandidates = (
            await retrieveRelevantMemories(
              env,
              input.ownerName,
              `Job application questions:\n${retrievalQuestions.join("\n")}`,
              20
            )
          )
            .map(parseSavedAnswerMemory)
            .filter((candidate): candidate is SavedAnswerCandidate =>
              Boolean(candidate)
            );
        } catch {
          pageCandidates = [];
        }
      }
      for (const mapping of retrievalMappings) {
        const candidatesById = new Map(
          baseSavedAnswerCandidates.map((candidate) => [
            candidate.answerId,
            candidate
          ])
        );
        for (const candidate of pageCandidates) {
          const existing = candidatesById.get(candidate.answerId);
          if (
            !existing ||
            (candidate.similarity || 0) > (existing.similarity || 0)
          ) {
            candidatesById.set(candidate.answerId, candidate);
          }
        }
        retrievedCandidatesByFieldId.set(mapping.fieldId, [
          ...candidatesById.values()
        ]);
      }
    }
    const unresolvedRadioFields: ResolvedField[] = mappings.map((mapping) => {
      const descriptor = descriptorById.get(mapping.fieldId)!;
      const currentAnswer = currentRunAnswerForDescriptor(descriptor, answers);
      const currentRunOnly = requiresCurrentRunConditionalAnswer(descriptor);
      const reusableAnswer =
        languageMatrixTarget(descriptor) || currentRunOnly
          ? undefined
          : selectSavedAnswer(
              descriptor,
              mapping.canonicalKey,
              retrievedCandidatesByFieldId.get(mapping.fieldId) ||
                baseSavedAnswerCandidates,
              0.84,
              mapping.sensitive
            );
      const profileFieldValue = currentRunOnly
        ? undefined
        : profileValueForDescriptor(
            input.profile,
            mapping.canonicalKey,
            descriptor
          );
      const baseField = resolveApplicationField(
        descriptor,
        mapping,
        currentAnswer,
        profileFieldValue,
        // Historical answers follow the structured/exact profile and only
        // arrive after selectSavedAnswer's provenance/sensitivity checks.
        reusableAnswer?.value
      );
      return resolveApplicationField(
        descriptor,
        mapping,
        currentAnswer,
        profileFieldValue,
        reusableAnswer?.value,
        currentRunOnly
          ? undefined
          : generatedNativeCheckboxGroupAnswerValue(
              input.generatedAnswers,
              input.pageIndex,
              descriptor
            ) ||
              generatedOpenAnswerValue(
                input.generatedAnswers,
                input.pageIndex,
                baseField
              )
      );
    });
    const fields = normalizeResolvedConditionalCheckboxGroups(
      normalizeResolvedNativeCheckboxGroups(
        normalizeResolvedNativeRadioGroups(unresolvedRadioFields)
      )
    );

    // Bind state-changing clicks to the page as it was observed before this
    // invocation mutates any field values. Otherwise an approved page would
    // fingerprint differently merely because the same answers were re-filled.
    const observedAction = classifyAction(
      descriptors,
      nextRepeatableAction(descriptors, input.profile)
    );
    const observedFingerprint = await fingerprint(page, descriptors);
    const nextAction = scopeRepeatableAction(
      observedAction,
      input.pageIndex,
      observedFingerprint
    );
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
    const operations: ApplicationOperation[] = [];
    const fillFailures = new Set<string>();
    const retryableFillFailures = new Set<string>();
    const takeoverFillFailures = new Set<string>();
    const siteRejectedFields = new Set<string>();
    let skippedUnchangedFields = 0;
    for (const field of resolvedFieldsInFillOrder(fields)) {
      if (!shouldApplyResolvedField(field)) continue;
      if (field.descriptor.disabled || field.descriptor.readOnly) {
        skippedUnchangedFields += 1;
        continue;
      }
      if (shouldRequestSiteRejectedCorrection(field)) {
        // Reapplying the same rejected value creates a retry loop. Preserve the
        // live value for review and ask for a correction instead.
        siteRejectedFields.add(field.descriptor.fieldId);
        continue;
      }
      if (!resolvedFieldNeedsMutation(field)) {
        skippedUnchangedFields += 1;
        continue;
      }
      const startedAt = Date.now();
      try {
        operations.push(
          await fillLocator(
            env,
            page,
            field.descriptor,
            field.value,
            input.profile,
            field.mapping.canonicalKey
          )
        );
        filled += 1;
      } catch (error) {
        const failedOperation = failedControlOperation(
          field.descriptor,
          startedAt,
          error
        );
        operations.push(failedOperation);
        // Script-validated checkbox groups are frequently not marked with the
        // native required attribute. Every verified mutation failure matters.
        fillFailures.add(field.descriptor.fieldId);
        if (shouldRetryControlFailure(failedOperation.failureCode)) {
          retryableFillFailures.add(field.descriptor.fieldId);
        }
        if (shouldRequireControlTakeover(failedOperation.failureCode)) {
          takeoverFillFailures.add(field.descriptor.fieldId);
        }
        errors.push(
          `${fieldLabel(field.descriptor)}: ${
            error instanceof Error ? error.message : "fill failed"
          }`
        );
      }
    }

    const confirmedFillFailures = fields.filter(
      (field) =>
        retryableFillFailures.has(field.descriptor.fieldId) &&
        hasExplicitVerifiedValue(field)
    );
    if (confirmedFillFailures.length > 0) {
      throw new ApiError(
        "APPLICATION_ERROR",
        "A verified answer could not be applied to the live form. Retry will re-scan the control without asking for the same answer again.",
        409
      );
    }

    let currentFingerprint = await fingerprint(page, descriptors);
    const waitingFailureIds = new Set([...fillFailures, ...siteRejectedFields]);
    const waitingFields = waitingFieldsForResolvedFields(
      fields,
      waitingFailureIds
    );
    const interruption = waitingFields.length
      ? {
          kind:
            takeoverFillFailures.size > 0
              ? ("human_verification" as const)
              : ("questions" as const),
          reason:
            takeoverFillFailures.size > 0
              ? "One or more application controls require review in Live View."
              : "One or more application questions require a verified user answer.",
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
      const currentAction = classifyAction(
        clickDescriptors,
        nextRepeatableAction(clickDescriptors, input.profile)
      );
      currentFingerprint = await fingerprint(page, clickDescriptors);
      actionAtClick = scopeRepeatableAction(
        currentAction,
        input.pageIndex,
        currentFingerprint
      );
      assertExpectedBrowserAction({
        advance: input.advance,
        submitApproved: input.submitApproved,
        currentFingerprint,
        currentAction: actionAtClick,
        expectedFingerprint: input.expectedFingerprint,
        expectedAction: input.expectedAction
      });
    }

    if (input.advance && waitingFields.length === 0) {
      if (
        actionAtClick.kind === "add_repeat" &&
        actionAtClick.locatorHint &&
        actionAtClick.repeatKind &&
        actionAtClick.operationKey &&
        Number.isInteger(actionAtClick.expectedCountBefore) &&
        Number.isInteger(actionAtClick.expectedCount)
      ) {
        const startedAt = Date.now();
        const beforeDescriptors = await discoverFormFields(page);
        const beforeCount = countRepeatableItems(
          beforeDescriptors,
          actionAtClick.repeatKind
        );
        if (beforeCount !== actionAtClick.expectedCountBefore) {
          throw new ApiError(
            "APPLICATION_ERROR",
            "The repeatable section changed before its Add action. It was not clicked.",
            409
          );
        }
        const addLocator = page.locator(actionAtClick.locatorHint).first();
        await addLocator.click({ trial: true });
        await addLocator.click();
        // The click is deliberately never repeated. Poll only the structural
        // postcondition so slow ATS rendering cannot create duplicate rows.
        const deadline = Date.now() + 4_000;
        let afterDescriptors = await discoverFormFields(page);
        let afterCount = countRepeatableItems(
          afterDescriptors,
          actionAtClick.repeatKind
        );
        while (
          afterCount === actionAtClick.expectedCountBefore &&
          Date.now() < deadline
        ) {
          await page.waitForTimeout(125);
          assertLockedOrigin(page.url(), target.expectedOrigin);
          afterDescriptors = await discoverFormFields(page);
          afterCount = countRepeatableItems(
            afterDescriptors,
            actionAtClick.repeatKind
          );
        }
        assertLockedOrigin(page.url(), target.expectedOrigin);
        if (afterCount !== actionAtClick.expectedCount) {
          throw new ApiError(
            "APPLICATION_ERROR",
            "The Add section click did not produce its expected item-count change.",
            409
          );
        }
        operations.push({
          operationId: `operation-${hashString(`${actionAtClick.operationKey}:add`)}`,
          kind: "add_repeat",
          controlKind: "button",
          verified: true,
          durationMs: Math.max(0, Date.now() - startedAt)
        });
        currentFingerprint = await fingerprint(page, afterDescriptors);
      } else if (actionAtClick.kind === "next" && actionAtClick.locatorHint) {
        const startedAt = Date.now();
        const previousUrl = page.url();
        const beforeDescriptors = await discoverFormFields(page);
        const beforeFingerprint = await fingerprint(page, beforeDescriptors);
        const nextLocator = page.locator(actionAtClick.locatorHint).first();
        await nextLocator.click({ trial: true });
        await nextLocator.click();
        await page.waitForTimeout(750);
        assertLockedOrigin(page.url(), target.expectedOrigin);
        const afterDescriptors = await discoverFormFields(page);
        const afterFingerprint = await fingerprint(page, afterDescriptors);
        if (
          normalizedPageUrl(previousUrl) === normalizedPageUrl(page.url()) &&
          beforeFingerprint === afterFingerprint
        ) {
          throw new ApiError(
            "APPLICATION_ERROR",
            "The Next action did not produce a verifiable page-state change.",
            409
          );
        }
        operations.push({
          operationId: `operation-${hashString(`${beforeFingerprint}:next`)}`,
          kind: "next",
          controlKind: "button",
          verified: true,
          durationMs: Math.max(0, Date.now() - startedAt)
        });
        currentFingerprint = afterFingerprint;
      }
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
      const startedAt = Date.now();
      await submitLocator.click({ trial: true });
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
      operations.push({
        operationId: `operation-${hashString(`${currentFingerprint}:submit`)}`,
        kind: "submit",
        controlKind: "button",
        verified: submission.submissionOutcome === "confirmed",
        durationMs: Math.max(0, Date.now() - startedAt),
        failureCode:
          submission.submissionOutcome === "confirmed"
            ? undefined
            : submission.submissionOutcome === "rejected"
              ? "SUBMISSION_REJECTED"
              : "SUBMISSION_UNCONFIRMED"
      });
    }

    const resultFields = fields.map((field) => ({
      ...field,
      descriptor: {
        ...field.descriptor,
        options: field.descriptor.options?.slice(
          0,
          MAX_APPLICATION_RESULT_OPTIONS
        ),
        // Full option metadata is needed only inside this browser invocation.
        // Persisting it duplicates the user-facing labels and adds no resume
        // or retry value; the next action always re-scans the live control.
        optionDetails: undefined
      }
    }));
    return {
      ats,
      url: page.url(),
      origin: target.expectedOrigin,
      title: await page.title(),
      pageIndex: input.pageIndex,
      fingerprint: currentFingerprint,
      fields: resultFields,
      filled,
      errors,
      operations,
      analysis: {
        durationMs: Math.max(0, Date.now() - processStartedAt),
        discoveredControls: descriptors.length,
        liveOptions: descriptors.reduce(
          (total, descriptor) =>
            total +
            (descriptor.optionCount || descriptor.optionDetails?.length || 0),
          0
        ),
        transferredOptions: descriptors.reduce(
          (total, descriptor) =>
            total + (descriptor.optionDetails?.length || 0),
          0
        ),
        profileResolvedFields: fields.filter(
          (field) => field.mapping.valueSource === "profile"
        ).length,
        generatedResolvedFields: fields.filter(
          (field) => field.mapping.valueSource === "generated"
        ).length,
        reusedResolvedFields: fields.filter(
          (field) => field.mapping.valueSource === "saved_answer"
        ).length,
        skippedUnchangedFields,
        waitingFields: waitingFields.length
      },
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
  return action.kind === "next" || action.kind === "add_repeat";
}
