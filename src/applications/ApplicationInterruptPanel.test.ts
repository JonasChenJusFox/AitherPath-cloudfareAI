import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  GeneratedAnswerPreviewList,
  latestWaitingFields,
  retryGuidance
} from "./ApplicationInterruptPanel";

describe("application retry guidance", () => {
  it("tells users to wait instead of repeatedly consuming Browser Run capacity", () => {
    expect(retryGuidance({ errorCategory: "capacity" })).toContain(
      "Wait for active runs to close"
    );
    expect(retryGuidance({ errorCategory: "capacity" })).toContain(
      "repeated clicks will not help"
    );
  });

  it("distinguishes a safely replaceable expired session", () => {
    expect(retryGuidance({ errorCategory: "session" })).toContain(
      "safely open a replacement"
    );
  });

  it("defaults to preserving the checkpoint session", () => {
    expect(retryGuidance(undefined)).toContain(
      "reuse the checkpoint browser session"
    );
    expect(retryGuidance({ errorCategory: "unknown" })).toContain(
      "Only an unavailable session"
    );
  });
});

describe("application question presentation", () => {
  it("recovers a Lever question for an existing raw cards interrupt", () => {
    const fields = latestWaitingFields({
      run: { runId: "run-1", status: "waiting_for_answer" },
      interrupt: {
        interruptId: "interrupt-1",
        payload: {
          waitingFields: [
            {
              fieldId: "question-1",
              label: "cards[3da58b41-acf5-40a1-945e-c7f047ef8050][field0]"
            }
          ]
        }
      },
      pages: [
        {
          pageIndex: 0,
          waitingFields: [
            {
              fieldId: "question-1",
              label: "cards[3da58b41-acf5-40a1-945e-c7f047ef8050][field0]",
              question: "Describe the most impactful UI you have built."
            }
          ]
        }
      ]
    });

    expect(fields).toEqual([
      expect.objectContaining({
        fieldId: "question-1",
        label: "Describe the most impactful UI you have built.",
        question: "Describe the most impactful UI you have built."
      })
    ]);
    expect(fields[0]?.label).not.toContain("cards[");
  });

  it("keeps a readable option label while retaining its group question", () => {
    const fields = latestWaitingFields({
      run: { runId: "run-1", status: "waiting_for_answer" },
      interrupt: {
        interruptId: "interrupt-1",
        payload: {
          waitingFields: [
            {
              fieldId: "language-eng",
              label: "English (ENG)",
              question: "Language Skill(s) (Check all that apply)"
            }
          ]
        }
      }
    });

    expect(fields[0]).toMatchObject({
      label: "English (ENG)",
      question: "Language Skill(s) (Check all that apply)"
    });
  });
});

describe("final approval generated-answer previews", () => {
  it("renders question and answer as escaped, read-only text", () => {
    const markup = renderToStaticMarkup(
      createElement(GeneratedAnswerPreviewList, {
        previews: [
          {
            question: '<img src=x onerror="steal()"> Why this role?',
            answer: "</dd><textarea>replace approval</textarea>"
          }
        ],
        omittedCount: 2
      })
    );

    expect(markup).toContain("AI-generated answers to review");
    expect(markup).toContain("&lt;img");
    expect(markup).toContain("&lt;/dd&gt;&lt;textarea&gt;");
    expect(markup).not.toContain("<img");
    expect(markup).not.toContain("<textarea");
    expect(markup).not.toContain("<input");
    expect(markup).toContain("2 additional AI-generated answers are not shown");
    expect(markup).toContain("Open Live View to review the complete form");
  });
});
