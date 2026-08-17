import type { ResumeProfile } from "../resume/types";

export type RepeatableSectionKind = "education" | "experience";

/**
 * A compact, value-free observation of one repeatable ATS form section.
 * `itemRefs` and `addControl.locatorHint` are short-lived browser references;
 * they must be rebuilt after any structural action changes the page.
 */
export type RepeatableSectionDescriptor = {
  sectionId: string;
  kind: RepeatableSectionKind;
  itemRefs: string[];
  addControl?: {
    locatorHint: string;
  };
  /** Optional ATS limit discovered from the page. */
  maxItems?: number;
};

export type RepeatableCountPostcondition = {
  kind: "section_item_count";
  sectionId: string;
  expectedCount: number;
};

export type FillExistingRepeatableItemAction = {
  kind: "fill_existing";
  sectionId: string;
  sectionKind: RepeatableSectionKind;
  itemRef: string;
  /** Index into the matching structured resume array. No resume value is copied. */
  sourceItemIndex: number;
};

export type AddRepeatableItemAction = {
  kind: "add_repeat";
  sectionId: string;
  sectionKind: RepeatableSectionKind;
  locatorHint: string;
  operationKey: string;
  expectedCountBefore: number;
  postcondition: RepeatableCountPostcondition;
};

export type RepeatableSectionAction =
  | FillExistingRepeatableItemAction
  | AddRepeatableItemAction;

export type RepeatableSectionPlanStatus =
  | "complete"
  | "add_required"
  | "ready_to_fill"
  | "blocked";

/**
 * Safe operational metadata for logs and evaluation. It intentionally omits
 * resume values, DOM locators, and item references.
 */
export type RepeatableSectionPlanAudit = {
  sectionKind: RepeatableSectionKind;
  observedItemCount: number;
  targetItemCount: number;
  actionKinds: Array<RepeatableSectionAction["kind"]>;
  sourceItemIndexes: number[];
  expectedCountAfter?: number;
};

export type RepeatableSectionPlan = {
  status: RepeatableSectionPlanStatus;
  actions: RepeatableSectionAction[];
  audit: RepeatableSectionPlanAudit;
  blockedReason?: "add_control_missing";
};

type RepeatableResumeSource = Pick<ResumeProfile, "education" | "experience">;

function compactItemRefs(itemRefs: string[]) {
  return [
    ...new Set(itemRefs.map((itemRef) => itemRef.trim()).filter(Boolean))
  ];
}

function boundedTargetCount(
  section: RepeatableSectionDescriptor,
  resume: RepeatableResumeSource
) {
  const sourceCount = resume[section.kind].length;
  if (!Number.isInteger(section.maxItems) || (section.maxItems || 0) < 0) {
    return sourceCount;
  }
  return Math.min(sourceCount, section.maxItems as number);
}

function auditPlan(
  section: RepeatableSectionDescriptor,
  observedItemCount: number,
  targetItemCount: number,
  actions: RepeatableSectionAction[]
): RepeatableSectionPlanAudit {
  const addAction = actions.find(
    (action): action is AddRepeatableItemAction => action.kind === "add_repeat"
  );
  return {
    sectionKind: section.kind,
    observedItemCount,
    targetItemCount,
    actionKinds: actions.map((action) => action.kind),
    sourceItemIndexes: actions.flatMap((action) =>
      action.kind === "fill_existing" ? [action.sourceItemIndex] : []
    ),
    expectedCountAfter: addAction?.postcondition.expectedCount
  };
}

/**
 * Build the next idempotent plan for a repeatable education/experience block.
 *
 * Structural changes and value filling are deliberately separate phases:
 * when more blocks are needed the plan contains exactly one `add_repeat`.
 * The caller must execute it, verify its count postcondition, rescan the DOM,
 * and plan again. Filling is returned only once enough blocks exist.
 */
export function planRepeatableSection(
  section: RepeatableSectionDescriptor,
  resume: RepeatableResumeSource
): RepeatableSectionPlan {
  const itemRefs = compactItemRefs(section.itemRefs);
  const observedItemCount = itemRefs.length;
  const targetItemCount = boundedTargetCount(section, resume);

  if (targetItemCount === 0) {
    const actions: RepeatableSectionAction[] = [];
    return {
      status: "complete",
      actions,
      audit: auditPlan(section, observedItemCount, targetItemCount, actions)
    };
  }

  if (observedItemCount < targetItemCount) {
    if (!section.addControl?.locatorHint.trim()) {
      const actions: RepeatableSectionAction[] = [];
      return {
        status: "blocked",
        actions,
        audit: auditPlan(section, observedItemCount, targetItemCount, actions),
        blockedReason: "add_control_missing"
      };
    }

    const expectedCount = observedItemCount + 1;
    const action: AddRepeatableItemAction = {
      kind: "add_repeat",
      sectionId: section.sectionId,
      sectionKind: section.kind,
      locatorHint: section.addControl.locatorHint.trim(),
      operationKey: `${section.sectionId}:add:${observedItemCount}:${expectedCount}`,
      expectedCountBefore: observedItemCount,
      postcondition: {
        kind: "section_item_count",
        sectionId: section.sectionId,
        expectedCount
      }
    };
    const actions: RepeatableSectionAction[] = [action];
    return {
      status: "add_required",
      actions,
      audit: auditPlan(section, observedItemCount, targetItemCount, actions)
    };
  }

  const actions: FillExistingRepeatableItemAction[] = itemRefs
    .slice(0, targetItemCount)
    .map((itemRef, sourceItemIndex) => ({
      kind: "fill_existing",
      sectionId: section.sectionId,
      sectionKind: section.kind,
      itemRef,
      sourceItemIndex
    }));

  return {
    status: "ready_to_fill",
    actions,
    audit: auditPlan(section, observedItemCount, targetItemCount, actions)
  };
}

export type RepeatableCountPostconditionStatus =
  | "pending"
  | "satisfied"
  | "diverged";

/** Compare a fresh DOM count with the exact count promised by an Add action. */
export function evaluateRepeatableCountPostcondition(
  postcondition: RepeatableCountPostcondition,
  observedCount: number
): RepeatableCountPostconditionStatus {
  if (observedCount === postcondition.expectedCount) return "satisfied";
  return observedCount < postcondition.expectedCount ? "pending" : "diverged";
}

export type AddRepeatableExecutionDecision =
  | "execute"
  | "postcondition_satisfied"
  | "wait_for_observation"
  | "stale_plan";

/**
 * Decide whether an Add click is safe. Once an operation key was attempted,
 * the same action is never clicked again while its old count remains visible;
 * the workflow must wait/rescan or hand off instead. This prevents a delayed
 * first click from creating duplicate resume sections during retry.
 */
export function decideAddRepeatableExecution(
  action: AddRepeatableItemAction,
  observedCount: number,
  attemptedOperationKeys: Iterable<string> = []
): AddRepeatableExecutionDecision {
  const postconditionStatus = evaluateRepeatableCountPostcondition(
    action.postcondition,
    observedCount
  );
  if (postconditionStatus === "satisfied") {
    return "postcondition_satisfied";
  }
  if (postconditionStatus === "diverged") return "stale_plan";
  if (observedCount !== action.expectedCountBefore) return "stale_plan";

  const attempted = new Set(attemptedOperationKeys).has(action.operationKey);
  return attempted ? "wait_for_observation" : "execute";
}
