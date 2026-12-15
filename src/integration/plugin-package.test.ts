// @vitest-environment node

import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";
import { readCheckoutConfig } from "../../plugins/istra/scripts/checkout-config.mjs";
import type { CheckpointSaveResult, ErrorReport, Project } from "../domain/contracts.js";
import { createRuntime } from "../infrastructure/runtime.js";

const pluginRoot = resolve("plugins/istra");
// Subprocess start-up is much slower than the 5 s default on a contended machine.
const subprocessTestTimeout = 30_000;
const temporaryDirectories: string[] = [];
const projectId = "550e8400-e29b-41d4-a716-446655440000";

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })));
});

describe("Codex plugin package", () => {
  it("declares a valid local MCP server and bundled project-memory skill", async () => {
    const marketplace = JSON.parse(
      await readFile(resolve(".agents/plugins/marketplace.json"), "utf8"),
    ) as Record<string, unknown>;
    const manifest = JSON.parse(await readFile(join(pluginRoot, ".codex-plugin/plugin.json"), "utf8")) as Record<string, unknown>;
    const mcp = JSON.parse(await readFile(join(pluginRoot, ".mcp.json"), "utf8")) as { mcpServers: Record<string, unknown> };
    const skill = await readFile(join(pluginRoot, "skills/istra-project-memory/SKILL.md"), "utf8");
    const agentMetadata = await readFile(join(pluginRoot, "skills/istra-project-memory/agents/openai.yaml"), "utf8");
    const reportingSkill = await readFile(join(pluginRoot, "skills/istra-error-reporting/SKILL.md"), "utf8");
    const reportingMetadata = await readFile(join(pluginRoot, "skills/istra-error-reporting/agents/openai.yaml"), "utf8");

    expect(marketplace).toEqual({
      name: "istra",
      interface: { displayName: "Istra" },
      plugins: [
        {
          name: "istra",
          source: { source: "local", path: "./plugins/istra" },
          policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
          category: "Productivity",
        },
      ],
    });
    expect(manifest).toMatchObject({
      name: "istra",
      description: "Durable operational project memory for open-ended work in Codex.",
      mcpServers: "./.mcp.json",
      skills: "./skills/",
      interface: {
        longDescription: expect.stringMatching(/report perceived Istra faults/i),
        defaultPrompt: expect.arrayContaining([
          expect.stringMatching(/requirements and work queue/i),
          expect.stringMatching(/verification run and link its evidence/i),
        ]),
      },
    });
    expect(mcp.mcpServers).toHaveProperty("istra");
    expect(skill).toContain('client: "codex-plugin:istra"');
    expect(skill).toContain('client: "claude-plugin:istra"');
    expect(skill).toContain('client: "cursor-plugin:istra"');
    expect(skill).toContain('client: "antigravity-plugin:istra"');
    expect(agentMetadata).toMatch(/requirements, work and evidence/i);
    expect(reportingMetadata).toMatch(/allow_implicit_invocation: true/);
    expect(reportingSkill).toMatch(/report(?:ing)? concrete or strongly suspected faults/i);
    expect(reportingSkill).toContain("Before any Istra MCP call, apply the local `.istrarc` check");
    expect(reportingSkill).toContain("Never report a `report_error` failure");
    const checkoutCheck = skill.indexOf("Before any Istra MCP call");
    expect(checkoutCheck).toBeGreaterThanOrEqual(0);
    expect(skill.indexOf("call `resolve_project`")).toBeGreaterThan(checkoutCheck);
    expect(skill).toContain("Include `projectId` when configured.");
    expect(skill).toContain("Call `get_project_pulse_summary`");
    for (const tool of ["list_requirements_page", "list_operational_work_items_page", "list_external_blockers", "list_evidence_page"]) {
      expect(skill).toContain(`\`${tool}\``);
    }
    for (const tool of ["create_requirement", "update_requirement", "create_work_item", "update_work_item", "create_evidence"]) {
      expect(skill).toContain(`\`${tool}\``);
    }
    expect(skill).toContain("Record meaningful verification commands with `create_run`");
    expect(skill.toLocaleLowerCase()).toContain("link evidence to the exact acceptance criteria and work items");
    expect(skill).toContain("Never create evidence overrides.");
    expect(skill).toContain("Confirm that `save_checkpoint` returned its snapshot identifier and digest.");
    expect(skill).toContain("Do not bypass it through REST, direct SQLite access or a second persistence mechanism.");
  });

  it("runs the shared Codex and Claude pre-tool hook against the active checkout", async () => {
    const checkout = await mkdtemp(join(tmpdir(), "istra-checkout-"));
    const installation = await mkdtemp(join(tmpdir(), "istra-hook-package-"));
    temporaryDirectories.push(checkout, installation);
    await Promise.all([
      cp(join(pluginRoot, "hooks"), join(installation, "hooks"), { recursive: true }),
      cp(join(pluginRoot, "scripts"), join(installation, "scripts"), { recursive: true }),
    ]);
    const { hooks } = JSON.parse(await readFile(join(installation, "hooks/hooks.json"), "utf8")) as {
      hooks: { PreToolUse: Array<{ matcher: string; hooks: Array<{ command: string }> }> };
    };
    const preToolUse = hooks.PreToolUse[0]!;
    const matcher = new RegExp(preToolUse.matcher);
    expect(matcher.test("mcp__istra__resolve_project")).toBe(true);
    expect(matcher.test("mcp__plugin_istra_istra__report_error")).toBe(true);
    expect(matcher.test("mcp__another_server__get_project")).toBe(false);
    expect(preToolUse.hooks[0]?.command).toBe('node "${CLAUDE_PLUGIN_ROOT}/scripts/check-before-istra-tool.mjs"');

    execFileSync("git", ["init", "--quiet"], { cwd: checkout });
    const nested = join(checkout, "src");
    await mkdir(nested);
    await writeFile(join(installation, ".istrarc"), '{"disabled":true}');
    const marker = join(checkout, ".istrarc");
    const runHook = () => execFileSync(process.execPath, [join(installation, "scripts/check-before-istra-tool.mjs")], {
      cwd: installation,
      encoding: "utf8",
      input: JSON.stringify({ cwd: nested, tool_name: "mcp__istra__resolve_project" }),
    });

    expect(runHook()).toBe("");
    await writeFile(marker, JSON.stringify({ projectId }));
    expect(runHook()).toBe("");
    await writeFile(marker, '{"disabled":true}');
    expect(JSON.parse(runHook())).toMatchObject({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: expect.stringMatching(/disabled/),
      },
    });
    await writeFile(marker, "{");
    expect(JSON.parse(runHook())).toMatchObject({
      hookSpecificOutput: {
        permissionDecision: "deny",
        permissionDecisionReason: expect.stringMatching(/malformed JSON/),
      },
    });
  }, subprocessTestTimeout);

  it("runs the bundled stdio server outside the checkout and shares the application database", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "istra-plugin-test-"));
    const isolatedRoot = await mkdtemp(join(tmpdir(), "istra-plugin-package-"));
    temporaryDirectories.push(dataDir, isolatedRoot);
    await cp(pluginRoot, isolatedRoot, { recursive: true });
    const packagedMcp = JSON.parse(await readFile(join(isolatedRoot, ".mcp.json"), "utf8")) as {
      mcpServers: { istra: { command: string; args: string[] } };
    };
    const environment = Object.fromEntries(
      Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
    );
    const transport = new StdioClientTransport({
      command: packagedMcp.mcpServers.istra.command,
      args: packagedMcp.mcpServers.istra.args,
      cwd: isolatedRoot,
      env: {
        ...environment,
        CLAUDE_PLUGIN_ROOT: "",
        ISTRA_STORAGE: "sqlite",
        ISTRA_DATABASE_URL: "",
        ISTRA_DATA_DIR: dataDir,
      },
      stderr: "pipe",
    });
    const client = new Client({ name: "istra-plugin-test", version: "1.0.0" });

    try {
      await client.connect(transport);
      const tools = await client.listTools();
      expect(tools.tools.map(({ name }) => name)).toEqual(expect.arrayContaining([
        "create_evidence",
        "create_requirement",
        "create_run",
        "get_project_pulse_summary",
        "get_project_pulse",
        "get_storage_status",
        "get_runtime_info",
        "list_evidence_page",
        "list_operational_work_items_page",
        "list_requirements_page",
        "report_error",
        "list_error_reports_page",
        "get_error_report",
        "update_error_report",
        "resolve_project",
        "save_checkpoint",
        "search",
      ]));
      const bundledByName = new Map(tools.tools.map((tool) => [tool.name, tool]));
      const checkpointSchema = bundledByName.get("save_checkpoint")?.inputSchema as {
        properties?: Record<string, { anyOf?: Array<{ type?: string }> }>;
      };
      expect(checkpointSchema.properties?.nextAction?.anyOf).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: "string" }),
        expect.objectContaining({ type: "null" }),
      ]));
      expect(bundledByName.get("create_run")?.description).toMatch(/verified or failed outcomes, endedAt is required/i);

      const runtimeInfo = await client.callTool({ name: "get_runtime_info", arguments: {} });
      expect(runtimeInfo.isError).not.toBe(true);
      expect(runtimeInfo.structuredContent).toEqual({
        result: {
          bundleSha256: createHash("sha256").update(await readFile(join(isolatedRoot, "dist/mcp/stdio.mjs"))).digest("hex"),
          startedAt: expect.any(String),
        },
      });

      const created = await client.callTool({
        name: "create_project",
        arguments: { title: "Plugin-visible project", client: "plugin-package-test" },
      });
      const project = (created.structuredContent as { result: Project }).result;

      const incompleteRun = await client.callTool({
        name: "create_run",
        arguments: {
          projectId: project.id,
          idempotencyKey: "plugin-package-incomplete-run",
          client: "plugin-package-test",
          command: "pnpm test",
          outcome: "verified",
          exitCode: 0,
        },
      });
      expect(incompleteRun).toMatchObject({
        isError: true,
        structuredContent: {
          error: {
            code: "VALIDATION_ERROR",
            details: { fieldErrors: { endedAt: expect.arrayContaining(["A verified run must be complete"]) } },
          },
        },
      });

      const saved = await client.callTool({
        name: "save_checkpoint",
        arguments: {
          projectId: project.id,
          expectedVersion: project.version,
          content: "Verified the bundled checkpoint response.",
          currentFocus: null,
          nextAction: null,
          blockers: [],
          idempotencyKey: "plugin-package-checkpoint",
          client: "plugin-package-test",
        },
      });
      const checkpoint = (saved.structuredContent as { result: CheckpointSaveResult }).result;
      expect(checkpoint).toMatchObject({
        checkpoint: { projectId: project.id, kind: "checkpoint" },
        snapshot: {
          id: expect.any(String),
          digest: expect.any(String),
          schemaVersion: 3,
          capturedAt: expect.any(String),
        },
      });
      expect(checkpoint.snapshot.id).not.toHaveLength(0);
      expect(checkpoint.snapshot.digest).toMatch(/^[a-f0-9]{64}$/);

      const reported = await client.callTool({
        name: "report_error",
        arguments: {
          kind: "design",
          component: "instructions",
          summary: "The error-reporting policy is misleading",
          observation: "A workflow instruction contradicts the tool contract.",
          idempotencyKey: "plugin-package-error-report",
          client: "plugin-package-test",
        },
      });
      const report = (reported.structuredContent as { result: ErrorReport }).result;
      expect(report).toMatchObject({ kind: "design", status: "open" });

      const application = await createRuntime({ dataDir });
      expect((await application.service.getProject(project.id))?.project.title).toBe("Plugin-visible project");
      expect((await application.service.getErrorReport(report.id))?.report).toMatchObject({ id: report.id, kind: "design" });
      await application.close();
    } finally {
      await client.close();
      await transport.close();
    }
  }, subprocessTestTimeout);

  it.runIf(Boolean(process.env.TEST_DATABASE_URL))("runs the isolated bundled MCP against PostgreSQL", async () => {
    const isolatedRoot = await mkdtemp(join(tmpdir(), "istra-plugin-postgres-"));
    const dataDir = await mkdtemp(join(tmpdir(), "istra-plugin-postgres-config-"));
    temporaryDirectories.push(isolatedRoot, dataDir);
    await cp(pluginRoot, isolatedRoot, { recursive: true });
    const environment = Object.fromEntries(
      Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
    );
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["./dist/mcp/stdio.mjs"],
      cwd: isolatedRoot,
      env: {
        ...environment,
        ISTRA_STORAGE: "postgresql",
        ISTRA_DATABASE_URL: process.env.TEST_DATABASE_URL!,
        ISTRA_DATA_DIR: dataDir,
      },
      stderr: "pipe",
    });
    const client = new Client({ name: "istra-plugin-postgres-test", version: "1.0.0" });

    try {
      await client.connect(transport);
      const response = await client.callTool({ name: "get_storage_status", arguments: {} });
      expect(response.isError).not.toBe(true);
      expect(response.structuredContent).toMatchObject({
        result: {
          backend: "postgresql",
          target: expect.stringMatching(/^postgres(?:ql)?:\/\//),
          schemaVersion: expect.any(Number),
          ready: true,
          automaticBackups: false,
          importSupported: false,
        },
      });
      const target = new URL((response.structuredContent as { result: { target: string } }).result.target);
      expect({ username: target.username, password: target.password, search: target.search, hash: target.hash }).toEqual({
        username: "",
        password: "",
        search: "",
        hash: "",
      });
    } finally {
      await client.close();
      await transport.close();
    }
  }, subprocessTestTimeout);
});

describe("Istra checkout configuration", () => {
  it.each([
    ["absent", undefined, { state: "enabled" }],
    ["empty object", "{}", { state: "enabled", projectId: undefined }],
    ["configured project", JSON.stringify({ projectId, disabled: false }), { state: "enabled", projectId }],
    ["checkout opt-out", '{"disabled":true}', { state: "disabled" }],
    ["opt-out with an invalid project ID", '{"disabled":true,"projectId":1}', { state: "disabled" }],
    ["blank", "", { state: "invalid", reason: expect.stringMatching(/blank/) }],
    ["whitespace only", " \n\t", { state: "invalid", reason: expect.stringMatching(/blank/) }],
    ["malformed JSON", "{", { state: "invalid", reason: expect.stringMatching(/malformed JSON/) }],
    ["non-object JSON", "null", { state: "invalid", reason: expect.stringMatching(/JSON object/) }],
    ["misspelt setting", '{"disbaled":true}', { state: "invalid", reason: expect.stringMatching(/only the projectId and disabled keys/) }],
    ["invalid flag", '{"disabled":"true"}', { state: "invalid", reason: expect.stringMatching(/disabled.*boolean/) }],
    ["invalid project ID", '{"projectId":"project"}', { state: "invalid", reason: expect.stringMatching(/projectId.*UUID/) }],
  ] as const)("checks the %s case in a non-Git workspace", async (_case, contents, expected) => {
    const checkout = await mkdtemp(join(tmpdir(), "istra-checkout-"));
    temporaryDirectories.push(checkout);
    if (contents !== undefined) await writeFile(join(checkout, ".istrarc"), contents);
    await expect(readCheckoutConfig(checkout)).resolves.toMatchObject(expected);
  });
});
