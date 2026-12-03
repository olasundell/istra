import { expect } from "vitest";

const subsection = (value: string, start: RegExp, end: RegExp): string => {
  const startMatch = start.exec(value);
  expect(startMatch, `Missing route marker ${start}`).not.toBeNull();
  const startIndex = (startMatch?.index ?? 0) + (startMatch?.[0].length ?? 0);
  const remainder = value.slice(startIndex);
  const endMatch = end.exec(remainder);
  expect(endMatch, `Missing route boundary ${end}`).not.toBeNull();
  return remainder.slice(0, endMatch?.index ?? remainder.length);
};

export const expectRouteAwareProjectMemory = (instructions: string, toolPrefix = ""): void => {
  const tool = (name: string) => `\`${toolPrefix}${name}\``;
  const route = subsection(
    instructions,
    /## Choose the [Ss]mallest [Rr]oute/,
    /\n## Maintain [Rr]equirements and [Ww]ork/,
  );
  const readOnly = subsection(
    route,
    /\*\*Read-only status or discussion:\*\*/,
    /\n   - \*\*Bounded implementation or mutation:\*\*/,
  );
  const bounded = subsection(
    route,
    /\*\*Bounded implementation or mutation:\*\*/,
    /\n   - \*\*Project audit, planning,? or onboarding:\*\*/,
  );
  const audit = route.slice(route.indexOf("**Project audit"));

  expect(route).toContain(`Call ${tool("resolve_project")} first with the current checkout path.`);
  expect(route).toContain(`Call ${tool("get_project_pulse_summary")}`);
  expect(readOnly).toContain("Answer from the compact pulse when it is sufficient.");
  expect(readOnly).toContain("perform only the targeted lookup needed for the answer");
  expect(readOnly).toMatch(/exact IDs, filters,? and the smallest sufficient page limit/);
  expect(readOnly).toContain("Do not write or checkpoint unchanged state.");
  for (const broadTool of [
    "list_work_queues",
    "list_requirements_page",
    "list_operational_work_items_page",
    "list_external_blockers",
    "list_evidence_page",
  ]) {
    expect(readOnly).not.toContain(broadTool);
    expect(audit).toContain(tool(broadTool));
  }

  expect(bounded).toContain("the exact work item, its linked requirement and acceptance criterion");
  expect(bounded).toContain("relevant blockers, and relevant failed or stale evidence");
  expect(bounded).toContain("Name the acceptance target before substantive work");
  expect(bounded).toContain("preserve an unrelated current focus and next action");
  expect(bounded).toContain("Re-read the affected records immediately before the first mutation");

  expect(instructions).toContain(`Record meaningful verification commands with ${tool("create_run")}`);
  expect(instructions).toContain(`Call ${tool("create_evidence")} to link evidence to the exact acceptance criteria and work items`);
  expect(instructions).toContain(`Confirm that ${tool("save_checkpoint")} returned its snapshot identifier and digest.`);
  expect(instructions).toContain("`workspaceRevisionId` accepts an Istra workspace-revision UUID, not a Git SHA.");
  expect(instructions).toContain("Record Git branches or commit SHAs in bounded `toolchain` or structured delivery metadata");
  expect(instructions).toContain("On a stale-version conflict, re-read the affected record");
};
