---
name: istra-report-fault
description: Report a bounded Istra MCP, plugin, instruction, or workflow fault.
---

Apply the local `.istrarc` check in `istra-project-memory` before any Istra MCP call. Continue with Istra only if the checkout check permits it.

Follow the `istra-error-reporting` skill. Use `client: "cursor-plugin:istra"`.

Call `report_error` only for faults in Istra itself. Do not report bugs in the user’s project. Never include secrets. Never report a `report_error` failure through `report_error`. Continue the user’s work after filing.
