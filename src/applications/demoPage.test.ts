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
    expect(html).toContain('id="submit-application" type="submit" hidden');
    expect(html).toContain(
      'document.getElementById("manual-challenge").remove()'
    );
    expect(html).toContain('history.replaceState(null, "", "#submitted")');
    expect(html).toContain(APPLICATION_DEMO_RECEIPT_ID);
  });

  it("never targets a real external submission endpoint", () => {
    const html = renderApplicationDemoPage();

    expect(html).not.toMatch(/<form[^>]+action=/i);
    expect(html).not.toMatch(/fetch\s*\(/i);
    expect(html).toContain(
      "This simulation never sends information to an employer."
    );
    expect(html).toContain("[hidden] { display: none !important; }");
  });
});
