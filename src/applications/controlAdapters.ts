/**
 * Pure helpers for recognizing and planning interactions with application
 * controls. Browser-specific code should observe a control, use these helpers
 * to build one deterministic action, execute that action, then verify the
 * observed state with `verifyControlState`.
 *
 * Keeping this module free of Playwright objects makes adapter behavior easy
 * to unit test and prevents an LLM from deciding low-level click mechanics.
 */

export type ControlKind =
  | "text"
  | "textarea"
  | "native-select"
  | "combobox"
  | "listbox"
  | "multi-select"
  | "radio"
  | "radio-group"
  | "checkbox"
  | "checkbox-group"
  | "date"
  | "month"
  | "file"
  | "contenteditable"
  | "button"
  | "unknown";

export type ControlSemantics = {
  tag?: string;
  type?: string;
  role?: string;
  label?: string;
  ariaLabel?: string;
  placeholder?: string;
  ariaHasPopup?: string;
  ariaMultiSelectable?: boolean | string;
  multiple?: boolean;
  contentEditable?: boolean | string;
  descendantRoles?: string[];
};

function normalizedAttribute(value: string | undefined) {
  return value?.trim().toLowerCase() || "";
}

function isTrue(value: boolean | string | undefined) {
  return value === true || normalizedAttribute(String(value || "")) === "true";
}

/** Recognizes native controls as well as common ARIA widget equivalents. */
export function detectControlKind(control: ControlSemantics): ControlKind {
  const tag = normalizedAttribute(control.tag);
  const type = normalizedAttribute(control.type);
  const role = normalizedAttribute(control.role);
  const popup = normalizedAttribute(control.ariaHasPopup);
  const descendants = (control.descendantRoles || []).map(normalizedAttribute);
  const labelText = [control.label, control.ariaLabel, control.placeholder]
    .filter(Boolean)
    .join(" ");

  if (tag === "input" && type === "file") return "file";
  // ARIA widget semantics take precedence over the host element. Libraries
  // commonly implement a combobox as <button role="combobox">; treating the
  // host tag as a plain button would exclude a fillable field from mapping.
  if (
    role === "combobox" ||
    popup === "listbox" ||
    (tag === "input" && popup === "tree")
  ) {
    return isTrue(control.ariaMultiSelectable) || control.multiple
      ? "multi-select"
      : "combobox";
  }
  if (role === "listbox") {
    return isTrue(control.ariaMultiSelectable) || control.multiple
      ? "multi-select"
      : "listbox";
  }
  if (
    tag === "button" ||
    role === "button" ||
    (tag === "input" && /^(?:button|submit|reset|image)$/.test(type))
  ) {
    return "button";
  }
  if (tag === "textarea") return "textarea";
  if (tag === "select") {
    return control.multiple ? "multi-select" : "native-select";
  }
  if (type === "radio" || role === "radio") return "radio";
  if (role === "radiogroup") return "radio-group";
  if (type === "checkbox" || role === "checkbox" || role === "switch") {
    return "checkbox";
  }
  if ((role === "group" || role === "") && descendants.includes("checkbox")) {
    return "checkbox-group";
  }
  if (type === "date" || type === "datetime-local") return "date";
  if (type === "month") return "month";
  if (
    popup === "dialog" &&
    /(?:date|start|end|available|graduat)/i.test(labelText)
  ) {
    return "date";
  }
  if (
    control.contentEditable === true ||
    normalizedAttribute(String(control.contentEditable || "")) === "true" ||
    (role === "textbox" && tag !== "input" && tag !== "textarea")
  ) {
    return "contenteditable";
  }
  if (
    tag === "input" &&
    !/^(?:hidden|file|button|submit|reset|image|checkbox|radio)$/.test(type)
  ) {
    return "text";
  }
  return "unknown";
}

export type ControlOption = {
  label: string;
  value?: string;
  disabled?: boolean;
};

export type OptionMatchStrategy =
  | "exact-label"
  | "exact-value"
  | "normalized"
  | "boolean-alias"
  | "token-overlap"
  | "geographic-alias"
  | "institution-alias"
  | "none";

export type OptionMatch = {
  target: string;
  option: ControlOption | null;
  index: number;
  score: number;
  strategy: OptionMatchStrategy;
  ambiguous: boolean;
};

/**
 * Produces a comparison-only representation. The original label/value must be
 * retained for the actual browser interaction.
 */
export function normalizeOptionText(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/[’'`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

const AFFIRMATIVE = new Set(["yes", "y", "true", "1", "on", "checked"]);
const NEGATIVE = new Set(["no", "n", "false", "0", "off", "unchecked"]);

function booleanPolarity(value: string) {
  const normalized = normalizeOptionText(value);
  if (AFFIRMATIVE.has(normalized)) return true;
  if (NEGATIVE.has(normalized)) return false;
  return null;
}

function optionTokens(value: string) {
  return new Set(
    normalizeOptionText(value)
      .split(" ")
      .filter((token) => token.length > 1)
  );
}

function tokenScore(target: string, candidate: string) {
  const targetTokens = optionTokens(target);
  const candidateTokens = optionTokens(candidate);
  if (targetTokens.size === 0 || candidateTokens.size === 0) return 0;
  const intersection = [...targetTokens].filter((token) =>
    candidateTokens.has(token)
  ).length;
  const union = new Set([...targetTokens, ...candidateTokens]).size;
  return intersection / union;
}

function asControlOption(option: string | ControlOption): ControlOption {
  return typeof option === "string" ? { label: option } : option;
}

function candidateMatch(
  target: string,
  option: ControlOption
): Pick<OptionMatch, "score" | "strategy"> {
  if (target.trim() === option.label.trim()) {
    return { score: 1, strategy: "exact-label" };
  }
  if (option.value !== undefined && target.trim() === option.value.trim()) {
    return { score: 1, strategy: "exact-value" };
  }
  const normalizedTarget = normalizeOptionText(target);
  const normalizedLabel = normalizeOptionText(option.label);
  const normalizedValue = normalizeOptionText(option.value || "");
  if (
    normalizedTarget &&
    (normalizedTarget === normalizedLabel ||
      normalizedTarget === normalizedValue)
  ) {
    return { score: 0.98, strategy: "normalized" };
  }
  const targetBoolean = booleanPolarity(target);
  const labelBoolean = booleanPolarity(option.label);
  const valueBoolean = booleanPolarity(option.value || "");
  if (
    targetBoolean !== null &&
    (targetBoolean === labelBoolean || targetBoolean === valueBoolean)
  ) {
    return { score: 0.96, strategy: "boolean-alias" };
  }
  const overlap = Math.max(
    tokenScore(target, option.label),
    option.value ? tokenScore(target, option.value) : 0
  );
  return {
    score: overlap >= 0.5 ? Number((0.5 + overlap * 0.4).toFixed(3)) : 0,
    strategy: overlap >= 0.5 ? "token-overlap" : "none"
  };
}

/**
 * Returns a deterministic best match without silently accepting close ties.
 * Disabled options are never candidates.
 */
export function matchControlOption(
  target: string,
  options: Array<string | ControlOption>,
  minimumScore = 0.72
): OptionMatch {
  const ranked = options
    .map(asControlOption)
    .map((option, index) => ({
      option,
      index,
      ...candidateMatch(target, option)
    }))
    .filter((candidate) => !candidate.option.disabled)
    .sort(
      (left, right) => right.score - left.score || left.index - right.index
    );
  const best = ranked[0];
  if (!best || best.score < minimumScore) {
    return {
      target,
      option: null,
      index: -1,
      score: best?.score || 0,
      strategy: "none",
      ambiguous: false
    };
  }
  const second = ranked[1];
  const ambiguous =
    best.strategy === "token-overlap" &&
    Boolean(
      second && second.score >= minimumScore && best.score - second.score < 0.08
    );
  return {
    target,
    option: best.option,
    index: best.index,
    score: best.score,
    strategy: best.strategy,
    ambiguous
  };
}

const COUNTRY_ALIASES: Record<string, string> = {
  au: "australia",
  ca: "canada",
  ch: "switzerland",
  cn: "china",
  de: "germany",
  es: "spain",
  fr: "france",
  ie: "ireland",
  in: "india",
  jp: "japan",
  nl: "netherlands",
  se: "sweden",
  sg: "singapore",
  us: "united states",
  usa: "united states",
  "united states of america": "united states",
  uk: "united kingdom",
  gb: "united kingdom",
  "great britain": "united kingdom",
  ae: "united arab emirates",
  uae: "united arab emirates"
};

const REGION_ALIASES: Record<string, string> = {
  al: "alabama",
  ak: "alaska",
  az: "arizona",
  ar: "arkansas",
  ca: "california",
  co: "colorado",
  ct: "connecticut",
  de: "delaware",
  dc: "district of columbia",
  fl: "florida",
  ga: "georgia",
  hi: "hawaii",
  id: "idaho",
  il: "illinois",
  in: "indiana",
  ia: "iowa",
  ks: "kansas",
  ky: "kentucky",
  la: "louisiana",
  me: "maine",
  md: "maryland",
  ma: "massachusetts",
  mi: "michigan",
  mn: "minnesota",
  ms: "mississippi",
  mo: "missouri",
  mt: "montana",
  ne: "nebraska",
  nv: "nevada",
  nh: "new hampshire",
  nj: "new jersey",
  nm: "new mexico",
  ny: "new york",
  nc: "north carolina",
  nd: "north dakota",
  oh: "ohio",
  ok: "oklahoma",
  or: "oregon",
  pa: "pennsylvania",
  ri: "rhode island",
  sc: "south carolina",
  sd: "south dakota",
  tn: "tennessee",
  tx: "texas",
  ut: "utah",
  vt: "vermont",
  va: "virginia",
  wa: "washington",
  wv: "west virginia",
  wi: "wisconsin",
  wy: "wyoming",
  ab: "alberta",
  bc: "british columbia",
  mb: "manitoba",
  nb: "new brunswick",
  nl: "newfoundland and labrador",
  ns: "nova scotia",
  nt: "northwest territories",
  nu: "nunavut",
  on: "ontario",
  pe: "prince edward island",
  qc: "quebec",
  sk: "saskatchewan",
  yt: "yukon"
};

function canonicalGeographicText(value: string, scope: "country" | "region") {
  const normalized = normalizeOptionText(value);
  return (
    (scope === "country" ? COUNTRY_ALIASES : REGION_ALIASES)[normalized] ||
    normalized
  );
}

/** Match common country/state codes without using fuzzy LLM inference. */
export function matchGeographicOption(
  target: string,
  options: Array<string | ControlOption>,
  scope: "country" | "region"
): OptionMatch {
  const normalizedTarget = canonicalGeographicText(target, scope);
  const aliasMatches = options
    .map(asControlOption)
    .map((option, index) => ({ option, index }))
    .filter(
      ({ option }) =>
        !option.disabled &&
        [option.label, option.value || ""].some(
          (candidate) =>
            canonicalGeographicText(candidate, scope) === normalizedTarget
        )
    );
  if (aliasMatches.length === 1) {
    return {
      target,
      option: aliasMatches[0].option,
      index: aliasMatches[0].index,
      score: 0.97,
      strategy: "geographic-alias",
      ambiguous: false
    };
  }
  if (aliasMatches.length > 1) {
    return {
      target,
      option: aliasMatches[0].option,
      index: aliasMatches[0].index,
      score: 0.97,
      strategy: "geographic-alias",
      ambiguous: true
    };
  }
  return matchControlOption(target, options);
}

const INSTITUTION_TOKEN =
  /\b(?:university|college|institute|academy|polytechnic|conservatory)\b/i;
const INSTITUTION_ACRONYM_STOP_WORDS = new Set([
  "and",
  "at",
  "for",
  "in",
  "of",
  "the"
]);

function institutionAcronym(value: string) {
  return normalizeOptionText(value)
    .split(" ")
    .filter(
      (token) => token.length > 0 && !INSTITUTION_ACRONYM_STOP_WORDS.has(token)
    )
    .map((token) => token[0])
    .join("");
}

/**
 * Matches a resume institution against a long ATS school catalog. Resume
 * parsers often retain a campus, faculty, location, or acronym after the
 * catalog's canonical institution name. Keep this separate from general
 * option matching so the broader containment rule cannot affect legal or
 * ordinary application selects.
 */
export function matchInstitutionOption(
  target: string,
  options: Array<string | ControlOption>
): OptionMatch {
  const ordinary = matchControlOption(target, options);
  if (ordinary.option && !ordinary.ambiguous) return ordinary;

  const normalizedTarget = normalizeOptionText(target);
  const targetTokens = new Set(normalizedTarget.split(" ").filter(Boolean));
  const targetAcronyms = new Set(
    [...targetTokens].filter((token) => token.length >= 3 && token.length <= 8)
  );
  const candidates = options
    .map(asControlOption)
    .map((option, index) => {
      const normalizedLabel = normalizeOptionText(option.label);
      const labelTokens = normalizedLabel.split(" ").filter(Boolean);
      const contained =
        labelTokens.length >= 2 &&
        INSTITUTION_TOKEN.test(normalizedLabel) &&
        (normalizedTarget.includes(normalizedLabel) ||
          normalizedLabel.includes(normalizedTarget));
      const acronym = institutionAcronym(option.label);
      const acronymMatch =
        acronym.length >= 3 && targetAcronyms.has(acronym.toLowerCase());
      return {
        option,
        index,
        normalizedLength: normalizedLabel.length,
        matched: contained || acronymMatch
      };
    })
    .filter((candidate) => candidate.matched && !candidate.option.disabled)
    .sort(
      (left, right) =>
        right.normalizedLength - left.normalizedLength ||
        left.index - right.index
    );
  const best = candidates[0];
  if (!best) return ordinary;
  const second = candidates[1];
  const ambiguous = Boolean(
    second && second.normalizedLength === best.normalizedLength
  );
  return {
    target,
    option: best.option,
    index: best.index,
    score: 0.93,
    strategy: "institution-alias",
    ambiguous
  };
}

function uniqueValues(values: string[]) {
  const seen = new Set<string>();
  return values.filter((value) => {
    const normalized = normalizeOptionText(value);
    if (!normalized || seen.has(normalized)) return false;
    seen.add(normalized);
    return true;
  });
}

function exactOptionLabel(
  value: string,
  options: Array<string | ControlOption>
) {
  const normalized = normalizeOptionText(value);
  const option = options
    .map(asControlOption)
    .find(
      (candidate) =>
        normalizeOptionText(candidate.label) === normalized ||
        normalizeOptionText(candidate.value || "") === normalized
    );
  return option?.label;
}

function segmentCommaValues(
  chunks: string[],
  options: Array<string | ControlOption>
): string[] | null {
  const memo = new Map<number, string[] | null>();
  const visit = (start: number): string[] | null => {
    if (start === chunks.length) return [];
    if (memo.has(start)) return memo.get(start) || null;
    for (let end = chunks.length; end > start; end -= 1) {
      const candidate = chunks.slice(start, end).join(", ").trim();
      const matched = exactOptionLabel(candidate, options);
      if (!matched) continue;
      const remainder = visit(end);
      if (remainder) {
        const result = [matched, ...remainder];
        memo.set(start, result);
        return result;
      }
    }
    memo.set(start, null);
    return null;
  };
  return visit(0);
}

/** Parses a saved answer into stable values for a multi-select control. */
export function parseMultiSelectValues(
  value: string | string[],
  availableOptions: Array<string | ControlOption> = []
) {
  if (Array.isArray(value)) {
    return uniqueValues(value.map((item) => item.trim()).filter(Boolean));
  }
  const input = value.trim();
  if (!input) return [];
  try {
    const parsed: unknown = JSON.parse(input);
    if (
      Array.isArray(parsed) &&
      parsed.every((item): item is string => typeof item === "string")
    ) {
      return uniqueValues(parsed.map((item) => item.trim()).filter(Boolean));
    }
  } catch {
    // A human-readable list is expected more often than JSON.
  }
  const coarse = input
    .split(/\r?\n|;|\|/)
    .map((item) => item.trim())
    .filter(Boolean);
  const values = coarse.flatMap((item) => {
    const exact = exactOptionLabel(item, availableOptions);
    if (exact) return [exact];
    if (!item.includes(",")) return [item];
    const chunks = item.split(",").map((chunk) => chunk.trim());
    return (
      segmentCommaValues(chunks, availableOptions) || chunks.filter(Boolean)
    );
  });
  return uniqueValues(values);
}

export type DateControlType = "date" | "month" | "year" | "text";
export type DatePrecision = "day" | "month" | "year" | "present";

export type NormalizedDate = {
  input: string;
  year?: number;
  month?: number;
  day?: number;
  precision: DatePrecision;
  isoValue?: string;
  /** Null means the source lacks enough precision for that native control. */
  controlValue: string | null;
  ambiguous: boolean;
};

const MONTHS = new Map(
  [
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december"
  ].flatMap((month, index) => [
    [month, index + 1] as const,
    [month.slice(0, 3), index + 1] as const
  ])
);

function validDate(year: number, month: number, day: number) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function twoDigits(value: number) {
  return String(value).padStart(2, "0");
}

function dateResult(
  input: string,
  controlType: DateControlType,
  year: number,
  month?: number,
  day?: number,
  ambiguous = false
): NormalizedDate | null {
  if (month !== undefined && (month < 1 || month > 12)) return null;
  if (day !== undefined && (!month || !validDate(year, month, day)))
    return null;
  const precision: DatePrecision = day ? "day" : month ? "month" : "year";
  const isoValue = day
    ? `${year}-${twoDigits(month!)}-${twoDigits(day)}`
    : month
      ? `${year}-${twoDigits(month)}`
      : String(year);
  const controlValue =
    controlType === "date"
      ? precision === "day"
        ? isoValue
        : null
      : controlType === "month"
        ? precision === "day" || precision === "month"
          ? `${year}-${twoDigits(month!)}`
          : null
        : controlType === "year"
          ? String(year)
          : isoValue;
  return {
    input,
    year,
    month,
    day,
    precision,
    isoValue,
    controlValue,
    ambiguous
  };
}

/** Normalizes common resume date forms without relying on locale parsing. */
export function normalizeDateValue(
  value: string,
  controlType: DateControlType = "text"
): NormalizedDate | null {
  const input = value.trim();
  if (!input) return null;
  if (/^(?:present|current|now|ongoing)$/i.test(input)) {
    return {
      input,
      precision: "present",
      controlValue: controlType === "text" ? "Present" : null,
      ambiguous: false
    };
  }
  let match = input.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (match) {
    return dateResult(
      input,
      controlType,
      Number(match[1]),
      Number(match[2]),
      Number(match[3])
    );
  }
  match = input.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (match) {
    const first = Number(match[1]);
    const second = Number(match[2]);
    const month = first > 12 ? second : first;
    const day = first > 12 ? first : second;
    return dateResult(
      input,
      controlType,
      Number(match[3]),
      month,
      day,
      first <= 12 && second <= 12
    );
  }
  match = input.match(/^(\d{4})[-/.](\d{1,2})$/);
  if (match) {
    return dateResult(input, controlType, Number(match[1]), Number(match[2]));
  }
  match = input.match(/^([A-Za-z]+)\s+(?:(\d{1,2}),?\s+)?(\d{4})$/);
  if (match) {
    const month = MONTHS.get(match[1].toLowerCase());
    if (!month) return null;
    return dateResult(
      input,
      controlType,
      Number(match[3]),
      month,
      match[2] ? Number(match[2]) : undefined
    );
  }
  match = input.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/);
  if (match) {
    const month = MONTHS.get(match[2].toLowerCase());
    if (!month) return null;
    return dateResult(
      input,
      controlType,
      Number(match[3]),
      month,
      Number(match[1])
    );
  }
  match = input.match(/^(\d{4})$/);
  return match ? dateResult(input, controlType, Number(match[1])) : null;
}

export type CheckableKind = "checkbox" | "checkbox-group" | "radio";
export type ExpectedCheckState = {
  checked: boolean | null;
  reason: "boolean-value" | "option-match" | "option-mismatch" | "unrecognized";
};

/** Resolves the desired checked state for a single or grouped checkable. */
export function expectedCheckState(input: {
  kind: CheckableKind;
  value: string | string[] | boolean | number | null | undefined;
  optionLabel?: string;
  optionValue?: string;
}): ExpectedCheckState {
  const option = input.optionLabel || input.optionValue;
  if (input.kind !== "checkbox" || option) {
    if (!option || input.value === null || input.value === undefined) {
      return { checked: null, reason: "unrecognized" };
    }
    const values = parseMultiSelectValues(
      Array.isArray(input.value) ? input.value : String(input.value)
    );
    const selected = values.some((value) => {
      const match = matchControlOption(value, [
        { label: input.optionLabel || option, value: input.optionValue }
      ]);
      return match.option !== null && !match.ambiguous;
    });
    return {
      checked: selected,
      reason: selected ? "option-match" : "option-mismatch"
    };
  }
  if (typeof input.value === "boolean") {
    return { checked: input.value, reason: "boolean-value" };
  }
  if (
    typeof input.value === "number" &&
    (input.value === 0 || input.value === 1)
  ) {
    return { checked: input.value === 1, reason: "boolean-value" };
  }
  const polarity = booleanPolarity(String(input.value ?? ""));
  return polarity === null
    ? { checked: null, reason: "unrecognized" }
    : { checked: polarity, reason: "boolean-value" };
}

export type ExpectedControlState =
  | { type: "value"; value: string }
  | { type: "selection"; values: string[]; multiple?: boolean }
  | { type: "checked"; checked: boolean }
  | { type: "file"; fileName?: string }
  | { type: "repeat-count"; count: number };

export type ActualControlState = {
  value?: string | null;
  selectedOptions?: string[];
  checked?: boolean;
  fileNames?: string[];
  repeatCount?: number;
};

export type ControlVerificationResult = {
  status: "verified" | "mismatch" | "unverifiable";
  retrySafe: boolean;
  expected: ExpectedControlState;
  actual: ActualControlState;
  message: string;
};

/**
 * Verifies observed state after an action. `retrySafe` is false for repeatable
 * add/remove actions because a timed-out click may already have changed count.
 */
export function verifyControlState(
  kind: ControlKind,
  expected: ExpectedControlState,
  actual: ActualControlState
): ControlVerificationResult {
  const result = (
    status: ControlVerificationResult["status"],
    message: string,
    retrySafe = true
  ): ControlVerificationResult => ({
    status,
    retrySafe,
    expected,
    actual,
    message
  });
  if (expected.type === "value") {
    if (actual.value === undefined || actual.value === null) {
      return result("unverifiable", "The control value was not observed.");
    }
    const expectedValue =
      kind === "date"
        ? normalizeDateValue(expected.value, "date")?.controlValue
        : kind === "month"
          ? normalizeDateValue(expected.value, "month")?.controlValue
          : normalizeOptionText(expected.value);
    const actualValue =
      kind === "date"
        ? normalizeDateValue(actual.value, "date")?.controlValue
        : kind === "month"
          ? normalizeDateValue(actual.value, "month")?.controlValue
          : normalizeOptionText(actual.value);
    return expectedValue !== null && expectedValue === actualValue
      ? result("verified", "The control value matches the requested value.")
      : result(
          "mismatch",
          "The control value does not match the requested value."
        );
  }
  if (expected.type === "selection") {
    if (!actual.selectedOptions) {
      return result("unverifiable", "Selected options were not observed.");
    }
    const expectedValues = uniqueValues(expected.values).map(
      normalizeOptionText
    );
    const actualValues = uniqueValues(actual.selectedOptions).map(
      normalizeOptionText
    );
    const same =
      expectedValues.length === actualValues.length &&
      expectedValues.every((value) => actualValues.includes(value));
    return same
      ? result("verified", "The selected options match the requested values.")
      : result(
          "mismatch",
          "The selected options do not match the requested values."
        );
  }
  if (expected.type === "checked") {
    if (actual.checked === undefined) {
      return result("unverifiable", "The checked state was not observed.");
    }
    return actual.checked === expected.checked
      ? result("verified", "The checked state matches the requested state.")
      : result(
          "mismatch",
          "The checked state does not match the requested state."
        );
  }
  if (expected.type === "file") {
    if (!actual.fileNames) {
      return result(
        "unverifiable",
        "The selected file names were not observed."
      );
    }
    const verified = expected.fileName
      ? actual.fileNames.some(
          (name) =>
            normalizeOptionText(name) ===
            normalizeOptionText(expected.fileName!)
        )
      : actual.fileNames.length > 0;
    return verified
      ? result("verified", "The requested file is attached.")
      : result("mismatch", "The requested file is not attached.");
  }
  if (actual.repeatCount === undefined) {
    return result(
      "unverifiable",
      "The repeatable section count was not observed.",
      false
    );
  }
  return actual.repeatCount === expected.count
    ? result(
        "verified",
        "The repeatable section count matches the requested count.",
        false
      )
    : result(
        "mismatch",
        "The repeatable section count does not match the requested count.",
        false
      );
}

export type ControlOperationAction =
  | "fill"
  | "select"
  | "toggle"
  | "upload"
  | "add-repeat"
  | "remove-repeat";

export type ControlOperationResult = {
  controlId: string;
  kind: ControlKind;
  action: ControlOperationAction;
  status: "verified" | "mismatch" | "unsupported" | "failed" | "skipped";
  attempts: number;
  verification?: ControlVerificationResult;
  errorCode?: string;
  message: string;
};

export function createControlOperationResult(input: {
  controlId: string;
  kind: ControlKind;
  action: ControlOperationAction;
  attempts?: number;
  verification?: ControlVerificationResult;
  errorCode?: string;
  message?: string;
}): ControlOperationResult {
  const status = input.verification
    ? input.verification.status === "unverifiable"
      ? "failed"
      : input.verification.status
    : input.errorCode === "UNSUPPORTED_CONTROL"
      ? "unsupported"
      : input.errorCode
        ? "failed"
        : "skipped";
  return {
    controlId: input.controlId,
    kind: input.kind,
    action: input.action,
    status,
    attempts: Math.max(0, input.attempts ?? 1),
    verification: input.verification,
    errorCode: input.errorCode,
    message:
      input.message ||
      input.verification?.message ||
      (status === "skipped"
        ? "No operation was required."
        : "The operation failed.")
  };
}
