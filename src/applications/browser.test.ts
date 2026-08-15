import { describe, expect, it } from "vitest";
import {
  assertExpectedBrowserAction,
  canShadowClick,
  classifyAction,
  detectAts,
  detectSubmissionOutcome,
  isAllowedApplicationUrl,
  isCustomScreeningField,
  resolveApplicationField,
  sameApplicationAction,
  selectApplicationPageUrl,
  shouldFillResolvedField,
  stableFieldId,
  waitingFieldFor
} from "./browser";
import { detectHumanChallenge } from "./challenge";
import type { ResolvedField } from "./types";

describe("application browser safety", () => {
  it("detects supported ATS hosts", () => {
    expect(detectAts("https://boards.greenhouse.io/acme/jobs/1")).toBe(
      "greenhouse"
    );
    expect(detectAts("https://jobs.lever.co/acme/1")).toBe("lever");
  });

  it("allows only the demo, Greenhouse, and Lever HTTPS targets", () => {
    expect(
      isAllowedApplicationUrl("https://workinghelper.com/demo/application-form")
    ).toBe(true);
    expect(isAllowedApplicationUrl("https://boards.greenhouse.io/acme/1")).toBe(
      true
    );
    expect(isAllowedApplicationUrl("https://jobs.lever.co/acme/1")).toBe(true);
    expect(isAllowedApplicationUrl("https://jobs.eu.lever.co/acme/1")).toBe(
      true
    );
    expect(
      isAllowedApplicationUrl("https://job-boards.greenhouse.io/acme/jobs/1")
    ).toBe(true);
    expect(isAllowedApplicationUrl("https://evil.lever.co/acme/1")).toBe(false);
    expect(
      isAllowedApplicationUrl("https://attacker.greenhouse.io/acme/1")
    ).toBe(false);
    expect(isAllowedApplicationUrl("https://evil.example/form")).toBe(false);
    expect(
      isAllowedApplicationUrl(
        "https://workinghelper.com.example/demo/application-form"
      )
    ).toBe(false);
    expect(isAllowedApplicationUrl("http://jobs.lever.co/acme/1")).toBe(false);
  });

  it("reconnects only to the exact or sole same-origin application tab", () => {
    expect(
      selectApplicationPageUrl(
        [
          "https://untrusted.example/form",
          "https://jobs.lever.co/acme/expected",
          "https://jobs.lever.co/acme/other"
        ],
        "https://jobs.lever.co/acme/expected",
        "https://jobs.lever.co"
      )
    ).toBe(1);
    expect(
      selectApplicationPageUrl(
        ["https://jobs.lever.co/acme/one", "https://jobs.lever.co/acme/two"],
        "https://jobs.lever.co/acme/missing",
        "https://jobs.lever.co"
      )
    ).toBe(-1);
    expect(
      selectApplicationPageUrl(
        ["about:blank", "https://boards.greenhouse.io/acme/next"],
        "https://boards.greenhouse.io/acme/previous",
        "https://boards.greenhouse.io"
      )
    ).toBe(1);
  });

  it("requires an unchanged fingerprint and exact action before clicking", () => {
    const action = {
      kind: "submit" as const,
      label: "Submit application",
      locatorHint: "#submit"
    };
    expect(sameApplicationAction(action, { ...action })).toBe(true);
    expect(() =>
      assertExpectedBrowserAction({
        submitApproved: true,
        currentFingerprint: "page-a",
        currentAction: action,
        expectedFingerprint: "page-a",
        expectedAction: action
      })
    ).not.toThrow();
    expect(() =>
      assertExpectedBrowserAction({
        submitApproved: true,
        currentFingerprint: "page-b",
        currentAction: action,
        expectedFingerprint: "page-a",
        expectedAction: action
      })
    ).toThrow(/page changed/i);
    expect(() =>
      assertExpectedBrowserAction({
        advance: true,
        currentFingerprint: "page-a",
        currentAction: { ...action, kind: "next" },
        expectedFingerprint: "page-a",
        expectedAction: action
      })
    ).toThrow(/page changed/i);
  });

  it("allows shadow navigation but never final submission", () => {
    expect(canShadowClick({ kind: "next", label: "Continue" })).toBe(true);
    expect(
      canShadowClick({ kind: "submit", label: "Submit application" })
    ).toBe(false);
  });

  it("classifies visible action labels without confusing them with form labels", () => {
    expect(
      classifyAction([
        {
          fieldId: "next",
          tag: "button",
          label: "Next",
          required: false,
          locatorHint: "#next"
        }
      ])
    ).toMatchObject({ kind: "next", locatorHint: "#next" });
    expect(
      classifyAction([
        {
          fieldId: "submit",
          tag: "input",
          type: "submit",
          label: "Submit application",
          required: false,
          locatorHint: "#submit"
        }
      ])
    ).toMatchObject({ kind: "submit", locatorHint: "#submit" });
  });

  it("does not treat cookie-consent controls as application navigation", () => {
    expect(
      classifyAction([
        {
          fieldId: "cookie",
          tag: "button",
          label: "Continue without accepting",
          required: false,
          locatorHint: "#cookie-continue"
        },
        {
          fieldId: "next",
          tag: "button",
          label: "Next",
          required: false,
          locatorHint: "#application-next"
        }
      ])
    ).toMatchObject({ kind: "next", locatorHint: "#application-next" });
    expect(
      classifyAction([
        {
          fieldId: "cookie",
          tag: "button",
          label: "Continue without accepting",
          required: false,
          locatorHint: "#cookie-continue"
        }
      ])
    ).toMatchObject({ kind: "none" });
  });

  it("keeps field ids stable when the DOM order changes", () => {
    const email = {
      tag: "input" as const,
      type: "email",
      name: "email",
      id: "candidate-email",
      label: "Email"
    };
    expect(stableFieldId(email)).toBe(stableFieldId(email));
    expect(stableFieldId(email)).not.toBe(
      stableFieldId({ ...email, id: "candidate-phone", label: "Phone" })
    );
  });

  it("pauses for required and custom screening questions with UI metadata", () => {
    const field = {
      descriptor: {
        fieldId: "field-motivation",
        tag: "textarea",
        label: "Why do you love Java?",
        required: false,
        locatorHint: "#motivation"
      },
      mapping: {
        fieldId: "field-motivation",
        canonicalKey: null,
        confidence: 0,
        requiresUser: true,
        sensitive: false,
        valueSource: "missing",
        evidence: []
      }
    } satisfies ResolvedField;
    expect(isCustomScreeningField(field)).toBe(true);
    expect(waitingFieldFor(field)).toMatchObject({
      fieldId: "field-motivation",
      canonicalKey: null,
      sensitive: false,
      question: "Why do you love Java?",
      inputType: "textarea",
      required: false
    });

    const optionalPlain = {
      ...field,
      descriptor: {
        ...field.descriptor,
        tag: "input" as const,
        label: "Middle initial"
      }
    } satisfies ResolvedField;
    expect(waitingFieldFor(optionalPlain)).toBeNull();
  });

  it("pauses when filling a required field fails", () => {
    const field = {
      descriptor: {
        fieldId: "field-email",
        tag: "input",
        type: "email",
        label: "Email",
        required: true,
        locatorHint: "#email"
      },
      mapping: {
        fieldId: "field-email",
        canonicalKey: "contact.email",
        confidence: 0.99,
        requiresUser: false,
        sensitive: false,
        valueSource: "profile",
        evidence: []
      },
      value: "candidate@example.com"
    } satisfies ResolvedField;
    expect(waitingFieldFor(field)).toBeNull();
    expect(waitingFieldFor(field, true)?.reason).toMatch(
      /could not be filled/i
    );
  });

  it("treats an explicit answer as trusted even for a low-confidence custom question", () => {
    const descriptor = {
      fieldId: "field-motivation",
      tag: "textarea" as const,
      label: "Why do you love Java?",
      required: true,
      locatorHint: "#motivation"
    };
    const mapping = {
      fieldId: descriptor.fieldId,
      canonicalKey: null,
      confidence: 0,
      requiresUser: true,
      sensitive: false,
      valueSource: "missing" as const,
      evidence: ["Custom screening question"]
    };

    const resolved = resolveApplicationField(
      descriptor,
      mapping,
      " Java is portable and has a mature ecosystem. ",
      undefined
    );

    expect(resolved).toMatchObject({
      value: "Java is portable and has a mature ecosystem.",
      mapping: {
        confidence: 1,
        requiresUser: false,
        valueSource: "saved_answer"
      }
    });
    expect(shouldFillResolvedField(resolved)).toBe(true);
    expect(isCustomScreeningField(resolved)).toBe(false);
    expect(waitingFieldFor(resolved)).toBeNull();
  });

  it("applies current answer then profile then historical-answer priority", () => {
    const descriptor = {
      fieldId: "field-school",
      tag: "input" as const,
      label: "School",
      required: true,
      locatorHint: "#school"
    };
    const mapping = {
      fieldId: descriptor.fieldId,
      canonicalKey: "education.school" as const,
      confidence: 0.94,
      requiresUser: false,
      sensitive: false,
      valueSource: "profile" as const,
      evidence: []
    };

    expect(
      resolveApplicationField(
        descriptor,
        mapping,
        "Current answer university",
        "Resume university",
        "Historical university"
      ).value
    ).toBe("Current answer university");
    expect(
      resolveApplicationField(
        descriptor,
        mapping,
        undefined,
        "Resume university",
        "Historical university"
      )
    ).toMatchObject({
      value: "Resume university",
      mapping: { valueSource: "profile" }
    });
    expect(
      resolveApplicationField(
        descriptor,
        mapping,
        undefined,
        undefined,
        "Historical university"
      )
    ).toMatchObject({
      value: "Historical university",
      mapping: { valueSource: "saved_answer" }
    });
  });

  it("auto-fills an explicitly stored sensitive profile value", () => {
    const descriptor = {
      fieldId: "field-gender",
      tag: "select" as const,
      label: "Gender identity",
      required: true,
      options: ["Woman", "Man", "Non-binary", "Prefer not to say"],
      locatorHint: "#gender"
    };
    const mapping = {
      fieldId: descriptor.fieldId,
      canonicalKey: "demographics.gender" as const,
      confidence: 0.94,
      requiresUser: true,
      sensitive: true,
      valueSource: "profile" as const,
      evidence: []
    };
    const resolved = resolveApplicationField(
      descriptor,
      mapping,
      undefined,
      "Non-binary",
      "Prefer not to say"
    );

    expect(resolved).toMatchObject({
      value: "Non-binary",
      mapping: { requiresUser: false, valueSource: "profile" }
    });
    expect(shouldFillResolvedField(resolved)).toBe(true);
    expect(waitingFieldFor(resolved)).toBeNull();
  });

  it("never auto-fills an unverified sensitive field", () => {
    const descriptor = {
      fieldId: "field-gender",
      tag: "select" as const,
      label: "Gender identity",
      required: true,
      locatorHint: "#gender"
    };
    const mapping = {
      fieldId: descriptor.fieldId,
      canonicalKey: "demographics.gender" as const,
      confidence: 0.94,
      requiresUser: true,
      sensitive: true,
      valueSource: "missing" as const,
      evidence: []
    };
    const resolved = resolveApplicationField(
      descriptor,
      mapping,
      undefined,
      undefined
    );

    expect(shouldFillResolvedField(resolved)).toBe(false);
    expect(waitingFieldFor(resolved)).toMatchObject({
      canonicalKey: "demographics.gender",
      sensitive: true
    });
  });

  it("does not accept a blank answer and still interrupts", () => {
    const descriptor = {
      fieldId: "field-motivation",
      tag: "textarea" as const,
      label: "Why do you love Java?",
      required: true,
      locatorHint: "#motivation"
    };
    const mapping = {
      fieldId: descriptor.fieldId,
      canonicalKey: null,
      confidence: 0,
      requiresUser: true,
      sensitive: false,
      valueSource: "missing" as const,
      evidence: []
    };
    const resolved = resolveApplicationField(
      descriptor,
      mapping,
      "   ",
      undefined
    );

    expect(shouldFillResolvedField(resolved)).toBe(false);
    expect(waitingFieldFor(resolved)?.fieldId).toBe(descriptor.fieldId);
  });

  it("pauses again if a confirmed answer cannot be filled", () => {
    const resolved = {
      descriptor: {
        fieldId: "field-motivation",
        tag: "textarea",
        label: "Why do you love Java?",
        required: true,
        locatorHint: "#motivation"
      },
      mapping: {
        fieldId: "field-motivation",
        canonicalKey: null,
        confidence: 1,
        requiresUser: false,
        sensitive: false,
        valueSource: "saved_answer",
        evidence: []
      },
      value: "Because it is portable."
    } satisfies ResolvedField;

    expect(waitingFieldFor(resolved)).toBeNull();
    expect(waitingFieldFor(resolved, true)?.reason).toMatch(
      /could not be filled/i
    );
  });

  it("does not claim submission without receipt evidence", () => {
    expect(
      detectSubmissionOutcome({
        bodyText: "Review your application details",
        url: "https://jobs.example/application"
      }).submissionOutcome
    ).toBe("unknown");
    expect(
      detectSubmissionOutcome({
        bodyText: "Thank you for applying. Your application was received."
      }).submissionOutcome
    ).toBe("unknown");
    expect(
      detectSubmissionOutcome({
        bodyText: "Thank you for applying. Your application was received.",
        previousUrl: "https://jobs.lever.co/example/123/apply",
        url: "https://jobs.lever.co/example/123/thanks",
        submitActionStillVisible: false
      }).submissionOutcome
    ).toBe("confirmed");
    expect(
      detectSubmissionOutcome({
        bodyText:
          "Demo application submitted. Application ID: AITHERPATH-DEMO-0001"
      }).submissionReceipt
    ).toBe("Application ID: AITHERPATH-DEMO-0001");
  });
});

describe("human verification detector", () => {
  it("detects structural CAPTCHA and Turnstile signals", () => {
    expect(
      detectHumanChallenge({
        iframeSources: ["https://www.google.com/recaptcha/api2/anchor"]
      })?.provider
    ).toBe("recaptcha");
    expect(
      detectHumanChallenge({ selectorSignals: [".cf-turnstile"] })?.provider
    ).toBe("turnstile");
    expect(
      detectHumanChallenge({
        selectorSignals: ['form[action*="/checkpoint/"]']
      })?.provider
    ).toBe("checkpoint");
  });

  it("detects visible checkpoints without broad false positives", () => {
    expect(
      detectHumanChallenge({
        bodyText: "Verify that you are human before continuing"
      })?.provider
    ).toBe("generic");
    expect(
      detectHumanChallenge({
        bodyText: "Your information is secure. Verify your email address."
      })
    ).toBeNull();
  });

  it("does not keep pausing after a widget has a solved response", () => {
    expect(
      detectHumanChallenge({
        bodyText: "Verify that you are human",
        selectorSignals: [".g-recaptcha"],
        completedProviders: ["recaptcha"]
      })
    ).toBeNull();
    expect(
      detectHumanChallenge({
        bodyText: "Verify that you are human",
        selectorSignals: ["[data-sitekey]"],
        completedProviders: ["recaptcha"]
      })
    ).toBeNull();
  });

  it("ignores passive reCAPTCHA legal notices on Lever forms", () => {
    expect(
      detectHumanChallenge({
        bodyText:
          "Apply for this job. This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply."
      })
    ).toBeNull();
    expect(
      detectHumanChallenge({
        bodyText: "Complete the CAPTCHA to continue."
      })?.provider
    ).toBe("generic");
  });
});
