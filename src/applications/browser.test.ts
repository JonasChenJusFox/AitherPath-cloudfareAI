import { describe, expect, it, vi } from "vitest";
import {
  MAX_DISCOVERED_APPLICATION_CONTROLS,
  MAX_DISCOVERED_OPTION_PREVIEW,
  OFFER_DEADLINE_PRESENCE_ANSWER_ID,
  assertExpectedBrowserAction,
  canShadowClick,
  classifyAction,
  controlledListboxSelector,
  controlFailureCode,
  countRepeatableItems,
  currentRunAnswerForDescriptor,
  detectAts,
  detectSubmissionOutcome,
  descriptorHasObservedValue,
  descriptorControlKind,
  expectedCheckStateForField,
  isAllowedApplicationUrl,
  isCustomScreeningField,
  nativeSelectOptionArgument,
  nextRepeatableAction,
  normalizeResolvedNativeRadioGroups,
  normalizeResolvedConditionalCheckboxGroups,
  normalizeResolvedNativeCheckboxGroups,
  planCustomOptionInteraction,
  profileValueForDescriptor,
  repeatIndexesInDomOrder,
  repeatableSectionsFromFields,
  requiresCurrentRunConditionalAnswer,
  resolveApplicationField,
  resolvedFieldNeedsMutation,
  resolvedFieldsInFillOrder,
  sameApplicationAction,
  scopeRepeatableAction,
  selectApplicationPageUrl,
  setNativeCheckedWithFallback,
  shouldApplyResolvedField,
  shouldFillResolvedField,
  shouldRequireControlTakeover,
  shouldRequestSiteRejectedCorrection,
  shouldRetryControlFailure,
  stableFieldId,
  structuralFingerprintFields,
  waitingFieldFor,
  waitingFieldsForResolvedFields
} from "./browser";
import { detectHumanChallenge } from "./challenge";
import type {
  ApplicantProfile,
  FormFieldDescriptor,
  ResolvedField
} from "./types";

const repeatableProfile = {
  identity: {},
  contact: {},
  links: {},
  education: {},
  work: {},
  preferences: {},
  demographics: {},
  resume: {
    naturalLanguages: [{ name: "Vietnamese" }],
    skills: [{ name: "TypeScript" }, { name: "Cloudflare Workers" }],
    projects: [],
    education: [
      { school: "First University", degree: "BS" },
      { school: "Second University", degree: "MS" }
    ],
    experience: [
      {
        company: "First Company",
        title: "Engineer I",
        description: "First role",
        technologies: []
      },
      {
        company: "Second Company",
        title: "Engineer II",
        description: "Second role",
        technologies: [],
        startDate: "2024-01",
        endDate: "2025-06"
      }
    ]
  }
} satisfies ApplicantProfile;

describe("application browser safety", () => {
  it("keeps long forms while bounding each select preview", () => {
    expect(MAX_DISCOVERED_APPLICATION_CONTROLS).toBe(400);
    expect(MAX_DISCOVERED_OPTION_PREVIEW).toBe(80);
  });

  it("forces an exact native checkbox only after normal actionability fails", async () => {
    const setChecked = vi
      .fn()
      .mockRejectedValueOnce(new Error("intercepted"))
      .mockResolvedValueOnce(undefined);

    await setNativeCheckedWithFallback({ setChecked }, true);

    expect(setChecked).toHaveBeenNthCalledWith(1, true);
    expect(setChecked).toHaveBeenNthCalledWith(2, true, { force: true });
  });

  it("resolves a language matrix checkbox without creating a HITL question", () => {
    const descriptor = {
      fieldId: "language-vie",
      tag: "input" as const,
      type: "checkbox",
      controlKind: "checkbox" as const,
      label: "Vietnamese (VIE)",
      questionText: "Language Skill(s) (Check all that apply)",
      nearbyText: "Vietnamese (VIE)",
      required: true,
      locatorHint: "#language-vie"
    };
    const mapping = {
      fieldId: descriptor.fieldId,
      canonicalKey: null,
      confidence: 0.99,
      requiresUser: false,
      sensitive: false,
      valueSource: "profile" as const,
      evidence: ["language matrix"]
    };
    const resolved = resolveApplicationField(
      descriptor,
      mapping,
      undefined,
      profileValueForDescriptor(repeatableProfile, null, descriptor)
    );

    expect(resolved.value).toBe("Yes");
    expect(shouldFillResolvedField(resolved)).toBe(true);
    expect(waitingFieldFor(resolved)).toBeNull();
    expect(
      expectedCheckStateForField("checkbox", descriptor, resolved.value!)
    ).toMatchObject({ checked: true, reason: "boolean-value" });
  });

  it("keeps stable IDs but invalidates approval structure when a question is added", () => {
    const descriptor = {
      fieldId: "language-vie",
      tag: "input" as const,
      type: "checkbox",
      name: "cards[test][field0]",
      label: "Vietnamese (VIE)",
      required: true,
      locatorHint: "input[name='cards[test][field0]']"
    };
    const descriptorWithQuestionText = {
      ...descriptor,
      questionText: "Language Skill(s) (Check all that apply)"
    };

    expect(stableFieldId(descriptor)).toBe(
      stableFieldId(descriptorWithQuestionText)
    );
    expect(structuralFingerprintFields([descriptor])).not.toEqual(
      structuralFingerprintFields([descriptorWithQuestionText])
    );
  });

  it("normalizes question text before binding it to approval structure", () => {
    const descriptor: FormFieldDescriptor = {
      fieldId: "project",
      tag: "textarea",
      name: "cards[test][field1]",
      questionText: "Describe your MOST impactful project.",
      required: true,
      locatorHint: 'textarea[name="cards[test][field1]"]'
    };

    expect(
      structuralFingerprintFields([
        {
          ...descriptor,
          questionText: "  describe   your most impactful project.  "
        }
      ])
    ).toEqual(structuralFingerprintFields([descriptor]));
    expect(
      structuralFingerprintFields([
        { ...descriptor, questionText: "Describe a different project." }
      ])
    ).not.toEqual(structuralFingerprintFields([descriptor]));
  });

  it("shows a Lever question instead of its raw cards field name", () => {
    const questionText = "Preferred Name | What would you like us to call you?";
    const descriptor: FormFieldDescriptor = {
      fieldId: "preferred-name",
      tag: "input",
      type: "text",
      name: "cards[a69a985a-eae9-4c14-90fb-b5a4b891523e][field1]",
      questionText,
      placeholder: "Type your response",
      required: true,
      locatorHint:
        'input[name="cards[a69a985a-eae9-4c14-90fb-b5a4b891523e][field1]"]'
    };
    const resolved = resolveApplicationField(
      descriptor,
      {
        fieldId: descriptor.fieldId,
        canonicalKey: null,
        confidence: 0,
        requiresUser: true,
        sensitive: false,
        valueSource: "missing",
        evidence: ["No safe mapping"]
      },
      undefined,
      undefined
    );

    const waiting = waitingFieldFor(resolved);
    expect(waiting?.label).toBe(questionText);
    expect(waiting?.question).toContain(questionText);
    expect(JSON.stringify(waiting)).not.toContain("cards[");
  });

  it("detects supported ATS hosts", () => {
    expect(detectAts("https://boards.greenhouse.io/acme/jobs/1")).toBe(
      "greenhouse"
    );
    expect(detectAts("https://jobs.lever.co/acme/1")).toBe("lever");
  });

  it("allows only the demo, Greenhouse, and Lever HTTPS targets", () => {
    expect(
      isAllowedApplicationUrl(
        "https://aitherpath-workinghelper.com/demo/application-form"
      )
    ).toBe(true);
    expect(
      isAllowedApplicationUrl("https://aitherpath-workinghelper.com/other-page")
    ).toBe(false);
    expect(
      isAllowedApplicationUrl(
        "http://aitherpath-workinghelper.com/demo/application-form"
      )
    ).toBe(false);
    expect(
      isAllowedApplicationUrl(
        "https://aitherpath-workinghelper.com:8443/demo/application-form"
      )
    ).toBe(false);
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
        "https://aitherpath-workinghelper.com.example/demo/application-form"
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
      canShadowClick({
        kind: "add_repeat",
        label: "Add another experience",
        repeatKind: "experience",
        expectedCountBefore: 1,
        expectedCount: 2,
        operationKey: "repeat-experience:add:1:2"
      })
    ).toBe(true);
    expect(
      canShadowClick({ kind: "submit", label: "Submit application" })
    ).toBe(false);
  });

  it("preserves ARIA widget semantics when the host element is a button", () => {
    expect(
      descriptorControlKind({
        tag: "button",
        role: "combobox",
        ariaHasPopup: "listbox",
        multiple: true
      })
    ).toBe("multiselect");
    expect(descriptorControlKind({ tag: "other", role: "button" })).toBe(
      "button"
    );
    expect(controlledListboxSelector("skills-listbox")).toBe(
      '[id="skills-listbox"]'
    );
    expect(controlledListboxSelector()).toBe('[role="listbox"]');
  });

  it("keeps custom option selection idempotent when an option is already selected", () => {
    expect(
      planCustomOptionInteraction("TypeScript", [
        { label: "Java", selected: false },
        { label: "TypeScript", selected: true }
      ])
    ).toEqual({ index: 1, label: "TypeScript", shouldClick: false });
    expect(
      planCustomOptionInteraction("Java", [
        { label: "Java", selected: false },
        { label: "TypeScript", selected: true }
      ])
    ).toEqual({ index: 0, label: "Java", shouldClick: true });
  });

  it("skips controls whose verified live state already matches the answer", () => {
    const mapping = {
      fieldId: "city",
      canonicalKey: "contact.city" as const,
      confidence: 1,
      requiresUser: false,
      sensitive: false,
      valueSource: "profile" as const,
      evidence: []
    };
    const resolved = resolveApplicationField(
      {
        fieldId: "city",
        tag: "input",
        type: "text",
        controlKind: "text",
        label: "City",
        currentValue: "New York",
        required: true,
        locatorHint: "#city"
      },
      mapping,
      undefined,
      "New York"
    );

    expect(resolvedFieldNeedsMutation(resolved)).toBe(false);
    expect(
      resolvedFieldNeedsMutation({
        ...resolved,
        descriptor: { ...resolved.descriptor, currentValue: "Boston" }
      })
    ).toBe(true);

    const checked = resolveApplicationField(
      {
        fieldId: "consent",
        tag: "input",
        type: "checkbox",
        controlKind: "checkbox",
        label: "I agree",
        checked: true,
        required: false,
        locatorHint: "#consent"
      },
      { ...mapping, fieldId: "consent", canonicalKey: null },
      "Yes",
      undefined
    );
    expect(resolvedFieldNeedsMutation(checked)).toBe(false);
    expect(descriptorHasObservedValue(checked.descriptor)).toBe(true);
  });

  it("uses total option count when a large select preview is compacted", () => {
    const descriptor: FormFieldDescriptor = {
      fieldId: "school",
      tag: "select",
      controlKind: "native_select",
      label: "University",
      options: Array.from({ length: 80 }, (_, index) => `School ${index}`),
      optionCount: 90,
      optionsTruncated: true,
      required: true,
      locatorHint: "#school"
    };
    const field = resolveApplicationField(
      descriptor,
      {
        fieldId: descriptor.fieldId,
        canonicalKey: "education.school",
        confidence: 0,
        requiresUser: true,
        sensitive: false,
        valueSource: "missing",
        evidence: []
      },
      undefined,
      undefined
    );

    expect(waitingFieldFor(field)).toMatchObject({
      inputType: "text",
      options: undefined
    });
  });

  it("asks for correction instead of reapplying a site-rejected address", () => {
    const descriptor: FormFieldDescriptor = {
      fieldId: "postal",
      tag: "input",
      type: "text",
      controlKind: "text",
      label: "Postal code",
      currentValue: "ABCDE",
      ariaInvalid: true,
      required: true,
      locatorHint: "#postal"
    };
    const mapping = {
      fieldId: "postal",
      canonicalKey: "contact.postalCode" as const,
      confidence: 1,
      requiresUser: false,
      sensitive: false,
      valueSource: "profile" as const,
      evidence: []
    };
    const field = resolveApplicationField(
      descriptor,
      mapping,
      undefined,
      "ABCDE"
    );

    expect(descriptorHasObservedValue(field.descriptor)).toBe(true);
    expect(shouldRequestSiteRejectedCorrection(field)).toBe(true);
    expect(waitingFieldFor(field, true)?.reason).toMatch(/rejected/i);

    const corrected = resolveApplicationField(
      descriptor,
      mapping,
      "10001",
      "ABCDE"
    );
    expect(resolvedFieldNeedsMutation(corrected)).toBe(true);
    expect(shouldRequestSiteRejectedCorrection(corrected)).toBe(false);
  });

  it("retries transient control failures but asks for deterministic corrections", () => {
    expect(
      controlFailureCode(
        new Error("locator.selectOption: Timeout 30000ms exceeded")
      )
    ).toBe("CONTROL_INTERACTION_FAILED");
    expect(
      controlFailureCode(
        new Error('[role="option"] was detached from the document')
      )
    ).toBe("CONTROL_INTERACTION_FAILED");
    expect(
      controlFailureCode(
        new Error("No unambiguous option matched the saved answer.")
      )
    ).toBe("OPTION_MATCH_FAILED");
    expect(shouldRetryControlFailure("CONTROL_INTERACTION_FAILED")).toBe(true);
    expect(shouldRetryControlFailure("CONTROL_VERIFICATION_FAILED")).toBe(true);
    expect(shouldRetryControlFailure("OPTION_MATCH_FAILED")).toBe(false);
    expect(shouldRetryControlFailure("DATE_VALUE_INVALID")).toBe(false);
    expect(shouldRetryControlFailure("CONTROL_NOT_INTERACTABLE")).toBe(false);
    expect(shouldRetryControlFailure("RESUME_FILE_UNAVAILABLE")).toBe(false);
    expect(shouldRetryControlFailure("CONTROL_UNSUPPORTED")).toBe(false);
    expect(shouldRequireControlTakeover("CONTROL_UNSUPPORTED")).toBe(true);
    expect(shouldRequireControlTakeover("RESUME_FILE_UNAVAILABLE")).toBe(true);
    expect(shouldRequireControlTakeover("CONTROL_INTERACTION_FAILED")).toBe(
      false
    );
  });

  it("ignores inactive disabled conditional controls", () => {
    const field = resolveApplicationField(
      {
        fieldId: "conditional-date",
        tag: "input",
        type: "date",
        controlKind: "date",
        label: "Deadline",
        disabled: true,
        required: true,
        locatorHint: "#conditional-date"
      },
      {
        fieldId: "conditional-date",
        canonicalKey: null,
        confidence: 0,
        requiresUser: true,
        sensitive: false,
        valueSource: "missing",
        evidence: []
      },
      undefined,
      undefined
    );

    expect(waitingFieldFor(field)).toBeNull();
  });

  it("passes one native option for single select and an array for multiselect", () => {
    const options = [{ value: "remote" }, { value: "hybrid" }];
    expect(nativeSelectOptionArgument(options, false)).toEqual({
      value: "remote"
    });
    expect(nativeSelectOptionArgument(options, true)).toEqual(options);
  });

  it("normalizes one-based repeat suffixes to zero-based DOM item order", () => {
    expect(
      repeatIndexesInDomOrder([
        {
          repeatKind: "experience",
          repeatItemRef: "experience-item-1",
          controlKind: "text"
        },
        {
          repeatKind: "experience",
          repeatItemRef: "experience-item-1",
          controlKind: "date"
        },
        {
          repeatKind: "experience",
          repeatItemRef: "experience-item-2",
          controlKind: "text"
        },
        {
          repeatKind: "education",
          repeatItemRef: "education-item-1",
          controlKind: "text"
        }
      ])
    ).toEqual([0, 0, 1, 0]);
  });

  it("excludes runtime answer sentinels from identity and fingerprint material", () => {
    const sentinel = "SECRET_APPLICANT_ANSWER_9417";
    const base = {
      fieldId: "work-mode",
      tag: "button" as const,
      role: "combobox",
      controlKind: "combobox" as const,
      type: "button",
      name: "work-mode",
      id: "work-mode",
      label: "Preferred work arrangement",
      ariaLabel: "Preferred work arrangement",
      placeholder: "Select an arrangement",
      sectionHeading: "Preferences",
      required: true,
      locatorHint: "#work-mode"
    };
    const withRuntimeState: FormFieldDescriptor = {
      ...base,
      currentValue: sentinel,
      selectedValues: [sentinel],
      nearbyText: sentinel,
      checked: true,
      optionDetails: [{ label: "Remote", selected: true }]
    };

    expect(stableFieldId(base)).toBe(stableFieldId(withRuntimeState));
    expect(
      JSON.stringify(structuralFingerprintFields([withRuntimeState]))
    ).not.toContain(sentinel);
  });

  it("checks only the radio option that matches a boolean-like answer", () => {
    const yes = {
      label: "Yes",
      currentValue: "yes"
    };
    const no = {
      label: "No",
      currentValue: "no"
    };

    expect(expectedCheckStateForField("radio", yes, "Yes")).toMatchObject({
      checked: true,
      reason: "option-match"
    });
    expect(expectedCheckStateForField("radio", no, "Yes")).toMatchObject({
      checked: false,
      reason: "option-mismatch"
    });
    expect(
      expectedCheckStateForField("checkbox", { label: "I agree" }, "Yes")
    ).toMatchObject({ checked: true, reason: "boolean-value" });
  });

  it("presents one HITL question for a native Lever radio group", () => {
    const questionText =
      "Are you legally authorized to work in the country for which you are applying?";
    const descriptors = ["Yes", "No"].map(
      (option, index) =>
        ({
          fieldId: `authorization-${option.toLowerCase()}`,
          tag: "input",
          type: "radio",
          controlKind: "radio",
          name: "cards[authorization][field0]",
          label: option,
          questionText,
          currentValue: option,
          required: true,
          locatorHint: 'input[name="cards[authorization][field0]"]',
          locatorIndex: index
        }) satisfies FormFieldDescriptor
    );
    const fields = descriptors.map((descriptor) =>
      resolveApplicationField(
        descriptor,
        {
          fieldId: descriptor.fieldId,
          canonicalKey: "work.authorization",
          confidence: 0.94,
          requiresUser: true,
          sensitive: true,
          valueSource: "profile",
          evidence: ["work authorization question"]
        },
        undefined,
        undefined
      )
    );

    expect(waitingFieldsForResolvedFields(fields)).toEqual([
      expect.objectContaining({
        fieldId: expect.stringMatching(/^radio-group-/),
        label: questionText,
        question: questionText,
        inputType: "radio",
        options: ["Yes", "No"],
        canonicalKey: "work.authorization",
        answerScope: "radio_group",
        sensitive: true,
        required: true
      })
    ]);
  });

  it("does not apply a legacy global profile scalar to a prompt-bound radio group", () => {
    const profile = {
      ...repeatableProfile,
      work: { authorization: "No" }
    } satisfies ApplicantProfile;
    const radio = {
      fieldId: "authorization-yes",
      tag: "input",
      type: "radio",
      controlKind: "radio",
      name: "cards[authorization][field0]",
      label: "Yes",
      sectionHeading: "United States",
      questionText: "Are you authorized to work?",
      currentValue: "Yes",
      required: true,
      locatorHint: 'input[name="cards[authorization][field0]"]'
    } satisfies FormFieldDescriptor;

    expect(
      profileValueForDescriptor(profile, "work.authorization", radio)
    ).toBeUndefined();
    expect(
      profileValueForDescriptor(profile, "work.authorization", {
        ...radio,
        tag: "select",
        type: undefined,
        controlKind: "native_select"
      })
    ).toBe("No");
  });

  it("propagates one current-run radio answer and selects only its option", () => {
    const questionText = "Are you legally authorized to work?";
    const descriptors = ["Yes", "No"].map(
      (option, index) =>
        ({
          fieldId: `authorization-${option.toLowerCase()}`,
          tag: "input",
          type: "radio",
          controlKind: "radio",
          name: "cards[authorization][field0]",
          label: option,
          questionText,
          currentValue: option,
          required: true,
          locatorHint: 'input[name="cards[authorization][field0]"]',
          locatorIndex: index
        }) satisfies FormFieldDescriptor
    );
    const unanswered = descriptors.map((descriptor) =>
      resolveApplicationField(
        descriptor,
        {
          fieldId: descriptor.fieldId,
          canonicalKey: "work.authorization",
          confidence: 0.94,
          requiresUser: true,
          sensitive: true,
          valueSource: "profile",
          evidence: ["work authorization question"]
        },
        undefined,
        undefined
      )
    );
    const groupFieldId = waitingFieldsForResolvedFields(unanswered)[0].fieldId;
    const answers = { [groupFieldId]: "No" };
    const fields = normalizeResolvedNativeRadioGroups(
      descriptors.map((descriptor) =>
        resolveApplicationField(
          descriptor,
          {
            fieldId: descriptor.fieldId,
            canonicalKey: "work.authorization",
            confidence: 0.94,
            requiresUser: true,
            sensitive: true,
            valueSource: "profile",
            evidence: ["work authorization question"]
          },
          currentRunAnswerForDescriptor(descriptor, answers),
          undefined
        )
      )
    );

    expect(fields.map((field) => field.value)).toEqual(["No", "No"]);
    expect(fields.every(shouldFillResolvedField)).toBe(true);
    expect(waitingFieldsForResolvedFields(fields)).toEqual([]);
    expect(
      fields.map(
        (field) =>
          expectedCheckStateForField("radio", field.descriptor, field.value!)
            .checked
      )
    ).toEqual([false, true]);
    expect(
      resolvedFieldsInFillOrder(fields).map((field) => field.descriptor.fieldId)
    ).toEqual(["authorization-no", "authorization-yes"]);
  });

  it("asks offer dates only after Yes and keeps a separate confirmation checkbox", () => {
    const offerQuestion =
      "Do you have any, or anticipate any upcoming offer deadlines?";
    const dateQuestion = "If so, what are the dates?";
    const confirmationQuestion =
      "The FDSE and SWE roles have different applications. Please confirm that your answer above matches the role you are applying for.";
    const descriptors: FormFieldDescriptor[] = [
      ...["Yes", "No"].map((option, index) => ({
        fieldId: `offer-${option.toLowerCase()}`,
        tag: "input" as const,
        type: "radio",
        controlKind: "radio" as const,
        name: "cards[offer][field0]",
        label: option,
        questionText: offerQuestion,
        currentValue: option,
        required: true,
        locatorHint: 'input[name="cards[offer][field0]"]',
        locatorIndex: index
      })),
      ...["August 1 - August 15", "August 16 - August 31"].map(
        (option, index) => ({
          fieldId: `offer-date-${index}`,
          tag: "input" as const,
          type: "checkbox",
          controlKind: "checkbox" as const,
          name: "cards[offer][field1][]",
          label: option,
          questionText: dateQuestion,
          currentValue: option,
          required: true,
          locatorHint: 'input[name="cards[offer][field1][]"]',
          locatorIndex: index
        })
      ),
      {
        fieldId: "role-confirmation",
        tag: "input",
        type: "checkbox",
        controlKind: "checkbox",
        name: "cards[role][field0]",
        label: "Yes",
        questionText: confirmationQuestion,
        currentValue: "Yes",
        // Lever can enforce this in application logic without a native
        // required attribute, so semantic extraction must still keep it.
        required: false,
        locatorHint: 'input[name="cards[role][field0]"]'
      }
    ];
    const mappingFor = (descriptor: FormFieldDescriptor) => ({
      fieldId: descriptor.fieldId,
      canonicalKey: null,
      confidence: 0,
      requiresUser: true,
      sensitive: false,
      valueSource: "missing" as const,
      evidence: []
    });
    const resolveWith = (answers: Record<string, string>) =>
      normalizeResolvedConditionalCheckboxGroups(
        normalizeResolvedNativeRadioGroups(
          descriptors.map((descriptor) =>
            resolveApplicationField(
              descriptor,
              mappingFor(descriptor),
              currentRunAnswerForDescriptor(descriptor, answers),
              undefined
            )
          )
        )
      );

    const initial = resolveWith({});
    expect(requiresCurrentRunConditionalAnswer(descriptors[2])).toBe(true);
    expect(requiresCurrentRunConditionalAnswer(descriptors[0])).toBe(false);
    expect(
      currentRunAnswerForDescriptor(descriptors[2], {
        [descriptors[2].fieldId]: "Yes"
      })
    ).toBeUndefined();
    const initialWaiting = waitingFieldsForResolvedFields(initial);
    expect(initialWaiting.map((field) => field.label)).toEqual([
      offerQuestion,
      confirmationQuestion
    ]);
    const offerFieldId = initialWaiting[0].fieldId;
    expect(offerFieldId).toBe(OFFER_DEADLINE_PRESENCE_ANSWER_ID);

    const answeredNo = resolveWith({ [offerFieldId]: "No" });
    expect(
      waitingFieldsForResolvedFields(answeredNo).map((field) => field.label)
    ).toEqual([confirmationQuestion]);
    expect(
      answeredNo
        .filter(shouldApplyResolvedField)
        .map((field) => field.descriptor.fieldId)
    ).toEqual(["offer-no"]);
    expect(
      currentRunAnswerForDescriptor(
        {
          ...descriptors[0],
          name: "cards[rerendered-offer][field0]",
          questionText: `${offerQuestion} *`
        },
        { [OFFER_DEADLINE_PRESENCE_ANSWER_ID]: "No" }
      )
    ).toBe("No");

    const answeredYes = resolveWith({ [offerFieldId]: "Yes" });
    const yesWaiting = waitingFieldsForResolvedFields(answeredYes);
    expect(yesWaiting.map((field) => field.label)).toEqual([
      dateQuestion,
      confirmationQuestion
    ]);
    expect(yesWaiting[0]).toMatchObject({
      fieldId: expect.stringMatching(/^checkbox-group-/),
      answerScope: "conditional_group",
      inputType: "multiselect",
      options: ["August 1 - August 15", "August 16 - August 31"],
      required: true
    });

    const completedDates = resolveWith({
      [offerFieldId]: "Yes",
      [yesWaiting[0].fieldId]: JSON.stringify(["August 16 - August 31"])
    });
    expect(completedDates.slice(2, 4).map((field) => field.value)).toEqual([
      "No",
      "August 16 - August 31"
    ]);
    expect(
      waitingFieldsForResolvedFields(completedDates).map((field) => field.label)
    ).toEqual([confirmationQuestion]);
  });

  it("extracts and fills a prompt-bound professional checkbox group", () => {
    const question =
      "What are your preferred Palantir product(s)? Please pick 1-2.";
    const descriptors = ["Foundry", "Gotham", "Apollo"].map(
      (label, index) =>
        ({
          fieldId: `product-${index}`,
          tag: "input",
          type: "checkbox",
          controlKind: "checkbox",
          name: "cards[products][field0][]",
          label,
          questionText: question,
          currentValue: label,
          required: false,
          locatorHint: 'input[name="cards[products][field0][]"]',
          locatorIndex: index
        }) satisfies FormFieldDescriptor
    );
    const resolveWith = (answers: Record<string, string>) =>
      normalizeResolvedNativeCheckboxGroups(
        descriptors.map((descriptor) =>
          resolveApplicationField(
            descriptor,
            {
              fieldId: descriptor.fieldId,
              canonicalKey: null,
              confidence: 0,
              requiresUser: true,
              sensitive: false,
              valueSource: "missing",
              evidence: []
            },
            currentRunAnswerForDescriptor(descriptor, answers),
            undefined
          )
        )
      );

    const waiting = waitingFieldsForResolvedFields(resolveWith({}));
    expect(waiting).toEqual([
      expect.objectContaining({
        fieldId: expect.stringMatching(/^checkbox-group-/),
        label: question,
        answerScope: "checkbox_group",
        inputType: "multiselect",
        options: ["Foundry", "Gotham", "Apollo"],
        aiAutoEligible: true,
        required: true
      })
    ]);
    const completed = resolveWith({
      [waiting[0].fieldId]: JSON.stringify(["Foundry", "Apollo"])
    });
    expect(completed.map((field) => field.value)).toEqual([
      "Foundry",
      "No",
      "Apollo"
    ]);
    expect(waitingFieldsForResolvedFields(completed)).toEqual([]);
  });

  it("does not reuse a grouped radio answer after its shared prompt changes", () => {
    const descriptor = {
      fieldId: "stable-option-id",
      tag: "input",
      type: "radio",
      controlKind: "radio",
      name: "cards[legal][field0]",
      label: "Yes",
      currentValue: "Yes",
      required: true,
      locatorHint: 'input[name="cards[legal][field0]"]'
    } satisfies FormFieldDescriptor;
    const oldQuestion = {
      ...descriptor,
      questionText: "Are you authorized to work?"
    };
    const newQuestion = {
      ...descriptor,
      questionText: "Will you require sponsorship?"
    };
    const oldField = resolveApplicationField(
      oldQuestion,
      {
        fieldId: descriptor.fieldId,
        canonicalKey: null,
        confidence: 0,
        requiresUser: true,
        sensitive: true,
        valueSource: "missing",
        evidence: []
      },
      undefined,
      undefined
    );
    const oldGroupId = waitingFieldsForResolvedFields([oldField])[0].fieldId;

    expect(
      currentRunAnswerForDescriptor(newQuestion, { [oldGroupId]: "Yes" })
    ).toBeUndefined();
  });

  it("drops an inconsistent radio-group canonical key and rejects fuzzy option text", () => {
    const questionText = "Please select one legal answer.";
    const descriptors = ["Yes", "Yes, I consent"].map(
      (option, index) =>
        ({
          fieldId: `legal-${index}`,
          tag: "input",
          type: "radio",
          controlKind: "radio",
          name: "cards[legal][field0]",
          label: option,
          questionText,
          currentValue: option,
          required: true,
          locatorHint: 'input[name="cards[legal][field0]"]',
          locatorIndex: index
        }) satisfies FormFieldDescriptor
    );
    const missing = descriptors.map((descriptor, index) =>
      resolveApplicationField(
        descriptor,
        {
          fieldId: descriptor.fieldId,
          canonicalKey:
            index === 0 ? "work.authorization" : "work.requiresSponsorship",
          confidence: 0,
          requiresUser: true,
          sensitive: index === 0,
          valueSource: "missing",
          evidence: []
        },
        undefined,
        undefined
      )
    );
    const waiting = waitingFieldsForResolvedFields(missing);
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ canonicalKey: null, sensitive: true });

    const answers = { [waiting[0].fieldId]: "consent" };
    const fuzzy = normalizeResolvedNativeRadioGroups(
      missing.map((field) =>
        resolveApplicationField(
          field.descriptor,
          field.mapping,
          currentRunAnswerForDescriptor(field.descriptor, answers),
          undefined
        )
      )
    );
    expect(fuzzy.every((field) => field.value === undefined)).toBe(true);
    expect(waitingFieldsForResolvedFields(fuzzy)).toHaveLength(1);
  });

  it("rejects a native radio answer that matches duplicate normalized labels or values", () => {
    const questionText = "Select one legally binding answer.";
    const descriptors = [
      { label: "Yes", currentValue: "accepted" },
      { label: "YES!", currentValue: "accepted" },
      { label: "No", currentValue: "declined" }
    ].map(
      (option, index) =>
        ({
          fieldId: `legal-duplicate-${index}`,
          tag: "input",
          type: "radio",
          controlKind: "radio",
          name: "cards[legal][duplicate]",
          label: option.label,
          questionText,
          currentValue: option.currentValue,
          required: true,
          locatorHint: 'input[name="cards[legal][duplicate]"]',
          locatorIndex: index
        }) satisfies FormFieldDescriptor
    );
    const resolved = descriptors.map((descriptor) =>
      resolveApplicationField(
        descriptor,
        {
          fieldId: descriptor.fieldId,
          canonicalKey: "work.authorization",
          confidence: 1,
          requiresUser: false,
          sensitive: true,
          valueSource: "saved_answer",
          evidence: []
        },
        "accepted",
        undefined
      )
    );

    const normalized = normalizeResolvedNativeRadioGroups(resolved);

    expect(normalized.every((field) => field.value === undefined)).toBe(true);
    expect(normalized.every((field) => field.mapping.requiresUser)).toBe(true);
    expect(waitingFieldsForResolvedFields(normalized)).toHaveLength(1);
  });

  it("plans exactly one verified Add action for a repeatable resume section", () => {
    const fields = [
      {
        fieldId: "experience-0-company",
        tag: "input",
        controlKind: "text",
        label: "Company",
        required: true,
        locatorHint: '[name="experience[0][company]"]',
        repeatKind: "experience",
        repeatIndex: 0,
        repeatItemRef: "experience-item-0",
        repeatSectionId: "repeat-experience"
      },
      {
        fieldId: "add-experience",
        tag: "button",
        controlKind: "button",
        label: "Add another experience",
        required: false,
        locatorHint: '[data-repeatable-add="experience"]',
        repeatKind: "experience",
        repeatSectionId: "repeat-experience"
      }
    ] satisfies FormFieldDescriptor[];

    expect(countRepeatableItems(fields, "experience")).toBe(1);
    expect(repeatableSectionsFromFields(fields)).toEqual([
      {
        sectionId: "repeat-experience",
        kind: "experience",
        itemRefs: ["experience-item-0"],
        addControl: {
          locatorHint: '[data-repeatable-add="experience"]'
        }
      }
    ]);

    const add = nextRepeatableAction(fields, repeatableProfile);
    expect(add).toMatchObject({
      kind: "add_repeat",
      sectionKind: "experience",
      expectedCountBefore: 1,
      postcondition: { expectedCount: 2 }
    });
    const classified = classifyAction(fields, add);
    expect(classified).toMatchObject({
      kind: "add_repeat",
      locatorHint: '[data-repeatable-add="experience"]',
      expectedCountBefore: 1,
      expectedCount: 2,
      operationKey: "repeat-experience:add:1:2"
    });
    expect(sameApplicationAction(classified, { ...classified })).toBe(true);
    expect(
      sameApplicationAction(classified, {
        ...classified,
        expectedCountBefore: 2
      })
    ).toBe(false);

    const scoped = scopeRepeatableAction(classified, 0, "page-structure-a");
    expect(scoped.operationKey).toMatch(/^repeat-/);
    expect(scopeRepeatableAction(classified, 0, "page-structure-a")).toEqual(
      scoped
    );
    expect(
      scopeRepeatableAction(classified, 1, "page-structure-a").operationKey
    ).not.toBe(scoped.operationKey);
    expect(
      scopeRepeatableAction(classified, 0, "page-structure-b").operationKey
    ).not.toBe(scoped.operationKey);
  });

  it("resolves repeat fields from the matching structured resume row", () => {
    expect(
      profileValueForDescriptor(repeatableProfile, "work.currentCompany", {
        repeatKind: "experience",
        repeatIndex: 1
      })
    ).toBe("Second Company");
    expect(
      profileValueForDescriptor(repeatableProfile, "education.school", {
        repeatKind: "education",
        repeatIndex: 1
      })
    ).toBe("Second University");
    expect(
      profileValueForDescriptor(repeatableProfile, "work.startDate", {
        repeatKind: "experience",
        repeatIndex: 1
      })
    ).toBe("2024-01");
    expect(
      profileValueForDescriptor(repeatableProfile, "resume.skills", {})
    ).toBe("TypeScript, Cloudflare Workers");
  });

  it("fingerprints control and repeat structure without applicant values", () => {
    const payload = JSON.stringify(
      structuralFingerprintFields([
        {
          fieldId: "skills",
          tag: "other",
          role: "combobox",
          controlKind: "multiselect",
          label: "Skills",
          required: false,
          currentValue: "private-value",
          selectedValues: ["private-skill"],
          checked: true,
          locatorHint: "#skills",
          repeatKind: "experience",
          repeatIndex: 1,
          repeatItemRef: "experience-item-1",
          repeatSectionId: "repeat-experience"
        }
      ])
    );

    expect(payload).toContain("multiselect");
    expect(payload).toContain("experience-item-1");
    expect(payload).not.toContain("private-value");
    expect(payload).not.toContain("private-skill");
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
      aiAutoEligible: true,
      question: "Why do you love Java?",
      inputType: "textarea",
      required: false
    });
    expect(waitingFieldFor(field, true)).not.toHaveProperty("aiAutoEligible");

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

  it("uses typed HITL input instead of serializing a huge native option list", () => {
    const options = Array.from(
      { length: 3_000 },
      (_, index) => `University ${index}`
    );
    const field = {
      descriptor: {
        fieldId: "field-school",
        tag: "select",
        controlKind: "native_select",
        label: "School",
        required: true,
        options,
        locatorHint: "#school"
      },
      mapping: {
        fieldId: "field-school",
        canonicalKey: "education.school",
        confidence: 0.95,
        requiresUser: true,
        sensitive: false,
        valueSource: "missing",
        evidence: []
      }
    } satisfies ResolvedField;

    expect(waitingFieldFor(field)).toMatchObject({
      inputType: "text",
      options: undefined,
      reason: expect.stringMatching(/type the option label/i)
    });
    expect(waitingFieldFor(field)).not.toHaveProperty("aiAutoEligible");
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

  it("applies current, generated, broad profile, then historical priority", () => {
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
        "Historical university",
        "Generated university"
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
    expect(
      resolveApplicationField(
        descriptor,
        { ...mapping, canonicalKey: null, requiresUser: true },
        undefined,
        undefined,
        undefined,
        "Resume-grounded generated draft"
      )
    ).toMatchObject({
      value: "Resume-grounded generated draft",
      mapping: {
        confidence: 0.9,
        requiresUser: false,
        valueSource: "generated"
      }
    });
    expect(
      resolveApplicationField(
        descriptor,
        { ...mapping, canonicalKey: null, requiresUser: true },
        undefined,
        undefined,
        "A newly retrieved historical answer",
        "The write-once generated draft"
      )
    ).toMatchObject({
      value: "The write-once generated draft",
      mapping: { valueSource: "generated" }
    });
  });

  it("uses a generated narrative instead of a broad mapped profile value", () => {
    const descriptor = {
      fieldId: "field-work-narrative",
      tag: "textarea" as const,
      controlKind: "textarea" as const,
      questionText: "Describe your work experience and its impact.",
      required: true,
      locatorHint: "#work-narrative"
    };
    const resolved = resolveApplicationField(
      descriptor,
      {
        fieldId: descriptor.fieldId,
        canonicalKey: "work.description",
        confidence: 0.94,
        requiresUser: false,
        sensitive: false,
        valueSource: "profile",
        evidence: []
      },
      undefined,
      "Built APIs.",
      "Historical narrative.",
      "I built reliable APIs and connected that work to measurable product impact."
    );

    expect(resolved).toMatchObject({
      value:
        "I built reliable APIs and connected that work to measurable product impact.",
      mapping: { valueSource: "generated", requiresUser: false }
    });
    expect(shouldFillResolvedField(resolved)).toBe(true);
    expect(waitingFieldFor(resolved)).toBeNull();
  });

  it("keeps an explicit permanent sensitive profile value ahead of generated text", () => {
    const resolved = resolveApplicationField(
      {
        fieldId: "authorization",
        tag: "select",
        controlKind: "native_select",
        label: "Are you authorized to work?",
        required: true,
        options: ["Yes", "No"],
        locatorHint: "#authorization"
      },
      {
        fieldId: "authorization",
        canonicalKey: "work.authorization",
        confidence: 0.99,
        requiresUser: true,
        sensitive: true,
        valueSource: "profile",
        evidence: []
      },
      undefined,
      "Yes",
      undefined,
      "No"
    );

    expect(resolved).toMatchObject({
      value: "Yes",
      mapping: { valueSource: "profile", requiresUser: false }
    });
  });

  it("fills a safe generated open answer without saving it as user-confirmed", () => {
    const resolved = resolveApplicationField(
      {
        fieldId: "field-project",
        tag: "textarea",
        controlKind: "textarea",
        questionText: "Describe the most impactful project you built.",
        required: true,
        locatorHint: "#project"
      },
      {
        fieldId: "field-project",
        canonicalKey: null,
        confidence: 0,
        requiresUser: true,
        sensitive: false,
        valueSource: "missing",
        evidence: []
      },
      undefined,
      undefined,
      undefined,
      "I built a durable queue monitoring service with TypeScript."
    );

    expect(shouldFillResolvedField(resolved)).toBe(true);
    expect(isCustomScreeningField(resolved)).toBe(false);
    expect(waitingFieldFor(resolved)).toBeNull();
    expect(resolved.mapping.valueSource).toBe("generated");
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
    expect(waitingFieldFor(resolved)).not.toHaveProperty("aiAutoEligible");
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
