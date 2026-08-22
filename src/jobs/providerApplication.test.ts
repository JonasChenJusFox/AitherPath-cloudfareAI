import { describe, expect, it, vi } from "vitest";
import {
  normalizeProviderJobUrl,
  ProviderApplicationError,
  resolveJoobleApplicationUrl
} from "./providerApplication";

describe("provider application links", () => {
  it("accepts only canonical provider-owned job detail URLs", () => {
    expect(
      normalizeProviderJobUrl(
        "linkedin",
        "https://www.linkedin.com/jobs/view/123456?trackingId=abc#details"
      )
    ).toBe("https://www.linkedin.com/jobs/view/123456?trackingId=abc");
    expect(() =>
      normalizeProviderJobUrl(
        "linkedin",
        "https://linkedin.com.attacker.example/jobs/view/123456"
      )
    ).toThrow(ProviderApplicationError);
    expect(() =>
      normalizeProviderJobUrl("jooble", "http://jooble.org/jdp/123")
    ).toThrow(ProviderApplicationError);
  });

  it("resolves a Jooble redirect directly to an official ATS", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: {
            location: "https://jobs.lever.co/acme/backend-123?source=jooble"
          }
        })
    );

    await expect(
      resolveJoobleApplicationUrl("https://jooble.org/jdp/123", { fetcher })
    ).resolves.toBe("https://jobs.lever.co/acme/backend-123/apply");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("follows Jooble-owned hops and extracts one official link from its page", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: "/redirect/123" }
        })
      )
      .mockResolvedValueOnce(
        new Response(
          '<a href="https://boards.greenhouse.io/acme/jobs/98765">Apply</a>',
          { status: 200, headers: { "content-type": "text/html" } }
        )
      );

    await expect(
      resolveJoobleApplicationUrl("https://jooble.org/jdp/123", { fetcher })
    ).resolves.toBe("https://boards.greenhouse.io/acme/jobs/98765#application");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("does not follow a Jooble redirect onto an arbitrary host", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://attacker.example/collect" }
        })
    );

    await expect(
      resolveJoobleApplicationUrl("https://jooble.org/jdp/123", { fetcher })
    ).rejects.toMatchObject({ code: "unsupported_application" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
