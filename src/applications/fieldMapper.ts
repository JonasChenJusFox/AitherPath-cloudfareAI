import type {
  CanonicalProfileKey,
  FieldMapping,
  FormFieldDescriptor
} from "./types";
import { languageMatrixTarget } from "./languageMatrix";

type Rule = {
  key: CanonicalProfileKey;
  pattern: RegExp;
  sensitive?: boolean;
};

const RULES: Rule[] = [
  { key: "contact.email", pattern: /(^|\b)(e-?mail)(\b|$)/i },
  { key: "contact.phone", pattern: /\b(?:phone|telephone)\b|mobile\s+number/i },
  { key: "identity.firstName", pattern: /first\s*name|given[-_ ]?name/i },
  {
    key: "identity.lastName",
    pattern: /last\s*name|family[-_ ]?name|surname/i
  },
  { key: "identity.fullName", pattern: /full\s*name|your\s*name/i },
  {
    key: "contact.location",
    pattern:
      /current\s+(?:city|location)|home\s+location|where\s+(?:are\s+you|you\s+are)\s+(?:currently\s+)?located/i
  },
  { key: "links.linkedin", pattern: /linkedin/i },
  { key: "links.github", pattern: /github/i },
  { key: "links.portfolio", pattern: /portfolio|personal\s*(site|website)/i },
  { key: "resume.file", pattern: /resume|curriculum\s+vitae|\bcv\b/i },
  {
    key: "education.startDate",
    pattern: /education.*start|start.*education|school.*start/i
  },
  {
    key: "education.endDate",
    pattern: /graduation|education.*end|end.*education|school.*end/i
  },
  {
    key: "education.school",
    pattern: /school|university|college|educational\s+institution/i
  },
  { key: "education.degree", pattern: /degree|qualification/i },
  {
    key: "education.field",
    pattern: /field\s+of\s+study|major|discipline/i
  },
  {
    key: "work.availableDate",
    pattern:
      /(?:earliest|first|preferred)?\s*(?:available|availability)\s*(?:start\s*)?date|date\s+(?:you\s+)?(?:can|could|are)\s+(?:start|available)/i
  },
  {
    key: "work.startDate",
    pattern:
      /(?:experience|employment|employer|company|job|role|work)[^a-z]{0,20}(?:start|from)(?:[-_ ]?date)?\b|\b(?:start|from)(?:[-_ ]?date)?[^a-z]{0,20}(?:experience|employment|employer|company|job|role|work)/i
  },
  {
    key: "work.endDate",
    pattern:
      /(?:experience|employment|employer|company|job|role|work)[^a-z]{0,20}(?:end|to)(?:[-_ ]?date)?\b|\b(?:end|to)(?:[-_ ]?date)?[^a-z]{0,20}(?:experience|employment|employer|company|job|role|work)/i
  },
  {
    key: "work.currentCompany",
    pattern:
      /current\s+(company|employer)|company\s+name|employer\s+name|(?:^|\b)employer(?:\b|$)/i
  },
  {
    key: "work.currentTitle",
    pattern:
      /current\s+(job\s+)?title|current\s+position|job\s+title|position\s+title|role\s+title/i
  },
  {
    key: "work.description",
    pattern:
      /(?:role|job|work|employment|experience)\s+(?:description|summary)|responsibilit(?:y|ies)|describe\s+(?:this|your)\s+(?:role|work|experience)/i
  },
  {
    key: "work.requiresSponsorship",
    pattern: /sponsor|sponsorship/i,
    sensitive: true
  },
  {
    key: "work.authorization",
    pattern: /authorized|authorization|eligible\s+to\s+work/i,
    sensitive: true
  },
  {
    key: "work.salary",
    pattern: /salary|compensation|pay\s+expectation/i,
    sensitive: true
  },
  { key: "work.remotePreference", pattern: /remote|work\s+arrangement/i },
  {
    key: "preferences.favoriteProgrammingLanguageReason",
    pattern:
      /why.*favou?rite\s+programming\s+language|favou?rite\s+programming\s+language.*(?:why|reason)/i
  },
  {
    key: "preferences.favoriteProgrammingLanguage",
    pattern: /favou?rite\s+programming\s+language/i
  },
  {
    key: "demographics.gender",
    pattern: /gender|gender\s+identity/i,
    sensitive: true
  },
  {
    key: "demographics.raceEthnicity",
    pattern: /race|racial|ethnicity|ethnic\s+background/i,
    sensitive: true
  },
  {
    key: "demographics.disabilityStatus",
    pattern: /disability|disabled|self.identif(?:y|ication).*disab/i,
    sensitive: true
  },
  {
    key: "demographics.veteranStatus",
    pattern: /veteran|military\s+status/i,
    sensitive: true
  }
];

const CONTACT_IDENTITY_RULES: Rule[] = [
  {
    key: "contact.location",
    pattern: /^location$/i
  },
  {
    key: "contact.addressLine2",
    pattern:
      /\b(?:address|street)[-_ ]?(?:line[-_ ]?)?2\b|\baddress2\b|\b(?:apartment|apt|suite)(?:\s+(?:number|no|#))?\b|\bunit\s+(?:number|no|#)\b/i
  },
  {
    key: "contact.address",
    pattern:
      /^(?:address|address[-_ ]?1)$|\b(?:street\s+address|mailing\s+address|home\s+address)\b|\b(?:address|street)[-_ ]?(?:line[-_ ]?)?1\b|\baddress1\b/i
  },
  {
    key: "contact.city",
    pattern: /\bcity\b|\btown\b|address[-_ ]?level[-_ ]?2/i
  },
  {
    key: "contact.region",
    pattern:
      /\bstate(?:[-_ ]*(?:\/[-_ ]*)?province)?\b|\bprovince\b|\bregion\b|address[-_ ]?level[-_ ]?1/i
  },
  {
    key: "contact.postalCode",
    pattern: /\bpostal(?:[-_ ]*code)?\b|\bzip(?:[-_ ]*code)?\b/i
  },
  {
    key: "contact.country",
    pattern: /\bcountry(?:[-_ ]*of[-_ ]*residence)?\b/i
  }
];

function fieldText(field: FormFieldDescriptor) {
  return [
    field.type,
    field.name,
    field.id,
    field.label,
    field.ariaLabel,
    field.placeholder,
    field.autocomplete,
    field.sectionHeading,
    field.questionText,
    field.nearbyText
  ]
    .filter(Boolean)
    .join(" ");
}

export function deterministicFieldMapping(
  field: FormFieldDescriptor
): FieldMapping | null {
  const text = fieldText(field);
  if (field.tag === "button" || field.controlKind === "button") return null;

  const languageTarget = languageMatrixTarget(field);
  if (languageTarget) {
    return {
      fieldId: field.fieldId,
      // The target language is part of this exact question, not one shared
      // reusable profile key. Keeping it null prevents an English answer from
      // being reused for Swedish or Telugu through canonical-key memory.
      canonicalKey: null,
      confidence: 0.99,
      requiresUser: false,
      sensitive: false,
      valueSource: "profile",
      evidence: [`ISO 639 language matrix: ${languageTarget.code}`]
    };
  }

  if (
    field.type?.toLowerCase() === "checkbox" &&
    /\b(?:consent|privacy|personal\s+data|contact\s+me\s+about\s+future\s+job|future\s+job\s+opportunities)\b/i.test(
      text
    )
  ) {
    return {
      fieldId: field.fieldId,
      canonicalKey: null,
      confidence: 0.99,
      requiresUser: true,
      sensitive: true,
      valueSource: "missing",
      evidence: ["User-owned consent checkbox"]
    };
  }

  const autocompleteKeys: Partial<Record<string, CanonicalProfileKey>> = {
    email: "contact.email",
    tel: "contact.phone",
    name: "identity.fullName",
    "given-name": "identity.firstName",
    "family-name": "identity.lastName",
    "street-address": "contact.address",
    "address-line1": "contact.address",
    "address-line2": "contact.addressLine2",
    "address-level2": "contact.city",
    "address-level1": "contact.region",
    "postal-code": "contact.postalCode",
    country: "contact.country",
    "country-name": "contact.country"
  };
  // HTML autocomplete may prefix the semantic token with a section name and
  // shipping/billing mode (for example, "section-contact shipping
  // address-line1"). Resolve the final recognized token instead of requiring
  // the complete attribute to equal one word.
  const autocomplete = (field.autocomplete || "").toLowerCase().trim();
  const autocompleteToken = autocomplete
    .split(/\s+/)
    .reverse()
    .find((token) => autocompleteKeys[token]);
  const autocompleteKey = autocompleteToken
    ? autocompleteKeys[autocompleteToken]
    : undefined;
  if (autocompleteKey) {
    return {
      fieldId: field.fieldId,
      canonicalKey: autocompleteKey,
      confidence: 0.99,
      requiresUser: false,
      sensitive: false,
      valueSource: "profile",
      evidence: [`autocomplete=${autocompleteToken}`]
    };
  }

  if (field.type === "email") {
    return mapping(field, "contact.email", 0.99, false, "type=email");
  }
  if (field.type === "tel") {
    return mapping(field, "contact.phone", 0.99, false, "type=tel");
  }

  // Contact/address mapping must use the control's own stable identity. A
  // broad section prompt such as "Please state why" or "office location"
  // must never be mistaken for a state/current-address field.
  const contactIdentities = [
    field.label,
    field.ariaLabel,
    field.placeholder,
    field.name,
    field.id
  ]
    .filter(Boolean)
    .map((value) => String(value).trim())
    .filter(Boolean);
  const preferenceOrNarrativeIdentity = contactIdentities.some((identity) =>
    /\b(?:preferred?|preference|office|work|job|role|relocat(?:e|ion)|why|describe|explain|tell\s+us)\b/i.test(
      identity
    )
  );
  const preferenceLocationContext = [
    field.sectionHeading,
    field.questionText,
    field.nearbyText
  ]
    .filter(Boolean)
    .some((context) =>
      /\b(?:preferred?|preference|offices?|sites?|work\s+from|job|role|relocat(?:e|ion)|why|describe|explain|tell\s+us)\b/i.test(
        String(context)
      )
    );
  const contactMatch = preferenceOrNarrativeIdentity
    ? undefined
    : CONTACT_IDENTITY_RULES.find(
        (rule) =>
          !(rule.key === "contact.location" && preferenceLocationContext) &&
          contactIdentities.some((identity) => rule.pattern.test(identity))
      );
  if (contactMatch) {
    return mapping(
      field,
      contactMatch.key,
      0.97,
      false,
      `Matched contact identity ${contactMatch.pattern.source}`
    );
  }

  // Repeat metadata disambiguates otherwise generic labels such as "Start
  // date". It is structural evidence from the current ATS section, not a
  // guess based on an applicant value.
  if (field.repeatKind === "experience") {
    if (/\b(?:start|from)(?:[-_ ]?date)?\b/i.test(text)) {
      return mapping(
        field,
        "work.startDate",
        0.99,
        false,
        "repeatKind=experience; date=start"
      );
    }
    if (/\b(?:end|to)(?:[-_ ]?date)?\b/i.test(text)) {
      return mapping(
        field,
        "work.endDate",
        0.99,
        false,
        "repeatKind=experience; date=end"
      );
    }
  }

  if (field.repeatKind === "education") {
    if (/\b(?:start|from)(?:[-_ ]?date)?\b/i.test(text)) {
      return mapping(
        field,
        "education.startDate",
        0.99,
        false,
        "repeatKind=education; date=start"
      );
    }
    if (/\b(?:end|to|graduation)(?:[-_ ]?date)?\b/i.test(text)) {
      return mapping(
        field,
        "education.endDate",
        0.99,
        false,
        "repeatKind=education; date=end"
      );
    }
  }

  const compactIdentities = [
    field.label,
    field.ariaLabel,
    field.placeholder,
    field.name,
    field.id
  ]
    .filter((value): value is string => Boolean(value))
    .map((value) =>
      value
        .replaceAll("[", " ")
        .replaceAll("]", " ")
        .replace(/[_-]+/g, " ")
        .trim()
    );
  if (
    compactIdentities.some(
      (identity) =>
        /^(?:technical\s+|programming\s+)?skills?(?:\s+(?:list|set))?$/i.test(
          identity
        ) || /^(?:technologies|tech(?:nology)?\s+stack)$/i.test(identity)
    )
  ) {
    return mapping(
      field,
      "resume.skills",
      0.97,
      false,
      "Exact skills-list field"
    );
  }

  const match = RULES.find((rule) => rule.pattern.test(text));
  return match
    ? mapping(
        field,
        match.key,
        0.94,
        Boolean(match.sensitive),
        `Matched ${match.pattern.source}`
      )
    : null;
}

function mapping(
  field: FormFieldDescriptor,
  key: CanonicalProfileKey,
  confidence: number,
  sensitive: boolean,
  evidence: string
): FieldMapping {
  return {
    fieldId: field.fieldId,
    canonicalKey: key,
    confidence,
    requiresUser: sensitive,
    sensitive,
    valueSource: "profile",
    evidence: [evidence]
  };
}

export const ALLOWED_PROFILE_KEYS: CanonicalProfileKey[] = [
  "identity.fullName",
  "identity.firstName",
  "identity.lastName",
  "contact.email",
  "contact.phone",
  "contact.location",
  "contact.address",
  "contact.addressLine2",
  "contact.city",
  "contact.region",
  "contact.postalCode",
  "contact.country",
  "links.linkedin",
  "links.github",
  "links.portfolio",
  "education.school",
  "education.degree",
  "education.field",
  "education.startDate",
  "education.endDate",
  "work.currentCompany",
  "work.currentTitle",
  "work.description",
  "work.startDate",
  "work.endDate",
  "work.availableDate",
  "work.authorization",
  "work.requiresSponsorship",
  "work.salary",
  "work.remotePreference",
  "preferences.favoriteProgrammingLanguage",
  "preferences.favoriteProgrammingLanguageReason",
  "demographics.gender",
  "demographics.raceEthnicity",
  "demographics.disabilityStatus",
  "demographics.veteranStatus",
  "resume.skills",
  "resume.file"
];

const mappingSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    mappings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          fieldId: { type: "string" },
          canonicalKey: {
            type: ["string", "null"],
            enum: [...ALLOWED_PROFILE_KEYS, null]
          },
          confidence: { type: "number", minimum: 0, maximum: 1 },
          requiresUser: { type: "boolean" },
          sensitive: { type: "boolean" },
          evidence: { type: "array", items: { type: "string" }, maxItems: 3 }
        },
        required: [
          "fieldId",
          "canonicalKey",
          "confidence",
          "requiresUser",
          "sensitive",
          "evidence"
        ]
      }
    }
  },
  required: ["mappings"]
} as const;

type ResponsesBody = {
  status?: string;
  output_text?: string;
  output?: Array<{
    type?: string;
    content?: Array<{ type?: string; text?: string }>;
  }>;
  error?: { message?: string } | string;
  incomplete_details?: { reason?: string } | null;
};

const LLM_MAPPING_BATCH_SIZE = 12;
const LLM_MAPPING_CONCURRENCY = 3;
const MAX_LLM_OPTIONS_PER_FIELD = 50;
const MAX_INCOMPLETE_SPLIT_DEPTH = 2;
const LLM_MAPPING_TIMEOUT_MS = 30_000;

/**
 * Deliberately value-free field metadata that may be sent to the mapping LLM.
 *
 * FormFieldDescriptor also contains live browser state (the applicant's
 * current answer, selected options, checked state and locator details). None
 * of that state is necessary to decide which canonical profile key describes
 * a control, so keep this as an explicit allowlist instead of serializing the
 * browser descriptor directly.
 */
type LlmFieldDescriptor = Pick<
  FormFieldDescriptor,
  | "fieldId"
  | "tag"
  | "controlKind"
  | "role"
  | "type"
  | "name"
  | "id"
  | "ariaLabel"
  | "placeholder"
  | "autocomplete"
  | "required"
  | "options"
  | "multiple"
  | "disabled"
  | "repeatKind"
  | "repeatIndex"
  | "repeatItemRef"
  | "repeatSectionId"
  | "sectionHeading"
  | "questionText"
> & {
  label?: string;
  optionDetails?: Array<{
    label: string;
    value?: string;
    disabled?: boolean;
  }>;
};

function isPotentiallyDynamicControlLabel(field: FormFieldDescriptor) {
  // Browser-backed custom comboboxes/multiselects are commonly buttons whose
  // visible text changes to the selected answer. A contenteditable element's
  // text can itself be the answer. Their stable aria label, placeholder,
  // name/id, question text and section heading remain available to the mapper.
  return (
    field.controlKind === "contenteditable" ||
    field.contentEditable === true ||
    ((field.controlKind === "combobox" ||
      field.controlKind === "multiselect" ||
      field.role === "combobox" ||
      field.role === "listbox") &&
      field.tag !== "input" &&
      field.tag !== "select")
  );
}

function llmFieldDescriptor(field: FormFieldDescriptor): LlmFieldDescriptor {
  return {
    fieldId: field.fieldId,
    tag: field.tag,
    controlKind: field.controlKind,
    role: field.role,
    type: field.type,
    name: field.name,
    id: field.id,
    label: isPotentiallyDynamicControlLabel(field) ? undefined : field.label,
    ariaLabel: field.ariaLabel,
    placeholder: field.placeholder,
    autocomplete: field.autocomplete,
    required: field.required,
    // A country, school or location selector can expose thousands of options.
    // The field label and a bounded sample are sufficient for semantic
    // mapping; sending every option can make a single field larger than the
    // rest of the batch and needlessly consume model context.
    options: field.options?.slice(0, MAX_LLM_OPTIONS_PER_FIELD),
    optionDetails: field.optionDetails
      ?.slice(0, MAX_LLM_OPTIONS_PER_FIELD)
      .map((option) => ({
        label: option.label,
        value: option.value,
        disabled: option.disabled
      })),
    multiple: field.multiple,
    disabled: field.disabled,
    repeatKind: field.repeatKind,
    repeatIndex: field.repeatIndex,
    repeatItemRef: field.repeatItemRef,
    repeatSectionId: field.repeatSectionId,
    sectionHeading: field.sectionHeading,
    questionText: field.questionText
  };
}

function outputText(body: ResponsesBody) {
  if (body.output_text?.trim()) return body.output_text.trim();
  for (const item of body.output || []) {
    for (const content of item.content || []) {
      if (content.type === "output_text" && content.text?.trim()) {
        return content.text.trim();
      }
    }
  }
  return null;
}

type ModelMapping = Omit<FieldMapping, "valueSource"> & {
  canonicalKey: CanonicalProfileKey | null;
};

type MappingBatchResult =
  | { kind: "complete"; mappings: ModelMapping[] }
  | { kind: "incomplete"; reason?: string }
  | { kind: "failed" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeModelMapping(
  value: unknown,
  expectedFieldIds: ReadonlySet<string>
): ModelMapping | null {
  if (!isRecord(value) || typeof value.fieldId !== "string") return null;
  if (!expectedFieldIds.has(value.fieldId)) return null;

  const canonicalKey = value.canonicalKey;
  if (
    canonicalKey !== null &&
    (typeof canonicalKey !== "string" ||
      !ALLOWED_PROFILE_KEYS.includes(canonicalKey as CanonicalProfileKey))
  ) {
    return null;
  }
  if (
    typeof value.confidence !== "number" ||
    !Number.isFinite(value.confidence) ||
    typeof value.requiresUser !== "boolean" ||
    typeof value.sensitive !== "boolean" ||
    !Array.isArray(value.evidence)
  ) {
    return null;
  }

  return {
    fieldId: value.fieldId,
    canonicalKey: canonicalKey as CanonicalProfileKey | null,
    confidence: Math.max(0, Math.min(1, value.confidence)),
    requiresUser: value.requiresUser,
    sensitive: value.sensitive,
    evidence: value.evidence
      .filter((item): item is string => typeof item === "string")
      .slice(0, 3)
  };
}

async function requestMappingBatch(
  env: Env,
  fields: FormFieldDescriptor[]
): Promise<MappingBatchResult> {
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.OPENAI_API_KEY.trim()}`,
        "Content-Type": "application/json"
      },
      signal: AbortSignal.timeout(LLM_MAPPING_TIMEOUT_MS),
      body: JSON.stringify({
        model: env.OPENAI_MODEL?.trim() || "gpt-5.4-mini",
        store: false,
        input: [
          {
            role: "system",
            content:
              "Map application form fields to the allowed applicant profile keys. Use only the supplied descriptors. Never infer a value. Mark legal, work authorization, sponsorship, demographic, disability, veteran, salary, and free-text screening questions as requiresUser. Return null when no key is appropriate."
          },
          {
            role: "user",
            content: JSON.stringify({
              allowedKeys: ALLOWED_PROFILE_KEYS,
              fields: fields.map(llmFieldDescriptor)
            })
          }
        ],
        text: {
          format: {
            type: "json_schema",
            name: "application_field_mappings",
            strict: true,
            schema: mappingSchema
          }
        },
        max_output_tokens: 3000
      })
    });

    if (!response.ok) return { kind: "failed" };

    const body = (await response.json()) as ResponsesBody;
    if (body.status === "incomplete") {
      return {
        kind: "incomplete",
        reason: body.incomplete_details?.reason
      };
    }

    const text = outputText(body);
    if (!text) return { kind: "failed" };

    const parsed = JSON.parse(text) as unknown;
    if (!isRecord(parsed) || !Array.isArray(parsed.mappings)) {
      return { kind: "failed" };
    }

    const expectedFieldIds = new Set(fields.map((field) => field.fieldId));
    return {
      kind: "complete",
      mappings: parsed.mappings
        .map((item) => normalizeModelMapping(item, expectedFieldIds))
        .filter((item): item is ModelMapping => Boolean(item))
    };
  } catch {
    // Field mapping is advisory. A network failure, malformed upstream JSON,
    // or an invalid structured payload must not abort the browser workflow;
    // unresolved fields are returned as explicit user-required fallbacks.
    return { kind: "failed" };
  }
}

async function mapAmbiguousBatch(
  env: Env,
  fields: FormFieldDescriptor[],
  results: Map<string, FieldMapping>,
  splitDepth = 0
): Promise<void> {
  const batch = await requestMappingBatch(env, fields);
  if (batch.kind === "complete") {
    for (const item of batch.mappings) {
      results.set(item.fieldId, {
        ...item,
        valueSource: item.canonicalKey ? "profile" : "missing"
      });
    }
    return;
  }

  if (
    batch.kind === "incomplete" &&
    batch.reason === "max_output_tokens" &&
    fields.length > 1 &&
    splitDepth < MAX_INCOMPLETE_SPLIT_DEPTH
  ) {
    const midpoint = Math.ceil(fields.length / 2);
    await mapAmbiguousBatch(
      env,
      fields.slice(0, midpoint),
      results,
      splitDepth + 1
    );
    await mapAmbiguousBatch(
      env,
      fields.slice(midpoint),
      results,
      splitDepth + 1
    );
  }
}

export async function mapFormFields(
  env: Env,
  fields: FormFieldDescriptor[],
  options: { useLlmFallback?: boolean } = {}
) {
  const results = new Map<string, FieldMapping>();
  const ambiguous: FormFieldDescriptor[] = [];
  for (const field of fields) {
    const known = deterministicFieldMapping(field);
    if (known) results.set(field.fieldId, known);
    else if (field.tag !== "button" && field.controlKind !== "button") {
      ambiguous.push(field);
    }
  }

  if (
    ambiguous.length === 0 ||
    options.useLlmFallback === false ||
    !env.OPENAI_API_KEY?.trim()
  ) {
    return fields
      .filter(
        (field) => field.tag !== "button" && field.controlKind !== "button"
      )
      .map(
        (field) =>
          results.get(field.fieldId) || {
            fieldId: field.fieldId,
            canonicalKey: null,
            confidence: 0,
            requiresUser: true,
            sensitive: false,
            valueSource: "missing" as const,
            evidence: ["No deterministic mapping"]
          }
      );
  }

  const batches = Array.from(
    { length: Math.ceil(ambiguous.length / LLM_MAPPING_BATCH_SIZE) },
    (_, index) =>
      ambiguous.slice(
        index * LLM_MAPPING_BATCH_SIZE,
        (index + 1) * LLM_MAPPING_BATCH_SIZE
      )
  );
  for (
    let index = 0;
    index < batches.length;
    index += LLM_MAPPING_CONCURRENCY
  ) {
    await Promise.all(
      batches
        .slice(index, index + LLM_MAPPING_CONCURRENCY)
        .map((batch) => mapAmbiguousBatch(env, batch, results))
    );
  }

  return fields
    .filter((field) => field.tag !== "button" && field.controlKind !== "button")
    .map(
      (field) =>
        results.get(field.fieldId) || {
          fieldId: field.fieldId,
          canonicalKey: null,
          confidence: 0,
          requiresUser: true,
          sensitive: false,
          valueSource: "missing" as const,
          evidence: ["No safe mapping"]
        }
    );
}
