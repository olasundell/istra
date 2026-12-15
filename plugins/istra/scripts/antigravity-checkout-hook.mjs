import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { readCheckoutConfig } from "./checkout-config.mjs";

const allow = {};
const deny = (reason) => ({ decision: "deny", reason });
const isAbsolutePath = (path) => typeof path === "string" && isAbsolute(path);
const istraServers = new Set(["istra", "istra_istra"]);

function workspaceDirectory(input) {
  const roots = Array.isArray(input?.workspacePaths)
    ? [...new Set(input.workspacePaths.filter(isAbsolutePath))]
    : [];

  if (roots.length === 1) return roots[0];
  if (isAbsolutePath(input?.cwd)) return input.cwd;
  return undefined;
}

function isIstraToolCall(input) {
  const call = input?.toolCall;
  if (!call || typeof call !== "object") return false;
  const name = typeof call.name === "string" ? call.name : "";
  if (name.startsWith("mcp_istra_istra_")) return true;
  if (name !== "call_mcp_tool") return false;
  const serverName = call.args?.ServerName ?? call.args?.serverName;
  return typeof serverName === "string" && istraServers.has(serverName);
}

async function check(input) {
  if (!isIstraToolCall(input)) return allow;

  const config = await readCheckoutConfig(workspaceDirectory(input));
  if (config?.state === "enabled") return allow;
  if (config?.state === "disabled") return deny("Istra is disabled for this checkout.");
  return deny(config?.reason ?? "The Istra checkout could not be identified.");
}

let response;
try {
  const input = JSON.parse(readFileSync(0, "utf8"));
  response = await check(input);
} catch {
  // Antigravity ignores non-zero hook exits, so safety failures must deny explicitly.
  response = deny("Istra could not verify the active checkout for .istrarc.");
}
process.stdout.write(JSON.stringify(response));
