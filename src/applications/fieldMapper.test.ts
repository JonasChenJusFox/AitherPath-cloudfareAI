import { afterEach, describe, expect, it, vi } from "vitest";
import { deterministicFieldMapping, mapFormFields } from "./fieldMapper";
import type { FormFieldDescriptor } from "./types";

function field(input: Partial<FormFieldDescriptor> = {}): FormFieldDescriptor {
  return {
    fieldId: "field-1",
    tag: "input",
    required: true,
    locatorHint: "#field-1",
    ...input
  };
}

describe("application field mapper", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("maps standardized autocomplete values without an LLM", () => {
    expect(
      deterministicFieldMapping(field({ autocomplete: "given-name" }))
        ?.canonicalKey
    ).toBe("identity.firstName");
    expect(
      deterministicFieldMapping(field({ type: "email" }))?.canonicalKey
    ).toBe("contact.email");
  });

  it("requires the user for sponsorship and authorization answers", () => {
    const sponsorship = deterministicFieldMapping(
      field({ label: "Will you now or later require sponsorship?" })
    );
    expect(sponsorship?.canonicalKey).toBe("work.requiresSponsorship");
    expect(sponsorship?.requiresUser).toBe(true);
    expect(sponsorship?.sensitive).toBe(true);
  });

  it("recognizes the original resume upload field", () => {
    expect(
      deterministicFieldMapping(
        field({ type: "file", label: "Upload your resume" })
      )?.canonicalKey
    ).toBe("resume.file");
  });

  it("maps education and current-employment fields to resume-backed keys", () => {
    expect(
      deterministicFieldMapping(field({ label: "School or university" }))
        ?.canonicalKey
    ).toBe("education.school");
    expect(
      deterministicFieldMapping(field({ label: "Field of study" }))
        ?.canonicalKey
    ).toBe("education.field");
    expect(
      deterministicFieldMapping(field({ label: "Current company" }))
        ?.canonicalKey
    ).toBe("work.currentCompany");
  });

  it("uses repeat structure to disambiguate work and education dates", () => {
    expect(
      deterministicFieldMapping(
        field({ label: "Start date", repeatKind: "experience" })
      )?.canonicalKey
    ).toBe("work.startDate");
    expect(
      deterministicFieldMapping(
        field({ label: "End date", repeatKind: "experience" })
      )?.canonicalKey
    ).toBe("work.endDate");
    expect(
      deterministicFieldMapping(
        field({ label: "Start date", repeatKind: "education" })
      )?.canonicalKey
    ).toBe("education.startDate");
    expect(
      deterministicFieldMapping(field({ name: "experience[0][start_date]" }))
        ?.canonicalKey
    ).toBe("work.startDate");
  });

  it("keeps an availability date separate from employment history", () => {
    expect(
      deterministicFieldMapping(field({ label: "Earliest available date" }))
        ?.canonicalKey
    ).toBe("work.availableDate");
  });

  it("maps an explicit skills-list control without treating screening prose as a list", () => {
    expect(
      deterministicFieldMapping(
        field({ label: "Technical skills", controlKind: "multiselect" })
      )?.canonicalKey
    ).toBe("resume.skills");
    expect(
      deterministicFieldMapping(
        field({ label: "Describe how your skills match this role" })
      )?.canonicalKey
    ).not.toBe("resume.skills");
  });

  it("marks demographic values as sensitive and user-confirmed", () => {
    const gender = deterministicFieldMapping(
      field({ label: "Gender identity" })
    );
    expect(gender?.canonicalKey).toBe("demographics.gender");
    expect(gender?.sensitive).toBe(true);
    expect(gender?.requiresUser).toBe(true);
  });

  it("maps a favorite-language reason before the shorter preference key", () => {
    expect(
      deterministicFieldMapping(
        field({ label: "Why is Java your favorite programming language?" })
      )?.canonicalKey
    ).toBe("preferences.favoriteProgrammingLanguageReason");
  });

  it("sends only value-free allowlisted descriptors to the mapping LLM", async () => {
    let requestBody: Record<string, unknown> | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            output_text: JSON.stringify({
              mappings: [
                {
                  fieldId: "preferred-ide",
                  canonicalKey: null,
                  confidence: 0,
                  requiresUser: true,
                  sensitive: false,
                  evidence: ["No matching profile key"]
                },
                {
                  fieldId: "custom-skills",
                  canonicalKey: null,
                  confidence: 0,
                  requiresUser: true,
                  sensitive: false,
                  evidence: ["No matching profile key"]
                },
                {
                  fieldId: "free-text",
                  canonicalKey: null,
                  confidence: 0,
                  requiresUser: true,
                  sensitive: false,
                  evidence: ["No matching profile key"]
                }
              ]
            })
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      })
    );

    await mapFormFields({ OPENAI_API_KEY: "test-key" } as Env, [
      field({
        fieldId: "preferred-ide",
        label: "Preferred IDE",
        ariaLabel: "Choose an IDE",
        placeholder: "Select one",
        name: "preferred_ide",
        id: "preferred-ide",
        controlKind: "native_select",
        options: ["VS Code", "IntelliJ"],
        optionDetails: [
          {
            label: "VS Code",
            value: "vscode",
            selected: true,
            disabled: false
          },
          {
            label: "IntelliJ",
            value: "intellij",
            selected: false,
            disabled: true
          }
        ],
        currentValue: "PRIVATE_CURRENT_VALUE",
        selectedValues: ["PRIVATE_SELECTED_VALUE"],
        checked: true,
        nearbyText: "PRIVATE_NEARBY_TEXT",
        locatorHint: "#PRIVATE_LOCATOR",
        locatorIndex: 41,
        repeatKind: "experience",
        repeatIndex: 1,
        repeatItemRef: "experience-item-1",
        repeatSectionId: "repeat-experience",
        sectionHeading: "Work history"
      }),
      field({
        fieldId: "custom-skills",
        tag: "other",
        controlKind: "multiselect",
        role: "combobox",
        label: "PRIVATE_SELECTED_DISPLAY_TEXT",
        ariaLabel: "Technology preferences",
        multiple: true,
        locatorHint: "#custom-skills"
      }),
      field({
        fieldId: "free-text",
        tag: "other",
        controlKind: "contenteditable",
        contentEditable: true,
        label: "PRIVATE_CONTENTEDITABLE_TEXT",
        ariaLabel: "Additional information",
        currentValue: "PRIVATE_CONTENTEDITABLE_VALUE",
        nearbyText: "PRIVATE_CONTENTEDITABLE_NEARBY_TEXT",
        locatorHint: "#free-text"
      })
    ]);

    const input = requestBody?.input as Array<{
      role: string;
      content: string;
    }>;
    const userPayload = JSON.parse(
      input.find((item) => item.role === "user")?.content || "{}"
    ) as { fields: Array<Record<string, unknown>> };
    const serialized = JSON.stringify(userPayload);

    expect(userPayload.fields).toHaveLength(3);
    expect(userPayload.fields[0]).toMatchObject({
      fieldId: "preferred-ide",
      tag: "input",
      controlKind: "native_select",
      label: "Preferred IDE",
      ariaLabel: "Choose an IDE",
      required: true,
      options: ["VS Code", "IntelliJ"],
      repeatKind: "experience",
      repeatIndex: 1,
      repeatItemRef: "experience-item-1",
      repeatSectionId: "repeat-experience",
      sectionHeading: "Work history"
    });
    expect(userPayload.fields[0].optionDetails).toEqual([
      { label: "VS Code", value: "vscode", disabled: false },
      { label: "IntelliJ", value: "intellij", disabled: true }
    ]);
    expect(userPayload.fields[1]).toMatchObject({
      fieldId: "custom-skills",
      ariaLabel: "Technology preferences"
    });
    expect(userPayload.fields[1]).not.toHaveProperty("label");
    expect(userPayload.fields[2]).toMatchObject({
      fieldId: "free-text",
      ariaLabel: "Additional information"
    });
    expect(userPayload.fields[2]).not.toHaveProperty("label");

    for (const forbidden of [
      "PRIVATE_CURRENT_VALUE",
      "PRIVATE_SELECTED_VALUE",
      "PRIVATE_NEARBY_TEXT",
      "PRIVATE_LOCATOR",
      "PRIVATE_SELECTED_DISPLAY_TEXT",
      "PRIVATE_CONTENTEDITABLE_TEXT",
      "PRIVATE_CONTENTEDITABLE_VALUE",
      "PRIVATE_CONTENTEDITABLE_NEARBY_TEXT",
      '"selected"',
      '"checked"',
      '"nearbyText"',
      '"currentValue"',
      '"locatorHint"',
      '"locatorIndex"'
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });
});
