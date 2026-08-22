import { describe, expect, it } from "vitest";
import {
  createControlOperationResult,
  detectControlKind,
  expectedCheckState,
  matchControlOption,
  matchGeographicOption,
  matchInstitutionOption,
  normalizeDateValue,
  normalizeOptionText,
  parseMultiSelectValues,
  verifyControlState
} from "./controlAdapters";

describe("application control adapters", () => {
  describe("control recognition", () => {
    it("recognizes native and ARIA-backed select controls", () => {
      expect(detectControlKind({ tag: "select" })).toBe("native-select");
      expect(detectControlKind({ tag: "select", multiple: true })).toBe(
        "multi-select"
      );
      expect(
        detectControlKind({
          tag: "div",
          role: "combobox",
          ariaHasPopup: "listbox"
        })
      ).toBe("combobox");
      expect(
        detectControlKind({
          role: "listbox",
          ariaMultiSelectable: "true"
        })
      ).toBe("multi-select");
      expect(
        detectControlKind({
          tag: "button",
          role: "combobox",
          ariaHasPopup: "listbox",
          ariaMultiSelectable: true
        })
      ).toBe("multi-select");
    });

    it("recognizes grouped, rich-text, date, and file controls", () => {
      expect(
        detectControlKind({ role: "group", descendantRoles: ["checkbox"] })
      ).toBe("checkbox-group");
      expect(detectControlKind({ role: "radiogroup" })).toBe("radio-group");
      expect(detectControlKind({ tag: "div", contentEditable: true })).toBe(
        "contenteditable"
      );
      expect(detectControlKind({ tag: "input", type: "date" })).toBe("date");
      expect(detectControlKind({ tag: "input", type: "file" })).toBe("file");
    });

    it("recognizes a custom date picker from ARIA semantics", () => {
      expect(
        detectControlKind({
          tag: "input",
          label: "Education end date",
          ariaHasPopup: "dialog"
        })
      ).toBe("date");
    });
  });

  describe("option matching", () => {
    it("normalizes punctuation, accents, spacing, and ampersands", () => {
      expect(normalizeOptionText("  Research & Dévelopment  ")).toBe(
        "research and development"
      );
    });

    it("matches against labels and underlying option values", () => {
      expect(
        matchControlOption("United States", ["Canada", "United States"])
      ).toMatchObject({ index: 1, strategy: "exact-label", ambiguous: false });
      expect(
        matchControlOption("US", [
          { label: "United States", value: "US" },
          { label: "Canada", value: "CA" }
        ])
      ).toMatchObject({ index: 0, strategy: "exact-value" });
    });

    it("supports yes/no aliases but refuses ambiguous fuzzy choices", () => {
      expect(matchControlOption("true", ["No", "Yes"])).toMatchObject({
        option: { label: "Yes" },
        strategy: "boolean-alias"
      });
      expect(
        matchControlOption("software engineer", [
          "Senior software engineer",
          "Junior software engineer"
        ])
      ).toMatchObject({ ambiguous: true });
    });

    it("never selects a disabled option", () => {
      expect(
        matchControlOption("United States", [
          { label: "United States", disabled: true },
          "Canada"
        ]).option
      ).toBeNull();
    });

    it("matches common country and region abbreviations deterministically", () => {
      expect(
        matchGeographicOption(
          "USA",
          [
            { label: "Canada", value: "CA" },
            { label: "United States", value: "US" }
          ],
          "country"
        )
      ).toMatchObject({
        index: 1,
        strategy: "geographic-alias",
        ambiguous: false
      });
      expect(
        matchGeographicOption("NY", ["New Jersey", "New York"], "region")
      ).toMatchObject({ index: 1, strategy: "geographic-alias" });
      expect(
        matchGeographicOption("CA", ["Canada", "California"], "country")
      ).toMatchObject({ index: 0, strategy: "geographic-alias" });
    });

    it("matches a resume school with a campus or faculty suffix", () => {
      expect(
        matchInstitutionOption(
          "New York University — Tandon School of Engineering, New York, NY",
          [
            "New York University Abu Dhabi",
            "New York University",
            "New York University Shanghai"
          ]
        )
      ).toMatchObject({
        option: { label: "New York University" },
        strategy: "institution-alias",
        ambiguous: false
      });
    });

    it("matches a unique institution acronym but refuses equal aliases", () => {
      expect(
        matchInstitutionOption("NYU", [
          "New York University",
          "Yale University"
        ])
      ).toMatchObject({
        option: { label: "New York University" },
        strategy: "institution-alias",
        ambiguous: false
      });
      expect(
        matchInstitutionOption("ABC", [
          "Alpha Beta College",
          "Apple Bank College"
        ])
      ).toMatchObject({ ambiguous: true });
    });
  });

  describe("multi-select parsing", () => {
    it("accepts JSON, delimiters, and removes duplicate values", () => {
      expect(parseMultiSelectValues('["Java", "TypeScript", "Java"]')).toEqual([
        "Java",
        "TypeScript"
      ]);
      expect(parseMultiSelectValues("Java; TypeScript\nSQL | Go")).toEqual([
        "Java",
        "TypeScript",
        "SQL",
        "Go"
      ]);
    });

    it("preserves commas inside a known option while splitting other values", () => {
      const options = [
        "Asian, not Hispanic or Latino",
        "Black or African American",
        "White"
      ];
      expect(
        parseMultiSelectValues("Asian, not Hispanic or Latino, White", options)
      ).toEqual(["Asian, not Hispanic or Latino", "White"]);
    });
  });

  describe("date normalization", () => {
    it("normalizes ISO, US, and named-month dates", () => {
      expect(normalizeDateValue("2026-08-16", "date")).toMatchObject({
        precision: "day",
        controlValue: "2026-08-16"
      });
      expect(normalizeDateValue("08/16/2026", "date")).toMatchObject({
        controlValue: "2026-08-16",
        ambiguous: false
      });
      expect(normalizeDateValue("August 2026", "month")).toMatchObject({
        precision: "month",
        controlValue: "2026-08"
      });
    });

    it("marks ambiguous numeric dates and does not invent missing precision", () => {
      expect(normalizeDateValue("02/03/2026", "date")).toMatchObject({
        controlValue: "2026-02-03",
        ambiguous: true
      });
      expect(normalizeDateValue("2026", "date")).toMatchObject({
        precision: "year",
        controlValue: null
      });
      expect(normalizeDateValue("Present", "month")).toMatchObject({
        precision: "present",
        controlValue: null
      });
    });

    it("rejects impossible dates", () => {
      expect(normalizeDateValue("2026-02-30", "date")).toBeNull();
    });
  });

  describe("checkable state planning", () => {
    it("turns explicit booleans into checkbox state", () => {
      expect(expectedCheckState({ kind: "checkbox", value: "yes" })).toEqual({
        checked: true,
        reason: "boolean-value"
      });
      expect(expectedCheckState({ kind: "checkbox", value: 0 })).toEqual({
        checked: false,
        reason: "boolean-value"
      });
      expect(
        expectedCheckState({ kind: "checkbox", value: "sometimes" })
      ).toEqual({ checked: null, reason: "unrecognized" });
    });

    it("selects the matching radio or checkbox-group option", () => {
      expect(
        expectedCheckState({
          kind: "radio",
          value: "Authorized",
          optionLabel: "Authorized"
        })
      ).toEqual({ checked: true, reason: "option-match" });
      expect(
        expectedCheckState({
          kind: "checkbox-group",
          value: ["Java", "TypeScript"],
          optionLabel: "Python"
        })
      ).toEqual({ checked: false, reason: "option-mismatch" });
    });
  });

  describe("post-action verification", () => {
    it("verifies text, date, selections, checked state, and files", () => {
      expect(
        verifyControlState(
          "text",
          { type: "value", value: "Jonas Chen" },
          { value: " Jonas   Chen " }
        ).status
      ).toBe("verified");
      expect(
        verifyControlState(
          "date",
          { type: "value", value: "August 16, 2026" },
          { value: "2026-08-16" }
        ).status
      ).toBe("verified");
      expect(
        verifyControlState(
          "multi-select",
          { type: "selection", values: ["TypeScript", "Java"] },
          { selectedOptions: ["Java", "TypeScript"] }
        ).status
      ).toBe("verified");
      expect(
        verifyControlState(
          "checkbox",
          { type: "checked", checked: true },
          { checked: true }
        ).status
      ).toBe("verified");
      expect(
        verifyControlState(
          "file",
          { type: "file", fileName: "resume.pdf" },
          { fileNames: ["resume.pdf"] }
        ).status
      ).toBe("verified");
    });

    it("marks repeat-count retries unsafe until the observed count is known", () => {
      expect(
        verifyControlState(
          "button",
          { type: "repeat-count", count: 3 },
          { repeatCount: 2 }
        )
      ).toMatchObject({ status: "mismatch", retrySafe: false });
      expect(
        verifyControlState("button", { type: "repeat-count", count: 3 }, {})
      ).toMatchObject({ status: "unverifiable", retrySafe: false });
    });

    it("creates an auditable operation result from verification", () => {
      const verification = verifyControlState(
        "combobox",
        { type: "selection", values: ["New York"] },
        { selectedOptions: ["New Jersey"] }
      );
      expect(
        createControlOperationResult({
          controlId: "location",
          kind: "combobox",
          action: "select",
          attempts: 1,
          verification
        })
      ).toMatchObject({
        controlId: "location",
        status: "mismatch",
        attempts: 1
      });
    });
  });
});
