import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { readCheckoutConfig } from "./checkout-config.mjs";

const allow = { permission: "allow" };
const deny = (message) => ({ permission: "deny", agent_message: message });
const isAbsolutePath = (path) => typeof path === "string" && isAbsolute(path);

function workspaceDirectory(input) {
  const roots = Array.isArray(input.workspace_roots)
    ? [...new Set(input.workspace_roots.filter(isAbsolutePath))]
    : [];

  if (roots.length === 1) return roots[0];
  if (isAbsolutePath(input.cwd)) return input.cwd;
  if (roots.length === 0) return process.env.CURSOR_PROJECT_DIR;
}

async function check(input) {
  if (input?.mcp_server_name !== "istra") return allow;

  const config = await readCheckoutConfig(workspaceDirectory(input));
  if (config?.state === "enabled") return allow;
  if (config?.state === "disabled") return deny("Istra is disabled for this checkout.");
  return deny(config?.reason ?? "The Istra checkout could not be identified.");
}

let input;
try {
  input = JSON.parse(readFileSync(0, "utf8"));
} catch {
  // Only a named Istra server is in scope for this hook.
}
console.log(JSON.stringify(await check(input)));
