import { accessSync, constants, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin, PluginModule } from "@opencode-ai/plugin";

const mcpRuntimePath = fileURLToPath(new URL("./mcp/stdio.mjs", import.meta.url));
const instructionPath = fileURLToPath(new URL("../instructions/opencode-project-memory.md", import.meta.url));
const mcpTimeout = 120_000;
const memoryEntrypoints = ["istra_resolve_project", "istra_get_project_pulse_summary"];

function nodeExecutable(): string {
  const name = process.platform === "win32" ? "node.exe" : "node";
  const directories = (process.env.PATH ?? "").split(delimiter).filter(isAbsolute);
  if (process.platform === "darwin") directories.push("/opt/homebrew/bin", "/usr/local/bin");
  for (const directory of directories) {
    const candidate = join(directory, name);
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // The directory may have no Node installation, or the file may not be executable.
    }
  }

  // The native OpenCode executable runs Bun, where execPath is not Node.
  return process.release.name === "node" && !process.versions.bun ? process.execPath : name;
}

const server: Plugin = async ({ client, directory }) => {
  const instructions = await readFile(instructionPath, "utf8");
  return {
    config: async (config) => {
      config.mcp ??= {};
      config.mcp.istra ??= {
        type: "local",
        command: [nodeExecutable(), mcpRuntimePath],
        enabled: true,
        timeout: mcpTimeout,
      };
    },
    "experimental.chat.system.transform": async (_input, { system }) => {
      // V1 exposes connection status, but its system hook has no per-turn tool map.
      try {
        const { data } = await client.mcp.status({ query: { directory }, signal: AbortSignal.timeout(1_000) });
        if (data?.istra?.status === "connected" && !system.includes(instructions)) system.push(instructions);
      } catch {
        // A failed status check should not stop the turn.
      }
    },
  };
};

const defaultV2McpConfig = () => ({
  type: "local",
  command: [nodeExecutable(), mcpRuntimePath],
  codemode: false,
  timeout: { startup: mcpTimeout, catalog: mcpTimeout, execution: mcpTimeout },
} as const);

interface SetupContext {
  mcp: {
    transform(callback: (editor: {
      get(name: string): unknown;
      set(name: string, config: ReturnType<typeof defaultV2McpConfig>): void;
    }) => void): Promise<unknown>;
  };
  session: {
    hook(name: "context", callback: (event: {
      system: Array<{ type: string; text?: string }>;
      tools: Record<string, unknown>;
    }) => void): Promise<unknown>;
  };
}

const setup = async (context: SetupContext) => {
  const instructions = await readFile(instructionPath, "utf8");

  await context.mcp.transform((editor) => {
    if (editor.get("istra") === undefined) {
      editor.set("istra", defaultV2McpConfig());
    }
  });
  await context.session.hook("context", ({ system, tools }) => {
    if (!memoryEntrypoints.every((name) => Object.hasOwn(tools, name))) return;
    if (!system.some((part) => part.type === "text" && part.text === instructions)) {
      system.push({ type: "text", text: instructions });
    }
  });
};

const plugin = { id: "istra", server, setup };
export default plugin satisfies PluginModule;
