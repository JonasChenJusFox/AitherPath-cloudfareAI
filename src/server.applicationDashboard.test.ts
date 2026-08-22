import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./server.ts", import.meta.url), "utf8");

function section(start: string, end: string) {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  expect(startIndex).toBeGreaterThanOrEqual(0);
  expect(endIndex).toBeGreaterThan(startIndex);
  return source.slice(startIndex, endIndex);
}

describe("application dashboard integration", () => {
  it("returns the value-free dashboard with the existing application list", () => {
    const routes = section(
      'if (url.pathname.startsWith("/internal/applications"))',
      "async onChatMessage"
    );

    expect(routes).toContain("const applications = this.applicationList()");
    expect(routes).toContain("dashboard: this.applicationDashboard()");
  });

  it("bounds and caches dashboard history reads", () => {
    const dashboard = section(
      "private applicationDashboard(now",
      "private recordApplicationEvent"
    );

    expect(dashboard).toContain("APPLICATION_DASHBOARD_CACHE_MS");
    expect(dashboard).toContain("LIMIT 200");
    expect(dashboard).toContain("LIMIT 2000");
    expect(dashboard).toContain("LIMIT 500");
    expect(dashboard).toContain("buildApplicationDashboard");
    expect(dashboard).not.toContain("job_url");
    expect(dashboard).not.toContain("canonical_apply_url");
  });

  it("feeds persisted pages through the value-free telemetry projection", () => {
    const dashboard = section(
      "private applicationDashboard(now",
      "private recordApplicationEvent"
    );

    expect(dashboard).toContain("applicationDashboardPageInput(");
    expect(dashboard).not.toContain("result.fields.map");
    expect(dashboard).not.toContain("result.waitingFields.map");
  });

  it("records page events without field ids, questions, or fingerprints", () => {
    const recorder = section(
      "async workflowRecordApplicationPage",
      "async workflowCreateApplicationInterrupt"
    );

    expect(recorder).toContain("applicationPageTelemetryPayload(result)");
    expect(recorder).toContain(
      'recordApplicationEvent(runId, "page:observed", telemetry)'
    );
    expect(recorder).not.toContain("waitingFieldIds");
    expect(recorder).not.toContain("result.fingerprint,");
    expect(recorder).not.toContain("field.question");
  });
});
