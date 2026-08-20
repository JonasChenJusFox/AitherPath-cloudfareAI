import { describe, expect, it } from "vitest";
import { selectActiveTools } from "./intentRouter";
import { recommendedApplicationPrompt } from "../jobs/toolResultCards";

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
    expect(tools).toContain("startDirectApplicationDraft");
    expect(tools).not.toContain("startRecommendedApplicationDraft");
    expect(tools).not.toContain("evaluateJobMatch");
  });

  it("treats a standalone canonical apply URL as direct intent", () => {
    expect(
      selectActiveTools("https://jobs.lever.co/acme/backend-123/apply")
    ).toContain("startDirectApplicationDraft");
  });

  it("keeps a listing URL without apply intent read-only", () => {
    const tools = selectActiveTools(
      "Evaluate https://jobs.lever.co/acme/backend-123"
    );
    expect(tools).toContain("evaluateJobMatch");
    expect(tools).not.toContain("startDirectApplicationDraft");
    expect(tools).not.toContain("startRecommendedApplicationDraft");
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
