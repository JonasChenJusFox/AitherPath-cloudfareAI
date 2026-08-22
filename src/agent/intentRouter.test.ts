import { describe, expect, it } from "vitest";
import {
  selectActiveTools,
  trustedDirectApplicationRequest,
  trustedProviderApplicationRequest
} from "./intentRouter";
import {
  autoApplicationPrompt,
  recommendedApplicationPrompt
} from "../jobs/toolResultCards";

describe("intent tool routing", () => {
  it("selects job search for a job query", () => {
    expect(
      selectActiveTools("Find software engineering internships in New York")
    ).toContain("searchJobs");
  });

  it("selects Gmail inbox for an inbox request", () => {
    const tools = selectActiveTools("Summarize my recent inbox emails");
    expect(tools).toContain("listGmailInbox");
    expect(tools).toContain("sendGmailEmail");
    expect(tools).toContain("scheduleGmailEmail");
  });

  it("selects scheduled email and time-zone confirmation", () => {
    const tools = selectActiveTools(
      "Schedule an email tomorrow at 9am in America/New_York time zone"
    );
    expect(tools).toContain("scheduleGmailEmail");
    expect(tools).toContain("setDefaultTimeZone");
  });

  it("selects scheduled email for a Chinese request", () => {
    const tools = selectActiveTools(
      "明天上午九点按 America/New_York 时区给 Alex 发一封邮件"
    );

    expect(tools).toContain("scheduleGmailEmail");
    expect(tools).toContain("setDefaultTimeZone");
  });

  it("offers default-time-zone confirmation for a bare explicit IANA zone", () => {
    const tools = selectActiveTools(
      "Email Alex tomorrow at 9am America/New_York"
    );

    expect(tools).toContain("scheduleGmailEmail");
    expect(tools).toContain("setDefaultTimeZone");
  });

  it("selects calendar read tools for a schedule query", () => {
    const tools = selectActiveTools("What meetings do I have tomorrow?");
    expect(tools).toContain("listCalendarEventsByDate");
    expect(tools).toContain("listTodayCalendarEvents");
    expect(tools).toContain("checkCalendarAvailability");
    expect(tools).toContain("searchGoogleContacts");
  });

  it("selects contact search for a contact request", () => {
    expect(
      selectActiveTools("Find John Chen's email address in my contacts")
    ).toContain("searchGoogleContacts");
  });

  it("routes an explicit ATS apply URL to the direct path only", () => {
    const tools = selectActiveTools(
      "Please apply to https://jobs.lever.co/acme/backend-123/apply"
    );
    expect(tools).toEqual(["startDirectApplicationDraft"]);
  });

  it("treats a standalone canonical apply URL as direct intent", () => {
    expect(
      selectActiveTools("https://jobs.lever.co/acme/backend-123/apply")
    ).toEqual(["startDirectApplicationDraft"]);
  });

  it("canonicalizes a trusted listing URL for the direct workflow", () => {
    expect(
      trustedDirectApplicationRequest(
        "Please fill out https://jobs.lever.co/acme/backend-123?source=chat"
      )
    ).toEqual({
      jobUrl: "https://jobs.lever.co/acme/backend-123/apply"
    });
  });

  it("accepts a standalone canonical Greenhouse apply URL", () => {
    expect(
      trustedDirectApplicationRequest(
        "https://boards.greenhouse.io/acme/jobs/123456#application"
      )
    ).toEqual({
      jobUrl: "https://boards.greenhouse.io/acme/jobs/123456#application"
    });
  });

  it("rejects an ambiguous request containing multiple supported postings", () => {
    const message =
      "Apply to https://jobs.lever.co/acme/backend-123/apply or https://boards.greenhouse.io/acme/jobs/123456#application";

    expect(trustedDirectApplicationRequest(message)).toBeNull();
    expect(selectActiveTools(message)).not.toContain(
      "startDirectApplicationDraft"
    );
  });

  it("does not fast-path an apply request that includes a second URL", () => {
    expect(
      trustedDirectApplicationRequest(
        "Apply to https://jobs.lever.co/acme/backend-123/apply after reading https://example.com/details"
      )
    ).toBeNull();
  });

  it("does not treat a negated apply instruction as authorization", () => {
    expect(
      trustedDirectApplicationRequest(
        "Do not apply to https://jobs.lever.co/acme/backend-123/apply"
      )
    ).toBeNull();
  });

  it("does not fast-path a weakly negated application message", () => {
    expect(
      trustedDirectApplicationRequest(
        "I don't want you to apply to https://jobs.lever.co/acme/backend-123/apply"
      )
    ).toBeNull();
  });

  it("does not fast-path an informational application question", () => {
    expect(
      trustedDirectApplicationRequest(
        "Should I apply to https://jobs.lever.co/acme/backend-123/apply?"
      )
    ).toBeNull();
    expect(
      trustedDirectApplicationRequest(
        "Explain how to fill out https://jobs.lever.co/acme/backend-123/apply"
      )
    ).toBeNull();
  });

  it("accepts a polite request directed at the agent", () => {
    expect(
      trustedDirectApplicationRequest(
        "Could you apply to https://jobs.lever.co/acme/backend-123/apply?"
      )
    ).toEqual({
      jobUrl: "https://jobs.lever.co/acme/backend-123/apply"
    });
  });

  it("does not fast-path descriptive gerunds or conditional commands", () => {
    expect(
      trustedDirectApplicationRequest(
        "Applying to https://jobs.lever.co/acme/backend-123/apply would be difficult"
      )
    ).toBeNull();
    expect(
      trustedDirectApplicationRequest(
        "Filling out https://jobs.lever.co/acme/backend-123/apply is confusing"
      )
    ).toBeNull();
    expect(
      trustedDirectApplicationRequest(
        "Please apply to https://jobs.lever.co/acme/backend-123/apply only if the role is remote"
      )
    ).toBeNull();
  });

  it("keeps a listing URL without apply intent read-only", () => {
    const tools = selectActiveTools(
      "Evaluate https://jobs.lever.co/acme/backend-123"
    );
    expect(tools).toContain("evaluateJobMatch");
    expect(tools).not.toContain("startDirectApplicationDraft");
    expect(tools).not.toContain("startRecommendedApplicationDraft");
  });

  it("does not fast-path a standalone listing URL", () => {
    expect(
      trustedDirectApplicationRequest("https://jobs.lever.co/acme/backend-123")
    ).toBeNull();
  });

  it("does not mistake an apply URL path for user apply intent", () => {
    const tools = selectActiveTools(
      "Evaluate https://jobs.lever.co/acme/backend-123/apply"
    );
    expect(tools).toContain("evaluateJobMatch");
    expect(tools).not.toContain("startDirectApplicationDraft");
  });

  it("does not route deceptive ATS-like hosts to direct application", () => {
    expect(
      selectActiveTools(
        "Apply to https://jobs.lever.co.attacker.example/acme/backend/apply"
      )
    ).not.toContain("startDirectApplicationDraft");
  });

  it("routes applying to an evaluated recommendation through evaluationId", () => {
    const tools = selectActiveTools("Apply to the recommended backend job");
    expect(tools).toContain("startRecommendedApplicationDraft");
    expect(tools).not.toContain("startDirectApplicationDraft");
  });

  it("routes the recommended job-card action to recommended only", () => {
    const prompt = recommendedApplicationPrompt({
      title: "Backend Engineer",
      company: "Example",
      location: "Remote",
      applyUrl: "https://jobs.lever.co/example/backend-123/apply",
      evaluationId: "1f2c149a-e4e7-4437-8691-b5fb1c725a37",
      status: "evaluated",
      score: 92,
      recommendation: "recommended",
      matchedSkills: [],
      missingSkills: []
    });
    const tools = selectActiveTools(prompt!);

    expect(tools).toContain("startRecommendedApplicationDraft");
    expect(tools).not.toContain("startDirectApplicationDraft");
  });

  it("routes a Jooble result-card Auto Apply action through the provider fast path", () => {
    const prompt = autoApplicationPrompt({
      title: "Backend Engineer",
      company: "Example",
      location: "Remote",
      source: "jooble",
      viewUrl: "https://jooble.org/jdp/123456",
      status: "insufficient_job_content",
      score: null,
      recommendation: "unavailable",
      matchedSkills: [],
      missingSkills: []
    });

    expect(trustedProviderApplicationRequest(prompt!)).toEqual({
      source: "jooble",
      jobUrl: "https://jooble.org/jdp/123456"
    });
    expect(selectActiveTools(prompt!)).toEqual([
      "startProviderApplicationDraft"
    ]);
  });

  it("does not trust a forged provider label or deceptive provider host", () => {
    expect(
      trustedProviderApplicationRequest(
        'Start Auto Apply for this exact linkedin job: "Role" at "Example". Job URL: https://linkedin.com.attacker.example/jobs/view/123'
      )
    ).toBeNull();
    expect(
      trustedProviderApplicationRequest(
        'Start Auto Apply for this exact jooble job: "Role" at "Example". Job URL: https://www.linkedin.com/jobs/view/123'
      )
    ).toBeNull();
  });

  it("does not expose application mutation tools for an unknown intent", () => {
    const tools = selectActiveTools("Hello there");

    expect(tools).not.toContain("startRecommendedApplicationDraft");
    expect(tools).not.toContain("startDirectApplicationDraft");
    expect(tools).not.toContain("approveApplicationSubmission");
    expect(tools).not.toContain("sendGmailEmail");
    expect(tools).not.toContain("scheduleGmailEmail");
    expect(tools).not.toContain("setDefaultTimeZone");
  });
});
