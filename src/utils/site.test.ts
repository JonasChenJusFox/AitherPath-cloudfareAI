import { describe, expect, it } from "vitest";
import { redirectToCanonicalUrl } from "./site";

describe("production domain redirects", () => {
  it.each([
    "http://aitherpath-workinghelper.com",
    "http://www.aitherpath-workinghelper.com",
    "https://www.aitherpath-workinghelper.com",
    "http://workinghelper.com",
    "https://workinghelper.com",
    "https://www.workinghelper.com"
  ])(
    "redirects %s in one hop while preserving the path and query",
    (origin) => {
      const response = redirectToCanonicalUrl(
        new Request(`${origin}/auth/google/callback?code=abc%2B123&state=test`)
      );
      expect(response?.status).toBe(301);
      expect(response?.headers.get("Location")).toBe(
        "https://aitherpath-workinghelper.com/auth/google/callback?code=abc%2B123&state=test"
      );
    }
  );

  it.each([
    "https://aitherpath-workinghelper.com/",
    "https://workinghelper-agent.jonas-aitherpath.workers.dev/",
    "http://localhost:5173/",
    "http://127.0.0.1:5173/",
    "http://[::1]:5173/"
  ])("serves %s without a redirect loop", (url) => {
    expect(redirectToCanonicalUrl(new Request(url))).toBeNull();
  });

  it("does not treat lookalike hostnames as aliases", () => {
    expect(
      redirectToCanonicalUrl(
        new Request("https://workinghelper.com.attacker.example/path")
      )
    ).toBeNull();
    expect(
      redirectToCanonicalUrl(
        new Request(
          "https://www.aitherpath-workinghelper.com.attacker.example/path"
        )
      )
    ).toBeNull();
  });
});
