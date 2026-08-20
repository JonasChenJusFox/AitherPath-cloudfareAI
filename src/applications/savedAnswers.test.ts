import { describe, expect, it } from "vitest";
import {
  APPLICATION_ANSWER_MEMORY_PREFIX,
  applicationAnswerMemoryKey,
  normalizeApplicationQuestion,
  parseSavedAnswerMemory,
  savedAnswerFromWaitingField,
  serializeSavedAnswerMemory,
  selectSavedAnswer
} from "./savedAnswers";
import type {
  ApplicationWaitingField,
  CanonicalProfileKey,
  FormFieldDescriptor,
  SavedAnswerCandidate
} from "./types";

function field(label: string): FormFieldDescriptor {
  return {
    fieldId: "field-1",
    tag: "input",
    label,
    required: true,
    locatorHint: "#field-1"
  };
}

function answer(
  question: string,
  value: string,
  canonicalKey: CanonicalProfileKey | null,
  input: Partial<SavedAnswerCandidate> = {}
): SavedAnswerCandidate {
  return {
    answerId: crypto.randomUUID(),
    canonicalKey,
    question,
    normalizedQuestion: normalizeApplicationQuestion(question),
    value,
    sensitive: canonicalKey?.startsWith("demographics.") || false,
    userConfirmed: true,
    reusable: true,
    createdAt: 1,
    updatedAt: 1,
    ...input
  };
}

describe("saved application answer matching", () => {
  it("reuses an exact user-confirmed canonical answer across sites", () => {
    const candidate = answer(
      "What is your gender identity?",
      "Non-binary",
      "demographics.gender"
    );

    expect(
      selectSavedAnswer(
        field("Please select your gender"),
        "demographics.gender",
        [candidate]
      )?.value
    ).toBe("Non-binary");
  });

  it("never fuzzily reuses a sensitive answer for another demographic key", () => {
    const candidate = answer(
      "What is your gender identity?",
      "Non-binary",
      "demographics.gender",
      { similarity: 0.99 }
    );

    expect(
      selectSavedAnswer(
        field("Please select your race or ethnicity"),
        "demographics.raceEthnicity",
        [candidate]
      )
    ).toBeUndefined();
  });

  it("can reuse a confirmed open answer returned by semantic RAG", () => {
    const candidate = answer(
      "Why is Java your favorite programming language?",
      "I value its type safety and mature backend ecosystem.",
      null,
      { similarity: 0.93 }
    );

    expect(
      selectSavedAnswer(
        field("Tell us which programming language you prefer and why"),
        null,
        [candidate]
      )?.value
    ).toContain("type safety");
  });

  it("rejects a weak open-question semantic match", () => {
    const candidate = answer(
      "Why is Java your favorite programming language?",
      "Because of its backend ecosystem.",
      null,
      { similarity: 0.6 }
    );

    expect(
      selectSavedAnswer(field("Why do you want this role?"), null, [candidate])
    ).toBeUndefined();
  });

  it("never fuzzily reuses one language checkbox answer for another", () => {
    const candidate = answer("English (ENG)", "No", null, {
      similarity: 0.99
    });
    const english = {
      ...field("English (ENG)"),
      type: "checkbox",
      controlKind: "checkbox" as const
    };
    const spanish = {
      ...field("Spanish (SPA)"),
      type: "checkbox",
      controlKind: "checkbox" as const
    };

    expect(selectSavedAnswer(spanish, null, [candidate])).toBeUndefined();
    expect(selectSavedAnswer(english, null, [candidate])?.value).toBe("No");
  });

  it("serializes a direct HITL answer under a stable bounded memory key", async () => {
    const waitingField: ApplicationWaitingField = {
      fieldId: "gender-field",
      label: "Gender",
      question: "Please select your gender identity",
      reason: "This sensitive answer requires user confirmation.",
      canonicalKey: "demographics.gender",
      sensitive: true,
      inputType: "select",
      required: true
    };
    const saved = savedAnswerFromWaitingField(waitingField, "Non-binary", {
      sourceOrigin: "https://jobs.example.test",
      now: 123
    });
    const memory = await serializeSavedAnswerMemory(saved);

    expect(memory.key).toBe(
      await applicationAnswerMemoryKey(
        "demographics.gender",
        waitingField.question!
      )
    );
    expect(memory.key).toMatch(
      new RegExp(`^${APPLICATION_ANSWER_MEMORY_PREFIX}[a-f0-9]{48}$`)
    );
    expect(memory.key.length).toBeLessThanOrEqual(80);
    expect(parseSavedAnswerMemory(memory)).toMatchObject({
      canonicalKey: "demographics.gender",
      value: "Non-binary",
      sensitive: true,
      userConfirmed: true,
      reusable: true,
      sourceOrigin: "https://jobs.example.test",
      createdAt: 123,
      updatedAt: 123
    });
  });

  it("reads and clamps optional RAG similarity from the MemoryEntry", async () => {
    const saved = savedAnswerFromWaitingField(
      {
        fieldId: "open-question",
        label: "Why do you enjoy Java?",
        reason: "A verified answer is required.",
        canonicalKey: null,
        sensitive: false
      },
      "I value its type safety.",
      { now: 456 }
    );
    const memory = {
      ...(await serializeSavedAnswerMemory(saved)),
      similarity: 1.2
    };

    expect(parseSavedAnswerMemory(memory)?.similarity).toBe(1);
  });

  it("rejects forged canonical keys and unconfirmed reusable answers", async () => {
    const base = answer(
      "What is your gender identity?",
      "Non-binary",
      "demographics.gender"
    );
    const key = await applicationAnswerMemoryKey(
      "demographics.gender",
      base.question
    );
    const memory = {
      key,
      value: JSON.stringify({
        ...base,
        canonicalKey: "demographics.secret",
        userConfirmed: false
      }),
      createdAt: 1,
      updatedAt: 1
    };

    expect(parseSavedAnswerMemory(memory)).toBeNull();
  });

  it("does not create reusable open answers without a meaningful question", () => {
    expect(() =>
      savedAnswerFromWaitingField(
        {
          fieldId: "unknown",
          label: "Are you?",
          reason: "A verified answer is required.",
          canonicalKey: null
        },
        "Yes"
      )
    ).toThrow(/meaningful application question/i);
  });
});
