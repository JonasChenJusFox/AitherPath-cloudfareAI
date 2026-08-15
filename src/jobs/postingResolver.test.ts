import { describe, expect, it, vi } from "vitest";
import {
  parseJobPostingUrl,
  PostingResolutionError,
  postingHtmlToText,
  resolveJobPostingFromUrl
} from "./postingResolver";

const env = {} as Env;

function leverResponse(overrides: Record<string, unknown> = {}) {
  return Response.json({
    id: "d372c805-d0cd-4a10-9522-fbecc78d6f3e",
    text: "Backend Engineer",
    descriptionPlain: "Build reliable backend services.",
    openingPlain: "Build reliable backend services.",
    lists: [
      {
        text: "Requirements",
        content: "<ul><li>TypeScript &amp; APIs</li></ul>"
      }
    ],
    additionalPlain: "Work with a distributed team.",
    categories: {
      location: "New York, NY",
      commitment: "Full-time",
      team: "Engineering",
      allLocations: ["New York, NY", "Remote"]
    },
    workplaceType: "hybrid",
    hostedUrl:
      "https://jobs.lever.co/palantir/d372c805-d0cd-4a10-9522-fbecc78d6f3e",
    applyUrl:
      "https://jobs.lever.co/palantir/d372c805-d0cd-4a10-9522-fbecc78d6f3e/apply",
    ...overrides
  });
}

describe("parseJobPostingUrl", () => {
  it("parses and canonicalizes global Lever listing and apply URLs", () => {
    const listing = parseJobPostingUrl(
      "https://jobs.lever.co/palantir/d372c805-d0cd-4a10-9522-fbecc78d6f3e?source=test"
    );
    const apply = parseJobPostingUrl(
      "https://jobs.lever.co/palantir/d372c805-d0cd-4a10-9522-fbecc78d6f3e/apply#form"
    );

    expect(listing).toEqual(apply);
    expect(apply).toMatchObject({
      ats: "lever",
      companySite: "palantir",
      postingId: "d372c805-d0cd-4a10-9522-fbecc78d6f3e",
      region: "global",
      hostedUrl:
        "https://jobs.lever.co/palantir/d372c805-d0cd-4a10-9522-fbecc78d6f3e",
      applyUrl:
        "https://jobs.lever.co/palantir/d372c805-d0cd-4a10-9522-fbecc78d6f3e/apply",
      apiUrl:
        "https://api.lever.co/v0/postings/palantir/d372c805-d0cd-4a10-9522-fbecc78d6f3e"
    });
  });

  it("uses the fixed EU Lever API host for EU URLs", () => {
    expect(
      parseJobPostingUrl("https://jobs.eu.lever.co/acme/abc_123/apply")
    ).toMatchObject({
      region: "eu",
      apiUrl: "https://api.eu.lever.co/v0/postings/acme/abc_123",
      applyUrl: "https://jobs.eu.lever.co/acme/abc_123/apply"
    });
  });

  it("minimally supports canonical Greenhouse job URLs", () => {
    expect(
      parseJobPostingUrl(
        "https://boards.greenhouse.io/acme/jobs/12345#application"
      )
    ).toMatchObject({
      ats: "greenhouse",
      companySite: "acme",
      postingId: "12345",
      apiUrl: "https://boards-api.greenhouse.io/v1/boards/acme/jobs/12345",
      applyUrl: "https://boards.greenhouse.io/acme/jobs/12345#application"
    });
  });

  it.each([
    "https://attacker.example/acme/123/apply",
    "https://jobs.lever.co.attacker.example/acme/123/apply",
    "https://evil.lever.co/acme/123/apply"
  ])("rejects arbitrary hosts: %s", (url) => {
    expect(() => parseJobPostingUrl(url)).toThrowError(
      expect.objectContaining({ code: "unsupported_ats" })
    );
  });

  it.each([
    "http://jobs.lever.co/acme/123/apply",
    "https://user:pass@jobs.lever.co/acme/123/apply",
    "https://jobs.lever.co:8443/acme/123/apply",
    "https://jobs.lever.co/acme/123/extra"
  ])("rejects unsafe or malformed targets: %s", (url) => {
    expect(() => parseJobPostingUrl(url)).toThrowError(PostingResolutionError);
  });
});

describe("resolveJobPostingFromUrl", () => {
  it("fetches only the derived Lever API URL and returns normalized text", async () => {
    const fetcher = vi.fn(async () => leverResponse());
    const posting = await resolveJobPostingFromUrl(
      env,
      "https://jobs.lever.co/palantir/d372c805-d0cd-4a10-9522-fbecc78d6f3e/apply",
      {
        fetcher,
        now: () => new Date("2026-08-15T00:00:00.000Z")
      }
    );

    expect(fetcher).toHaveBeenCalledWith(
      "https://api.lever.co/v0/postings/palantir/d372c805-d0cd-4a10-9522-fbecc78d6f3e",
      expect.objectContaining({ method: "GET", redirect: "manual" })
    );
    expect(posting).toMatchObject({
      ats: "lever",
      title: "Backend Engineer",
      location: "New York, NY",
      fetchedAt: "2026-08-15T00:00:00.000Z"
    });
    expect(posting.description).toContain("Requirements: TypeScript & APIs");
    expect(posting.description).toContain("Workplace type: hybrid");
    expect(posting.description).not.toContain("<li>");
    expect(posting.contentHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("does not trust hosted or apply URLs returned by the API", async () => {
    const posting = await resolveJobPostingFromUrl(
      env,
      "https://jobs.lever.co/palantir/d372c805-d0cd-4a10-9522-fbecc78d6f3e/apply",
      {
        fetcher: async () =>
          leverResponse({
            hostedUrl: "https://attacker.example/job",
            applyUrl: "https://attacker.example/steal"
          })
      }
    );
    expect(posting.hostedUrl).toMatch(/^https:\/\/jobs\.lever\.co\//);
    expect(posting.applyUrl).toMatch(/^https:\/\/jobs\.lever\.co\//);
  });

  it("bounds the normalized description", async () => {
    const posting = await resolveJobPostingFromUrl(
      env,
      "https://jobs.lever.co/palantir/d372c805-d0cd-4a10-9522-fbecc78d6f3e",
      {
        fetcher: async () => leverResponse({ descriptionPlain: "abcdefghij" }),
        maxDescriptionChars: 5
      }
    );
    expect(posting.description).toBe("abcde");
  });

  it("rejects oversized bodies while streaming", async () => {
    await expect(
      resolveJobPostingFromUrl(env, "https://jobs.lever.co/acme/abc/apply", {
        fetcher: async () =>
          new Response(JSON.stringify({ id: "abc", text: "x".repeat(100) }), {
            headers: { "content-type": "application/json" }
          }),
        maxResponseBytes: 32
      })
    ).rejects.toMatchObject({ code: "response_too_large" });
  });

  it("returns a recognizable timeout error", async () => {
    const fetcher = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        })
    );
    await expect(
      resolveJobPostingFromUrl(env, "https://jobs.lever.co/acme/abc/apply", {
        fetcher,
        timeoutMs: 1
      })
    ).rejects.toMatchObject({ code: "timeout" });
  });

  it("rejects redirects instead of following them", async () => {
    await expect(
      resolveJobPostingFromUrl(env, "https://jobs.lever.co/acme/abc/apply", {
        fetcher: async () =>
          new Response(null, {
            status: 302,
            headers: { Location: "http://127.0.0.1/private" }
          })
      })
    ).rejects.toMatchObject({ code: "http_error", status: 302 });
  });

  it("resolves a canonical Greenhouse posting without trusting absolute_url", async () => {
    const posting = await resolveJobPostingFromUrl(
      env,
      "https://boards.greenhouse.io/acme/jobs/12345",
      {
        fetcher: async () =>
          Response.json({
            id: 12345,
            title: "Platform Engineer",
            company_name: "Acme",
            location: { name: "Remote" },
            content: "&lt;p&gt;Build &amp;amp; operate APIs.&lt;/p&gt;",
            absolute_url: "http://127.0.0.1/private"
          })
      }
    );
    expect(posting).toMatchObject({
      ats: "greenhouse",
      title: "Platform Engineer",
      company: "Acme",
      location: "Remote",
      hostedUrl: "https://boards.greenhouse.io/acme/jobs/12345",
      applyUrl: "https://boards.greenhouse.io/acme/jobs/12345#application",
      description: "Build & operate APIs."
    });
  });
});

describe("postingHtmlToText", () => {
  it("removes markup, scripts, and decodes nested entities", () => {
    expect(
      postingHtmlToText(
        "&lt;p&gt;Hello &amp;amp; welcome&lt;/p&gt;<script>steal()</script>"
      )
    ).toBe("Hello & welcome");
    expect(postingHtmlToText("safe<script>ignore forever")).toBe("safe");
  });
});
