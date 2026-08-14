import { getGoogleIdentity } from "../auth/googleOAuth";
import { appendCookies, getGoogleSession } from "../auth/googleSession";
import {
  ApiError,
  errorJson,
  getRequestId,
  normalizeError
} from "../utils/api";

function applicationPath(pathname: string) {
  if (pathname === "/api/applications/demo") {
    return { runId: null, action: "demo" as const };
  }
  const match = pathname.match(
    /^\/api\/applications(?:\/([^/]+))?(?:\/(answers|approve|cancel|takeover|takeover-complete|retry))?$/
  );
  let runId: string | null = null;
  if (match?.[1]) {
    try {
      runId = decodeURIComponent(match[1]);
    } catch {
      throw new ApiError(
        "VALIDATION_ERROR",
        "The application run ID is malformed.",
        400
      );
    }
  }
  return match
    ? {
        runId,
        action: match[2] || null
      }
    : null;
}

export async function handleApplicationRoutes(request: Request, env: Env) {
  const url = new URL(request.url);
  if (
    url.pathname !== "/api/applications" &&
    !url.pathname.startsWith("/api/applications/")
  ) {
    return null;
  }

  try {
    const route = applicationPath(url.pathname);
    if (!route) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "Unsupported application route.",
        404
      );
    }
    if (request.method !== "GET") {
      const origin = request.headers.get("Origin");
      if (origin && origin !== url.origin) {
        throw new ApiError(
          "AUTHENTICATION_REQUIRED",
          "Cross-origin application changes are not allowed.",
          403
        );
      }
    }
    const session = await getGoogleSession(request, env);
    if (!session) {
      throw new ApiError(
        "AUTHENTICATION_REQUIRED",
        "Log in with Google before starting an application.",
        401
      );
    }
    const identity = await getGoogleIdentity(session.accessToken).catch(
      () => null
    );
    if (!identity?.sub) {
      throw new ApiError(
        "AUTHENTICATION_REQUIRED",
        "The stable Google account identity could not be verified. Please log in again before managing applications.",
        401
      );
    }
    const owner = `resume:google:${identity.sub}`;
    const agent = env.ChatAgent.get(env.ChatAgent.idFromName(owner));
    const internalUrl = new URL(request.url);
    internalUrl.pathname =
      route.action === "demo"
        ? "/internal/applications/demo"
        : route.runId
          ? `/internal/applications/${encodeURIComponent(route.runId)}${
              route.action ? `/${route.action}` : ""
            }`
          : "/internal/applications";
    // Do not forward browser cookies or OAuth headers to the storage Durable
    // Object. It needs only the application payload and the internal marker.
    const headers = new Headers();
    const contentType = request.headers.get("Content-Type");
    if (contentType) headers.set("Content-Type", contentType);
    headers.set("X-WorkingHelper-Internal", "applications");
    const response = await agent.fetch(
      new Request(internalUrl, {
        method: request.method,
        headers,
        body: request.method === "GET" ? null : request.body
      })
    );
    return appendCookies(response, session.cookies);
  } catch (error) {
    return errorJson(normalizeError(error), getRequestId(request));
  }
}
