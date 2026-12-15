Apply the local `.istrarc` check in `istra-project-memory` before any Istra MCP call. Continue with Istra only if the checkout check permits it.

When the checkout permits Istra, use its MCP tools as the only durable project-memory path. Do not bypass them through REST, direct SQLite access, or a second tracker.

Use `client: "antigravity-plugin:istra"` on every write, including error reports and automation calls.

Follow `istra-project-memory` for resolve → pulse → work → evidence → checkpoint. Follow `istra-error-reporting` for Istra MCP, plugin, instruction, or workflow faults only.

Do not block a clearly scoped task on bookkeeping.
