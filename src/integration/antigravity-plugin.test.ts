// @vitest-environment node

import { execSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";

const repositoryRoot = resolve(".");
const pluginRoot = resolve("plugins/istra");
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })));
});

describe("Antigravity plugin package", () => {
  it("declares a valid plugin manifest, checkout hook and cache-safe runtime", async () => {
    const manifest = JSON.parse(
      await readFile(join(pluginRoot, ".antigravity-plugin/plugin.json"), "utf8"),
    ) as Record<string, unknown>;
    const mcp = JSON.parse(await readFile(join(pluginRoot, "mcp_config.json"), "utf8")) as {
      mcpServers: { istra: { command: string; args: string[]; cwd: string } };
    };
    const hooks = JSON.parse(await readFile(join(pluginRoot, "hooks.json"), "utf8")) as {
      "istra-checkout-guard": {
        enabled: boolean;
        PreToolUse: Array<{
          matcher: string;
          hooks: Array<{ type: string; command: string; timeout: number }>;
        }>;
      };
    };
    const packaged = JSON.parse(await readFile(join(pluginRoot, "package.json"), "utf8")) as { files: string[] };
    const readme = await readFile(join(repositoryRoot, "README.md"), "utf8");
    const pluginReadme = await readFile(join(pluginRoot, "README.md"), "utf8");

    expect(manifest).toMatchObject({
      $schema: "https://antigravity.google/schemas/v1/plugin.json",
      name: "istra",
      displayName: "Istra",
      version: "0.1.0",
      description: "Durable operational project memory for open-ended work in Antigravity.",
      logo: "assets/istra-mark.png",
      author: { name: "Istra contributors" },
      homepage: "https://github.com/olasundell/istra#readme",
      repository: "https://github.com/olasundell/istra",
      license: "MIT",
      keywords: [
        "project-memory",
        "checkpoints",
        "requirements",
        "evidence",
        "error-reporting",
        "local-first",
      ],
    });
    expect(manifest.suggestedPrompts).toHaveLength(3);
    expect(mcp.mcpServers.istra).toEqual({
      command: "node",
      args: ["${PLUGIN_ROOT}/dist/mcp/stdio.mjs"],
      cwd: "${PLUGIN_ROOT}",
    });
    expect(mcp.mcpServers.istra.args[0]).not.toMatch(/[/\\]Users[/\\]|[/\\]home[/\\]/);

    expect(hooks).toEqual({
      "istra-checkout-guard": {
        enabled: true,
        PreToolUse: [
          {
            matcher: "call_mcp_tool|mcp_istra_istra_.*",
            hooks: [
              {
                type: "command",
                command: "node ./scripts/antigravity-checkout-hook.mjs",
                timeout: 10,
              },
            ],
          },
        ],
      },
    });
    const matcher = new RegExp(hooks["istra-checkout-guard"].PreToolUse[0]!.matcher);
    expect(matcher.test("call_mcp_tool")).toBe(true);
    expect(matcher.test("mcp_istra_istra_resolve_project")).toBe(true);
    expect(matcher.test("mcp_other_resolve_project")).toBe(false);

    expect(packaged.files).toEqual(expect.arrayContaining([
      ".antigravity-plugin",
      "mcp_config.json",
      "hooks.json",
      "rules",
      "scripts",
      "skills",
    ]));
    for (const docs of [readme, pluginReadme]) {
      expect(docs).toContain("agy plugin validate");
      expect(docs).toContain("agy plugin install");
      expect(docs).toContain('client: "antigravity-plugin:istra"');
    }
  });

  it("checks the workspace .istrarc before dispatching Istra tools in a copied plugin", async () => {
    const isolatedRoot = await mkdtemp(join(tmpdir(), "istra antigravity hook "));
    const workspace = await mkdtemp(join(tmpdir(), "istra-antigravity-workspace-"));
    const secondWorkspace = await mkdtemp(join(tmpdir(), "istra-antigravity-workspace-"));
    temporaryDirectories.push(isolatedRoot, workspace, secondWorkspace);
    await cp(join(pluginRoot, ".antigravity-plugin"), join(isolatedRoot, ".antigravity-plugin"), { recursive: true });
    await cp(join(pluginRoot, "scripts"), join(isolatedRoot, "scripts"), { recursive: true });
    await cp(join(pluginRoot, "hooks.json"), join(isolatedRoot, "hooks.json"));
    const manifest = JSON.parse(
      await readFile(join(isolatedRoot, ".antigravity-plugin/plugin.json"), "utf8"),
    ) as { name: string };
    expect(manifest.name).toBe("istra");
    const hooks = JSON.parse(await readFile(join(isolatedRoot, "hooks.json"), "utf8")) as {
      "istra-checkout-guard": {
        PreToolUse: Array<{ hooks: Array<{ command: string }> }>;
      };
    };
    const [handler] = hooks["istra-checkout-guard"].PreToolUse[0]!.hooks;
    expect(handler?.command).toBe("node ./scripts/antigravity-checkout-hook.mjs");
    const command = handler?.command ?? "";

    const baseInput = () => ({
      hookEventName: "PreToolUse",
      conversationId: "ec33ebf9-0cba-4100-8142-c61503f6c587",
      toolCall: {
        id: "toolu_01",
        name: "call_mcp_tool",
        args: {
          ServerName: "istra_istra",
          ToolName: "resolve_project",
          Arguments: { workspacePath: secondWorkspace },
        },
      },
      workspacePaths: [workspace],
      cwd: workspace,
    });
    const runWith = (input: unknown) => JSON.parse(execSync(command, {
      cwd: isolatedRoot,
      encoding: "utf8",
      input: typeof input === "string" ? input : JSON.stringify(input),
    })) as unknown;
    const run = (overrides: Record<string, unknown> = {}) => runWith({ ...baseInput(), ...overrides });
    const runTool = (toolCall: Record<string, unknown>, overrides: Record<string, unknown> = {}) =>
      run({ ...overrides, toolCall: { ...baseInput().toolCall, ...toolCall } });

    const rcPath = join(workspace, ".istrarc");
    await writeFile(join(isolatedRoot, ".istrarc"), '{"disabled":true}');
    expect(run()).toEqual({});

    await writeFile(rcPath, '{"projectId":"c5be78a3-31be-4851-8276-7f4094f60082"}');
    expect(run()).toEqual({});

    await writeFile(rcPath, '{"disabled":true}');
    expect(run()).toEqual({ decision: "deny", reason: "Istra is disabled for this checkout." });
    expect(runTool({
      args: { ServerName: "istra", ToolName: "save_checkpoint", Arguments: {} },
    })).toEqual({ decision: "deny", reason: "Istra is disabled for this checkout." });
    expect(runTool({
      name: "mcp_istra_istra_save_checkpoint",
      args: {},
    })).toEqual({ decision: "deny", reason: "Istra is disabled for this checkout." });
    expect(runTool({
      args: { ServerName: "other", ToolName: "resolve_project", Arguments: {} },
    })).toEqual({});
    expect(runTool({
      name: "mcp_other_resolve_project",
      args: {},
    })).toEqual({});

    await mkdir(join(workspace, ".git"));
    const nested = join(workspace, "packages/app");
    await mkdir(nested, { recursive: true });
    expect(run({ workspacePaths: [nested], cwd: nested })).toEqual({
      decision: "deny",
      reason: "Istra is disabled for this checkout.",
    });

    expect(run({ workspacePaths: undefined, cwd: undefined })).toMatchObject({
      decision: "deny",
      reason: expect.stringMatching(/could not be identified/),
    });
    expect(run({ workspacePaths: [workspace, secondWorkspace], cwd: secondWorkspace })).toEqual({});
    expect(run({ workspacePaths: [workspace, secondWorkspace], cwd: "" })).toMatchObject({
      decision: "deny",
      reason: expect.stringMatching(/could not be identified/),
    });

    await writeFile(rcPath, " \n");
    expect(run()).toMatchObject({
      decision: "deny",
      reason: expect.stringMatching(/\.istrarc is blank/),
    });

    await writeFile(rcPath, '{"disabled":');
    expect(run()).toMatchObject({
      decision: "deny",
      reason: expect.stringMatching(/malformed JSON/),
    });

    await writeFile(rcPath, '{"projectId":"project"}');
    expect(run()).toMatchObject({
      decision: "deny",
      reason: expect.stringMatching(/projectId.*UUID/),
    });

    expect(runWith("{")).toMatchObject({
      decision: "deny",
      reason: expect.stringMatching(/could not verify/),
    });
  }, 30_000);

  it("runs the copied Antigravity MCP bundle outside the checkout", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "istra-antigravity-data-"));
    const isolatedRoot = await mkdtemp(join(tmpdir(), "istra-antigravity-plugin-"));
    const workspace = await mkdtemp(join(tmpdir(), "istra-antigravity-workspace-"));
    temporaryDirectories.push(dataDir, isolatedRoot, workspace);
    await cp(pluginRoot, isolatedRoot, { recursive: true });

    const mcp = JSON.parse(await readFile(join(isolatedRoot, "mcp_config.json"), "utf8")) as {
      mcpServers: { istra: { command: string; args: string[]; cwd: string } };
    };
    const expandPluginRoot = (value: string) => value.replaceAll("${PLUGIN_ROOT}", isolatedRoot);
    const environment = Object.fromEntries(
      Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
    );
    const transport = new StdioClientTransport({
      command: mcp.mcpServers.istra.command,
      args: mcp.mcpServers.istra.args.map(expandPluginRoot),
      cwd: expandPluginRoot(mcp.mcpServers.istra.cwd),
      env: {
        ...environment,
        ISTRA_STORAGE: "sqlite",
        ISTRA_DATABASE_URL: "",
        ISTRA_DATA_DIR: dataDir,
      },
      stderr: "pipe",
    });
    const client = new Client({ name: "istra-antigravity-plugin-test", version: "1.0.0" });

    try {
      await client.connect(transport);
      const tools = await client.listTools();
      expect(tools.tools.map(({ name }) => name)).toEqual(expect.arrayContaining([
        "create_evidence",
        "create_run",
        "get_project_pulse_summary",
        "report_error",
        "resolve_project",
        "save_checkpoint",
      ]));
    } finally {
      await client.close();
      await transport.close();
    }
  }, 30_000);

  it("shares full skills while preserving Antigravity write provenance", async () => {
    const projectMemory = await readFile(join(pluginRoot, "skills/istra-project-memory/SKILL.md"), "utf8");
    const errorReporting = await readFile(join(pluginRoot, "skills/istra-error-reporting/SKILL.md"), "utf8");
    const rule = await readFile(join(pluginRoot, "rules/AGENTS.md"), "utf8");

    expect(projectMemory).toContain('client: "antigravity-plugin:istra"');
    expect(projectMemory).toMatch(
      /`client: "codex-plugin:istra"` in Codex.*`client: "antigravity-plugin:istra"` in Antigravity/,
    );
    expect(errorReporting).toMatch(/Codex, Claude Code, Cursor, Antigravity or OpenCode plugins/);
    expect(errorReporting).toContain('client: "antigravity-plugin:istra"');
    expect(errorReporting).toContain("Never report a `report_error` failure");
    expect(rule).not.toMatch(/^---\n/);
    expect(rule).toMatch(/\.istrarc` check.*before any Istra MCP call/);
    expect(rule).toContain('client: "antigravity-plugin:istra"');
    expect(rule).toContain("`istra-project-memory`");
    expect(rule).toContain("`istra-error-reporting`");
  });
});
