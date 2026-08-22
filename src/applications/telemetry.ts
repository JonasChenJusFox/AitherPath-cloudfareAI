import type {
  ApplicationDashboardFieldOutcomeInput,
  ApplicationDashboardOperationInput,
  ApplicationDashboardPageInput,
  DashboardFieldOutcome
} from "./dashboard";
import type {
  ApplicationOperation,
  ApplicationOperationKind,
  ApplicationPageResult,
  ApplicationWaitingField,
  CanonicalProfileKey,
  FormControlKind,
  FormFieldDescriptor,
  ResolvedField
} from "./types";

const MAX_FIELDS = 10_000;
const MAX_OPTIONS = 100_000;
const MAX_OPERATIONS = 250;
const MAX_WAITING_FIELDS = 250;
const MAX_OPERATION_DURATION_MS = 30 * 24 * 60 * 60 * 1_000;

const OPERATION_KINDS = new Set<ApplicationOperationKind>([
  "fill",
  "select_one",
  "select_many",
  "check",
  "upload",
  "add_repeat",
  "next",
  "submit"
]);

const FIELD_OPERATION_KINDS = new Set<ApplicationOperationKind>([
  "fill",
  "select_one",
  "select_many",
  "check",
  "upload"
]);

const CONTROL_KINDS = new Set<FormControlKind>([
  "text",
  "textarea",
  "native_select",
  "native_multiselect",
  "checkbox",
  "radio",
  "combobox",
  "multiselect",
  "date",
  "file",
  "contenteditable",
  "button",
  "unknown"
]);

const CANONICAL_PROFILE_KEYS = new Set<CanonicalProfileKey>([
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
]);

const FAILURE_CODES = new Set([
  "CONTROL_NOT_INTERACTABLE",
  "RESUME_FILE_UNAVAILABLE",
  "OPTION_MATCH_FAILED",
  "DATE_VALUE_INVALID",
  "CONTROL_VERIFICATION_FAILED",
  "CONTROL_INTERACTION_FAILED",
  "CONTROL_UNSUPPORTED",
  "SUBMISSION_REJECTED",
  "SUBMISSION_UNCONFIRMED"
]);

type SafeOperation = Required<
  Pick<
    ApplicationDashboardOperationInput,
    "operationId" | "kind" | "verified" | "durationMs"
  >
> &
  Pick<ApplicationDashboardOperationInput, "controlKind" | "failureCode">;

type SafeFieldOutcome = Required<
  Pick<
    ApplicationDashboardFieldOutcomeInput,
    "outcomeId" | "canonicalKey" | "outcome"
  >
> &
  Pick<ApplicationDashboardFieldOutcomeInput, "controlKind" | "failureCode">;

/**
 * Value-free payload suitable for the `page:observed` dashboard event.
 * No page text, URL, selector, field identity, or applicant value is copied.
 */
export type ApplicationPageTelemetryPayload = {
  pageIndex: number;
  fieldCount: number;
  optionCount: number;
  operations: SafeOperation[];
  fieldOutcomes: SafeFieldOutcome[];
};

type LogicalField = {
  identity: string;
  fields: ResolvedField[];
  canonicalKey: CanonicalProfileKey | "unmapped";
  controlKind: FormControlKind;
};

type PendingOutcome = {
  identity: string;
  canonicalKey: CanonicalProfileKey | "unmapped";
  controlKind: FormControlKind;
  outcome: DashboardFieldOutcome;
  failureCode?: string;
};

function boundedInteger(value: unknown, maximum: number, fallback = 0) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? Math.min(value, maximum)
    : fallback;
}

function compactText(value: unknown) {
  return typeof value === "string"
    ? value.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase()
    : "";
}

function hashString(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function safeCanonicalKey(value: unknown): CanonicalProfileKey | "unmapped" {
  return typeof value === "string" &&
    CANONICAL_PROFILE_KEYS.has(value as CanonicalProfileKey)
    ? (value as CanonicalProfileKey)
    : "unmapped";
}

function safeControlKind(value: unknown): FormControlKind | undefined {
  return typeof value === "string" &&
    CONTROL_KINDS.has(value as FormControlKind)
    ? (value as FormControlKind)
    : undefined;
}

function inferredControlKind(field: FormFieldDescriptor): FormControlKind {
  const explicit = safeControlKind(field.controlKind);
  if (explicit) return explicit;
  const type = compactText(field.type);
  if (type === "checkbox" || type === "radio" || type === "date") return type;
  if (type === "file") return "file";
  if (field.tag === "textarea") return "textarea";
  if (field.tag === "select") {
    return field.multiple ? "native_multiselect" : "native_select";
  }
  if (field.tag === "button") return "button";
  if (field.contentEditable) return "contenteditable";
  return field.tag === "input" ? "text" : "unknown";
}

function safeFailureCode(value: unknown) {
  return typeof value === "string" && FAILURE_CODES.has(value)
    ? value
    : undefined;
}

function logicalFieldIdentity(field: ResolvedField, index: number) {
  const descriptor = field.descriptor;
  const kind = inferredControlKind(descriptor);
  if (kind === "checkbox" || kind === "radio") {
    const groupIdentity =
      compactText(descriptor.groupId) || compactText(descriptor.name);
    const questionIdentity = [
      compactText(descriptor.sectionHeading),
      compactText(descriptor.questionText)
    ]
      .filter(Boolean)
      .join("|");
    if (groupIdentity) {
      return `${kind}:group:${groupIdentity}:${questionIdentity}`;
    }
    if (questionIdentity) return `${kind}:question:${questionIdentity}`;
  }
  const fieldIdentity = compactText(descriptor.fieldId);
  return fieldIdentity
    ? `${kind}:field:${fieldIdentity}`
    : `${kind}:position:${index}`;
}

function reconcileCanonicalKey(fields: readonly ResolvedField[]) {
  const values = new Set(
    fields.map((field) => safeCanonicalKey(field.mapping?.canonicalKey))
  );
  return values.size === 1 ? [...values][0] : "unmapped";
}

function buildLogicalFields(fields: readonly ResolvedField[]) {
  const groups = new Map<string, ResolvedField[]>();
  const identityByFieldId = new Map<string, string>();
  for (const [index, field] of fields.entries()) {
    if (!field || typeof field !== "object" || !field.descriptor) continue;
    const identity = logicalFieldIdentity(field, index);
    const group = groups.get(identity) || [];
    group.push(field);
    groups.set(identity, group);
    if (typeof field.descriptor.fieldId === "string") {
      identityByFieldId.set(field.descriptor.fieldId, identity);
    }
  }
  const logicalFields = [...groups.entries()].map(
    ([identity, members]): LogicalField => ({
      identity,
      fields: members,
      canonicalKey: reconcileCanonicalKey(members),
      controlKind: inferredControlKind(members[0].descriptor)
    })
  );
  return { logicalFields, identityByFieldId };
}

function safeOptionCount(field: ResolvedField) {
  const descriptor = field.descriptor;
  const kind = inferredControlKind(descriptor);
  if (kind === "checkbox" || kind === "radio") return 1;
  return Math.max(
    boundedInteger(descriptor.optionCount, MAX_OPTIONS),
    Array.isArray(descriptor.optionDetails)
      ? Math.min(descriptor.optionDetails.length, MAX_OPTIONS)
      : 0,
    Array.isArray(descriptor.options)
      ? Math.min(descriptor.options.length, MAX_OPTIONS)
      : 0
  );
}

function safeOperations(
  operations: readonly ApplicationOperation[] | undefined,
  pageIndex: number
) {
  if (!Array.isArray(operations)) return [];
  return operations
    .slice(0, MAX_OPERATIONS)
    .flatMap((operation, index): SafeOperation[] => {
      if (!operation || typeof operation !== "object") return [];
      const kind =
        typeof operation.kind === "string" &&
        OPERATION_KINDS.has(operation.kind as ApplicationOperationKind)
          ? (operation.kind as ApplicationOperationKind)
          : undefined;
      if (!kind || typeof operation.verified !== "boolean") return [];
      const controlKind = safeControlKind(operation.controlKind);
      const failureCode = operation.verified
        ? undefined
        : safeFailureCode(operation.failureCode);
      return [
        {
          // Never reuse or hash a source id: even a hash of attacker-controlled
          // text is avoidable here. Safe dimensions plus array position are
          // sufficient for deterministic replay deduplication.
          operationId: `operation-${hashString(`${pageIndex}:${index}:${kind}`)}`,
          kind,
          ...(controlKind ? { controlKind } : {}),
          verified: operation.verified,
          durationMs: boundedInteger(
            operation.durationMs,
            MAX_OPERATION_DURATION_MS
          ),
          ...(failureCode ? { failureCode } : {})
        }
      ];
    });
}

function outcomePriority(outcome: DashboardFieldOutcome) {
  if (outcome === "fill_failed") return 3;
  if (outcome === "user_required") return 2;
  return 1;
}

function mergeOutcome(
  outcomes: Map<string, PendingOutcome>,
  candidate: PendingOutcome
) {
  const current = outcomes.get(candidate.identity);
  if (
    !current ||
    outcomePriority(candidate.outcome) > outcomePriority(current.outcome)
  ) {
    outcomes.set(candidate.identity, candidate);
  }
}

function hasResolvedValue(field: ResolvedField) {
  return (
    typeof field.value === "string" &&
    field.value.trim().length > 0 &&
    field.mapping?.requiresUser === false &&
    field.mapping.valueSource !== "missing"
  );
}

function waitingFieldIdentity(
  waiting: ApplicationWaitingField,
  identityByFieldId: ReadonlyMap<string, string>,
  logicalFields: readonly LogicalField[],
  index: number
) {
  const exact = identityByFieldId.get(waiting.fieldId);
  if (exact) return exact;

  // Grouped HITL entries use a synthetic id. Match their bounded question to
  // the already grouped controls only inside this projection; neither value is
  // ever emitted.
  if (waiting.answerScope) {
    const question = compactText(waiting.question || waiting.label);
    const matches = question
      ? logicalFields.filter((logical) =>
          logical.fields.some(
            (field) =>
              compactText(field.descriptor.questionText) === question ||
              compactText(field.descriptor.sectionHeading) === question
          )
        )
      : [];
    if (matches.length === 1) return matches[0].identity;
  }

  const sourceIdentity =
    typeof waiting.fieldId === "string" && waiting.fieldId
      ? waiting.fieldId
      : `position:${index}`;
  return `waiting:${waiting.answerScope || "field"}:${sourceIdentity}`;
}

function projectFieldOutcomes(
  result: ApplicationPageResult,
  logicalFields: readonly LogicalField[],
  identityByFieldId: ReadonlyMap<string, string>,
  pageIndex: number
) {
  const outcomes = new Map<string, PendingOutcome>();
  const logicalByIdentity = new Map(
    logicalFields.map((field) => [field.identity, field] as const)
  );

  for (const logical of logicalFields) {
    if (logical.fields.some(hasResolvedValue)) {
      mergeOutcome(outcomes, {
        identity: logical.identity,
        canonicalKey: logical.canonicalKey,
        controlKind: logical.controlKind,
        outcome: "auto_filled"
      });
    }
  }

  if (Array.isArray(result.operations)) {
    for (const [index, operation] of result.operations
      .slice(0, MAX_OPERATIONS)
      .entries()) {
      if (!operation || typeof operation !== "object") continue;
      if (
        typeof operation.kind !== "string" ||
        !FIELD_OPERATION_KINDS.has(
          operation.kind as ApplicationOperationKind
        ) ||
        typeof operation.verified !== "boolean"
      ) {
        continue;
      }
      const identity =
        typeof operation.fieldId === "string"
          ? identityByFieldId.get(operation.fieldId)
          : undefined;
      const sourceIdentity = identity || `operation-field:${index}`;
      const logical = identity ? logicalByIdentity.get(identity) : undefined;
      const failureCode = operation.verified
        ? undefined
        : safeFailureCode(operation.failureCode);
      mergeOutcome(outcomes, {
        identity: sourceIdentity,
        canonicalKey: logical?.canonicalKey || "unmapped",
        controlKind:
          logical?.controlKind ||
          safeControlKind(operation.controlKind) ||
          "unknown",
        outcome: operation.verified ? "auto_filled" : "fill_failed",
        ...(failureCode ? { failureCode } : {})
      });
    }
  }

  if (Array.isArray(result.waitingFields)) {
    for (const [index, waiting] of result.waitingFields
      .slice(0, MAX_WAITING_FIELDS)
      .entries()) {
      if (!waiting || typeof waiting !== "object") continue;
      const identity = waitingFieldIdentity(
        waiting,
        identityByFieldId,
        logicalFields,
        index
      );
      const logical = logicalByIdentity.get(identity);
      const inferred =
        waiting.inputType === "select"
          ? "native_select"
          : waiting.inputType === "multiselect"
            ? "multiselect"
            : safeControlKind(waiting.inputType);
      const logicalCanonicalKey = logical?.canonicalKey;
      mergeOutcome(outcomes, {
        identity,
        canonicalKey:
          logicalCanonicalKey && logicalCanonicalKey !== "unmapped"
            ? logicalCanonicalKey
            : safeCanonicalKey(waiting.canonicalKey),
        controlKind: logical?.controlKind || inferred || "unknown",
        outcome: "user_required"
      });
    }
  }

  return [...outcomes.values()].map(
    (candidate, index): SafeFieldOutcome => ({
      // The opaque id deliberately depends only on safe page position, not
      // on field ids, labels, questions, selectors, or answers.
      outcomeId: `outcome-${hashString(`${pageIndex}:${index}`)}`,
      canonicalKey: candidate.canonicalKey,
      controlKind: candidate.controlKind,
      outcome: candidate.outcome,
      ...(candidate.failureCode ? { failureCode: candidate.failureCode } : {})
    })
  );
}

/** Project a browser page result into a bounded, value-free event payload. */
export function applicationPageTelemetryPayload(
  result: ApplicationPageResult
): ApplicationPageTelemetryPayload {
  const pageIndex = boundedInteger(result?.pageIndex, 1_000);
  const fields = Array.isArray(result?.fields)
    ? result.fields.slice(0, MAX_FIELDS)
    : [];
  const { logicalFields, identityByFieldId } = buildLogicalFields(fields);
  const discoveredControls = boundedInteger(
    result?.analysis?.discoveredControls,
    MAX_FIELDS,
    fields.length
  );
  const derivedOptionCount = fields.reduce(
    (total, field) => Math.min(MAX_OPTIONS, total + safeOptionCount(field)),
    0
  );
  const liveOptions = boundedInteger(
    result?.analysis?.liveOptions,
    MAX_OPTIONS
  );

  return {
    pageIndex,
    fieldCount: Math.max(fields.length, discoveredControls),
    optionCount: Math.max(derivedOptionCount, liveOptions),
    operations: safeOperations(result?.operations, pageIndex),
    fieldOutcomes: projectFieldOutcomes(
      result,
      logicalFields,
      identityByFieldId,
      pageIndex
    )
  };
}

function safeRunId(runId: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(runId)) {
    throw new TypeError("A dashboard page input requires a safe run id.");
  }
  return runId;
}

/** Build the matching dashboard page row without retaining event-only counts. */
export function applicationDashboardPageInput(
  runId: string,
  result: ApplicationPageResult
): ApplicationDashboardPageInput {
  const projection = applicationPageTelemetryPayload(result);
  return {
    runId: safeRunId(runId),
    pageIndex: projection.pageIndex,
    operations: projection.operations,
    fieldOutcomes: projection.fieldOutcomes
  };
}
