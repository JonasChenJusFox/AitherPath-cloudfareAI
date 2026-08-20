import { beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  acquire: vi.fn(),
  connect: vi.fn(),
  sessions: vi.fn()
}));

vi.mock("@cloudflare/playwright", () => ({
  ...runtime,
  chromium: { connectOverCDP: vi.fn() },
  endpointURLString: vi.fn(() => "https://browser.invalid")
}));

import {
  acquireApplicationBrowserSession,
  releaseApplicationBrowserSession
} from "./browser";

const env = { BROWSER: { fetch: vi.fn() } } as unknown as Env;

function connectedBrowser(send: ReturnType<typeof vi.fn>) {
  return {
    newBrowserCDPSession: vi.fn(async () => ({ send })),
    close: vi.fn(async () => undefined)
  };
}

describe("application Browser Run lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("acquires a ten-minute session without attaching to it", async () => {
    runtime.acquire.mockResolvedValue({ sessionId: "session-1" });

    await expect(acquireApplicationBrowserSession(env)).resolves.toBe(
      "session-1"
    );
    expect(runtime.acquire).toHaveBeenCalledWith(env.BROWSER, {
      keep_alive: 600_000
    });
    expect(runtime.connect).not.toHaveBeenCalled();
  });

  it("sends Browser.close instead of merely disconnecting", async () => {
    const send = vi.fn(async () => ({}));
    const browser = connectedBrowser(send);
    runtime.connect.mockResolvedValue(browser);

    await expect(
      releaseApplicationBrowserSession(env, "session-1")
    ).resolves.toBe(true);
    expect(send).toHaveBeenCalledWith("Browser.close");
    expect(browser.close).toHaveBeenCalledOnce();
    expect(runtime.sessions).not.toHaveBeenCalled();
  });

  it("treats a close-time disconnect as success only after provider verification", async () => {
    const send = vi.fn(async () => {
      throw new Error("Target closed before the CDP response arrived");
    });
    runtime.connect.mockResolvedValue(connectedBrowser(send));
    runtime.sessions.mockResolvedValue([]);

    await expect(
      releaseApplicationBrowserSession(env, "session-1")
    ).resolves.toBe(true);
    expect(runtime.sessions).toHaveBeenCalledWith(env.BROWSER);
  });

  it("fails cleanup while the provider still reports the session active", async () => {
    const closeError = new Error("Browser.close failed");
    const send = vi.fn(async () => {
      throw closeError;
    });
    runtime.connect.mockResolvedValue(connectedBrowser(send));
    runtime.sessions.mockResolvedValue([{ sessionId: "session-1" }]);

    await expect(
      releaseApplicationBrowserSession(env, "session-1")
    ).rejects.toBe(closeError);
  });
});
