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
    expect(
      deterministicFieldMapping(
        field({ autocomplete: "section-contact shipping address-line1" })
      )?.canonicalKey
    ).toBe("contact.address");
    expect(
      deterministicFieldMapping(
        field({ autocomplete: "section-contact address-line2" })
      )?.canonicalKey
    ).toBe("contact.addressLine2");
    expect(
      deterministicFieldMapping(field({ autocomplete: "billing country" }))
        ?.canonicalKey
    ).toBe("contact.country");
  });

  it("maps address controls from their own identity without prose false positives", () => {
    expect(
      deterministicFieldMapping(field({ label: "Address" }))?.canonicalKey
    ).toBe("contact.address");
    expect(
      deterministicFieldMapping(field({ label: "State / Province" }))
        ?.canonicalKey
    ).toBe("contact.region");
    expect(
      deterministicFieldMapping(field({ name: "postal_code" }))?.canonicalKey
    ).toBe("contact.postalCode");
    expect(
      deterministicFieldMapping(field({ label: "Location" }))?.canonicalKey
    ).toBe("contact.location");
    expect(
      deterministicFieldMapping(
        field({
          label: "Why this role?",
          questionText: "Please state why this office location interests you."
        })
      )?.canonicalKey
    ).not.toBe("contact.region");
    expect(
      deterministicFieldMapping(field({ label: "Preferred office location" }))
        ?.canonicalKey
    ).not.toBe("contact.location");
    expect(
      deterministicFieldMapping(field({ label: "Preferred city" }))
        ?.canonicalKey
    ).not.toBe("contact.city");
    expect(
      deterministicFieldMapping(
        field({ label: "Location", sectionHeading: "Preferred office" })
      )?.canonicalKey
    ).not.toBe("contact.location");
    expect(
      deterministicFieldMapping(
        field({
          label: "Location",
          questionText: "Which office would you like to work from?"
        })
      )?.canonicalKey
    ).not.toBe("contact.location");
    expect(
      deterministicFieldMapping(
        field({ label: "Location", sectionHeading: "Office" })
      )?.canonicalKey
    ).not.toBe("contact.location");
    expect(
      deterministicFieldMapping(field({ label: "Business Unit" }))?.canonicalKey
    ).not.toBe("contact.addressLine2");
  });

  it("maps exact Lever language labels from the shared question prompt", async () => {
    const languageFields = [
      "Cantonese (CANT)",
      "Mandarin (MAN)",
      "Bengali (BNE)",
      "American Sign Language (ASL)",
      "British Sign Language (BSL)",
      "Telugu (TEL)",
      "Polish",
      "Choose not to disclose",
      "Other"
    ].map((label, index) =>
      field({
        fieldId: `language-${index}`,
        tag: "input",
        type: "checkbox",
        controlKind: "checkbox",
        name: "cards[test][field0]",
        label,
        questionText: "Language Skill(s) (Check all that apply)",
        nearbyText: label,
        required: true
      })
    );

    const mappings = await mapFormFields({} as Env, languageFields);
    expect(mappings).toHaveLength(languageFields.length);
    expect(
      mappings.every(
        (mapping) =>
          mapping.canonicalKey === null &&
          mapping.requiresUser === false &&
          mapping.valueSource === "profile"
      )
    ).toBe(true);
    expect(mappings[5]?.evidence.join(" ")).toMatch(/tel/i);
    expect(
      deterministicFieldMapping(
        field({ type: "tel", label: "Telephone number" })
      )?.canonicalKey
    ).toBe("contact.phone");
  });

  it("requires the user for sponsorship and authorization answers", () => {
    const sponsorship = deterministicFieldMapping(
      field({ label: "Will you now or later require sponsorship?" })
    );
    expect(sponsorship?.canonicalKey).toBe("work.requiresSponsorship");
    expect(sponsorship?.requiresUser).toBe(true);
    expect(sponsorship?.sensitive).toBe(true);
  });

  it("keeps future-job contact consent as an explicit user decision", () => {
    const consent = deterministicFieldMapping(
      field({
        type: "checkbox",
        label:
          "Palantir Technologies has my consent to contact me about future job opportunities."
      })
    );
    expect(consent).toMatchObject({
      canonicalKey: null,
      requiresUser: true,
      sensitive: true,
      valueSource: "missing"
    });
  });

  it("can skip advisory LLM mapping on the latency-sensitive browser path", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const mappings = await mapFormFields(
      { OPENAI_API_KEY: "test-key" } as Env,
      [field({ label: "Unclassified custom question" })],
      { useLlmFallback: false }
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mappings[0]).toMatchObject({
      canonicalKey: null,
      requiresUser: true,
      valueSource: "missing"
    });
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
        questionText: "Which development environment do you prefer?",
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
      sectionHeading: "Work history",
      questionText: "Which development environment do you prefer?"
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

  it("maps large ambiguous forms in bounded batches", async () => {
    const requestedBatches: string[][] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const request = JSON.parse(String(init?.body)) as {
          input: Array<{ role: string; content: string }>;
        };
        const payload = JSON.parse(
          request.input.find((item) => item.role === "user")?.content || "{}"
        ) as { fields: Array<{ fieldId: string }> };
        requestedBatches.push(payload.fields.map((item) => item.fieldId));
        return new Response(
          JSON.stringify({
            output_text: JSON.stringify({
              mappings: payload.fields.map((item) => ({
                fieldId: item.fieldId,
                canonicalKey: null,
                confidence: 0,
                requiresUser: true,
                sensitive: false,
                evidence: ["No matching profile key"]
              }))
            })
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      })
    );

    const descriptors = Array.from({ length: 25 }, (_, index) =>
      field({
        fieldId: `custom-${index}`,
        label: `Unclassified question ${index}`,
        locatorHint: `#custom-${index}`
      })
    );
    const mappings = await mapFormFields(
      { OPENAI_API_KEY: "test-key" } as Env,
      descriptors
    );

    expect(requestedBatches).toHaveLength(3);
    expect(requestedBatches.every((batch) => batch.length <= 12)).toBe(true);
    expect(requestedBatches.flat()).toEqual(
      descriptors.map((descriptor) => descriptor.fieldId)
    );
    expect(mappings).toHaveLength(descriptors.length);
    expect(mappings.every((mapping) => mapping.requiresUser)).toBe(true);
  });

  it("retries an output-token-limited batch as smaller batches", async () => {
    let callCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        callCount += 1;
        if (callCount === 1) {
          return new Response(
            JSON.stringify({
              status: "incomplete",
              incomplete_details: { reason: "max_output_tokens" }
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }

        const request = JSON.parse(String(init?.body)) as {
          input: Array<{ role: string; content: string }>;
        };
        const payload = JSON.parse(
          request.input.find((item) => item.role === "user")?.content || "{}"
        ) as { fields: Array<{ fieldId: string }> };
        return new Response(
          JSON.stringify({
            output_text: JSON.stringify({
              mappings: payload.fields.map((item) => ({
                fieldId: item.fieldId,
                canonicalKey: null,
                confidence: 0,
                requiresUser: true,
                sensitive: false,
                evidence: ["Mapped after splitting the batch"]
              }))
            })
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      })
    );

    const mappings = await mapFormFields(
      { OPENAI_API_KEY: "test-key" } as Env,
      [
        field({ fieldId: "custom-a", label: "Unclassified prompt A" }),
        field({ fieldId: "custom-b", label: "Unclassified prompt B" })
      ]
    );

    expect(callCount).toBe(3);
    expect(mappings).toHaveLength(2);
    expect(mappings.map((mapping) => mapping.evidence[0])).toEqual([
      "Mapped after splitting the batch",
      "Mapped after splitting the batch"
    ]);
  });

  it("safely falls back for network and malformed JSON failures", async () => {
    const descriptors = [
      field({ fieldId: "custom-a", label: "Unclassified prompt A" }),
      field({ fieldId: "custom-b", label: "Unclassified prompt B" })
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network unavailable");
      })
    );
    await expect(
      mapFormFields({ OPENAI_API_KEY: "test-key" } as Env, descriptors)
    ).resolves.toEqual([
      expect.objectContaining({
        fieldId: "custom-a",
        canonicalKey: null,
        requiresUser: true,
        valueSource: "missing"
      }),
      expect.objectContaining({
        fieldId: "custom-b",
        canonicalKey: null,
        requiresUser: true,
        valueSource: "missing"
      })
    ]);

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ output_text: '{"mappings":[' }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          })
      )
    );
    const malformedMappings = await mapFormFields(
      { OPENAI_API_KEY: "test-key" } as Env,
      descriptors
    );
    expect(malformedMappings).toHaveLength(descriptors.length);
    expect(
      malformedMappings.every(
        (mapping) =>
          mapping.canonicalKey === null &&
          mapping.requiresUser &&
          mapping.evidence[0] === "No safe mapping"
      )
    ).toBe(true);
  });

  it("bounds large option lists sent to the mapping model", async () => {
    let llmFields: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const request = JSON.parse(String(init?.body)) as {
          input: Array<{ role: string; content: string }>;
        };
        const payload = JSON.parse(
          request.input.find((item) => item.role === "user")?.content || "{}"
        ) as { fields: Array<Record<string, unknown>> };
        llmFields = payload.fields;
        return new Response(
          JSON.stringify({
            output_text: JSON.stringify({
              mappings: [
                {
                  fieldId: "large-selector",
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

    const options = Array.from(
      { length: 200 },
      (_, index) => `Option ${index}`
    );
    await mapFormFields({ OPENAI_API_KEY: "test-key" } as Env, [
      field({
        fieldId: "large-selector",
        label: "Unclassified selection",
        options,
        optionDetails: options.map((label, index) => ({
          label,
          value: String(index)
        }))
      })
    ]);

    expect(llmFields[0].options).toHaveLength(50);
    expect(llmFields[0].optionDetails).toHaveLength(50);
  });
});
