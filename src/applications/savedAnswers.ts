import type { MemoryEntry } from "../agent/types";
import type {
  ApplicationWaitingField,
  CanonicalProfileKey,
  FormFieldDescriptor,
  SavedApplicationAnswer,
  SavedAnswerCandidate
} from "./types";
import { ALLOWED_PROFILE_KEYS } from "./fieldMapper";

export const APPLICATION_ANSWER_MEMORY_PREFIX = "application:answer:";
const MAX_MEMORY_VALUE_LENGTH = 2000;
const allowedProfileKeys = new Set<CanonicalProfileKey>(ALLOWED_PROFILE_KEYS);

const QUESTION_STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "do",
  "does",
  "for",
  "have",
  "is",
  "of",
  "or",
  "please",
  "the",
  "to",
  "you",
  "your"
]);

export function applicationQuestionText(field: FormFieldDescriptor) {
  if (isPromptBoundNativeRadio(field)) {
    return [field.sectionHeading, field.questionText]
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }
  return [
    field.sectionHeading,
    field.questionText,
    field.label,
    field.ariaLabel,
    field.placeholder,
    field.nearbyText
  ]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Native radio options with a shared prompt must be stored as one question. */
export function isPromptBoundNativeRadio(field: Partial<FormFieldDescriptor>) {
  return (
    field.tag === "input" &&
    field.type?.toLowerCase() === "radio" &&
    Boolean(field.questionText?.trim())
  );
}

export function normalizeApplicationQuestion(value: string) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((token) => token && !QUESTION_STOP_WORDS.has(token))
    .join(" ");
}

async function stableAnswerHash(value: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 48);
}

export async function applicationAnswerMemoryKey(
  canonicalKey: CanonicalProfileKey | null,
  question: string,
  answerScope?: SavedApplicationAnswer["answerScope"]
) {
  const normalizedQuestion = normalizeApplicationQuestion(question);
  if (
    (answerScope === "radio_group" && !normalizedQuestion) ||
    (!canonicalKey && !normalizedQuestion)
  ) {
    throw new TypeError(
      "A reusable open answer needs a meaningful application question."
    );
  }
  const identity =
    answerScope === "radio_group"
      ? `radio-group:canonical:${canonicalKey || "none"}:question:${normalizedQuestion}`
      : canonicalKey
        ? `canonical:${canonicalKey}`
        : `question:${normalizedQuestion}`;
  return `${APPLICATION_ANSWER_MEMORY_PREFIX}${await stableAnswerHash(identity)}`;
}

export function savedAnswerFromWaitingField(
  field: ApplicationWaitingField,
  value: string,
  options: { sourceOrigin?: string; now?: number } = {}
): SavedApplicationAnswer {
  const trimmedValue = value.trim();
  if (!trimmedValue) throw new TypeError("A saved answer cannot be empty.");
  const question = (field.question || field.label).trim().slice(0, 1000);
  if (!question) throw new TypeError("A saved answer needs a question.");
  const normalizedQuestion = normalizeApplicationQuestion(question);
  if (!field.canonicalKey && !normalizedQuestion) {
    throw new TypeError(
      "A reusable open answer needs a meaningful application question."
    );
  }
  const now = options.now ?? Date.now();
  return {
    answerId: crypto.randomUUID(),
    canonicalKey: field.canonicalKey ?? null,
    ...(field.answerScope === "radio_group"
      ? { answerScope: "radio_group" as const }
      : {}),
    question,
    normalizedQuestion,
    value: trimmedValue,
    sensitive:
      Boolean(field.sensitive) || isSensitiveKey(field.canonicalKey ?? null),
    userConfirmed: true,
    reusable: true,
    ...(options.sourceOrigin ? { sourceOrigin: options.sourceOrigin } : {}),
    createdAt: now,
    updatedAt: now
  };
}

export async function serializeSavedAnswerMemory(
  answer: SavedApplicationAnswer
): Promise<MemoryEntry> {
  const value = JSON.stringify(answer);
  if (value.length > MAX_MEMORY_VALUE_LENGTH) {
    throw new RangeError(
      "The reusable application answer is too large for profile memory."
    );
  }
  return {
    key: await applicationAnswerMemoryKey(
      answer.canonicalKey,
      answer.normalizedQuestion || answer.question,
      answer.answerScope
    ),
    value,
    createdAt: answer.createdAt,
    updatedAt: answer.updatedAt
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function parseSavedAnswerMemory(
  memory: MemoryEntry,
  similarity?: number
): SavedAnswerCandidate | null {
  if (!memory.key.startsWith(APPLICATION_ANSWER_MEMORY_PREFIX)) return null;
  try {
    const raw = record(JSON.parse(memory.value));
    if (!raw) return null;
    const canonicalKey =
      typeof raw.canonicalKey === "string" &&
      allowedProfileKeys.has(raw.canonicalKey as CanonicalProfileKey)
        ? (raw.canonicalKey as CanonicalProfileKey)
        : raw.canonicalKey === null
          ? null
          : undefined;
    if (
      canonicalKey === undefined ||
      typeof raw.answerId !== "string" ||
      typeof raw.question !== "string" ||
      typeof raw.value !== "string" ||
      typeof raw.sensitive !== "boolean" ||
      raw.userConfirmed !== true ||
      raw.reusable !== true ||
      !raw.question.trim() ||
      !raw.value.trim()
    ) {
      return null;
    }
    const createdAt =
      typeof raw.createdAt === "number" ? raw.createdAt : memory.createdAt;
    const updatedAt =
      typeof raw.updatedAt === "number" ? raw.updatedAt : memory.updatedAt;
    const normalizedQuestion = normalizeApplicationQuestion(raw.question);
    if (raw.answerScope !== undefined && raw.answerScope !== "radio_group") {
      return null;
    }
    if (raw.answerScope === "radio_group" && !normalizedQuestion) return null;
    if (!canonicalKey && !normalizedQuestion) return null;
    const effectiveSimilarity = similarity ?? memory.similarity;
    return {
      answerId: raw.answerId,
      canonicalKey,
      ...(raw.answerScope === "radio_group"
        ? { answerScope: "radio_group" as const }
        : {}),
      question: raw.question.trim(),
      // Recompute normalization instead of trusting serialized derived data.
      normalizedQuestion,
      value: raw.value.trim(),
      sensitive: raw.sensitive,
      userConfirmed: true,
      reusable: true,
      ...(typeof raw.sourceOrigin === "string" && raw.sourceOrigin
        ? { sourceOrigin: raw.sourceOrigin }
        : {}),
      createdAt,
      updatedAt,
      ...(typeof effectiveSimilarity === "number" &&
      Number.isFinite(effectiveSimilarity)
        ? { similarity: Math.max(0, Math.min(1, effectiveSimilarity)) }
        : {})
    };
  } catch {
    return null;
  }
}

function isSensitiveKey(key: CanonicalProfileKey | null) {
  return Boolean(
    key &&
    (/^demographics\./.test(key) ||
      key === "work.authorization" ||
      key === "work.requiresSponsorship" ||
      key === "work.salary")
  );
}

export function selectSavedAnswer(
  field: FormFieldDescriptor,
  canonicalKey: CanonicalProfileKey | null,
  candidates: SavedAnswerCandidate[],
  minimumSemanticSimilarity = 0.88,
  fieldSensitive = false
) {
  const question = normalizeApplicationQuestion(applicationQuestionText(field));
  const promptBoundRadio = isPromptBoundNativeRadio(field);
  const sensitive = isSensitiveKey(canonicalKey) || fieldSensitive;
  // A prompt such as "the country for which you are applying" can be
  // identical on jobs in different jurisdictions. It is safe for the current
  // workflow to reuse its in-memory group answer, but no prompt match alone
  // can prove that a persisted sensitive choice applies to another run.
  if (promptBoundRadio && sensitive) return undefined;
  const exactQuestionOnly =
    !canonicalKey &&
    (field.tag === "select" ||
      field.type === "checkbox" ||
      field.type === "radio" ||
      field.controlKind === "checkbox" ||
      field.controlKind === "radio" ||
      field.controlKind === "native_select" ||
      field.controlKind === "native_multiselect" ||
      field.controlKind === "combobox" ||
      field.controlKind === "multiselect");

  const eligible = candidates.filter(
    (candidate) =>
      candidate.userConfirmed === true &&
      candidate.reusable === true &&
      Boolean(candidate.value.trim()) &&
      (promptBoundRadio
        ? candidate.answerScope === "radio_group" &&
          !candidate.sensitive &&
          candidate.canonicalKey === canonicalKey &&
          candidate.normalizedQuestion === question
        : candidate.answerScope !== "radio_group") &&
      // A candidate stored as sensitive must never fall back to fuzzy RAG
      // matching when the current field has no exact semantic identity.
      (!candidate.sensitive || candidate.canonicalKey === canonicalKey) &&
      // Sensitive answers may only cross forms through the exact semantic key.
      // Fuzzy label similarity is never enough to reuse them.
      (!sensitive || candidate.canonicalKey === canonicalKey)
  );

  return eligible
    .map((candidate) => {
      const exactCanonical =
        Boolean(canonicalKey) && candidate.canonicalKey === canonicalKey;
      const exactQuestion =
        Boolean(question) && candidate.normalizedQuestion === question;
      const semantic = candidate.similarity || 0;
      const score = exactCanonical ? 1 : exactQuestion ? 0.98 : semantic;
      return { candidate, score, exactCanonical, exactQuestion };
    })
    .filter(({ exactCanonical, exactQuestion, score }) =>
      promptBoundRadio
        ? exactQuestion
        : exactQuestionOnly
          ? exactQuestion
          : sensitive
            ? exactCanonical
            : exactCanonical ||
              exactQuestion ||
              score >= minimumSemanticSimilarity
    )
    .sort(
      (left, right) =>
        right.score - left.score ||
        right.candidate.updatedAt - left.candidate.updatedAt
    )[0]?.candidate;
}

/** Prompt-bound radio choices must never overwrite a global profile scalar. */
export function canPersistAsGlobalProfileValue(field: ApplicationWaitingField) {
  return field.answerScope === undefined;
}

/** Sensitive grouped-radio choices are scoped to the current workflow only. */
export function canPersistAsReusableApplicationAnswer(
  field: ApplicationWaitingField
) {
  if (field.answerScope === "conditional_group") return false;
  return !(
    field.answerScope === "radio_group" &&
    (Boolean(field.sensitive) || isSensitiveKey(field.canonicalKey ?? null))
  );
}
