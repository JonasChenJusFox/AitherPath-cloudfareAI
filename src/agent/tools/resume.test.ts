import { describe, expect, it, vi } from "vitest";
import {
  normalizeFileData,
  parseResumeText,
  saveResumeProfileSchema
} from "./resume";

describe("resume upload payloads", () => {
  it("requires new structured profile writes to include language analysis", () => {
    const base = {
      skills: [],
      projects: [],
      education: [],
      experience: []
    };

    expect(saveResumeProfileSchema.safeParse(base).success).toBe(false);
    expect(
      saveResumeProfileSchema.safeParse({ ...base, naturalLanguages: [] })
        .success
    ).toBe(true);
  });

  it("keeps the PDF data URL payload compatible with the Responses adapter", () => {
    const dataUrl = "data:application/pdf;base64,JVBERi0xLjQ=";
    const payload = normalizeFileData(dataUrl);

    expect(payload).toBe("JVBERi0xLjQ=");
    expect(`data:application/pdf;base64,${payload}`).toBe(dataUrl);
  });

  it("sends PDF bytes directly to Responses and validates the profile", async () => {
    const responseProfile = {
      name: "Jonas Chen",
      email: "jonas@example.com",
      location: null,
      summary: null,
      naturalLanguages: [
        {
          name: "English",
          proficiency: "Native",
          evidence: "Languages section"
        }
      ],
      skills: [{ name: "TypeScript", level: null, evidence: "Projects" }],
      projects: [],
      education: [],
      experience: [
        {
          company: "AitherPath",
          title: "Backend Engineer",
          description: "Built APIs",
          technologies: ["TypeScript"],
          startDate: "2024-01",
          endDate: "2026-06"
        }
      ]
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "completed",
          output: [
            {
              type: "message",
              content: [
                {
                  type: "output_text",
                  text: JSON.stringify(responseProfile)
                }
              ]
            }
          ]
        }),
        { headers: { "Content-Type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    try {
      const profile = await parseResumeText(
        {
          OPENAI_API_KEY: "test-key",
          OPENAI_MODEL: "gpt-5.4-mini"
        } as Env,
        {
          fileData: "data:application/pdf;base64,JVBERi0xLjQ=",
          mediaType: "application/pdf",
          fileName: "resume.pdf"
        }
      );

      const requestBody = JSON.parse(
        fetchMock.mock.calls[0]?.[1]?.body as string
      );
      expect(requestBody.input[1].content[0].file_data).toBe(
        "data:application/pdf;base64,JVBERi0xLjQ="
      );
      expect(requestBody.input[1].content[0].detail).toBe("low");
      expect(requestBody.text.format.type).toBe("json_schema");
      expect(requestBody.text.format.schema.required).toContain(
        "naturalLanguages"
      );
      expect(
        requestBody.text.format.schema.properties.experience.items.required
      ).toEqual(expect.arrayContaining(["startDate", "endDate"]));
      expect(profile.name).toBe("Jonas Chen");
      expect(profile.naturalLanguages).toEqual([
        {
          name: "English",
          proficiency: "Native",
          evidence: "Languages section"
        }
      ]);
      expect(profile.skills[0]?.name).toBe("TypeScript");
      expect(profile.experience[0]?.startDate).toBe("2024-01");
      expect(profile.experience[0]?.endDate).toBe("2026-06");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects a malformed language list instead of treating it as authoritative empty", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            status: "completed",
            output: [
              {
                type: "message",
                content: [
                  {
                    type: "output_text",
                    text: JSON.stringify({
                      naturalLanguages: [
                        { name: "", proficiency: null, evidence: null }
                      ]
                    })
                  }
                ]
              }
            ]
          })
        )
      )
    );

    try {
      await expect(
        parseResumeText({ OPENAI_API_KEY: "test-key" } as Env, {
          text: "A".repeat(100),
          fileName: "resume.txt"
        })
      ).rejects.toThrow("invalid natural-language entry");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
