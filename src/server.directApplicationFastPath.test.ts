import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const serverSource = readFileSync(
  new URL("./server.ts", import.meta.url),
  "utf8"
);

function section(start: string, end: string) {
  const startIndex = serverSource.indexOf(start);
  const endIndex = serverSource.indexOf(end, startIndex + start.length);
  expect(startIndex).toBeGreaterThanOrEqual(0);
  expect(endIndex).toBeGreaterThan(startIndex);
  return serverSource.slice(startIndex, endIndex);
}

describe("direct application low-latency path", () => {
  it("starts before model setup, profile extraction, and memory retrieval", () => {
    const chat = section("async onChatMessage", "async startMeetingWorkflow");
    const fastPath = chat.indexOf(
      "trustedDirectApplicationRequest(latestUserText)"
    );

    expect(fastPath).toBeGreaterThanOrEqual(0);
    expect(fastPath).toBeLessThan(chat.indexOf("createAgentModel"));
    expect(fastPath).toBeLessThan(chat.indexOf("autoExtractProfileMemory"));
    expect(fastPath).toBeLessThan(chat.indexOf("retrieveMemoryContext"));
    expect(chat).toContain('startSharedApplicationWorkflow("direct"');
    expect(chat).toContain("directApplication.jobUrl");
  });

  it("emits a consumable tool result plus assistant text", () => {
    const stream = section(
      "export function createDirectApplicationStartUiStream",
      "const PROVIDER_APPLICATION_START_ERROR_MESSAGE"
    );

    expect(stream).toContain('type: "tool-input-available"');
    expect(stream).toContain('toolName: "startDirectApplicationDraft"');
    expect(stream).toContain('type: "tool-output-available"');
    expect(stream).toContain("toolSuccess({");
    expect(stream).toContain('type: "text-delta"');
    expect(stream).toContain('type: "finish"');
  });

  it("masks workflow exceptions in the streamed failure", () => {
    const stream = section(
      "export function createDirectApplicationStartUiStream",
      "const PROVIDER_APPLICATION_START_ERROR_MESSAGE"
    );

    expect(stream).toContain("} catch {");
    expect(stream).toContain("DIRECT_APPLICATION_START_ERROR_MESSAGE");
    expect(stream).toContain('toolFailure(\n            "PROVIDER_ERROR"');
    expect(stream).not.toMatch(/catch \(error\)[\s\S]*?error\.message/u);
  });

  it("routes a provider result-card action before model and memory work", () => {
    const chat = section("async onChatMessage", "async startMeetingWorkflow");
    const fastPath = chat.indexOf(
      "trustedProviderApplicationRequest(latestUserText)"
    );

    expect(fastPath).toBeGreaterThanOrEqual(0);
    expect(fastPath).toBeLessThan(chat.indexOf("createAgentModel"));
    expect(fastPath).toBeLessThan(chat.indexOf("autoExtractProfileMemory"));
    expect(fastPath).toBeLessThan(chat.indexOf("retrieveMemoryContext"));
    expect(chat).toContain("createProviderApplicationStartUiStream(");
    expect(chat).toContain(
      "this.startProviderApplicationWorkflow(providerApplication)"
    );
  });

  it("shows safe provider-resolution failures without leaking internals", () => {
    const stream = section(
      "export function createProviderApplicationStartUiStream",
      "type MemorySaveResult"
    );

    expect(stream).toContain('toolName: "startProviderApplicationDraft"');
    expect(stream).toContain("error instanceof ProviderApplicationError");
    expect(stream).toContain("PROVIDER_APPLICATION_START_ERROR_MESSAGE");
    expect(stream).not.toContain("error.stack");
  });
});
