import { describe, expect, it, vi } from "vitest";
import type { AgentToolContext } from "../types";
import {
  createApplicationTools,
  directApplicationSchema,
  hasTrustedDirectApplicationIntent,
  providerApplicationSchema,
  recommendedApplicationSchema
} from "./applications";

const leverListing =
  "https://jobs.lever.co/palantir/d372c805-d0cd-4a10-9522-fbecc78d6f3e";
const leverApply = `${leverListing}/apply`;

function context(overrides: Partial<AgentToolContext>): AgentToolContext {
  return {
    env: {} as Env,
    latestUserText: "",
    getGoogleAccessToken: async () => null,
    saveMemory: async (key, value) => ({
      key,
      value,
      createdAt: 1,
      updatedAt: 1
    }),
    pendingActions: {} as AgentToolContext["pendingActions"],
    ...overrides
  };
}

describe("application tool entry paths", () => {
  it("keeps the recommended schema server-authoritative", () => {
    expect(
      recommendedApplicationSchema.safeParse({
        evaluationId: "9f765bc8-0f31-4e11-a72f-02c39d4d9035"
      }).success
    ).toBe(true);
    expect(
      recommendedApplicationSchema.safeParse({
        evaluationId: "9f765bc8-0f31-4e11-a72f-02c39d4d9035",
        matchScore: 99,
        userInitiated: true
      }).success
    ).toBe(false);
  });

  it("accepts exact allowlisted ATS URLs and rejects deceptive hosts", () => {
    expect(
      directApplicationSchema.safeParse({ jobUrl: leverApply }).success
    ).toBe(true);
    expect(
      directApplicationSchema.safeParse({
        jobUrl: "https://evil.lever.co/acme/backend-123/apply"
      }).success
    ).toBe(false);
  });

  it("accepts provider-owned detail URLs and rejects mismatched hosts", () => {
    expect(
      providerApplicationSchema.safeParse({
        source: "linkedin",
        jobUrl: "https://www.linkedin.com/jobs/view/123456"
      }).success
    ).toBe(true);
    expect(
      providerApplicationSchema.safeParse({
        source: "jooble",
        jobUrl: "https://www.linkedin.com/jobs/view/123456"
      }).success
    ).toBe(false);
  });

  it("requires explicit intent and the same posting URL", () => {
    expect(
      hasTrustedDirectApplicationIntent(
        `Please apply to ${leverListing}`,
        leverApply
      )
    ).toBe(true);
    expect(
      hasTrustedDirectApplicationIntent(`Evaluate ${leverApply}`, leverApply)
    ).toBe(false);
    expect(
      hasTrustedDirectApplicationIntent(
        `Apply to ${leverApply}`,
        "https://jobs.lever.co/other/different/apply"
      )
    ).toBe(false);
    expect(
      hasTrustedDirectApplicationIntent(
        `Apply to ${leverApply} or https://jobs.lever.co/other/different/apply`,
        leverApply
      )
    ).toBe(false);
  });

  it("accepts a standalone canonical apply URL as direct intent", () => {
    expect(hasTrustedDirectApplicationIntent(leverApply, leverApply)).toBe(
      true
    );
    expect(hasTrustedDirectApplicationIntent(leverListing, leverListing)).toBe(
      false
    );
  });

  it("forwards only an evaluationId on the recommended path", async () => {
    const start = vi.fn(async () => ({
      runId: crypto.randomUUID(),
      workflowId: "wf"
    }));
    const tools = createApplicationTools(
      context({
        latestUserText: "Apply to the recommended backend job",
        startRecommendedApplicationWorkflow: start
      })
    );
    const evaluationId = "9f765bc8-0f31-4e11-a72f-02c39d4d9035";
    const result = await tools.startRecommendedApplicationDraft.execute!(
      { evaluationId },
      { toolCallId: "recommended", messages: [] }
    );

    expect(start).toHaveBeenCalledWith(evaluationId);
    expect(result).toMatchObject({ ok: true, data: { started: true } });
  });

  it("blocks a recommended start without latest-message apply intent", async () => {
    const start = vi.fn();
    const tools = createApplicationTools(
      context({
        latestUserText: "Show me why this job is a match",
        startRecommendedApplicationWorkflow: start
      })
    );
    const result = await tools.startRecommendedApplicationDraft.execute!(
      { evaluationId: "9f765bc8-0f31-4e11-a72f-02c39d4d9035" },
      { toolCallId: "recommended", messages: [] }
    );

    expect(start).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, data: { started: false } });
  });

  it("canonicalizes and starts a trusted direct application", async () => {
    const start = vi.fn(async () => ({
      runId: crypto.randomUUID(),
      workflowId: "wf"
    }));
    const tools = createApplicationTools(
      context({
        latestUserText: `Fill out ${leverListing}`,
        startDirectApplicationWorkflow: start
      })
    );
    const result = await tools.startDirectApplicationDraft.execute!(
      { jobUrl: leverListing },
      { toolCallId: "direct", messages: [] }
    );

    expect(start).toHaveBeenCalledWith(leverApply);
    expect(result).toMatchObject({ ok: true, data: { started: true } });
  });

  it("blocks a model-selected URL that lacks trusted user intent", async () => {
    const start = vi.fn();
    const tools = createApplicationTools(
      context({
        latestUserText: `Evaluate ${leverApply}`,
        startDirectApplicationWorkflow: start
      })
    );
    const result = await tools.startDirectApplicationDraft.execute!(
      { jobUrl: leverApply },
      { toolCallId: "direct", messages: [] }
    );

    expect(start).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: true,
      data: { started: false }
    });
  });

  it("starts provider Auto Apply only from the exact rendered-card action", async () => {
    const jobUrl = "https://jooble.org/jdp/123456";
    const latestUserText =
      'Start Auto Apply for this exact jooble job: "Backend Engineer" at "Example". Resolve this provider detail link to its supported official application page and start the shadow-mode draft; otherwise explain the blocker. Job URL: ' +
      jobUrl;
    const start = vi.fn(async () => ({
      runId: crypto.randomUUID(),
      workflowId: "wf"
    }));
    const tools = createApplicationTools(
      context({
        latestUserText,
        startProviderApplicationWorkflow: start
      })
    );
    const result = await tools.startProviderApplicationDraft.execute!(
      { source: "jooble", jobUrl },
      { toolCallId: "provider", messages: [] }
    );

    expect(start).toHaveBeenCalledWith("jooble", jobUrl);
    expect(result).toMatchObject({ ok: true, data: { started: true } });
  });

  it("blocks a model-selected provider URL different from the card action", async () => {
    const start = vi.fn();
    const tools = createApplicationTools(
      context({
        latestUserText:
          'Start Auto Apply for this exact jooble job: "Role" at "Example". Job URL: https://jooble.org/jdp/one',
        startProviderApplicationWorkflow: start
      })
    );
    const result = await tools.startProviderApplicationDraft.execute!(
      { source: "jooble", jobUrl: "https://jooble.org/jdp/two" },
      { toolCallId: "provider", messages: [] }
    );

    expect(start).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, data: { started: false } });
  });
});
