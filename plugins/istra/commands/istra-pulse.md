---
name: istra-pulse
description: Resolve this checkout to an Istra project and surface the current pulse.
---

Apply the local `.istrarc` check in `istra-project-memory` before any Istra MCP call. Continue with Istra only if the checkout check permits it.

Follow the `istra-project-memory` begin-work path. Do not checkpoint.

1. Call `resolve_project` with the current checkout path as `workspacePath`. Include `projectId` when configured. If the configured ID is unknown or conflicts with the workspace links, report the reason and stop the Istra workflow.
2. If exactly one project matches, use it. If a path-only lookup finds no match, call `list_projects` with a narrow query before considering a new project. If several projects remain plausible, ask the user to confirm the project.
3. Call `get_project_pulse_summary`.
4. Briefly surface focus, next action, relevant requirements, active work, blockers, and failed or stale evidence.
