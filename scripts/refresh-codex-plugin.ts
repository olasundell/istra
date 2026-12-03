import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { copyFile, cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

export interface RefreshOptions {
  marketplace: string
  dryRun: boolean
}

interface Command {
  command: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  capture: boolean
  signal?: AbortSignal
}

type CommandRunner = (command: Command) => Promise<string>
interface SmokeResult { toolCount: number; storageBackend: string }
export interface RefreshResult {
  pluginId: string
  version: string
  source: string
  previousSource: string
  cache: string
  bundleSha256: string
  toolCount: number
  storageBackend: string
}

interface RefreshDependencies {
  repoRoot?: string
  env?: NodeJS.ProcessEnv
  run?: CommandRunner
  smoke?: typeof verifyInstalledMcp
  log?: (message: string) => void
  signal?: AbortSignal
}

interface InstalledPlugin {
  pluginId: string
  version: string
  enabled: boolean
  source: { source: string; path?: string }
}

export function parseRefreshArguments(argv: string[]): RefreshOptions & { help: boolean } {
  const options = { marketplace: 'personal', dryRun: false, help: false }
  const seen = new Set<string>()
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!
    if (index === 0 && argument === '--') continue
    if (seen.has(argument)) throw new Error(`Duplicate option: ${argument}`)
    seen.add(argument)
    if (argument === '--help') options.help = true
    else if (argument === '--dry-run') options.dryRun = true
    else if (argument === '--marketplace') {
      const value = argv[++index]
      if (!value || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) throw new Error('--marketplace requires a simple marketplace name')
      options.marketplace = value
    } else throw new Error(`Unknown option: ${argument}`)
  }
  return options
}

const runCommand: CommandRunner = async ({ command, args, cwd, env, capture, signal }) => new Promise((resolveCommand, reject) => {
  const child = spawn(command, args, { cwd, env, signal, stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit' })
  let stdout = ''
  child.stdout?.on('data', (data: Buffer) => {
    stdout += data.toString()
    if (stdout.length > 2_000_000) child.kill()
  })
  // Drain captured diagnostics without printing potentially private connection details.
  child.stderr?.resume()
  child.on('error', (error) => {
    // Await close after cancellation before a rollback can move files used by the child.
    if (error.name !== 'AbortError') reject(new Error(`Could not start ${command}`))
  })
  child.on('close', (code) => code === 0
    ? resolveCommand(stdout)
    : reject(new Error(`${command} ${args.slice(0, 3).join(' ')} failed (exit ${code ?? 'interrupted'})`)))
})

function within(parent: string, child: string): boolean {
  const path = relative(parent, child)
  return path === '' || (path !== '..' && !path.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(path))
}

async function exists(path: string): Promise<boolean> {
  try { await lstat(path); return true } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

async function fileHashes(root: string): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {}
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isSymbolicLink()) throw new Error(`Plugin contains a symlink: ${relative(root, path)}`)
      if (entry.isDirectory()) await visit(path)
      else if (entry.isFile()) hashes[relative(root, path)] = createHash('sha256').update(await readFile(path)).digest('hex')
      else throw new Error(`Plugin contains a non-regular file: ${relative(root, path)}`)
    }
  }
  await visit(root)
  return hashes
}

async function verifyFiles(root: string, expected: Record<string, string>): Promise<void> {
  const actual = await fileHashes(root)
  for (const [path, hash] of Object.entries(expected)) {
    if (actual[path] !== hash) throw new Error(`Plugin file verification failed: ${path}`)
  }
}

async function readManifest(root: string): Promise<{ name: string; version: string; [key: string]: unknown }> {
  const manifest = JSON.parse(await readFile(join(root, '.codex-plugin', 'plugin.json'), 'utf8')) as { name: string; version: string }
  if (manifest.name !== 'istra' || !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?(?:\+[A-Za-z0-9.-]+)?$/.test(manifest.version)) {
    throw new Error('Expected a valid Istra Codex plugin manifest')
  }
  return manifest
}

export async function verifyInstalledMcp(root: string, expectedHash: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<SmokeResult> {
  const config = JSON.parse(await readFile(join(root, '.mcp.json'), 'utf8')) as {
    mcpServers: { istra: { command: string; args: string[]; cwd?: string } }
  }
  const mcp = config.mcpServers.istra
  const environment = Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined))
  delete environment.CLAUDE_PLUGIN_ROOT
  const transport = new StdioClientTransport({ command: mcp.command, args: mcp.args, cwd: resolve(root, mcp.cwd ?? '.'), env: environment, stderr: 'pipe' })
  transport.stderr?.on('data', () => undefined)
  const client = new Client({ name: 'istra-codex-plugin-refresh', version: '1.0.0' })
  try {
    await client.connect(transport, { timeout: 20_000, signal })
    const { tools } = await client.listTools({}, { timeout: 20_000, signal })
    for (const name of ['get_runtime_info', 'get_storage_status', 'resolve_project', 'save_checkpoint']) {
      if (!tools.some((tool) => tool.name === name)) throw new Error('Missing required MCP tool')
    }
    const call = async (name: string): Promise<Record<string, unknown>> => {
      const response = await client.callTool({ name, arguments: {} }, undefined, { timeout: 20_000, signal })
      const content = response.structuredContent as { result?: unknown } | undefined
      if (response.isError || !content?.result || typeof content.result !== 'object' || Array.isArray(content.result)) throw new Error('MCP call failed')
      return content.result as Record<string, unknown>
    }
    const fingerprint = await call('get_runtime_info')
    if (fingerprint.bundleSha256 !== expectedHash) throw new Error('MCP fingerprint does not match the installed bundle')
    const storage = await call('get_storage_status')
    if (storage.ready !== true || typeof storage.backend !== 'string') throw new Error('Istra storage is not ready')
    return { toolCount: tools.length, storageBackend: storage.backend }
  } catch {
    throw new Error('Installed MCP smoke test failed: check the plugin bootstrap, runtime fingerprint and Istra storage readiness')
  } finally {
    await client.close()
    await transport.close()
  }
}

export function restartInstructions(result: RefreshResult): string {
  return `Installed ${result.pluginId} ${result.version}.
Verified installed file hashes, ${result.toolCount} MCP tools, the startup fingerprint and ready ${result.storageBackend} storage.
Previous plugin source retained at: ${result.previousSource}

The current chat's MCP connection has NOT been verified by this command.
1. Fully quit and relaunch the desktop app that hosts Codex. Reloading the window or reopening this chat is insufficient.
2. Reopen your chat and ask: "Call Istra get_runtime_info and get_storage_status. Confirm bundleSha256 equals ${result.bundleSha256} and storage is ready."
Only a matching response from that chat confirms the refreshed runtime is active there.
If get_runtime_info is unavailable or its hash differs, the chat has not loaded this build.`
}

export async function refreshCodexPlugin(options: RefreshOptions, dependencies: RefreshDependencies = {}): Promise<RefreshResult | null> {
  const repoRoot = await realpath(dependencies.repoRoot ?? resolve(dirname(fileURLToPath(import.meta.url)), '..'))
  const env = dependencies.env ?? process.env
  const run = dependencies.run ?? runCommand
  const log = dependencies.log ?? console.log
  const smoke = dependencies.smoke ?? verifyInstalledMcp
  const signal = dependencies.signal
  const checkCancellation = () => {
    if (signal?.aborted) throw new Error('Refresh interrupted')
  }
  checkCancellation()
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(options.marketplace)) throw new Error('Invalid marketplace name')
  const pluginId = `istra@${options.marketplace}`
  const codexHome = resolve(env.CODEX_HOME ?? join(homedir(), '.codex'))
  const cacheRoot = join(codexHome, 'plugins', 'cache', options.marketplace, 'istra')
  const command = async (args: string[], recovering = false) => {
    if (!recovering) checkCancellation()
    const output = await run({ command: 'codex', args, cwd: repoRoot, env, capture: true, signal: recovering ? undefined : signal })
    if (!recovering) checkCancellation()
    return output
  }
  const installed = async (recovering = false): Promise<InstalledPlugin> => {
    let listing: { installed?: InstalledPlugin[] }
    try { listing = JSON.parse(await command(['plugin', 'list', '--marketplace', options.marketplace, '--json'], recovering)) as typeof listing } catch {
      throw new Error('Could not read the Codex plugin list')
    }
    const plugin = listing.installed?.find((item) => item.pluginId === pluginId)
    if (!plugin?.enabled || plugin.source?.source !== 'local' || !plugin.source.path || !isAbsolute(plugin.source.path)) {
      throw new Error(`${pluginId} must already be an enabled local plugin; select its marketplace with --marketplace NAME`)
    }
    return plugin
  }
  const initial = await installed()
  const source = resolve(initial.source.path!)
  if (!(await lstat(source)).isDirectory() || (await lstat(source)).isSymbolicLink()) throw new Error('Plugin source must be a real directory')
  const canonicalSource = await realpath(source)
  const canonicalCache = await realpath(join(codexHome, 'plugins', 'cache'))
  if (within(repoRoot, canonicalSource) || within(canonicalSource, repoRoot) || within(canonicalCache, canonicalSource) || within(canonicalSource, canonicalCache)) {
    throw new Error('Plugin source must be separate from the checkout and Codex cache; register a dedicated local plugin source directory')
  }
  if ((await readManifest(source)).version !== initial.version) throw new Error('Local plugin source version differs from the installed version; reconcile it before refreshing')
  const builtRoot = join(repoRoot, 'plugins', 'istra')
  await readManifest(builtRoot)
  if (options.dryRun) {
    log(`Dry run: rebuild ${builtRoot}, run package tests, refresh ${pluginId} from ${source}, then verify its installed files and MCP runtime.\nA full desktop-app quit and relaunch, followed by native get_runtime_info verification, will still be required.`)
    return null
  }

  const lock = `${source}.refresh.lock`
  try { await mkdir(lock) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`Refresh lock already exists: ${lock}. Check for an active or interrupted refresh before removing it.`)
    throw error
  }
  let staging: string | undefined
  try {
    const before = await fileHashes(source)
    const packageManager = env.npm_execpath
    const pnpm = (task: string) => run({
      command: packageManager && /\.[cm]?js$/.test(packageManager) ? process.execPath : packageManager ?? 'pnpm',
      args: packageManager && /\.[cm]?js$/.test(packageManager) ? [packageManager, task] : [task],
      cwd: repoRoot, env, capture: false, signal,
    })
    log('Rebuilding the plugin and running package tests before changing the installed source…')
    await pnpm('build:plugin')
    checkCancellation()
    await pnpm('test:plugin')
    checkCancellation()

    const id = `${new Date().toISOString().replace(/\D/g, '')}-${randomBytes(4).toString('hex')}`
    staging = await mkdtemp(join(dirname(source), '.istra-refresh-'))
    const candidate = join(staging, 'candidate')
    await cp(builtRoot, candidate, {
      recursive: true, errorOnExist: true, force: false,
      filter: (path) => {
        const parts = relative(builtRoot, path).split(/[\\/]/)
        return parts[0] !== 'dist' && !parts.some((part) => ['node_modules', '.git', '.DS_Store'].includes(part))
      },
    })
    await mkdir(join(candidate, 'dist', 'mcp'), { recursive: true })
    for (const entrypoint of ['server.mjs', join('mcp', 'stdio.mjs')]) {
      await copyFile(join(builtRoot, 'dist', entrypoint), join(candidate, 'dist', entrypoint))
    }
    const manifest = await readManifest(candidate)
    const version = `${manifest.version.split('+')[0]}+codex.refresh-${id}`
    manifest.version = version
    await writeFile(join(candidate, '.codex-plugin', 'plugin.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    const expected = await fileHashes(candidate)
    const bundleSha256 = expected[join('dist', 'mcp', 'stdio.mjs')]
    if (!bundleSha256 || !expected[join('dist', 'server.mjs')]) throw new Error('Rebuild did not produce both plugin entrypoints')
    const cache = join(cacheRoot, version)
    const previousSource = `${source}.previous.refresh-${id}`
    const failedSource = `${source}.failed.refresh-${id}`
    for (const path of [cache, previousSource, failedSource]) if (await exists(path)) throw new Error('A generated refresh path already exists')
    const current = await installed()
    if (current.version !== initial.version || current.source.path !== initial.source.path) throw new Error('Codex installation changed during verification')
    const sourceNow = await fileHashes(source)
    if (JSON.stringify(Object.entries(before).sort()) !== JSON.stringify(Object.entries(sourceNow).sort())) throw new Error('Local plugin source changed during verification')
    checkCancellation()
    await rename(source, previousSource)
    try {
      await rename(candidate, source)
      await command(['plugin', 'add', pluginId, '--json'])
      const refreshed = await installed()
      if (refreshed.version !== version || refreshed.source.path !== initial.source.path) throw new Error('Codex did not enable the expected plugin version and source')
      await verifyFiles(source, expected)
      await verifyFiles(cache, expected)
      const verified = await smoke(cache, bundleSha256, env, signal)
      checkCancellation()
      const result = { pluginId, version, source, previousSource, cache, bundleSha256, ...verified }
      log(restartInstructions(result))
      return result
    } catch (error) {
      try {
        if (await exists(source)) await rename(source, failedSource)
        await rename(previousSource, source)
        await command(['plugin', 'add', pluginId, '--json'], true)
        const restored = await installed(true)
        if (restored.version !== initial.version || restored.source.path !== initial.source.path) throw new Error('Restored installation does not match its original version and source')
        await verifyFiles(source, before)
        log(`Restored ${pluginId} ${initial.version}. Failed candidate retained at: ${failedSource}`)
      } catch {
        throw new Error(`Refresh failed and rollback could not be verified. Inspect ${source}, ${previousSource} and ${failedSource} before retrying.`)
      }
      throw error
    }
  } finally {
    try {
      if (staging) await rm(staging, { recursive: true, force: true })
    } finally {
      await rm(lock, { recursive: true })
    }
  }
}

export const usage = `Usage: pnpm plugin:refresh:codex [--marketplace NAME] [--dry-run]

Rebuild, test and refresh an existing local Istra Codex plugin (default: istra@personal).
Keeps a previous-source copy and restores it if installation or verification fails.
Does not stage, commit, push, move the checkout or restart Codex. The build can update generated artefacts.
Fully quit/relaunch the desktop app afterwards, then verify the printed bundle SHA-256
through get_runtime_info in your chat.`

async function main(): Promise<void> {
  const cancellation = new AbortController()
  let interruptedExitCode: number | undefined
  const interrupt = (code: number) => {
    interruptedExitCode = code
    cancellation.abort()
  }
  const onInterrupt = () => interrupt(130)
  const onTerminate = () => interrupt(143)
  process.on('SIGINT', onInterrupt)
  process.on('SIGTERM', onTerminate)
  try {
    const options = parseRefreshArguments(process.argv.slice(2))
    if (options.help) console.log(usage)
    else await refreshCodexPlugin(options, { signal: cancellation.signal })
  } catch (error) {
    console.error(`Codex plugin refresh stopped: ${error instanceof Error ? error.message : 'unknown failure'}`)
    process.exitCode = interruptedExitCode ?? 1
  } finally {
    process.off('SIGINT', onInterrupt)
    process.off('SIGTERM', onTerminate)
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : ''
if (import.meta.url === invokedPath) await main()
