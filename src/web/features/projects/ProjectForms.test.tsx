import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Label } from "../../types";
import { WorkItemDialog } from "./ProjectForms";

const projectId = "11111111-1111-4111-8111-111111111111";
const label: Label = { id: "77777777-7777-4777-8777-777777777777", name: "hardware", colour: null, version: 1, createdAt: "2026-07-10T10:00:00.000Z", updatedAt: "2026-07-10T10:00:00.000Z" };

function json(body: unknown, status: number) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("WorkItemDialog", () => {
  it("reuses a label it already created when retrying a failed save", async () => {
    const labelNames = new Set<string>();
    let workItemAttempts = 0;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input);
      if (url.endsWith("/labels") && init?.method === "POST") {
        const { name } = JSON.parse(String(init.body)) as { name: string };
        if (labelNames.has(name.toLowerCase())) return json({ error: { message: `A label named “${name}” already exists` } }, 400);
        labelNames.add(name.toLowerCase());
        return json({ data: { ...label, name } }, 201);
      }
      if (url.endsWith(`/projects/${projectId}/work-items`) && init?.method === "POST") {
        workItemAttempts += 1;
        if (workItemAttempts === 1) return json({ error: { message: "Storage is temporarily unavailable" } }, 503);
        return json({ data: { id: "work-1" } }, 201);
      }
      return json({ data: [] }, 200);
    });
    const onSaved = vi.fn();
    const user = userEvent.setup();
    render(<WorkItemDialog projectId={projectId} phases={[]} labels={[]} onClose={() => undefined} onSaved={onSaved} />);

    await user.type(screen.getByLabelText("Title"), "Calibrate antenna");
    await user.type(screen.getByLabelText("Create and assign a new label"), "hardware");
    await user.click(screen.getByRole("button", { name: "Save work item" }));
    expect(await screen.findByText("Storage is temporarily unavailable")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Save work item" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    const labelCalls = fetchMock.mock.calls.filter(([input, init]) => String(input).endsWith("/labels") && init?.method === "POST");
    expect(labelCalls).toHaveLength(1);
    const workItemCalls = fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/work-items"));
    expect(JSON.parse(String(workItemCalls.at(-1)?.[1]?.body))).toMatchObject({ labelIds: [label.id] });
  });

  it("assigns an existing label instead of creating a duplicate", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input);
      if (url.endsWith("/labels") && init?.method === "POST") return json({ error: { message: "A label named “Hardware” already exists" } }, 400);
      if (url.endsWith(`/projects/${projectId}/work-items`) && init?.method === "POST") return json({ data: { id: "work-1" } }, 201);
      return json({ data: [] }, 200);
    });
    const onSaved = vi.fn();
    const user = userEvent.setup();
    render(<WorkItemDialog projectId={projectId} phases={[]} labels={[label]} onClose={() => undefined} onSaved={onSaved} />);

    await user.type(screen.getByLabelText("Title"), "Calibrate antenna");
    await user.type(screen.getByLabelText("Create and assign a new label"), " Hardware ");
    await user.click(screen.getByRole("button", { name: "Save work item" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).endsWith("/labels") && init?.method === "POST")).toBe(false);
    const workItemCall = fetchMock.mock.calls.find(([input]) => String(input).endsWith("/work-items"));
    expect(JSON.parse(String(workItemCall?.[1]?.body))).toMatchObject({ labelIds: [label.id] });
  });
});
