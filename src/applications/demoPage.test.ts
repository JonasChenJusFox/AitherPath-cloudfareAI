import { describe, expect, it } from "vitest";
import {
  APPLICATION_DEMO_PATH,
  APPLICATION_DEMO_QUESTION,
  APPLICATION_DEMO_RECEIPT_ID,
  renderApplicationDemoPage
} from "./demoPage";

describe("application workflow demo page", () => {
  it("contains each deterministic human-in-the-loop stage", () => {
    const html = renderApplicationDemoPage();

    expect(APPLICATION_DEMO_PATH).toBe("/demo/application-form");
    expect(html).toContain(APPLICATION_DEMO_QUESTION);
    expect(html).toContain("required");
    expect(html).toContain("Simulated security challenge");
    expect(html).toContain("Verify that you are human");
    expect(html).toContain(
      'data-test="submit-application" type="submit" disabled hidden'
    );
    expect(html).toContain(
      'document.getElementById("manual-challenge").remove()'
    );
    expect(html).toContain(
      'if (manualComplete.dataset.completed !== "true") return'
    );
    expect(html).toContain('history.replaceState(null, "", "#submitted")');
    expect(html).toContain(APPLICATION_DEMO_RECEIPT_ID);
  });

  it("models custom ARIA selects, grouped choices, and dates", () => {
    const html = renderApplicationDemoPage();

    expect(html).toContain('data-test="work-mode-combobox"');
    expect(html).toContain('role="combobox"');
    expect(html).toContain('data-test="work-mode-listbox"');
    expect(html).toContain('role="listbox"');
    expect(html).toContain('role="option"');
    expect(html).toContain('data-test="skills-combobox"');
    expect(html).toContain('aria-multiselectable="true"');
    expect(html).toContain('data-test="skills-chips"');
    expect(html).toContain('data-test="custom-control-error"');
    expect(html).toContain("validateCustomControls()");
    expect(html).toContain('data-test="work-authorized-yes"');
    expect(html).toContain('type="radio"');
    expect(html).toContain('data-test="relocation"');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('data-test="available-date"');
    expect(html).toContain('type="date"');
  });

  it("provides deterministic repeatable experience and education controls", () => {
    const html = renderApplicationDemoPage();

    expect(html).toContain('data-repeatable-section="experience"');
    expect(html).toContain('data-repeatable-item="experience"');
    expect(html).toContain('data-repeatable-add="experience"');
    expect(html).toContain("Add another experience");
    expect(html).toContain('data-test="experience-__INDEX__-company"');
    expect(html).toContain('name="experience[__INDEX__][company]"');
    expect(html).toContain('data-repeatable-section="education"');
    expect(html).toContain('data-repeatable-item="education"');
    expect(html).toContain('data-repeatable-add="education"');
    expect(html).toContain("Add another education");
    expect(html).toContain('data-test="education-__INDEX__-school"');
    expect(html).toContain('name="education[__INDEX__][school]"');
    expect(html).toContain('appendRepeatable("experience")');
    expect(html).toContain('appendRepeatable("education")');
  });

  it("never targets a real external submission endpoint", () => {
    const html = renderApplicationDemoPage();

    expect(html).not.toMatch(/<form[^>]+action=/i);
    expect(html).not.toMatch(/fetch\s*\(/i);
    expect(html).not.toMatch(/submitButton\.(?:click|dispatchEvent)\s*\(/i);
    expect(html).not.toMatch(/requestSubmit\s*\(/i);
    expect(html).toContain(
      "This simulation never sends information to an employer."
    );
    expect(html).toContain("[hidden] { display: none !important; }");
    expect(html).toContain("No external application was sent.");
  });
});
