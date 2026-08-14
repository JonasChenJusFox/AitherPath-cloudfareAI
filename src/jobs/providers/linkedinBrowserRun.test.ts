import { describe, expect, it } from "vitest";
import {
  selectBrowserRunTarget,
  type BrowserTarget
} from "./linkedinBrowserRun";

const target = (url: string, id: string): BrowserTarget => ({
  url,
  devtoolsFrontendUrl: `https://live.browser.run/${id}`
});

describe("Browser Run Live View target selection", () => {
  it("selects the exact application path on the expected ATS origin", () => {
    const selected = selectBrowserRunTarget(
      [
        target("https://boards.greenhouse.io/acme/jobs/1", "one"),
        target("https://boards.greenhouse.io/acme/jobs/2", "two"),
        target("https://www.linkedin.com/feed", "linkedin")
      ],
      "https://boards.greenhouse.io/acme/jobs/2?source=test#application",
      "https://boards.greenhouse.io"
    );

    expect(selected?.devtoolsFrontendUrl).toBe("https://live.browser.run/two");
  });

  it("accepts a sole tab on the expected origin after an ATS redirect", () => {
    const selected = selectBrowserRunTarget(
      [
        target("https://jobs.lever.co/acme/redirected", "lever"),
        target("https://www.linkedin.com/feed", "linkedin")
      ],
      "https://jobs.lever.co/acme/original",
      "https://jobs.lever.co"
    );

    expect(selected?.devtoolsFrontendUrl).toBe(
      "https://live.browser.run/lever"
    );
  });

  it("fails closed when multiple ATS tabs are ambiguous", () => {
    expect(
      selectBrowserRunTarget(
        [
          target("https://jobs.lever.co/acme/one", "one"),
          target("https://jobs.lever.co/acme/two", "two")
        ],
        "https://jobs.lever.co/acme/missing",
        "https://jobs.lever.co"
      )
    ).toBeUndefined();
  });

  it("never falls back to a tab on another origin", () => {
    expect(
      selectBrowserRunTarget(
        [target("https://evil.example/application", "evil")],
        "https://jobs.lever.co/acme/job",
        "https://jobs.lever.co"
      )
    ).toBeUndefined();
  });
});
