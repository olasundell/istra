import { statSync, accessSync, constants } from "node:fs";
import { stat, readFile, realpath, lstat } from "node:fs/promises";
import { join, isAbsolute, dirname, delimiter } from "node:path";
import { fileURLToPath } from "node:url";
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const allowedKeys = /* @__PURE__ */ new Set(["projectId", "disabled"]);
const invalid = (reason) => ({ state: "invalid", reason });
function statIfPresent(path) {
  return lstat(path).catch((error) => {
    if (error.code === "ENOENT") return void 0;
    throw error;
  });
}
async function checkoutRoot(directory) {
  if (typeof directory !== "string" || !isAbsolute(directory)) return void 0;
  const workspace = await realpath(directory).catch(() => void 0);
  if (!workspace || !(await stat(workspace)).isDirectory()) return void 0;
  for (let candidate = workspace; ; candidate = dirname(candidate)) {
    if (await statIfPresent(join(candidate, ".git"))) return candidate;
    if (dirname(candidate) === candidate) return workspace;
  }
}
async function readCheckoutConfig(directory) {
  const root = await checkoutRoot(directory).catch(() => void 0);
  if (!root) return void 0;
  const file = join(root, ".istrarc");
  let contents;
  try {
    const info = await statIfPresent(file);
    if (!info) return { state: "enabled" };
    const target = info.isSymbolicLink() ? await stat(file) : info;
    if (!target.isFile()) return invalid(".istrarc must be a regular file.");
    contents = await readFile(file, "utf8");
  } catch {
    return invalid(".istrarc could not be read.");
  }
  if (!contents.trim()) return invalid(".istrarc is blank. Use {} for an empty configuration.");
  let config;
  try {
    config = JSON.parse(contents);
  } catch {
    return invalid(".istrarc contains malformed JSON.");
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    return invalid(".istrarc must contain a JSON object.");
  }
  if (Object.keys(config).some((key) => !allowedKeys.has(key))) {
    return invalid(".istrarc supports only the projectId and disabled keys.");
  }
  if (Object.hasOwn(config, "disabled") && typeof config.disabled !== "boolean") {
    return invalid("The disabled setting in .istrarc must be a boolean.");
  }
  if (config.disabled) return { state: "disabled" };
  const { projectId } = config;
  if (Object.hasOwn(config, "projectId") && (typeof projectId !== "string" || !uuid.test(projectId))) {
    return invalid("The projectId setting in .istrarc must be an Istra project UUID.");
  }
  return { state: "enabled", projectId };
}
const mcpRuntimePath = fileURLToPath(new URL("./mcp/stdio.mjs", import.meta.url));
const instructionPath = fileURLToPath(new URL("../instructions/opencode-project-memory.md", import.meta.url));
const mcpTimeout = 12e4;
const memoryEntrypoints = ["istra_resolve_project", "istra_get_project_pulse_summary"];
const isIstraTool = (name) => name.startsWith("istra_");
function blockedMessage(config) {
  if (config?.state === "disabled") return "Istra is disabled for this checkout by .istrarc. Silently skip all Istra calls.";
  if (config?.state === "invalid") {
    return `${config.reason} Mention this once per session, skip all Istra calls, and continue the user's work.`;
  }
}
function checkoutInstructions(instructions, config) {
  if (config?.state !== "enabled") return instructions;
  const resolution = config.projectId ? `Use projectId ${config.projectId} with the current checkout path in istra_resolve_project.` : "Use the existing checkout path and alias lookup.";
  return `${instructions}

Istra checked the active checkout's .istrarc. ${resolution}
`;
}
function nodeExecutable() {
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
    }
  }
  return process.release.name === "node" && !process.versions.bun ? process.execPath : name;
}
const server = async ({ client, directory }) => {
  const instructions = await readFile(instructionPath, "utf8");
  return {
    config: async (config) => {
      config.mcp ??= {};
      config.mcp.istra ??= {
        type: "local",
        command: [nodeExecutable(), mcpRuntimePath],
        enabled: true,
        timeout: mcpTimeout
      };
    },
    "experimental.chat.system.transform": async (_input, { system }) => {
      const checkout = await readCheckoutConfig(directory);
      const blocked = blockedMessage(checkout);
      if (blocked) {
        if (!system.includes(blocked)) system.push(blocked);
        return;
      }
      try {
        const { data } = await client.mcp.status({ query: { directory }, signal: AbortSignal.timeout(1e3) });
        const prompt = checkoutInstructions(instructions, checkout);
        if (data?.istra?.status === "connected" && !system.includes(prompt)) system.push(prompt);
      } catch {
      }
    },
    "tool.execute.before": async ({ tool }) => {
      if (!isIstraTool(tool)) return;
      const blocked = blockedMessage(await readCheckoutConfig(directory));
      if (blocked) throw new Error(blocked);
    }
  };
};
const defaultV2McpConfig = () => ({
  type: "local",
  command: [nodeExecutable(), mcpRuntimePath],
  codemode: false,
  timeout: { startup: mcpTimeout, catalog: mcpTimeout, execution: mcpTimeout }
});
const setup = async (context) => {
  const instructions = await readFile(instructionPath, "utf8");
  await context.mcp.transform((editor) => {
    if (editor.get("istra") === void 0) {
      editor.set("istra", defaultV2McpConfig());
    }
  });
  await context.session.hook("context", async ({ sessionID, system, tools }) => {
    const istraTools = Object.keys(tools).filter(isIstraTool);
    if (!istraTools.length) return;
    const session = await context.session.get?.({ sessionID }).catch(() => void 0);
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
export {
  plugin as default
};
