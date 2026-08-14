export type HumanChallengeSignals = {
  bodyText?: string;
  title?: string;
  url?: string;
  iframeSources?: string[];
  selectorSignals?: string[];
  /** Providers whose hidden response field already contains a solved token. */
  completedProviders?: Array<"recaptcha" | "hcaptcha" | "turnstile">;
};

export type HumanChallengeDetection = {
  detected: true;
  provider:
    | "recaptcha"
    | "hcaptcha"
    | "turnstile"
    | "cloudflare"
    | "checkpoint"
    | "generic";
  reason: string;
};

const SIGNAL_PROVIDERS: Array<{
  pattern: RegExp;
  provider: HumanChallengeDetection["provider"];
  reason: string;
}> = [
  {
    pattern: /(?:google\.com\/recaptcha|g-recaptcha|grecaptcha)/i,
    provider: "recaptcha",
    reason: "Google reCAPTCHA requires manual verification."
  },
  {
    pattern: /(?:hcaptcha\.com|h-captcha|hcaptcha)/i,
    provider: "hcaptcha",
    reason: "hCaptcha requires manual verification."
  },
  {
    pattern: /(?:challenges\.cloudflare\.com|cf-turnstile|turnstile)/i,
    provider: "turnstile",
    reason: "Cloudflare Turnstile requires manual verification."
  }
];

/**
 * Detects only explicit human-verification signals. The detector intentionally
 * avoids broad words such as "secure" or "verification" on their own because
 * those are common in ordinary application copy.
 */
export function detectHumanChallenge(
  signals: HumanChallengeSignals
): HumanChallengeDetection | null {
  const completed = new Set(signals.completedProviders || []);
  const structural = [
    ...(signals.iframeSources || []),
    ...(signals.selectorSignals || [])
  ].join(" ");

  for (const signal of SIGNAL_PROVIDERS) {
    if (
      (signal.provider === "recaptcha" ||
        signal.provider === "hcaptcha" ||
        signal.provider === "turnstile") &&
      completed.has(signal.provider)
    ) {
      continue;
    }
    if (signal.pattern.test(structural)) {
      return {
        detected: true,
        provider: signal.provider,
        reason: signal.reason
      };
    }
  }
  const checkpointStructural = (signals.selectorSignals || [])
    .filter(
      (signal) => !/^\[?data-sitekey\]?$/i.test(signal) || completed.size === 0
    )
    .join(" ");
  if (
    /(?:form\[action\*="\/checkpoint\/"\]|#challenge-running|\.challenge-form|#cf-chl-widget|data-sitekey)/i.test(
      checkpointStructural
    )
  ) {
    return {
      detected: true,
      provider: "checkpoint",
      reason: "The site opened a security checkpoint that requires a person."
    };
  }

  const body = signals.bodyText || "";
  const title = signals.title || "";
  const url = signals.url || "";
  const visible = `${title}\n${body}`;

  // Solved widgets generally remain mounted and keep their explanatory copy.
  // A non-empty provider response is a stronger signal than that stale copy.
  const hasCompletedWidget = completed.size > 0;

  if (/\/checkpoint\/(?:challenge|captcha)|\/challenge-platform\//i.test(url)) {
    return {
      detected: true,
      provider: "checkpoint",
      reason: "The site opened a security checkpoint that requires a person."
    };
  }
  if (
    !hasCompletedWidget &&
    /(?:complete|solve|enter|finish)\s+(?:the\s+)?(?:captcha|recaptcha|hcaptcha)|(?:captcha|recaptcha|hcaptcha).{0,80}(?:required|failed|challenge|verification|to\s+continue)|verify\s+(?:that\s+)?you(?:'re|\s+are)?\s+(?:a\s+)?human|prove\s+you(?:'re|\s+are)?\s+(?:a\s+)?human/i.test(
      visible
    )
  ) {
    return {
      detected: true,
      provider: "generic",
      reason: "The page requires human verification."
    };
  }
  if (
    !hasCompletedWidget &&
    /(?:just a moment|checking your browser|performing security verification|security challenge|attention required).{0,160}(?:cloudflare|human|browser|security)|(?:cloudflare|security).{0,160}(?:checking your browser|security challenge|verify you are human)/is.test(
      visible
    )
  ) {
    return {
      detected: true,
      provider: "cloudflare",
      reason: "The site's security check requires manual verification."
    };
  }
  return null;
}
