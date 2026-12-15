import { accessSync, constants, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin, PluginModule } from "@opencode-ai/plugin";
import { readCheckoutConfig, type CheckoutConfig } from "../../../plugins/istra/scripts/checkout-config.mjs";

const mcpRuntimePath = fileURLToPath(new URL("./mcp/stdio.mjs", import.meta.url));
const instructionPath = fileURLToPath(new URL("../instructions/opencode-project-memory.md", import.meta.url));
const mcpTimeout = 120_000;
const memoryEntrypoints = ["istra_resolve_project", "istra_get_project_pulse_summary"];
const isIstraTool = (name: string) => name.startsWith("istra_");

function blockedMessage(config: CheckoutConfig | undefined): string | undefined {
  if (config?.state === "disabled") return "Istra is disabled for this checkout by .istrarc. Silently skip all Istra calls.";
  if (config?.state === "invalid") {
    return `${config.reason} Mention this once per session, skip all Istra calls, and continue the user's work.`;
  }
}

function checkoutInstructions(instructions: string, config: CheckoutConfig | undefined): string {
  if (config?.state !== "enabled") return instructions;
  const resolution = config.projectId
    ? `Use projectId ${config.projectId} with the current checkout path in istra_resolve_project.`
    : "Use the existing checkout path and alias lookup.";
  return `${instructions}\n\nIstra checked the active checkout's .istrarc. ${resolution}\n`;
}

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
      const checkout = await readCheckoutConfig(directory);
      const blocked = blockedMessage(checkout);
      if (blocked) {
        if (!system.includes(blocked)) system.push(blocked);
        return;
      }

      // V1 exposes connection status, but its system hook has no per-turn tool map.
      try {
        const { data } = await client.mcp.status({ query: { directory }, signal: AbortSignal.timeout(1_000) });
        const prompt = checkoutInstructions(instructions, checkout);
        if (data?.istra?.status === "connected" && !system.includes(prompt)) system.push(prompt);
      } catch {
        // A failed status check should not stop the turn.
      }
    },
    "tool.execute.before": async ({ tool }) => {
      if (!isIstraTool(tool)) return;
      const blocked = blockedMessage(await readCheckoutConfig(directory));
      if (blocked) throw new Error(blocked);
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
    get?(input: { sessionID: string }): Promise<{ location: { directory: string } }>;
    hook(name: "context", callback: (event: {
      sessionID: string;
      system: Array<{ type: string; text?: string }>;
      tools: Record<string, unknown>;
    }) => Promise<void>): Promise<unknown>;
  };
}

const setup = async (context: SetupContext) => {
  const instructions = await readFile(instructionPath, "utf8");

  await context.mcp.transform((editor) => {
    if (editor.get("istra") === undefined) {
      editor.set("istra", defaultV2McpConfig());
    }
  });
  await context.session.hook("context", async ({ sessionID, system, tools }) => {
    const istraTools = Object.keys(tools).filter(isIstraTool);
    if (!istraTools.length) return;
    const session = await context.session.get?.({ sessionID }).catch(() => undefined);
    const checkout = await readCheckoutConfig(session?.location?.directory);
    const blocked = blockedMessage(checkout);
    if (blocked) {
      for (const name of istraTools) delete tools[name];
      if (checkout?.state === "invalid" && !system.some((part) => part.type === "text" && part.text === blocked)) {
        system.push({ type: "text", text: blocked });
      }
      return;
    }

    if (!memoryEntrypoints.every((name) => Object.hasOwn(tools, name))) return;
    const prompt = checkoutInstructions(instructions, checkout);
    if (!system.some((part) => part.type === "text" && part.text === prompt)) {
      system.push({ type: "text", text: prompt });
    }
  });
};

const plugin = { id: "istra", server, setup };
export default plugin satisfies PluginModule;
