import { describe, expect, it } from "vitest";
import type { ResumeProfile } from "../resume/types";
import { languageMatrixAnswer, languageMatrixTarget } from "./languageMatrix";
import type { FormFieldDescriptor } from "./types";

const LEVER_GROUP = "Language Skill(s) (Check all that apply)";

const LEVER_LANGUAGE_LABELS = [
  "English (ENG)",
  "Spanish (SPA)",
  "French (FRA)",
  "German (DEU)",
  "Japanese (JPN)",
  "Cantonese (CANT)",
  "Mandarin (MAN)",
  "Dutch (NLD)",
  "Hindi (HIN)",
  "Arabic (ARA)",
  "Danish (DAN)",
  "Turkish (TUR)",
  "Portuguese (POR)",
  "Hebrew (HEB)",
  "Swedish (SWE)",
  "Norwegian (NOR)",
  "Italian (ITA)",
  "Vietnamese (VIE)",
  "Tagalog (TGL)",
  "Khmer (KHM)",
  "Hmong (HMN)",
  "Telugu (TEL)",
  "Bengali (BNE)",
  "Marathi (MAR)",
  "Urdu (URD)",
  "Gujarati (GUJ)",
  "Lithuanian (LIT)",
  "Korean (KOR)",
  "American Sign Language (ASL)",
  "British Sign Language (BSL)",
  "Choose not to disclose",
  "Polish",
  "Other"
];

function checkbox(label: string): FormFieldDescriptor {
  return {
    fieldId: `field-${label}`,
    tag: "input",
    type: "checkbox",
    controlKind: "checkbox",
    name: "cards[test][field0]",
    label,
    questionText: LEVER_GROUP,
    nearbyText: label,
    required: true,
    locatorHint: `input[data-label="${label}"]`
  };
}

function resume(input: Partial<ResumeProfile> = {}): ResumeProfile {
  return {
    skills: [],
    projects: [],
    education: [],
    experience: [],
    ...input
  };
}

describe("ATS natural-language matrix", () => {
  it("recognizes every current Palantir/Lever language row", () => {
    expect(
      LEVER_LANGUAGE_LABELS.map(
        (label) => languageMatrixTarget(checkbox(label))?.name
      )
    ).toHaveLength(LEVER_LANGUAGE_LABELS.length);
    expect(
      LEVER_LANGUAGE_LABELS.every((label) =>
        Boolean(languageMatrixTarget(checkbox(label)))
      )
    ).toBe(true);
  });

  it("resolves the full 33-row matrix without asking one question per language", () => {
    const profile = resume({
      naturalLanguages: [{ name: "English" }, { name: "Mandarin" }],
      skills: [{ name: "TypeScript" }]
    });
    const decisions = Object.fromEntries(
      LEVER_LANGUAGE_LABELS.map((label) => [
        label,
        languageMatrixAnswer(profile, checkbox(label))
      ])
    );

    expect(
      Object.values(decisions).filter((answer) => answer === "Yes")
    ).toHaveLength(2);
    expect(decisions["English (ENG)"]).toBe("Yes");
    expect(decisions["Mandarin (MAN)"]).toBe("Yes");
    expect(decisions["Telugu (TEL)"]).toBe("No");
    expect(decisions["Choose not to disclose"]).toBe("No");
    expect(decisions.Other).toBe("No");
    expect(Object.values(decisions)).not.toContain(undefined);
  });

  it("answers Yes only for natural languages explicitly extracted from the resume", () => {
    const profile = resume({
      naturalLanguages: [
        { name: "Vietnamese" },
        { name: "Tagalog" },
        { name: "American Sign Language" }
      ],
      skills: [{ name: "Java" }, { name: "TypeScript" }]
    });

    expect(languageMatrixAnswer(profile, checkbox("Vietnamese (VIE)"))).toBe(
      "Yes"
    );
    expect(languageMatrixAnswer(profile, checkbox("Tagalog (TGL)"))).toBe(
      "Yes"
    );
    expect(
      languageMatrixAnswer(profile, checkbox("American Sign Language (ASL)"))
    ).toBe("Yes");
    expect(languageMatrixAnswer(profile, checkbox("Swedish (SWE)"))).toBe("No");
    expect(languageMatrixAnswer(profile, checkbox("Telugu (TEL)"))).toBe("No");
    expect(
      languageMatrixAnswer(profile, checkbox("Choose not to disclose"))
    ).toBe("No");
    expect(languageMatrixAnswer(profile, checkbox("Other"))).toBe("No");
  });

  it("splits combined structured values and removes controlled proficiency modifiers", () => {
    const profile = resume({
      naturalLanguages: [
        { name: "English (Native)" },
        { name: "Cantonese, Mandarin Chinese - fluent" }
      ]
    });

    expect(languageMatrixAnswer(profile, checkbox("English (ENG)"))).toBe(
      "Yes"
    );
    expect(languageMatrixAnswer(profile, checkbox("Cantonese (CANT)"))).toBe(
      "Yes"
    );
    expect(languageMatrixAnswer(profile, checkbox("Mandarin (MAN)"))).toBe(
      "Yes"
    );
    expect(
      languageMatrixAnswer(profile, checkbox("Choose not to disclose"))
    ).toBe("No");
    expect(languageMatrixAnswer(profile, checkbox("Other"))).toBe("No");
  });

  it("splits a whitespace-only sequence only when the entire value is known languages", () => {
    const profile = resume({
      naturalLanguages: [{ name: "English Cantonese Mandarin" }]
    });

    expect(languageMatrixAnswer(profile, checkbox("English (ENG)"))).toBe(
      "Yes"
    );
    expect(languageMatrixAnswer(profile, checkbox("Cantonese (CANT)"))).toBe(
      "Yes"
    );
    expect(languageMatrixAnswer(profile, checkbox("Mandarin (MAN)"))).toBe(
      "Yes"
    );
  });

  it("uses only strict whole-skill language aliases when structured extraction found none", () => {
    const profile = resume({
      naturalLanguages: [],
      skills: [
        { name: "English" },
        { name: "Cantonese - native" },
        { name: "Mandarin Chinese" }
      ]
    });

    expect(languageMatrixAnswer(profile, checkbox("English (ENG)"))).toBe(
      "Yes"
    );
    expect(languageMatrixAnswer(profile, checkbox("Cantonese (CANT)"))).toBe(
      "Yes"
    );
    expect(languageMatrixAnswer(profile, checkbox("Mandarin (MAN)"))).toBe(
      "Yes"
    );
    expect(
      languageMatrixAnswer(profile, checkbox("Choose not to disclose"))
    ).toBe("No");
    expect(languageMatrixAnswer(profile, checkbox("Other"))).toBe("No");
  });

  it("keeps recognized language parts when a combined skill also lists known technologies", () => {
    const profile = resume({
      naturalLanguages: [],
      skills: [{ name: "English, Cantonese, Mandarin, Java" }]
    });

    expect(languageMatrixAnswer(profile, checkbox("English (ENG)"))).toBe(
      "Yes"
    );
    expect(languageMatrixAnswer(profile, checkbox("Cantonese (CANT)"))).toBe(
      "Yes"
    );
    expect(languageMatrixAnswer(profile, checkbox("Mandarin (MAN)"))).toBe(
      "Yes"
    );
  });

  it("falls back to strict skills when structured values have no recognizable language", () => {
    const profile = resume({
      naturalLanguages: [{ name: "English Literature" }],
      skills: [{ name: "Cantonese" }]
    });

    expect(languageMatrixAnswer(profile, checkbox("English (ENG)"))).toBe("No");
    expect(languageMatrixAnswer(profile, checkbox("Cantonese (CANT)"))).toBe(
      "Yes"
    );
  });

  it("augments a partial structured extraction with strict language skills", () => {
    const profile = resume({
      naturalLanguages: [{ name: "English" }],
      skills: [{ name: "Cantonese" }, { name: "Mandarin Chinese" }]
    });

    expect(languageMatrixAnswer(profile, checkbox("English (ENG)"))).toBe(
      "Yes"
    );
    expect(languageMatrixAnswer(profile, checkbox("Cantonese (CANT)"))).toBe(
      "Yes"
    );
    expect(languageMatrixAnswer(profile, checkbox("Mandarin (MAN)"))).toBe(
      "Yes"
    );
  });

  it("parses a language section prefix and leading proficiency modifiers", () => {
    const profile = resume({
      naturalLanguages: [
        { name: "Languages: Native English, Fluent Cantonese, Fluent Mandarin" }
      ]
    });

    expect(languageMatrixAnswer(profile, checkbox("English (ENG)"))).toBe(
      "Yes"
    );
    expect(languageMatrixAnswer(profile, checkbox("Cantonese (CANT)"))).toBe(
      "Yes"
    );
    expect(languageMatrixAnswer(profile, checkbox("Mandarin (MAN)"))).toBe(
      "Yes"
    );
  });

  it("keeps trusted ISO languages outside the Lever list as Other", () => {
    const profile = resume({
      naturalLanguages: [{ name: "Thai" }, { name: "Greek" }]
    });

    expect(languageMatrixAnswer(profile, checkbox("Other"))).toBe("Yes");
    expect(
      languageMatrixAnswer(profile, checkbox("Choose not to disclose"))
    ).toBe("No");
  });

  it("treats reasonable structured unlisted languages and dialects as Other", () => {
    const profile = resume({
      naturalLanguages: [
        { name: "Shanghainese", proficiency: "Native" },
        { name: "Quechua dialect", proficiency: "Conversational" }
      ]
    });

    expect(languageMatrixAnswer(profile, checkbox("Other"))).toBe("Yes");
    expect(
      languageMatrixAnswer(profile, checkbox("Choose not to disclose"))
    ).toBe("No");
    expect(languageMatrixAnswer(profile, checkbox("Mandarin (MAN)"))).toBe(
      "No"
    );
  });

  it("does not trust unknown skill text as an unlisted natural language", () => {
    const profile = resume({
      naturalLanguages: [],
      skills: [
        { name: "Shanghainese" },
        { name: "Kubernetes" },
        { name: "Strong stakeholder management" }
      ]
    });

    expect(languageMatrixAnswer(profile, checkbox("Other"))).toBe("No");
    expect(
      languageMatrixAnswer(profile, checkbox("Choose not to disclose"))
    ).toBe("Yes");
  });

  it("does not infer language answers from legacy skills", () => {
    const legacy = resume({
      skills: [{ name: "English" }, { name: "Java" }]
    });

    expect(
      languageMatrixAnswer(legacy, checkbox("English (ENG)"))
    ).toBeUndefined();
    expect(
      languageMatrixAnswer(legacy, checkbox("Swedish (SWE)"))
    ).toBeUndefined();
  });

  it("does not treat programming languages or similarly named places as spoken languages", () => {
    const profile = resume({
      naturalLanguages: [],
      location: "Java, Indonesia",
      summary: "Worked with Swedish clients on language models.",
      skills: [{ name: "Java" }, { name: "Go" }, { name: "SQL" }]
    });
    const javaneseSelect: FormFieldDescriptor = {
      fieldId: "javanese",
      tag: "select",
      controlKind: "native_select",
      label: "Javanese (JAV)",
      options: ["Choose an answer", "Yes", "No"],
      required: true,
      locatorHint: "#javanese"
    };

    expect(languageMatrixAnswer(profile, javaneseSelect)).toBe("No");
    expect(
      languageMatrixTarget({ ...javaneseSelect, label: "Java (JAV)" })
    ).toBeNull();
    expect(languageMatrixAnswer(profile, checkbox("Swedish (SWE)"))).toBe("No");
  });

  it("rejects programming skills, partial prose, and broad Chinese aliases", () => {
    const profile = resume({
      naturalLanguages: [],
      skills: [
        { name: "Java" },
        { name: "Go" },
        { name: "R" },
        { name: "TypeScript" },
        { name: "English Literature" }
      ]
    });

    expect(languageMatrixAnswer(profile, checkbox("English (ENG)"))).toBe("No");
    expect(languageMatrixAnswer(profile, checkbox("Mandarin (MAN)"))).toBe(
      "No"
    );
    expect(languageMatrixAnswer(profile, checkbox("Cantonese (CANT)"))).toBe(
      "No"
    );
    expect(languageMatrixAnswer(profile, checkbox("Other"))).toBe("No");

    const chinese = resume({
      naturalLanguages: [],
      skills: [{ name: "Chinese" }]
    });
    expect(languageMatrixAnswer(chinese, checkbox("Mandarin (MAN)"))).toBe(
      "No"
    );
    expect(languageMatrixAnswer(chinese, checkbox("Cantonese (CANT)"))).toBe(
      "No"
    );
    expect(languageMatrixAnswer(chinese, checkbox("Other"))).toBe("Yes");
  });

  it("drops programming and literature values even if the parser put them in naturalLanguages", () => {
    const profile = resume({
      naturalLanguages: [
        { name: "Java - expert" },
        { name: "Go (expert)" },
        { name: "R expertise" },
        { name: "TypeScript professional experience" },
        { name: "Visual Basic" },
        { name: "BASIC" },
        { name: "Swift" },
        { name: "Ruby" },
        { name: "Kotlin" },
        { name: "Scala" },
        { name: "MATLAB" },
        { name: "English Literature expertise" },
        { name: "Node.js" },
        { name: ".NET" },
        { name: "React" },
        { name: "AWS" },
        { name: "English communication" }
      ]
    });

    expect(languageMatrixAnswer(profile, checkbox("English (ENG)"))).toBe("No");
    expect(languageMatrixAnswer(profile, checkbox("Other"))).toBe("No");
    expect(
      languageMatrixAnswer(profile, checkbox("Choose not to disclose"))
    ).toBe("Yes");
  });

  it("does not treat generic structured text or dotted technologies as Other", () => {
    const profile = resume({
      naturalLanguages: [
        { name: "Docker" },
        { name: "Kubernetes" },
        { name: "AWS" },
        { name: "React" },
        { name: "Node.js" },
        { name: ".NET" },
        { name: "Strong stakeholder management" },
        { name: "Software engineering experience" }
      ]
    });

    expect(languageMatrixAnswer(profile, checkbox("Other"))).toBe("No");
    expect(
      languageMatrixAnswer(profile, checkbox("Choose not to disclose"))
    ).toBe("Yes");
  });

  it("keeps valid languages when a combined model value also contains rejected skills", () => {
    const profile = resume({
      naturalLanguages: [
        { name: "English, Java - expert" },
        { name: "TypeScript and Mandarin" },
        { name: "English Literature / Cantonese" }
      ]
    });

    expect(languageMatrixAnswer(profile, checkbox("English (ENG)"))).toBe(
      "Yes"
    );
    expect(languageMatrixAnswer(profile, checkbox("Mandarin (MAN)"))).toBe(
      "Yes"
    );
    expect(languageMatrixAnswer(profile, checkbox("Cantonese (CANT)"))).toBe(
      "Yes"
    );
    expect(languageMatrixAnswer(profile, checkbox("Other"))).toBe("No");
  });

  it("keeps a slash-separated exact natural-language alias intact", () => {
    const profile = resume({
      naturalLanguages: [{ name: "Bosnian/Croatian/Serbian" }]
    });
    const field: FormFieldDescriptor = {
      fieldId: "serbo-croatian",
      tag: "select",
      controlKind: "native_select",
      label: "Serbo-Croatian (HBS)",
      options: ["Yes", "No"],
      required: true,
      locatorHint: "#serbo-croatian"
    };

    expect(languageMatrixAnswer(profile, field)).toBe("Yes");
  });

  it("does not broaden Chinese or Sign into specific languages", () => {
    const profile = resume({
      naturalLanguages: [{ name: "Chinese" }, { name: "Sign" }]
    });

    expect(languageMatrixAnswer(profile, checkbox("Mandarin (MAN)"))).toBe(
      "No"
    );
    expect(languageMatrixAnswer(profile, checkbox("Cantonese (CANT)"))).toBe(
      "No"
    );
    expect(
      languageMatrixAnswer(profile, checkbox("American Sign Language (ASL)"))
    ).toBe("No");
    expect(
      languageMatrixAnswer(profile, checkbox("British Sign Language (BSL)"))
    ).toBe("No");
  });

  it("does not broaden a compound language into a different target", () => {
    const profile = resume({
      naturalLanguages: [
        { name: "Norwegian Sign Language" },
        { name: "English Creole" }
      ]
    });

    expect(languageMatrixAnswer(profile, checkbox("Norwegian (NOR)"))).toBe(
      "No"
    );
    expect(languageMatrixAnswer(profile, checkbox("English (ENG)"))).toBe("No");
    expect(languageMatrixAnswer(profile, checkbox("Other"))).toBe("Yes");
  });

  it("does not shorten a sign-language name into a different exact alias", () => {
    const profile = resume({
      naturalLanguages: [{ name: "Native American Sign Language" }]
    });

    expect(
      languageMatrixAnswer(profile, checkbox("American Sign Language (ASL)"))
    ).toBe("No");
  });

  it("selects the neutral disclosure option when the parsed resume lists no languages", () => {
    const empty = resume({
      naturalLanguages: [],
      skills: [{ name: "TypeScript" }, { name: "Java" }]
    });
    const unlisted = resume({
      naturalLanguages: [{ name: "Russian" }]
    });

    expect(languageMatrixAnswer(empty, checkbox("English (ENG)"))).toBe("No");
    expect(
      languageMatrixAnswer(empty, checkbox("Choose not to disclose"))
    ).toBe("Yes");
    expect(languageMatrixAnswer(empty, checkbox("Other"))).toBe("No");
    expect(languageMatrixAnswer(unlisted, checkbox("Other"))).toBe("Yes");
  });

  it("rejects altered Lever name/code pairs", () => {
    expect(languageMatrixTarget(checkbox("English (XYZ)"))).toBeNull();
    expect(languageMatrixTarget(checkbox("Vietnamese (SWE)"))).toBeNull();
  });

  it("does not opt generic checkboxes into the Lever language policy", () => {
    expect(
      languageMatrixTarget({
        ...checkbox("Other"),
        questionText: "How did you hear about us?",
        sectionHeading: "How did you hear about us?",
        nearbyText: "Other How did you hear about us?"
      })
    ).toBeNull();
  });
});
