import { readFileSync } from "node:fs";
import { readCheckoutConfig } from "./checkout-config.mjs";

async function checkHookInput() {
  try {
    const { cwd } = JSON.parse(readFileSync(0, "utf8"));
    return await readCheckoutConfig(cwd);
  } catch {
    return undefined;
  }
}

const checkout = await checkHookInput();
if (checkout?.state !== "enabled") {
  let reason = "Istra could not verify the active checkout for .istrarc.";
  if (checkout?.state === "disabled") reason = "Istra is disabled for this checkout by .istrarc.";
  if (checkout?.state === "invalid") reason = checkout.reason;

  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  }));
}
