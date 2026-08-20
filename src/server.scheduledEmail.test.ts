import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const serverSource = readFileSync(
  new URL("./server.ts", import.meta.url),
  "utf8"
);
const workflowSource = readFileSync(
  new URL("./workflows/scheduledEmail.ts", import.meta.url),
  "utf8"
);
const wranglerSource = readFileSync(
  new URL("../wrangler.jsonc", import.meta.url),
  "utf8"
);

function section(source: string, start: string, end: string) {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  expect(startIndex).toBeGreaterThanOrEqual(0);
  expect(endIndex).toBeGreaterThan(startIndex);
  return source.slice(startIndex, endIndex);
}

function occurrenceCount(source: string, pattern: string) {
  return source.split(pattern).length - 1;
}

describe("scheduled-email confidentiality and durability regressions", () => {
  it("stores only an encrypted email payload and sends only identifiers to Workflow", () => {
    const schema = section(
      serverSource,
      "CREATE TABLE IF NOT EXISTS scheduled_email_jobs",
      "CREATE TABLE IF NOT EXISTS google_credentials"
    );
    const starter = section(
      serverSource,
      "async startScheduledEmailWorkflow",
      "async workflowSearchContact"
    );

    expect(schema).toContain("encrypted_payload TEXT NOT NULL");
    expect(schema).not.toMatch(/\b(?:recipient|subject|body|payload_json)\b/iu);
    expect(starter).toContain("encryptScheduledEmailPayload");
    expect(starter).toContain("scheduleId");
    expect(starter).toContain("scheduledAt: timing.sendAtMs");
    expect(starter).not.toMatch(
      /runWorkflow\([\s\S]*?\{[\s\S]*?\b(?:to|subject|body):/u
    );
  });

  it("deduplicates equivalent approved schedules with a deterministic content hash", () => {
    const starter = section(
      serverSource,
      "async startScheduledEmailWorkflow",
      "async workflowSearchContact"
    );

    expect(starter).toContain("sha256Hex");
    expect(starter).toContain("contentHash");
    expect(starter).toContain("scheduled_email_");
    expect(starter).toContain("this.scheduledEmailRow(scheduleId)");
    expect(starter).toContain("ownerName,");
    expect(starter).toContain("payload: parsedPayload.data");
    expect(starter).toContain("scheduledAt: timing.scheduledAt");
    expect(starter).toContain("timeZone: timing.timeZone");
  });

  it("atomically claims a schedule exactly once before calling Gmail", () => {
    const sender = section(
      serverSource,
      "async workflowSendScheduledEmail",
      "async workflowProcessApplicationPage"
    );

    expect(sender).toContain("UPDATE scheduled_email_jobs");
    expect(sender).toContain('status = ${"sending"}');
    expect(sender).toContain('status = ${"scheduled"}');
    expect(sender).toContain("RETURNING schedule_id");
    expect(sender.indexOf('status = ${"sending"}')).toBeLessThan(
      sender.indexOf("sendGmailMessage")
    );
  });

  it("treats an ambiguous provider outcome as delivery_unknown without retry", () => {
    const sender = section(
      serverSource,
      "async workflowSendScheduledEmail",
      "async workflowProcessApplicationPage"
    );

    expect(sender).toContain(
      'const status = error instanceof ApiError ? "failed" : "delivery_unknown"'
    );
    expect(sender).toContain("status = ${status}");
    expect(occurrenceCount(sender, "sendGmailMessage")).toBe(1);
    expect(workflowSource).toContain(
      'retries: { limit: 0, delay: "1 second" }'
    );
  });

  it("registers and exports the scheduled-email Workflow", () => {
    expect(wranglerSource).toContain('"binding": "SCHEDULED_EMAIL_WORKFLOW"');
    expect(wranglerSource).toContain('"class_name": "ScheduledEmailWorkflow"');
    expect(serverSource).toContain(
      'export { ScheduledEmailWorkflow } from "./workflows/scheduledEmail"'
    );
  });
});

describe("default time-zone approval regressions", () => {
  it("never saves an explicit request time zone before approval", () => {
    const chat = section(
      serverSource,
      "async onChatMessage",
      "async startMeetingWorkflow"
    );

    expect(chat).toContain("const explicitTimeZone = extractTimeZone");
    expect(chat).toContain("explicitTimeZone,");
    expect(chat).not.toContain(
      'saveSharedMemoryValue("profile:timezone", explicitTimeZone)'
    );
  });

  it("excludes profile:timezone from automatic model extraction", () => {
    const extractor = section(
      serverSource,
      "private async autoExtractProfileMemory",
      "async onChatMessage"
    );

    expect(extractor).toContain(
      'candidate.key.toLowerCase() === "profile:timezone"'
    );
    expect(extractor).toContain(
      "Never extract or save a default time zone here."
    );
    expect(extractor).not.toContain(
      'saveSharedMemoryValue(\n              "profile:timezone"'
    );
  });
});
