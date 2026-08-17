import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./server.ts", import.meta.url), "utf8");

function section(start: string, end: string) {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);
  expect(startIndex).toBeGreaterThanOrEqual(0);
  expect(endIndex).toBeGreaterThan(startIndex);
  return source.slice(startIndex, endIndex);
}

describe("application final-approval safety regression", () => {
  it("atomically consumes an exact checkpoint capability once", () => {
    const branch = section(
      "private async approveApplication",
      "private async completeApplicationTakeover"
    );

    expect(branch).toContain("UPDATE application_runs");
    expect(branch).toContain('AND status = ${"waiting_for_approval"}');
    expect(branch).toContain("AND approval_used = ${0}");
    expect(branch).toContain(
      "AND approval_interrupt_id = ${current.interruptId}"
    );
    expect(branch).toContain('event_type LIKE ${"interrupt:%"}');
    expect(branch).toContain("RETURNING run_id");
  });

  it("fails closed when workflow-event acknowledgement is lost", () => {
    const branch = section(
      "private async approveApplication",
      "private async completeApplicationTakeover"
    );
    const catchStart = branch.indexOf("} catch {");
    const catchEnd = branch.indexOf(
      'this.recordApplicationEvent(runId, "user:approval"',
      catchStart
    );
    const acknowledgementLoss = branch.slice(catchStart, catchEnd);

    expect(acknowledgementLoss).toContain('"user:approval-delivery-ambiguous"');
    expect(acknowledgementLoss).toContain(
      "Approval delivery could not be confirmed."
    );
    expect(acknowledgementLoss).not.toContain("SET approval_used");
  });

  it("binds preparation and submit authorization to the latest final checkpoint", () => {
    const preparation = section(
      "async workflowSetApplicationApproval",
      "async onWorkflowProgress"
    );
    const submission = section(
      "async workflowProcessApplicationPage",
      "async workflowReleaseApplicationBrowserSession"
    );

    expect(preparation).toContain('run.status !== "waiting_for_approval"');
    expect(preparation).toContain('current?.kind !== "final_approval"');
    expect(preparation).toContain("current.interruptId !== interruptId");
    expect(preparation).toContain('event_type = ${"interrupt:final_approval"}');
    expect(preparation).toContain('event_type LIKE ${"interrupt:%"}');
    expect(preparation).toContain("RETURNING run_id");

    expect(submission).toContain(
      'approval_interrupt_id = ${input.approvalInterruptId || ""}'
    );
    expect(submission).toContain('event_type LIKE ${"interrupt:%"}');
    expect(submission).toContain("!run.approval_used");
  });

  it("broadcasts a stable generic workflow error instead of the raw provider error", () => {
    const branch = section(
      "async onWorkflowError",
      "export { ScheduleMeetingWorkflow"
    );

    expect(branch).toContain('code: "WORKFLOW_EXECUTION_FAILED"');
    expect(branch).toContain('message: "The workflow stopped unexpectedly."');
    expect(branch).not.toContain("JSON.stringify(_error)");
    expect(branch).not.toContain("error: _error");
  });
});
