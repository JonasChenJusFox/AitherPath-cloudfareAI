import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  appendCookies: vi.fn((response: Response) => response),
  getGoogleIdentity: vi.fn(),
  getGoogleSession: vi.fn()
}));

vi.mock("../auth/googleOAuth", () => ({
  getGoogleIdentity: auth.getGoogleIdentity
}));

vi.mock("../auth/googleSession", () => ({
  appendCookies: auth.appendCookies,
  getGoogleSession: auth.getGoogleSession
}));

import { handleApplicationRoutes } from "./applications";

function testEnv() {
  const fetch = vi.fn(async (_request: Request) =>
    Response.json({ proxied: true })
  );
  const idFromName = vi.fn(() => ({}) as DurableObjectId);
  const get = vi.fn(() => ({ fetch }) as unknown as DurableObjectStub);
  const env = {
    ChatAgent: { get, idFromName }
  } as unknown as Env;
  return { env, fetch, get, idFromName };
}

function request(path: string, init?: RequestInit) {
  return new Request(`https://aitherpath-workinghelper.com${path}`, init);
}

describe("public application routes", () => {
  beforeEach(() => {
    auth.appendCookies.mockClear();
    auth.getGoogleIdentity.mockReset();
    auth.getGoogleIdentity.mockResolvedValue({ sub: "google-subject-123" });
    auth.getGoogleSession.mockReset();
    auth.getGoogleSession.mockResolvedValue({
      accessToken: "google-access-token",
      email: "user@example.com",
      cookies: ["session=refreshed"]
    });
  });

  it.each(["direct", "recommended"])(
    "rejects the public %s start endpoint without trusted Agent intent",
    async (kind) => {
      const { env, fetch, idFromName } = testEnv();
      const response = await handleApplicationRoutes(
        request(`/api/applications/${kind}`, {
          method: "POST",
          headers: { Origin: "https://aitherpath-workinghelper.com" }
        }),
        env
      );

      expect(response?.status).toBe(405);
      expect(idFromName).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      await expect(response?.json()).resolves.toMatchObject({
        success: false,
        error: {
          message:
            "Start this application from the Apply action in the authenticated Agent chat."
        }
      });
    }
  );

  it("keeps GET /api/applications as the list endpoint", async () => {
    const { env, fetch } = testEnv();
    const response = await handleApplicationRoutes(
      request("/api/applications"),
      env
    );

    expect(response?.status).toBe(200);
    const forwarded = fetch.mock.calls[0]?.[0] as Request;
    expect(new URL(forwarded.url).pathname).toBe("/internal/applications");
    expect(forwarded.method).toBe("GET");
  });

  it("rejects legacy POST /api/applications without forwarding matchScore", async () => {
    const { env, fetch } = testEnv();
    const response = await handleApplicationRoutes(
      request("/api/applications", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://aitherpath-workinghelper.com"
        },
        body: JSON.stringify({
          jobUrl: "https://jobs.lever.co/acme/backend/apply",
          matchScore: 99
        })
      }),
      env
    );

    expect(response?.status).toBe(405);
    expect(fetch).not.toHaveBeenCalled();
    await expect(response?.json()).resolves.toMatchObject({
      success: false,
      error: {
        code: "VALIDATION_ERROR",
        message:
          "Start an application through the direct or recommended endpoint."
      }
    });
  });

  it("preserves the demo and existing run action proxies", async () => {
    const demo = testEnv();
    await handleApplicationRoutes(
      request("/api/applications/demo", {
        method: "POST",
        headers: { Origin: "https://aitherpath-workinghelper.com" }
      }),
      demo.env
    );
    expect(demo.fetch).toHaveBeenCalledTimes(1);
    expect(new URL((demo.fetch.mock.calls[0][0] as Request).url).pathname).toBe(
      "/internal/applications/demo"
    );

    const action = testEnv();
    await handleApplicationRoutes(
      request("/api/applications/run%20id/retry", {
        method: "POST",
        headers: { Origin: "https://aitherpath-workinghelper.com" }
      }),
      action.env
    );
    expect(action.fetch).toHaveBeenCalledTimes(1);
    expect(
      new URL((action.fetch.mock.calls[0][0] as Request).url).pathname
    ).toBe("/internal/applications/run%20id/retry");
  });

  it("proxies an authenticated AI answer-draft request to the account object", async () => {
    const { env, fetch } = testEnv();
    const response = await handleApplicationRoutes(
      request("/api/applications/run-id/answer-draft", {
        method: "POST",
        headers: {
          Origin: "https://aitherpath-workinghelper.com"
        }
      }),
      env
    );

    expect(response?.status).toBe(200);
    const forwarded = fetch.mock.calls[0]?.[0] as Request;
    expect(new URL(forwarded.url).pathname).toBe(
      "/internal/applications/run-id/answer-draft"
    );
    expect(forwarded.method).toBe("POST");
  });

  it("keeps same-origin protection on the new start endpoints", async () => {
    const { env, fetch } = testEnv();
    const response = await handleApplicationRoutes(
      request("/api/applications/direct", {
        method: "POST",
        headers: { Origin: "https://attacker.example" }
      }),
      env
    );

    expect(response?.status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
    expect(auth.getGoogleSession).not.toHaveBeenCalled();
  });

  it("requires a verified Google subject before proxying run actions", async () => {
    auth.getGoogleIdentity.mockResolvedValue(null);
    const { env, fetch } = testEnv();
    const response = await handleApplicationRoutes(
      request("/api/applications/known-run/retry", {
        method: "POST",
        headers: { Origin: "https://aitherpath-workinghelper.com" }
      }),
      env
    );

    expect(response?.status).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
  });
});
