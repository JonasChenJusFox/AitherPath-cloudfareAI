import { describe, expect, it } from "vitest";
import type { ResumeProfile } from "../resume/types";
import {
  decideAddRepeatableExecution,
  evaluateRepeatableCountPostcondition,
  planRepeatableSection,
  type AddRepeatableItemAction,
  type RepeatableSectionDescriptor
} from "./repeatableSections";

const resume: ResumeProfile = {
  name: "Private Applicant",
  skills: [],
  projects: [],
  education: [
    { school: "Private University", degree: "BS" },
    { school: "Secret Graduate School", degree: "MS" }
  ],
  experience: [
    {
      company: "Private Company One",
      title: "Engineer",
      description: "Private description one",
      technologies: []
    },
    {
      company: "Private Company Two",
      title: "Senior Engineer",
      description: "Private description two",
      technologies: []
    },
    {
      company: "Private Company Three",
      title: "Staff Engineer",
      description: "Private description three",
      technologies: []
    }
  ]
};

function section(
  input: Partial<RepeatableSectionDescriptor> = {}
): RepeatableSectionDescriptor {
  return {
    sectionId: "work-history",
    kind: "experience",
    itemRefs: ["work-item-0"],
    addControl: { locatorHint: "button[data-add-work]" },
    ...input
  };
}

function addAction(
  plan: ReturnType<typeof planRepeatableSection>
): AddRepeatableItemAction {
  const action = plan.actions[0];
  if (!action || action.kind !== "add_repeat") {
    throw new Error("Expected one add_repeat action");
  }
  return action;
}

describe("repeatable application section planner", () => {
  it("plans exactly one structural add with an exact count postcondition", () => {
    const plan = planRepeatableSection(section(), resume);

    expect(plan.status).toBe("add_required");
    expect(plan.actions).toHaveLength(1);
    expect(addAction(plan)).toMatchObject({
      kind: "add_repeat",
      expectedCountBefore: 1,
      postcondition: {
        kind: "section_item_count",
        sectionId: "work-history",
        expectedCount: 2
      }
    });
  });

  it("adds repeatable blocks one observation cycle at a time", () => {
    const first = addAction(planRepeatableSection(section(), resume));
    const second = addAction(
      planRepeatableSection(
        section({ itemRefs: ["work-item-0", "work-item-1"] }),
        resume
      )
    );

    expect(first.operationKey).toBe("work-history:add:1:2");
    expect(second.operationKey).toBe("work-history:add:2:3");
    expect(second.postcondition.expectedCount).toBe(3);
  });

  it("maps existing blocks to resume indexes only after counts are sufficient", () => {
    const plan = planRepeatableSection(
      section({
        itemRefs: ["work-item-0", "work-item-1", "work-item-2"]
      }),
      resume
    );

    expect(plan.status).toBe("ready_to_fill");
    expect(plan.actions).toEqual([
      {
        kind: "fill_existing",
        sectionId: "work-history",
        sectionKind: "experience",
        itemRef: "work-item-0",
        sourceItemIndex: 0
      },
      {
        kind: "fill_existing",
        sectionId: "work-history",
        sectionKind: "experience",
        itemRef: "work-item-1",
        sourceItemIndex: 1
      },
      {
        kind: "fill_existing",
        sectionId: "work-history",
        sectionKind: "experience",
        itemRef: "work-item-2",
        sourceItemIndex: 2
      }
    ]);
  });

  it("plans education independently and respects a discovered ATS limit", () => {
    const plan = planRepeatableSection(
      section({
        sectionId: "education-history",
        kind: "education",
        itemRefs: ["education-item-0"],
        maxItems: 1
      }),
      resume
    );

    expect(plan.status).toBe("ready_to_fill");
    expect(plan.actions).toHaveLength(1);
    expect(plan.audit.targetItemCount).toBe(1);
  });

  it("blocks without clicking when the page needs a block but has no Add control", () => {
    const plan = planRepeatableSection(
      section({ addControl: undefined }),
      resume
    );

    expect(plan).toMatchObject({
      status: "blocked",
      actions: [],
      blockedReason: "add_control_missing"
    });
  });

  it("does nothing when the resume has no records for that section", () => {
    const plan = planRepeatableSection(section(), {
      ...resume,
      experience: []
    });

    expect(plan.status).toBe("complete");
    expect(plan.actions).toEqual([]);
  });

  it("deduplicates observed references before planning counts", () => {
    const plan = planRepeatableSection(
      section({ itemRefs: ["work-item-0", " work-item-0 ", ""] }),
      resume
    );

    expect(addAction(plan).expectedCountBefore).toBe(1);
    expect(plan.audit.observedItemCount).toBe(1);
  });

  it("keeps audit metadata free of resume values and browser locators", () => {
    const plan = planRepeatableSection(section(), resume);
    const serializedAudit = JSON.stringify(plan.audit);

    expect(serializedAudit).not.toContain("Private Applicant");
    expect(serializedAudit).not.toContain("Private Company");
    expect(serializedAudit).not.toContain("Private University");
    expect(serializedAudit).not.toContain("data-add-work");
    expect(serializedAudit).not.toContain("work-item-0");
    expect(serializedAudit).not.toContain("work-history");
  });

  it("evaluates the exact item-count postcondition", () => {
    const postcondition = addAction(
      planRepeatableSection(section(), resume)
    ).postcondition;

    expect(evaluateRepeatableCountPostcondition(postcondition, 1)).toBe(
      "pending"
    );
    expect(evaluateRepeatableCountPostcondition(postcondition, 2)).toBe(
      "satisfied"
    );
    expect(evaluateRepeatableCountPostcondition(postcondition, 3)).toBe(
      "diverged"
    );
  });

  it("never repeats an attempted Add click before its result is observed", () => {
    const action = addAction(planRepeatableSection(section(), resume));

    expect(decideAddRepeatableExecution(action, 1)).toBe("execute");
    expect(decideAddRepeatableExecution(action, 1, [action.operationKey])).toBe(
      "wait_for_observation"
    );
    expect(decideAddRepeatableExecution(action, 2, [action.operationKey])).toBe(
      "postcondition_satisfied"
    );
    expect(decideAddRepeatableExecution(action, 3)).toBe("stale_plan");
    expect(decideAddRepeatableExecution(action, 0)).toBe("stale_plan");
  });
});
