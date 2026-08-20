import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflowSource = readFileSync(
  new URL("../workflows/formFill.ts", import.meta.url),
  "utf8"
);
const serverSource = readFileSync(
  new URL("../server.ts", import.meta.url),
  "utf8"
);
const browserSource = readFileSync(
  new URL("./browser.ts", import.meta.url),
  "utf8"
);

function section(source: string, start: string, end: string) {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  expect(startIndex).toBeGreaterThanOrEqual(0);
  expect(endIndex).toBeGreaterThan(startIndex);
  return source.slice(startIndex, endIndex);
}

describe("application Browser Run lifecycle regression", () => {
  it("durably ensures one session before the first browser processing step", () => {
    const loop = section(
      workflowSource,
      "for (let cycle = 0; cycle < MAX_PAGE_CYCLES; cycle += 1)",
      "browserSessionId = observed.browserSessionId"
    );

    expect(
      loop.indexOf("workflowEnsureApplicationBrowserSession")
    ).toBeLessThan(loop.indexOf("workflowProcessApplicationPage"));
    expect(loop).toContain("initializeBrowserSession");
    expect(loop).toContain('retries: { limit: 0, delay: "1 second" }');
    expect(loop).not.toContain("limit: 3");
  });

  it("never acquires implicitly inside page processing", () => {
    const connect = section(
      browserSource,
      "async function launchOrConnect",
      "/** Terminal-only cleanup"
    );

    expect(connect).not.toContain("await acquire(");
    expect(connect).toContain("was not acquired before processing");
  });

  it("returns a stored session before acquiring and binds a new ID before returning", () => {
    const ensure = section(
      serverSource,
      "async workflowEnsureApplicationBrowserSession",
      "async workflowProcessApplicationPage"
    );

    expect(ensure.indexOf("existing.browserSessionId")).toBeLessThan(
      ensure.indexOf("acquireApplicationBrowserSession")
    );
    expect(ensure.indexOf("SET browser_session_id")).toBeLessThan(
      ensure.lastIndexOf("return candidate")
    );
  });

  it("clears the capability only after verified remote close and with CAS", () => {
    const release = section(
      serverSource,
      "async workflowReleaseApplicationBrowserSession",
      "async workflowRecordApplicationPage"
    );

    expect(release.indexOf("releaseApplicationBrowserSession")).toBeLessThan(
      release.indexOf("SET browser_session_id")
    );
    expect(release).toContain("if (!released) return");
    expect(release).toContain("AND browser_session_id = ${sessionId}");
  });
});
