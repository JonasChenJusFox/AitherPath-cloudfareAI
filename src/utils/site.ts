export const PRODUCTION_HOSTNAME = "aitherpath-workinghelper.com";
export const PRODUCTION_ORIGIN = `https://${PRODUCTION_HOSTNAME}`;
export const DEMO_APPLICATION_URL = `${PRODUCTION_ORIGIN}/demo/application-form`;

const canonicalAliases = new Set([
  `www.${PRODUCTION_HOSTNAME}`,
  "workinghelper.com",
  "www.workinghelper.com"
]);

export function redirectToCanonicalUrl(request: Request) {
  const url = new URL(request.url);
  let shouldRedirect = false;
  const isLocalhost = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(
    url.hostname
  );

  if (url.protocol === "http:" && !isLocalhost) {
    url.protocol = "https:";
    shouldRedirect = true;
  }

  if (canonicalAliases.has(url.hostname)) {
    url.hostname = PRODUCTION_HOSTNAME;
    shouldRedirect = true;
  }

  return shouldRedirect ? Response.redirect(url.toString(), 301) : null;
}
