import { getGoogleIdentity } from "../auth/googleOAuth";
import { appendCookies, getGoogleSession } from "../auth/googleSession";
import {
  ApiError,
  errorJson,
  getRequestId,
  normalizeError
} from "../utils/api";

type ApplicationRoute = {
  runId: string | null;
  action:
    | "demo"
    | "answer-draft"
    | "answers"
    | "approve"
    | "cancel"
    | "takeover"
    | "takeover-complete"
    | "retry"
    | null;
  entrypoint: "collection" | "direct" | "recommended" | null;
};

function applicationPath(pathname: string): ApplicationRoute | null {
  if (pathname === "/api/applications") {
    return { runId: null, action: null, entrypoint: "collection" };
  }
  if (pathname === "/api/applications/demo") {
    return { runId: null, action: "demo", entrypoint: null };
  }
  if (pathname === "/api/applications/direct") {
    return { runId: null, action: null, entrypoint: "direct" };
  }
  if (pathname === "/api/applications/recommended") {
    return { runId: null, action: null, entrypoint: "recommended" };
  }
  const match = pathname.match(
    /^\/api\/applications\/([^/]+)(?:\/(answer-draft|answers|approve|cancel|takeover|takeover-complete|retry))?$/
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
        action: (match[2] as ApplicationRoute["action"]) || null,
        entrypoint: null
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
    if (route.entrypoint === "collection" && request.method !== "GET") {
      throw new ApiError(
        "VALIDATION_ERROR",
        "Start an application through the direct or recommended endpoint.",
        405
      );
    }
    if (
      (route.entrypoint === "direct" || route.entrypoint === "recommended") &&
      request.method !== "POST"
    ) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "Application start endpoints require POST.",
        405
      );
    }
    if (route.entrypoint === "direct" || route.entrypoint === "recommended") {
      // The UI starts both paths by sending an explicit chat message. Only the
      // Agent's internal tool call has trusted latest-user-message context.
      // A public POST body cannot prove user intent, so never proxy it into the
      // application Durable Object as an authorization decision.
      throw new ApiError(
        "VALIDATION_ERROR",
        "Start this application from the Apply action in the authenticated Agent chat.",
        405
      );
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
