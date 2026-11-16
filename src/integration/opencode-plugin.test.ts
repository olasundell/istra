// @vitest-environment node

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const execFileAsync = promisify(execFile);
// Subprocess start-up is much slower than the 5 s default on a contended machine.
const subprocessTestTimeout = 30_000;
const pluginRoot = resolve("plugins/istra");
const entry = pathToFileURL(resolve(pluginRoot, "dist/server.mjs")).href;
const runtimePath = resolve(pluginRoot, "dist/mcp/stdio.mjs");
const instructionPath = resolve(pluginRoot, "instructions/opencode-project-memory.md");

afterEach(() => vi.unstubAllEnvs());

describe("OpenCode plugin package", () => {
  it("declares an OpenCode server export and packages its runtime assets", async () => {
    const manifest = JSON.parse(await readFile(resolve(pluginRoot, "package.json"), "utf8")) as Record<string, unknown>;
    const instructions = await readFile(instructionPath, "utf8");

    expect(manifest).toMatchObject({
      name: "opencode-istra",
      description: "Durable operational project memory for OpenCode.",
      type: "module",
      main: "./dist/server.mjs",
      exports: { "./server": "./dist/server.mjs" },
      engines: { node: ">=24.0.0", opencode: ">=1.17.15 <3" },
    });

    const npmCache = await mkdtemp(join(tmpdir(), "istra-opencode-npm-cache-"));
    let packagedFiles: string[] | undefined;

    try {
      const { stdout } = await execFileAsync("npm", ["pack", "--dry-run", "--json", "--cache", npmCache], { cwd: pluginRoot });
      const [pack] = JSON.parse(stdout) as Array<{ files: Array<{ path: string }> }>;
      packagedFiles = pack?.files.map(({ path }) => path);
    } finally {
      await rm(npmCache, { force: true, recursive: true });
    }

    expect(packagedFiles).toEqual(expect.arrayContaining([
      ".claude-plugin/plugin.json",
      ".codex-plugin/plugin.json",
      ".mcp.json",
      "dist/server.mjs",
      "dist/mcp/stdio.mjs",
      "instructions/opencode-project-memory.md",
      "skills/istra-project-memory/SKILL.md",
      "skills/istra-error-reporting/SKILL.md",
      "skills/istra-error-reporting/agents/openai.yaml",
    ]));
    expect(instructions).toContain("Call `istra_resolve_project` first with the current checkout path.");
    expect(instructions).toContain("Call `istra_get_project_pulse_summary`");
    for (const tool of ["istra_list_requirements_page", "istra_list_operational_work_items_page", "istra_list_external_blockers", "istra_list_evidence_page"]) {
      expect(instructions).toContain(`\`${tool}\``);
    }
    for (const tool of ["istra_create_requirement", "istra_update_requirement", "istra_create_work_item", "istra_update_work_item", "istra_create_evidence"]) {
      expect(instructions).toContain(`\`${tool}\``);
    }
    expect(instructions).toContain("Record meaningful verification commands with `istra_create_run`");
    expect(instructions.toLocaleLowerCase()).toContain("link evidence to the exact acceptance criteria and work items");
    expect(instructions).toContain("Never create evidence overrides.");
    expect(instructions).toContain("Confirm that `istra_save_checkpoint` returned its snapshot identifier and digest.");
    expect(instructions).toContain("`istra_report_error`");
    expect(instructions).toMatch(/Never report user-project bugs/i);
    expect(instructions).toMatch(/Never recursively report a failure of `istra_report_error`/i);
  }, subprocessTestTimeout);

  it("adds Istra on OpenCode 1 only when the user has not already configured it", async () => {
    vi.stubEnv("PATH", dirname(process.execPath));
    const { default: plugin } = await import(entry) as typeof import("../adapters/opencode/plugin.js");
    const hooks = await plugin.server({} as Parameters<typeof plugin.server>[0]);
    const config = { instructions: ["existing.md"] };

    await hooks.config?.(config);
    await hooks.config?.(config);

    expect(plugin.id).toBe("istra");
    expect(config).toMatchObject({
      mcp: {
        istra: {
          type: "local",
          command: [process.execPath, runtimePath],
          enabled: true,
          timeout: 120_000,
        },
      },
      instructions: ["existing.md"],
    });

    const override = { type: "remote", url: "https://example.test/mcp", enabled: false } as const;
    const overridden = {
      mcp: { istra: override },
    };
    await hooks.config?.(overridden);

    expect(overridden).toEqual({ mcp: { istra: override } });
  });

  it("adds the OpenCode 1 instructions only while Istra is connected", async () => {
    const { default: plugin } = await import(entry) as typeof import("../adapters/opencode/plugin.js");
    const directory = "/workspace/project";
    const status = vi.fn()
      .mockResolvedValueOnce({ data: { istra: { status: "failed" } } })
      .mockRejectedValueOnce(new Error("MCP status unavailable"))
      .mockResolvedValue({ data: { istra: { status: "connected" } } });
    const hooks = await plugin.server({ client: { mcp: { status } }, directory } as unknown as Parameters<typeof plugin.server>[0]);
    const addInstructions = hooks["experimental.chat.system.transform"]!;
    const input = {} as Parameters<typeof addInstructions>[0];
    const system = ["Existing instructions"];

    await addInstructions(input, { system });
    await addInstructions(input, { system });
    expect(system).toEqual(["Existing instructions"]);

    await addInstructions(input, { system });
    await addInstructions(input, { system });
    expect(system).toEqual(["Existing instructions", await readFile(instructionPath, "utf8")]);
    expect(status).toHaveBeenCalledWith({ query: { directory }, signal: expect.any(AbortSignal) });
  });

  it("registers Istra and its instructions through the OpenCode 2 setup API", async () => {
    vi.stubEnv("PATH", dirname(process.execPath));
    const { default: plugin } = await import(entry) as typeof import("../adapters/opencode/plugin.js");
    type Context = Parameters<typeof plugin.setup>[0];
    const transform = vi.fn<Context["mcp"]["transform"]>().mockResolvedValue(undefined);
    const hook = vi.fn<Context["session"]["hook"]>().mockResolvedValue(undefined);

    await plugin.setup({ mcp: { transform }, session: { hook } });

    expect(transform).toHaveBeenCalledOnce();
    const [registerMcp] = transform.mock.calls[0]!;
    const set = vi.fn();
    registerMcp({ get: () => undefined, set });
    expect(set).toHaveBeenCalledExactlyOnceWith("istra", {
      type: "local",
      command: [process.execPath, runtimePath],
      codemode: false,
      timeout: { startup: 120_000, catalog: 120_000, execution: 120_000 },
    });

    registerMcp({ get: () => ({ type: "remote", url: "https://example.test/mcp", disabled: true }), set });
    expect(set).toHaveBeenCalledOnce();

    expect(hook).toHaveBeenCalledOnce();
    const [hookName, addInstructions] = hook.mock.calls[0]!;
    expect(hookName).toBe("context");
    const existing = { type: "text", text: "Existing instructions" };
    const system = [existing];
    addInstructions({ system, tools: { other_mcp_tool: {} } });
    addInstructions({ system, tools: { istra_resolve_project: {} } });
    expect(system).toEqual([existing]);

    const tools = { istra_resolve_project: {}, istra_get_project_pulse_summary: {} };
    addInstructions({ system, tools });
    addInstructions({ system, tools });
    expect(system).toEqual([existing, { type: "text", text: await readFile(instructionPath, "utf8") }]);

    const disconnectedSystem = [existing];
    addInstructions({ system: disconnectedSystem, tools: {} });
    expect(disconnectedSystem).toEqual([existing]);
  });
});
