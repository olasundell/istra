import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const allowedKeys = new Set(["projectId", "disabled"]);
const invalid = (reason) => ({ state: "invalid", reason });

function statIfPresent(path) {
  return lstat(path).catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}

async function checkoutRoot(directory) {
  if (typeof directory !== "string" || !isAbsolute(directory)) return undefined;
  const workspace = await realpath(directory).catch(() => undefined);
  if (!workspace || !(await stat(workspace)).isDirectory()) return undefined;

  for (let candidate = workspace; ; candidate = dirname(candidate)) {
    // Linked worktrees and submodules have a .git file.
    if (await statIfPresent(join(candidate, ".git"))) return candidate;
    if (dirname(candidate) === candidate) return workspace;
  }
}

export async function readCheckoutConfig(directory) {
  const root = await checkoutRoot(directory).catch(() => undefined);
  if (!root) return undefined;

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
