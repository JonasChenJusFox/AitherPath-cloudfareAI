import { describe, expect, it } from "vitest";
import { deterministicFieldMapping } from "./fieldMapper";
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
});
