import type {
  CanonicalProfileKey,
  FieldMapping,
  FormFieldDescriptor
} from "./types";

type Rule = {
  key: CanonicalProfileKey;
  pattern: RegExp;
  sensitive?: boolean;
};

const RULES: Rule[] = [
  { key: "contact.email", pattern: /(^|\b)(e-?mail)(\b|$)/i },
  { key: "contact.phone", pattern: /phone|mobile|telephone|\btel\b/i },
  { key: "identity.firstName", pattern: /first\s*name|given[-_ ]?name/i },
  {
    key: "identity.lastName",
    pattern: /last\s*name|family[-_ ]?name|surname/i
  },
  { key: "identity.fullName", pattern: /full\s*name|your\s*name/i },
  { key: "contact.address", pattern: /street|address[-_ ]?line/i },
  { key: "contact.city", pattern: /\bcity\b|address[-_ ]?level2/i },
  {
    key: "contact.region",
    pattern: /state|province|region|address[-_ ]?level1/i
  },
  { key: "contact.postalCode", pattern: /postal|zip/i },
  { key: "contact.location", pattern: /current\s*location|location/i },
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
    key: "work.currentCompany",
    pattern: /current\s+(company|employer)|company\s+name/i
  },
  {
    key: "work.currentTitle",
    pattern: /current\s+(job\s+)?title|current\s+position/i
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
    field.nearbyText
  ]
    .filter(Boolean)
    .join(" ");
}

export function deterministicFieldMapping(
  field: FormFieldDescriptor
): FieldMapping | null {
  const text = fieldText(field);
  if (field.tag === "button") return null;

  const exactAutocomplete: Partial<Record<string, CanonicalProfileKey>> = {
    email: "contact.email",
    tel: "contact.phone",
    name: "identity.fullName",
    "given-name": "identity.firstName",
    "family-name": "identity.lastName",
    "street-address": "contact.address",
    "address-level2": "contact.city",
    "address-level1": "contact.region",
    "postal-code": "contact.postalCode"
  };
  const autocomplete = (field.autocomplete || "").toLowerCase();
  const autocompleteKey = exactAutocomplete[autocomplete];
  if (autocompleteKey) {
    return {
      fieldId: field.fieldId,
      canonicalKey: autocompleteKey,
      confidence: 0.99,
      requiresUser: false,
      sensitive: false,
      valueSource: "profile",
      evidence: [`autocomplete=${autocomplete}`]
    };
  }

  if (field.type === "email") {
    return mapping(field, "contact.email", 0.99, false, "type=email");
  }
  if (field.type === "tel") {
    return mapping(field, "contact.phone", 0.99, false, "type=tel");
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
  "contact.city",
  "contact.region",
  "contact.postalCode",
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
  output_text?: string;
  output?: Array<{
    type?: string;
    content?: Array<{ type?: string; text?: string }>;
  }>;
  error?: { message?: string } | string;
};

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

export async function mapFormFields(env: Env, fields: FormFieldDescriptor[]) {
  const results = new Map<string, FieldMapping>();
  const ambiguous: FormFieldDescriptor[] = [];
  for (const field of fields) {
    const known = deterministicFieldMapping(field);
    if (known) results.set(field.fieldId, known);
    else if (field.tag !== "button") ambiguous.push(field);
  }

  if (ambiguous.length === 0 || !env.OPENAI_API_KEY?.trim()) {
    return fields
      .filter((field) => field.tag !== "button")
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

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.OPENAI_API_KEY.trim()}`,
      "Content-Type": "application/json"
    },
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
            fields: ambiguous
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
  if (response.ok) {
    const body = (await response.json()) as ResponsesBody;
    const text = outputText(body);
    if (text) {
      const parsed = JSON.parse(text) as {
        mappings: Array<
          Omit<FieldMapping, "valueSource"> & {
            canonicalKey: CanonicalProfileKey | null;
          }
        >;
      };
      for (const item of parsed.mappings) {
        if (!ambiguous.some((field) => field.fieldId === item.fieldId))
          continue;
        results.set(item.fieldId, {
          ...item,
          confidence: Math.max(0, Math.min(1, item.confidence)),
          valueSource: item.canonicalKey ? "profile" : "missing"
        });
      }
    }
  }

  return fields
    .filter((field) => field.tag !== "button")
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
