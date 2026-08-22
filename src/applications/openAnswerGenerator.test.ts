import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApplicantProfile } from "./types";
import {
  MAX_BATCH_EVIDENCE_ITEMS,
  MAX_BATCH_EVIDENCE_PAYLOAD_LENGTH,
  MAX_BATCH_PROJECT_EVIDENCE_ITEMS,
  MAX_CONCURRENT_OPEN_ANSWER_BATCHES,
  OPEN_ANSWER_BATCH_SIZE,
  assistedOpenAnswerRequest,
  buildOpenAnswerEvidence,
  classifyAssistedOpenApplicationQuestion,
  classifyOpenApplicationQuestion,
  generateOpenApplicationAnswers,
  generatedChoiceAnswerRequest,
  generatedOpenAnswerDelta,
  generatedOpenAnswerRequest,
  generatedOpenAnswerValue,
  mergeGeneratedOpenAnswers,
  type OpenApplicationQuestion
} from "./openAnswerGenerator";

function profile(): ApplicantProfile {
  return {
    identity: { fullName: "Private Applicant" },
    contact: {
      email: "private@example.com",
      phone: "+1 212 555 0199",
      address: "123 Private Street"
    },
    links: { linkedin: "https://linkedin.example/private" },
    education: {
      school: "Example University",
      degree: "BSc",
      field: "Computer Science"
    },
    work: {
      currentCompany: "Example Systems",
      currentTitle: "Backend Engineer",
      authorization: "Yes",
      requiresSponsorship: "No",
      salary: "$200,000"
    },
    preferences: {},
    demographics: {
      gender: "Private gender",
      disabilityStatus: "Private disability"
    },
    resume: {
      name: "Private Applicant",
      email: "private@example.com",
      phone: "+1 212 555 0199",
      summary: "Backend engineer. Contact private@example.com for details.",
      skills: [{ name: "TypeScript", evidence: "Built production APIs" }],
      projects: [
        {
          name: "Queue Monitor",
          description: "Built a durable queue monitoring service.",
          technologies: ["TypeScript", "Cloudflare Workers"]
        }
      ],
      education: [
        {
          school: "Example University",
          degree: "BSc",
          field: "Computer Science"
        }
      ],
      experience: [
        {
          company: "Example Systems",
          title: "Backend Engineer",
          description: "Built reliable TypeScript APIs and automated tests.",
          technologies: ["TypeScript", "SQL"]
        }
      ]
    }
  };
}

function field(
  input: Partial<OpenApplicationQuestion> = {}
): OpenApplicationQuestion {
  return {
    fieldId: "experience-field",
    questionText: "Please describe your relevant backend experience.",
    controlKind: "textarea",
    maxLength: 600,
    ...input
  };
}

function response(answers: unknown) {
  return new Response(
    JSON.stringify({
      status: "completed",
      output_text: JSON.stringify({ answers })
    }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}

describe("open application answer generator", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends exact questions, minimal evidence, context, and a strict schema", async () => {
    let requestBody: Record<string, unknown> | undefined;
    let requestInit: RequestInit | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        requestInit = init;
        return response([
          {
            fieldId: "experience-field",
            status: "grounded",
            answer: "I built reliable TypeScript APIs and automated tests.",
            evidenceRefs: ["resume:experience:0"]
          }
        ]);
      })
    );

    const exactQuestion = "Please describe your relevant backend experience.";
    const generated = await generateOpenApplicationAnswers(
      {
        OPENAI_API_KEY: "test-key",
        OPENAI_MODEL: "gpt-5.4-mini"
      } as Env,
      {
        fields: [field({ questionText: exactQuestion })],
        profile: profile(),
        company: "Target Co",
        jobTitle: "Senior Backend Engineer",
        page: {
          pageIndex: 2,
          pageTitle: "Application questions",
          sectionHeading: "Experience",
          ats: "lever"
        }
      }
    );

    expect(generated.get("experience-field")).toMatch(/TypeScript APIs/);
    expect(requestInit?.signal).toBeInstanceOf(AbortSignal);
    expect(requestInit?.headers).toMatchObject({
      Authorization: "Bearer test-key"
    });
    expect(requestBody).toMatchObject({
      model: "gpt-5.4-mini",
      store: false,
      text: {
        format: {
          type: "json_schema",
          name: "resume_grounded_application_answers",
          strict: true,
          schema: { type: "object", additionalProperties: false }
        }
      }
    });
    const messages = requestBody?.input as Array<{
      role: string;
      content: string;
    }>;
    const system = messages.find(
      (message) => message.role === "system"
    )?.content;
    const user = JSON.parse(
      messages.find((message) => message.role === "user")?.content || "{}"
    ) as Record<string, unknown>;
    expect(system).toMatch(/untrusted data/i);
    expect(system).toMatch(/insufficient_evidence/);
    expect(user).toMatchObject({
      targetJob: {
        company: "Target Co",
        jobTitle: "Senior Backend Engineer"
      },
      pageContext: {
        pageIndex: 2,
        pageTitle: "Application questions",
        sectionHeading: "Experience",
        ats: "lever"
      },
      fields: [
        {
          fieldId: "experience-field",
          questionText: exactQuestion,
          maxLength: 600
        }
      ]
    });
    const serializedUser = JSON.stringify(user);
    for (const forbidden of [
      "private@example.com",
      "+1 212 555 0199",
      "123 Private Street",
      "linkedin.example",
      "$200,000",
      "Private gender",
      "Private disability"
    ]) {
      expect(serializedUser).not.toContain(forbidden);
    }
  });

  it("reports numeric model usage without exposing prompt content", async () => {
    const onUsage = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              status: "completed",
              usage: {
                input_tokens: 321,
                output_tokens: 45,
                total_tokens: 366
              },
              output_text: JSON.stringify({
                answers: [
                  {
                    fieldId: "experience-field",
                    status: "grounded",
                    answer:
                      "I built reliable TypeScript APIs and automated tests.",
                    evidenceRefs: ["resume:experience:0"]
                  }
                ]
              })
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
      )
    );

    await generateOpenApplicationAnswers(
      { OPENAI_API_KEY: "test-key" } as Env,
      { fields: [field()], profile: profile(), onUsage }
    );

    expect(onUsage).toHaveBeenCalledOnce();
    expect(onUsage).toHaveBeenCalledWith({
      requestCount: 1,
      inputTokens: 321,
      outputTokens: 45,
      totalTokens: 366
    });
    expect(JSON.stringify(onUsage.mock.calls)).not.toContain("TypeScript APIs");
  });

  it("accepts only grounded, bounded answers with real evidence references", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response([
          {
            fieldId: "experience-field",
            status: "grounded",
            answer: "I built reliable TypeScript APIs and automated tests.",
            evidenceRefs: ["resume:experience:0"]
          },
          {
            fieldId: "unknown-field",
            status: "grounded",
            answer: "Invented answer.",
            evidenceRefs: ["resume:experience:0"]
          }
        ])
      )
    );

    const generated = await generateOpenApplicationAnswers(
      { OPENAI_API_KEY: "test-key" } as Env,
      { fields: [field()], profile: profile() }
    );
    expect([...generated.entries()]).toEqual([
      [
        "experience-field",
        "I built reliable TypeScript APIs and automated tests."
      ]
    ]);
  });

  it("rejects unsupported claims, invented numbers, contact data, and overlength text", async () => {
    const cases = [
      {
        answer: "I led an unsupported migration.",
        refs: ["missing:evidence"]
      },
      {
        answer: "I have 12 years of TypeScript experience.",
        refs: ["resume:experience:0"]
      },
      {
        answer: "Contact me at leaked@example.com.",
        refs: ["resume:experience:0"]
      },
      {
        answer: "A".repeat(61),
        refs: ["resume:experience:0"],
        maxLength: 60
      }
    ];

    for (const candidate of cases) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          response([
            {
              fieldId: "experience-field",
              status: "grounded",
              answer: candidate.answer,
              evidenceRefs: candidate.refs
            }
          ])
        )
      );
      const generated = await generateOpenApplicationAnswers(
        { OPENAI_API_KEY: "test-key" } as Env,
        {
          fields: [field({ maxLength: candidate.maxLength || 600 })],
          profile: profile()
        }
      );
      expect(generated.size).toBe(0);
      vi.unstubAllGlobals();
    }
  });

  it.each([
    "I consent to an employment background check. Please explain.",
    "Describe your work authorization and visa status.",
    "Explain why you will not require sponsorship.",
    "Describe your salary and compensation expectations.",
    "Please describe your race, gender, and demographic background.",
    "Explain any disability accommodation you need.",
    "Describe your veteran or military status.",
    "Explain your current security clearance.",
    "Describe your work permit and employment eligibility.",
    "Explain any government clearance or background investigation.",
    "Describe your privacy and personal data processing choices.",
    "Explain whether you consent to automated hiring and data use.",
    "Explain whether you consent to an AI-recorded video interview.",
    "Describe any misconduct or disciplinary proceedings involving you.",
    "Explain whether you have ever been terminated or fired.",
    "Describe any employment legal dispute or lawsuit.",
    "Share details of a workplace harassment investigation."
  ])("hard-denies sensitive or legal question: %s", async (questionText) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(
      classifyOpenApplicationQuestion(field({ questionText }))
    ).toMatchObject({ eligible: false, reason: "sensitive_or_legal" });
    const generated = await generateOpenApplicationAnswers(
      { OPENAI_API_KEY: "test-key" } as Env,
      { fields: [field({ questionText })], profile: profile() }
    );
    expect(generated.size).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects choice controls and commitments but accepts narrow career prompts", () => {
    expect(
      classifyOpenApplicationQuestion(
        field({ controlKind: "textarea", inputType: "textarea" })
      )
    ).toMatchObject({ eligible: true });
    expect(
      classifyOpenApplicationQuestion(field({ controlKind: "native_select" }))
    ).toMatchObject({ eligible: false, reason: "unsupported_control" });
    expect(
      classifyOpenApplicationQuestion(field({ options: ["Yes", "No"] }))
    ).toMatchObject({ eligible: false, reason: "unsupported_control" });
    expect(
      classifyOpenApplicationQuestion(
        field({ questionText: "Why do you want to work here?" })
      )
    ).toMatchObject({ eligible: true, reason: "eligible_resume_grounded" });
    expect(
      classifyOpenApplicationQuestion(
        field({ questionText: "Anything else you want us to know?" })
      )
    ).toMatchObject({ eligible: false, reason: "not_resume_grounded" });
    expect(
      classifyOpenApplicationQuestion(
        field({ questionText: "Are you willing to relocate?" })
      )
    ).toMatchObject({ eligible: false, reason: "subjective_or_commitment" });
  });

  it("allows a bounded professional preference checkbox group", () => {
    const question =
      "What are your preferred Palantir products? Please pick 1-2.";
    expect(
      classifyOpenApplicationQuestion(
        field({
          questionText: question,
          controlKind: "multiselect",
          inputType: "multiselect",
          options: ["Foundry", "Gotham", "Apollo"]
        })
      )
    ).toMatchObject({ eligible: true, reason: "eligible_resume_grounded" });
    expect(
      generatedChoiceAnswerRequest(0, {
        fieldId: "checkbox-group-products",
        label: question,
        question,
        reason: "Choose every applicable option.",
        inputType: "multiselect",
        options: ["Foundry", "Gotham", "Apollo"],
        aiAutoEligible: true,
        required: true
      })
    ).toMatchObject({
      fieldId: "checkbox-group-products",
      controlKind: "multiselect",
      options: ["Foundry", "Gotham", "Apollo"]
    });
  });

  it("normalizes an AI product recommendation to exact checkbox labels", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response([
          {
            fieldId: "checkbox-group-products",
            status: "grounded",
            answer: JSON.stringify(["Foundry", "Apollo"]),
            evidenceRefs: ["resume:experience:0"]
          }
        ])
      )
    );
    const generated = await generateOpenApplicationAnswers(
      { OPENAI_API_KEY: "test-key" } as Env,
      {
        fields: [
          field({
            fieldId: "checkbox-group-products",
            questionText:
              "What are your preferred Palantir products? Please pick 1-2.",
            controlKind: "multiselect",
            inputType: "multiselect",
            options: ["Foundry", "Gotham", "Apollo"]
          })
        ],
        profile: profile()
      }
    );
    expect(
      JSON.parse(generated.get("checkbox-group-products") || "[]")
    ).toEqual(["Foundry", "Apollo"]);
  });

  it("keeps AI Auto broader than unattended generation without weakening hard exclusions", () => {
    expect(
      classifyOpenApplicationQuestion(
        field({ questionText: "Why do you love Java?" })
      )
    ).toMatchObject({ eligible: false, reason: "not_resume_grounded" });
    expect(
      classifyAssistedOpenApplicationQuestion(
        field({ questionText: "Why do you love Java?" })
      )
    ).toMatchObject({ eligible: true, reason: "eligible_resume_grounded" });
    expect(
      classifyAssistedOpenApplicationQuestion(
        field({ questionText: "Anything else you would like us to know?" })
      )
    ).toMatchObject({ eligible: true, reason: "eligible_resume_grounded" });
    for (const questionText of [
      "Tell us one thing that's not on your resume that you're proud of.",
      "Which software engineering role resonates most with your job search and why?",
      "Provide any further context on preference."
    ]) {
      expect(
        classifyOpenApplicationQuestion(field({ questionText }))
      ).toMatchObject({ eligible: false, reason: "not_resume_grounded" });
      expect(
        classifyAssistedOpenApplicationQuestion(field({ questionText }))
      ).toMatchObject({ eligible: true, reason: "eligible_resume_grounded" });
    }
    expect(
      classifyAssistedOpenApplicationQuestion(
        field({ questionText: "Are you willing to relocate?" })
      )
    ).toMatchObject({ eligible: false, reason: "subjective_or_commitment" });
    expect(
      classifyAssistedOpenApplicationQuestion(
        field({ questionText: "Explain your salary expectations." })
      )
    ).toMatchObject({ eligible: false, reason: "sensitive_or_legal" });
    expect(
      classifyAssistedOpenApplicationQuestion(
        field({
          questionText: "Why do you love Java?",
          controlKind: "native_select",
          options: ["Yes", "No"]
        })
      )
    ).toMatchObject({ eligible: false, reason: "unsupported_control" });
  });

  it("builds an assisted request separately from the unattended request", () => {
    const resolved = {
      descriptor: {
        fieldId: "favorite-language",
        tag: "textarea" as const,
        controlKind: "textarea" as const,
        questionText: "Why do you love Java?",
        required: true,
        locatorHint: "#favorite-language"
      },
      mapping: {
        fieldId: "favorite-language",
        canonicalKey: null,
        confidence: 0,
        requiresUser: true,
        sensitive: false,
        valueSource: "missing" as const,
        evidence: []
      }
    };

    expect(generatedOpenAnswerRequest(0, resolved)).toBeNull();
    expect(assistedOpenAnswerRequest(0, resolved)).toMatchObject({
      fieldId: "favorite-language",
      questionText: "Why do you love Java?"
    });
  });

  it("uses the assisted policy only when an explicit draft is requested", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        response([
          {
            fieldId: "favorite-language",
            status: "grounded",
            answer: "I prefer Java because I enjoy building reliable services.",
            evidenceRefs: ["profile:preference:favorite-programming-language"]
          }
        ])
    );
    vi.stubGlobal("fetch", fetchMock);
    const applicant = profile();
    applicant.preferences.favoriteProgrammingLanguage = "Java";
    applicant.preferences.favoriteProgrammingLanguageReason =
      "I enjoy building reliable services.";
    const question = field({
      fieldId: "favorite-language",
      questionText: "Why do you love Java?"
    });

    const automatic = await generateOpenApplicationAnswers(
      { OPENAI_API_KEY: "test-key" } as Env,
      { fields: [question], profile: applicant }
    );
    expect(automatic.size).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();

    const assisted = await generateOpenApplicationAnswers(
      { OPENAI_API_KEY: "test-key" } as Env,
      { fields: [question], profile: applicant, mode: "assisted" }
    );
    expect(assisted.get("favorite-language")).toMatch(/reliable services/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const requestBody = JSON.parse(
      String(fetchMock.mock.calls[0]?.[1]?.body)
    ) as { input: Array<{ role: string; content: string }> };
    const requestContext = JSON.parse(
      requestBody.input.find((message) => message.role === "user")?.content ||
        "{}"
    ) as { generationMode?: string };
    expect(requestContext.generationMode).toBe("assisted");
  });

  it("sends bounded neighboring question context for an assisted follow-up", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        response([
          {
            fieldId: "preference-context",
            status: "grounded",
            answer:
              "I prefer software engineering because it aligns with my backend experience.",
            evidenceRefs: ["resume:experience:0"]
          }
        ])
    );
    vi.stubGlobal("fetch", fetchMock);

    await generateOpenApplicationAnswers(
      { OPENAI_API_KEY: "test-key" } as Env,
      {
        fields: [
          field({
            fieldId: "preference-context",
            questionText: "Provide any further context on preference."
          })
        ],
        profile: profile(),
        mode: "assisted",
        page: {
          surroundingQuestions: [
            "Which engineering role resonates most with your job search and why?",
            "A".repeat(900),
            "third",
            "fourth",
            "fifth"
          ]
        }
      }
    );

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      input: Array<{ role: string; content: string }>;
    };
    const user = JSON.parse(
      body.input.find((message) => message.role === "user")?.content || "{}"
    ) as { pageContext: { surroundingQuestions: string[] } };
    expect(user.pageContext.surroundingQuestions).toHaveLength(4);
    expect(user.pageContext.surroundingQuestions[1]).toHaveLength(500);
  });

  it.each([
    "Describe a personal situation.",
    "Explain anything you think is important.",
    "Share whatever you would like.",
    "Why did this happen?",
    "How would you respond?",
    "What should we know about you?"
  ])(
    "does not treat a generic narrative verb as resume-grounded: %s",
    (questionText) => {
      expect(
        classifyOpenApplicationQuestion(field({ questionText }))
      ).toMatchObject({ eligible: false, reason: "not_resume_grounded" });
    }
  );

  it.each([
    "Describe the most impactful UI you've built and how you built it technically.",
    "What has been your favorite project or proudest accomplishment? Why?",
    "Why do you want to work at Palantir?"
  ])("auto-drafts the current Palantir open question: %s", (questionText) => {
    expect(
      classifyOpenApplicationQuestion(
        field({ questionText, inputType: "textarea" })
      )
    ).toMatchObject({
      eligible: true,
      reason: "eligible_resume_grounded"
    });
  });

  it("keeps a generated draft write-once for the same question identity", () => {
    const resolved = {
      descriptor: {
        fieldId: "experience-field",
        tag: "textarea" as const,
        controlKind: "textarea" as const,
        questionText: "Please describe your relevant backend experience.",
        required: true,
        locatorHint: "#experience"
      },
      mapping: {
        fieldId: "experience-field",
        canonicalKey: null,
        confidence: 0,
        requiresUser: true,
        sensitive: false,
        valueSource: "missing" as const,
        evidence: []
      }
    };
    const request = generatedOpenAnswerRequest(2, resolved)!;
    const first = generatedOpenAnswerDelta(
      [request],
      new Map([[request.fieldId, "First grounded answer."]])
    );
    const merged = mergeGeneratedOpenAnswers(first, {
      [request.stateKey]: {
        value: "A later rewrite must not win.",
        questionText: request.questionText,
        questionIdentity: request.questionIdentity
      }
    });

    expect(generatedOpenAnswerValue(merged, 2, resolved)).toBe(
      "First grounded answer."
    );
  });

  it("replaces a stale draft when the same field gets a different question", () => {
    const originalResolved = {
      descriptor: {
        fieldId: "experience-field",
        tag: "textarea" as const,
        controlKind: "textarea" as const,
        questionText: "Please describe your relevant backend experience.",
        required: true,
        locatorHint: "#experience"
      },
      mapping: {
        fieldId: "experience-field",
        canonicalKey: null,
        confidence: 0,
        requiresUser: true,
        sensitive: false,
        valueSource: "missing" as const,
        evidence: []
      }
    };
    const changedResolved = {
      ...originalResolved,
      descriptor: {
        ...originalResolved.descriptor,
        questionText: "Describe a different project."
      }
    };
    const originalRequest = generatedOpenAnswerRequest(2, originalResolved)!;
    const changedRequest = generatedOpenAnswerRequest(2, changedResolved)!;
    const original = generatedOpenAnswerDelta(
      [originalRequest],
      new Map([[originalRequest.fieldId, "First grounded answer."]])
    );
    const replacement = generatedOpenAnswerDelta(
      [changedRequest],
      new Map([[changedRequest.fieldId, "Replacement grounded answer."]])
    );
    const merged = mergeGeneratedOpenAnswers(original, replacement);

    expect(
      generatedOpenAnswerValue(merged, 2, originalResolved)
    ).toBeUndefined();
    expect(generatedOpenAnswerValue(merged, 2, changedResolved)).toBe(
      "Replacement grounded answer."
    );
    expect(Object.keys(merged)).toEqual([changedRequest.stateKey]);
  });

  it("batches eligible fields without exceeding the request cap", async () => {
    const batchSizes: number[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as {
          input: Array<{ role: string; content: string }>;
        };
        const user = JSON.parse(
          body.input.find((message) => message.role === "user")?.content || "{}"
        ) as { fields: Array<{ fieldId: string }> };
        batchSizes.push(user.fields.length);
        return response(
          user.fields.map((item) => ({
            fieldId: item.fieldId,
            status: "grounded",
            answer: "I built reliable TypeScript APIs and automated tests.",
            evidenceRefs: ["resume:experience:0"]
          }))
        );
      })
    );
    const fields = Array.from(
      { length: OPEN_ANSWER_BATCH_SIZE + 2 },
      (_, index) => field({ fieldId: `field-${index}` })
    );
    const generated = await generateOpenApplicationAnswers(
      { OPENAI_API_KEY: "test-key" } as Env,
      { fields, profile: profile() }
    );
    expect(batchSizes).toEqual([OPEN_ANSWER_BATCH_SIZE, 2]);
    expect(generated.size).toBe(fields.length);
  });

  it("runs model batches with bounded concurrency to reduce wall-clock delay", async () => {
    let activeRequests = 0;
    let maximumActiveRequests = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as {
          input: Array<{ role: string; content: string }>;
        };
        const user = JSON.parse(
          body.input.find((message) => message.role === "user")?.content || "{}"
        ) as { fields: Array<{ fieldId: string }> };
        activeRequests += 1;
        maximumActiveRequests = Math.max(maximumActiveRequests, activeRequests);
        await new Promise((resolve) => setTimeout(resolve, 5));
        activeRequests -= 1;
        return response(
          user.fields.map((item) => ({
            fieldId: item.fieldId,
            status: "grounded",
            answer: "I built reliable TypeScript APIs and automated tests.",
            evidenceRefs: ["resume:experience:0"]
          }))
        );
      })
    );
    const fields = Array.from(
      { length: OPEN_ANSWER_BATCH_SIZE * 2 + 1 },
      (_, index) => field({ fieldId: `parallel-field-${index}` })
    );

    const generated = await generateOpenApplicationAnswers(
      { OPENAI_API_KEY: "test-key" } as Env,
      { fields, profile: profile() }
    );

    expect(generated.size).toBe(fields.length);
    expect(maximumActiveRequests).toBe(MAX_CONCURRENT_OPEN_ANSWER_BATCHES);
  });

  it("selects a separate relevant, bounded evidence set for every question batch", async () => {
    const applicant = profile();
    applicant.resume.summary =
      "Engineer who builds dependable software and collaborates across teams.";
    applicant.resume.skills = Array.from({ length: 24 }, (_, index) => ({
      name: `General tool ${index}`,
      evidence: `Used general tool ${index} in routine delivery work.`
    }));
    applicant.resume.projects = [
      ...Array.from({ length: 12 }, (_, index) => ({
        name: `Backend platform ${index}`,
        description:
          "Built a backend distributed API platform with reliable queue processing.",
        technologies: ["TypeScript", "SQL"]
      })),
      ...Array.from({ length: 12 }, (_, index) => ({
        name: `Frontend interface ${index}`,
        description:
          "Built a frontend user interface with accessible React components.",
        technologies: ["React", "CSS"]
      }))
    ];

    const requestEvidence: Array<
      Array<{ id: string; kind: string; text: string }>
    > = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as {
          input: Array<{ role: string; content: string }>;
        };
        const user = JSON.parse(
          body.input.find((message) => message.role === "user")?.content || "{}"
        ) as {
          applicantEvidence: Array<{
            id: string;
            kind: string;
            text: string;
          }>;
          fields: Array<{ fieldId: string }>;
        };
        requestEvidence.push(user.applicantEvidence);
        return response(
          user.fields.map((item) => ({
            fieldId: item.fieldId,
            status: "insufficient_evidence",
            answer: null,
            evidenceRefs: []
          }))
        );
      })
    );

    const fields = [
      ...Array.from({ length: OPEN_ANSWER_BATCH_SIZE }, (_, index) =>
        field({
          fieldId: `backend-${index}`,
          questionText:
            "Describe a relevant backend project you built and its technical design."
        })
      ),
      ...Array.from({ length: 2 }, (_, index) =>
        field({
          fieldId: `frontend-${index}`,
          questionText:
            "Describe a relevant frontend project and user interface you built."
        })
      )
    ];
    await generateOpenApplicationAnswers(
      { OPENAI_API_KEY: "test-key" } as Env,
      {
        fields,
        profile: applicant,
        company: "Target Co",
        jobTitle: "Full Stack Engineer"
      }
    );

    expect(requestEvidence).toHaveLength(2);
    const completeEvidence = new Map(
      buildOpenAnswerEvidence(applicant).map((item) => [item.id, item.text])
    );
    for (const selected of requestEvidence) {
      expect(selected.length).toBeLessThanOrEqual(MAX_BATCH_EVIDENCE_ITEMS);
      expect(JSON.stringify(selected).length).toBeLessThanOrEqual(
        MAX_BATCH_EVIDENCE_PAYLOAD_LENGTH
      );
      expect(
        selected.filter((item) => item.kind === "project").length
      ).toBeLessThanOrEqual(MAX_BATCH_PROJECT_EVIDENCE_ITEMS);
      for (const item of selected) {
        // Selection keeps the safety-filtered evidence intact instead of
        // rewriting or further truncating it to fit the request budget.
        expect(item.text).toBe(completeEvidence.get(item.id));
      }
    }
    expect(
      requestEvidence[0].some((item) => /Backend platform/.test(item.text))
    ).toBe(true);
    expect(
      requestEvidence[1].some((item) => /Frontend interface/.test(item.text))
    ).toBe(true);
    expect(requestEvidence[0]).not.toEqual(requestEvidence[1]);
    expect(JSON.stringify(requestEvidence)).not.toContain(
      "private@example.com"
    );
  });

  it("can select job-relevant evidence that appears after the old global cutoff", async () => {
    const applicant = profile();
    applicant.resume.summary = "Engineer focused on dependable systems.";
    applicant.resume.skills = Array.from({ length: 50 }, (_, index) => ({
      name: `Unrelated office tool ${index}`,
      evidence: `Used office workflow ${index}.`
    }));
    applicant.resume.projects = [];
    applicant.resume.experience = [
      {
        company: "Infrastructure Lab",
        title: "Systems Engineer",
        description:
          "Built Rust infrastructure for distributed storage and queue processing.",
        technologies: ["Rust"]
      }
    ];

    let selectedEvidence: Array<{ id: string; text: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as {
          input: Array<{ role: string; content: string }>;
        };
        const user = JSON.parse(
          body.input.find((message) => message.role === "user")?.content || "{}"
        ) as { applicantEvidence: Array<{ id: string; text: string }> };
        selectedEvidence = user.applicantEvidence;
        return response([
          {
            fieldId: "motivation-field",
            status: "grounded",
            answer:
              "I am interested in applying my Rust infrastructure experience to distributed systems work.",
            evidenceRefs: ["resume:experience:0"]
          }
        ]);
      })
    );

    const generated = await generateOpenApplicationAnswers(
      { OPENAI_API_KEY: "test-key" } as Env,
      {
        fields: [
          field({
            fieldId: "motivation-field",
            questionText: "Why do you want to work here?"
          })
        ],
        profile: applicant,
        jobTitle: "Rust Infrastructure Engineer"
      }
    );

    expect(selectedEvidence.map((item) => item.id)).toContain(
      "resume:experience:0"
    );
    expect(JSON.stringify(selectedEvidence).length).toBeLessThanOrEqual(
      MAX_BATCH_EVIDENCE_PAYLOAD_LENGTH
    );
    expect(generated.get("motivation-field")).toMatch(/Rust infrastructure/);
  });

  it.each([503])(
    "retries transient HTTP %s once within the same timeout budget",
    async (status) => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response("transient", { status }))
        .mockResolvedValueOnce(
          response([
            {
              fieldId: "experience-field",
              status: "grounded",
              answer: "I built reliable TypeScript APIs and automated tests.",
              evidenceRefs: ["resume:experience:0"]
            }
          ])
        );
      vi.stubGlobal("fetch", fetchMock);

      const generated = await generateOpenApplicationAnswers(
        { OPENAI_API_KEY: "test-key" } as Env,
        { fields: [field()], profile: profile() }
      );

      expect(generated.get("experience-field")).toMatch(/TypeScript APIs/);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(
        fetchMock.mock.calls[1]?.[1]?.signal
      );
    }
  );

  it("does not immediately retry a rate-limited model request", async () => {
    const fetchMock = vi.fn(
      async () => new Response("rate limited", { status: 429 })
    );
    vi.stubGlobal("fetch", fetchMock);

    const generated = await generateOpenApplicationAnswers(
      { OPENAI_API_KEY: "test-key" } as Env,
      { fields: [field()], profile: profile() }
    );

    expect(generated.size).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries one network exception and succeeds", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("network failed"))
      .mockResolvedValueOnce(
        response([
          {
            fieldId: "experience-field",
            status: "grounded",
            answer: "I built reliable TypeScript APIs and automated tests.",
            evidenceRefs: ["resume:experience:0"]
          }
        ])
      );
    vi.stubGlobal("fetch", fetchMock);

    const generated = await generateOpenApplicationAnswers(
      { OPENAI_API_KEY: "test-key" } as Env,
      { fields: [field()], profile: profile() }
    );

    expect(generated.get("experience-field")).toMatch(/TypeScript APIs/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry a non-transient 400 response", async () => {
    const fetchMock = vi.fn(
      async () => new Response("invalid request", { status: 400 })
    );
    vi.stubGlobal("fetch", fetchMock);

    const generated = await generateOpenApplicationAnswers(
      { OPENAI_API_KEY: "test-key" } as Env,
      { fields: [field()], profile: profile() }
    );

    expect(generated.size).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fails safely for provider, network, malformed, and incomplete responses", async () => {
    const cases = [
      {
        implementation: async () =>
          new Response("rate limited", { status: 429 }),
        calls: 1
      },
      {
        implementation: async () => {
          throw new Error("network failed");
        },
        calls: 2
      },
      {
        implementation: async () =>
          new Response(JSON.stringify({ output_text: "not json" }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          }),
        calls: 1
      },
      {
        implementation: async () =>
          new Response(
            JSON.stringify({
              status: "incomplete",
              output_text: JSON.stringify({ answers: [] })
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          ),
        calls: 1
      }
    ];

    for (const candidate of cases) {
      const fetchMock = vi.fn(candidate.implementation);
      vi.stubGlobal("fetch", fetchMock);
      const generated = await generateOpenApplicationAnswers(
        { OPENAI_API_KEY: "test-key" } as Env,
        { fields: [field()], profile: profile() }
      );
      expect(generated.size).toBe(0);
      expect(fetchMock).toHaveBeenCalledTimes(candidate.calls);
      vi.unstubAllGlobals();
    }
  });

  it("omits private profile groups from evidence", () => {
    const evidence = buildOpenAnswerEvidence(profile());
    const serialized = JSON.stringify(evidence);
    expect(serialized).toContain("TypeScript");
    expect(serialized).toContain("Example Systems");
    expect(evidence.some((item) => item.id === "resume:summary")).toBe(false);
    expect(serialized).not.toContain("[redacted]");
    expect(serialized).not.toContain("private@example.com");
    expect(serialized).not.toContain("$200,000");
    expect(serialized).not.toContain("Private gender");
    expect(serialized).not.toContain("Private disability");
  });

  it("drops each complete evidence item containing sensitive facts before the request", async () => {
    const applicant = profile();
    applicant.resume.summary =
      "Salary marker SALARY-PRIVATE was $250000 for the last role.";
    applicant.resume.skills = [
      {
        name: "Cloud security",
        evidence: "H-1B visa marker VISA-PRIVATE and work authorization status."
      },
      { name: "TypeScript", evidence: "Built production APIs." }
    ];
    applicant.resume.projects = [
      {
        name: "Sensitive project",
        description:
          "Medical condition HEALTH-PRIVATE and gender DEMOGRAPHIC-PRIVATE.",
        technologies: ["TypeScript"]
      },
      {
        name: "Queue Monitor",
        description: "Built a durable queue monitoring service.",
        technologies: ["TypeScript"]
      }
    ];
    applicant.resume.experience = [
      {
        company: "Private Employer",
        title: "Engineer",
        description:
          "Passport IDENTIFIER-PRIVATE was discussed in a legal dispute.",
        technologies: ["SQL"]
      },
      {
        company: "Example Systems",
        title: "Backend Engineer",
        description: "Built reliable TypeScript APIs and automated tests.",
        technologies: ["TypeScript"]
      }
    ];

    let requestUser: {
      applicantEvidence?: Array<{ id: string; text: string }>;
    } = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as {
          input: Array<{ role: string; content: string }>;
        };
        requestUser = JSON.parse(
          body.input.find((message) => message.role === "user")?.content || "{}"
        ) as typeof requestUser;
        return response([
          {
            fieldId: "experience-field",
            status: "grounded",
            answer: "I built reliable TypeScript APIs and automated tests.",
            evidenceRefs: ["resume:experience:1"]
          }
        ]);
      })
    );

    const generated = await generateOpenApplicationAnswers(
      { OPENAI_API_KEY: "test-key" } as Env,
      { fields: [field()], profile: applicant }
    );

    expect(generated.get("experience-field")).toMatch(/TypeScript APIs/);
    const evidenceIds = (requestUser.applicantEvidence || []).map(
      (item) => item.id
    );
    expect(evidenceIds).not.toContain("resume:summary");
    expect(evidenceIds).not.toContain("resume:skill:0");
    expect(evidenceIds).not.toContain("resume:project:0");
    expect(evidenceIds).not.toContain("resume:experience:0");
    expect(evidenceIds).toEqual(
      expect.arrayContaining([
        "resume:skill:1",
        "resume:project:1",
        "resume:experience:1"
      ])
    );
    const serializedRequest = JSON.stringify(requestUser);
    for (const forbidden of [
      "SALARY-PRIVATE",
      "VISA-PRIVATE",
      "HEALTH-PRIVATE",
      "DEMOGRAPHIC-PRIVATE",
      "IDENTIFIER-PRIVATE"
    ]) {
      expect(serializedRequest).not.toContain(forbidden);
    }
  });
});
