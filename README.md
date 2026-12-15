<p align="center"><img src="assets/brand/istra-mark.png" alt="Istra logo" width="96" height="96"></p>
<h1 align="center">Istra</h1>
<p align="center"><strong>Durable project memory for the work between the plan and the proof.</strong></p>

Istra is a local-first command centre for open-ended work. It keeps the current pulse visible, turns decisions and next actions into a searchable journal, and connects requirements to work, runs, evidence and checkpoints so the next session can start with context instead of archaeology.

<p align="center">
  <img src="docs/screenshots/dashboard.jpg" alt="Istra dashboard showing a list of projects and recent activity" width="49%">
  <img src="docs/screenshots/project-detail.jpg" alt="Istra project detail showing the current pulse and operational memory" width="49%">
</p>
<p align="center"><sub>A focused dashboard for the whole portfolio, then a deep project view for the work that matters today.</sub></p>

<p align="center">
  <img src="docs/screenshots/search.jpg" alt="Istra search showing results across project memory" width="49%">
  <img src="docs/screenshots/project-detail-mobile.jpg" alt="Istra project detail on a mobile viewport" width="32%">
</p>
<p align="center"><sub>Search the whole memory, and keep the hand-off usable when the screen gets small.</sub></p>

## Why Istra

Most tools capture tasks. Istra captures continuity.

- **Current pulse** — Keep focus, next action and blockers visible at the top of every project.
- **Operational memory** — Trace intent through requirements, work queues, external blockers, runs and evidence.
- **Durable journal** — Record progress, decisions, discoveries and checkpoints with revision history.
- **Searchable by default** — Find a project, phase, work item or remembered decision without reconstructing the story.
- **Opt-in agent queueing** — Let external runners claim bounded work with leases, heartbeats and attempts while Istra keeps command execution and credentials outside the product.
- **Local and calm** — Zero-configuration SQLite or local PostgreSQL, loopback-only HTTP and portable exports; no accounts, remote sync or collaboration layer required.
- **Agent-ready** — Use the same application service from the web UI, MCP, Codex, Claude Code, Cursor, Antigravity, Hermes Agent and OpenCode.

Istra is designed for the moment after the meeting, the interrupted investigation or the half-finished build: the important thing is not only what exists, but why it exists, what was proved, and what should happen next.

## Requirements

- Node.js 24 LTS or Node.js 26 (SQLite uses the built-in `node:sqlite` module)
- pnpm 11.11.0
- Docker Compose when using the local PostgreSQL service

The repository's `.nvmrc`, package metadata, container image and CI all use the Node.js 24 compatibility baseline.

## Run locally

```bash
pnpm install
pnpm dev
```

The development UI runs at `http://127.0.0.1:5173` and proxies `/api/v1` to the local Fastify server on port `4317`.

For a production-style local build:

```bash
pnpm build
pnpm start
```

The production server serves both the UI and API at `http://127.0.0.1:4317`.

## Run PostgreSQL with Docker Compose

SQLite remains the zero-configuration default. To share PostgreSQL between the host-run API, Codex MCP, Claude Code MCP, Antigravity MCP, Hermes MCP and OpenCode MCP, start only the PostgreSQL service:

```bash
cp .env.example .env
chmod 600 .env
docker compose up --detach --wait postgres
docker compose ps postgres
```

PostgreSQL is published on host loopback only, using port `5433` by default, and persists data in the `istra-postgres-data` named volume. Set the same private password in `POSTGRES_PASSWORD` and the percent-encoded password portions of `ISTRA_DATABASE_URL` and `ISTRA_COMPOSE_DATABASE_URL`. The host URL uses `127.0.0.1:5433`; the container URL uses `postgres:5432`. Then load the ignored file into the maintenance shell and migrate:

```bash
set -a
. ./.env
set +a
pnpm storage:migrate:postgres
pnpm storage:status
```

The migration command is the supported SQLite-to-PostgreSQL cutover path. It verifies the copied data before atomically selecting PostgreSQL in the platform-local Istra configuration. Environment variables override that shared configuration.

The `istra` Compose service uses the Compose PostgreSQL service and waits for its health check. Starting the application service also starts PostgreSQL:

```bash
docker compose up --build --detach --wait istra
```

Open `http://127.0.0.1:4317`. The application container runs as a non-root user, publishes only on host loopback, and connects to PostgreSQL over the private Compose network at `postgres:5432`. PostgreSQL sockets use TCP keepalive, bounded client/server query deadlines and five-minute connection rotation. A single internal ten-second probe exits and restarts the Compose application after five consecutive database-readiness failures, discarding a poisoned connection pool. Public readiness requests do not affect that counter. Docker Compose alone still cannot restart a merely unhealthy container if the Node.js event loop itself is blocked.

Do not start the application during a host-side migration into the same PostgreSQL database. The unauthenticated API and database ports must not be exposed to a LAN or the internet.

See [Operating Istra](docs/operations.md) for configuration, upgrades, logs, off-volume backups and restore steps.

## Data and backups

The default database path is platform-specific:

- macOS: `~/Library/Application Support/Istra/istra.sqlite3`
- Linux: `${XDG_DATA_HOME:-~/.local/share}/istra/istra.sqlite3`
- Windows: `%LOCALAPPDATA%\Istra\istra.sqlite3`

Set `ISTRA_DATA_DIR` to keep SQLite elsewhere and `ISTRA_BACKUP_DIR` to separate its snapshots. Istra enables foreign keys, WAL mode and full synchronous durability, takes daily and weekly online snapshots before the first write, and creates dedicated snapshots before migrations and imports.

Use the Data management view for a portable, versioned JSON export. SQLite supports validated full-replacement import and creates a pre-import snapshot. PostgreSQL automated backups and destructive full-replacement imports are deferred; export remains available, but PostgreSQL reports backups as unavailable and rejects replacement import.

The authoritative ledger starts at migration v1 and adds the global error-report inbox in v2; SQLite v3 and PostgreSQL v4 add agent queue automation, while SQLite v4 and PostgreSQL v5 add bounded queue-change retention and project-blocker wake-ups. PostgreSQL v3 adds indexed accent-insensitive search parity. Existing databases with matching migration history upgrade transactionally; SQLite takes a pre-migration snapshot first, while incompatible legacy histories fail closed and are never deleted automatically. Istra exports format v5, accepts v3–v5 SQLite imports, and treats older imports as full replacements with disabled automation policies and no lease or attempt history. Portable v5 exports omit automation idempotency responses so lease bearer tokens are never exported; unreleased leases are restored expired with invalidated tokens and must be recovered or released explicitly.

## MCP

The stdio MCP server uses the same application service and storage selection as the UI:

```bash
pnpm mcp
```

For a project-scoped Codex configuration, add the following to `.codex/config.toml`, replacing the path with this checkout's absolute path:

```toml
[mcp_servers.istra]
command = "pnpm"
args = ["--dir", "/absolute/path/to/Istra", "mcp"]
required = false
default_tools_approval_mode = "writes"
```

MCP provides read/search and non-destructive create, edit and archive tools. `report_error` records a bounded, sanitised report of a perceived Istra MCP, plugin, instruction, or workflow fault; it is not for bugs in the user’s project. Istra deliberately does not expose hard deletion, import or backup restoration.

For recorded runs, `startedAt` is optional and defaults to the creation time. Verified and failed runs must include `endedAt`, so incomplete proof cannot be presented as finished.

## Codex plugin

The installable plugin source lives in `plugins/istra`. It packages the stdio MCP server, the `istra-project-memory` skill, and the implicitly triggered `istra-error-reporting` skill. The latter tells agents when to report Istra faults autonomously, safely, and without blocking the user’s task.

Use a checkout-root `.istrarc` to select an Istra project or opt out of Istra across the agent plugins. [Checkout configuration](plugins/istra/README.md#checkout-configuration)

Build the self-contained plugin runtime with:

```bash
pnpm build:plugin
```

The resulting `plugins/istra/dist/mcp/stdio.mjs` needs Node.js 24 or newer at runtime, but does not depend on this checkout's `node_modules`. Codex and Claude Code share a host-aware `.mcp.json` bootstrap; Cursor uses a sibling `mcp.json` with Cursor's `${PLUGIN_ROOT}` substitution; Antigravity uses plugin-root `mcp_config.json`; Hermes and OpenCode point at the same bundled server through host-specific configuration. All packaged clients read the same platform-local storage configuration and environment overrides as the web application, so no plugin creates a second data path.

Add this repository as a Codex marketplace and install the plugin:

```bash
codex plugin marketplace add olasundell/istra
codex plugin add istra@istra
```

For unpublished local development, use the checkout's absolute path in the marketplace-add command.

To rebuild and refresh an existing local installation from this checkout:

```bash
pnpm plugin:refresh:codex
# Select a different existing local marketplace, or inspect the plan first:
pnpm plugin:refresh:codex --marketplace NAME --dry-run
```

The default target is `istra@personal`. Its registered source must be a dedicated local plugin directory outside this checkout and Codex's cache, such as `~/plugins/istra`. The command discovers that source through `codex plugin list`; it does not change marketplace registration. It builds the plugin, runs the package tests, assigns a unique version to the copied Codex manifest, and reinstalls through `codex plugin add`. It verifies installed file hashes, MCP tool discovery, the running bundle's startup fingerprint, and storage readiness. The previous source is retained at the printed path and restored if installation or verification fails. Repository manifest versions remain unchanged; the command does not stage, commit, push or move the Git checkout. The build can update the generated plugin artefacts.

**After a successful refresh, fully quit and relaunch the desktop app that hosts Codex, then reopen your chat.** Reloading a window or reopening a chat can load fresh skills while keeping its old MCP process alive. Follow the command's printed prompt: call `get_runtime_info` from that chat and compare `bundleSha256` with the printed expected hash, then check `get_storage_status`. The fingerprint is captured when the MCP process starts, so an old process cannot report a newer on-disk bundle as its own. A matching live response completes verification; the command's separate MCP smoke test alone does not establish adoption in an existing chat. The command does not restart the app for you.

Ctrl-C and SIGTERM cancel the refresh, clean up its lock and restore the previous source if replacement has begun. A force-killed process cannot perform recovery: if a later run reports an existing `.refresh.lock`, confirm no refresh is running, inspect the source and any printed previous/failed copies, and reconcile the installation before removing that lock. Do not remove another active run's lock.

## Claude Code plugin

The same `plugins/istra` bundle is a Claude Code plugin with full operational-memory and bounded Istra error-reporting skills. Add this repository as a marketplace and install Istra for all Claude Code projects:

```bash
claude plugin marketplace add olasundell/istra --scope user
claude plugin install istra@istra --scope user
```

For local development before the marketplace changes are published, add the checkout instead:

```bash
claude plugin marketplace add /absolute/path/to/Istra --scope user
claude plugin install istra@istra --scope user
```

Claude Code exposes the skills as `/istra:istra-project-memory` and `/istra:istra-error-reporting`. The plugin MCP configuration resolves the cached runtime through `${CLAUDE_PLUGIN_ROOT}`, so installed versions never depend on the source checkout. Run `/reload-plugins` in an existing Claude Code session after an install or update; new sessions load it automatically.

Claude Code caches marketplace plugins by the manifest version. Bump `plugins/istra/.claude-plugin/plugin.json` for every published Claude Code plugin update. Host manifests are versioned independently, so a Claude Code or Hermes bump does not imply a Codex, Cursor, Antigravity or npm package release.

## Cursor plugin

The same `plugins/istra` bundle is a Cursor plugin: it loads the bundled stdio MCP server, the shared operational-memory and error-reporting skills, an always-on project-memory rule, and slash commands. Cursor writes use `client: "cursor-plugin:istra"`.

For local development, copy the plugin directory (Cursor rejects a symlink whose target is outside `~/.cursor/plugins/local`) and reload the window:

```bash
mkdir -p ~/.cursor/plugins/local
rsync -a --delete /absolute/path/to/istra/plugins/istra/ ~/.cursor/plugins/local/istra/
```

Then run **Developer: Reload Window**. Cursor exposes `/istra-pulse`, `/istra-checkpoint` and `/istra-report-fault`. Cursor expands `${PLUGIN_ROOT}` in `mcp.json` to the installed plugin directory, so a copied or marketplace install does not depend on the source checkout.

The repository-root `.cursor-plugin/marketplace.json` is ready for a later Cursor Marketplace submission. Bump `plugins/istra/.cursor-plugin/plugin.json` independently of other host manifests.

## Antigravity plugin

The same `plugins/istra` bundle is an Antigravity plugin: it loads the bundled stdio MCP server through `mcp_config.json`, the shared operational-memory and error-reporting skills, an always-on project-memory rule, and a `.istrarc` checkout guard. Antigravity writes use `client: "antigravity-plugin:istra"`.

Validate and install the plugin locally with the Antigravity CLI:

```bash
agy plugin validate ./plugins/istra
agy plugin install /absolute/path/to/istra/plugins/istra
```

Antigravity installs the plugin into its per-user profile and expands `${PLUGIN_ROOT}` to the installed plugin directory, so the copied plugin does not depend on this checkout. Its skills are available as `/istra-project-memory` and `/istra-error-reporting`. Antigravity namespaces the bundled server as `istra_istra` and lazy-loads its tools through `call_mcp_tool` by default; the checkout guard covers that path and eager MCP tool calls.

`agy plugin validate` reports expected multi-tool warnings for `.mcp.json`, `mcp.json`, `hooks/hooks.json` and `commands/`, which belong to other hosts. Run it without `--strict` in CI, or filter those known files from its `--json` findings.

The repository does not yet include an Antigravity marketplace submission. Local stdio plugins are not carried over to Antigravity Remote Agents.

## Hermes Agent plugin

With Hermes Agent 0.20.0 or newer, the repository root is an installable plugin with namespaced operational-memory and error-reporting skills. Install and enable it, then add the bundled Istra runtime through Hermes' separate MCP configuration surface:

```bash
hermes plugins install olasundell/istra --enable
ISTRA_HERMES_ROOT="$(dirname "$(hermes config path)")/plugins/istra"
hermes mcp add istra --command node --args "$ISTRA_HERMES_ROOT/plugins/istra/dist/mcp/stdio.mjs"
hermes mcp test istra
```

The test output must report a successful connection and discovered Istra tools; its process exit status alone is not sufficient. If it reports that the optional `mcp` Python SDK is missing, install Hermes MCP support by following [Hermes' official guidance](https://hermes-agent.nousresearch.com/docs/guides/use-mcp-with-hermes/), then repeat the test.

Start a new session with `hermes -s istra:istra-project-memory`. Hermes exposes Istra calls with the `mcp__istra__` prefix and records writes with `client: "hermes-plugin:istra"`.

Hermes' public plugin API does not register MCP servers, so the explicit `hermes mcp add` step is required rather than being hidden in plugin import side effects. See [the Hermes plugin guide](hermes/README.md) for updates and storage configuration.

## OpenCode plugin

The `plugins/istra` directory is an npm package named `opencode-istra`. Once published, install it globally on OpenCode 2.

```bash
opencode plugin add opencode-istra
```

On OpenCode 1, use `opencode plugin opencode-istra --global`.

The plugin adds the bundled `istra` MCP server and operational project-memory instructions. It honours an existing Istra MCP configuration and uses the same storage as the application.

For local development, add the package to `opencode.json`.

```json
{
  "plugins": [{ "package": "file:///absolute/path/to/Istra/plugins/istra" }]
}
```

On OpenCode 1, use `"plugin": ["/absolute/path/to/Istra/plugins/istra"]`. Store backups outside the `plugin/` and `plugins/` discovery directories.

## Commands

```bash
pnpm dev            # API and Vite development servers
pnpm build          # server, web and packaged plugin builds
pnpm build:app      # server and web build without rebuilding plugin artefacts
pnpm build:plugin   # self-contained MCP runtime and multi-client plugin package
pnpm plugin:refresh:codex # rebuild, test and refresh the existing local Codex plugin
pnpm start          # production-style loopback server
pnpm migrate        # open the database and apply pending migrations
pnpm storage:status # show the selected backend and redacted readiness status
pnpm storage:migrate:postgres # copy local SQLite data to PostgreSQL and activate it
pnpm mcp            # stdio MCP server from source
pnpm typecheck      # browser and server TypeScript checks
pnpm test           # unit and integration tests
pnpm test:postgres  # live PostgreSQL suite (requires TEST_DATABASE_URL)
pnpm check          # typecheck, tests and all production builds
pnpm test:plugin    # verify the packaged Codex, Claude Code, Cursor, Antigravity, Hermes and OpenCode plugins
pnpm test:e2e       # Playwright browser journeys
pnpm test:deploy    # guarded deployment contract tests (no live database)
pnpm test:codex-plugin-refresh # isolated Codex refresh and rollback checks
pnpm deploy:production -- --help # trial-first PostgreSQL deploy and rollback usage
```

## Architecture

- `src/domain` contains shared contracts and validation schemas.
- `src/application` contains the use-case service and persistence port.
- `src/infrastructure/sqlite` contains the default local backend, imports and snapshot backups.
- `src/infrastructure/postgres` contains PostgreSQL migrations, repositories and search.
- `src/adapters/http` and `src/adapters/mcp` expose the same application service.
- `src/web` contains the React application.

Native HTTP listeners bind to loopback by default. The container listens internally on all interfaces but Compose publishes it only on host loopback. Browser mutations require JSON and reject foreign Host and Origin values. There are no accounts, remote synchronisation or collaboration features in v1.

## Licence

Istra is licensed under the [MIT License](LICENSE).
