// @vitest-environment node
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseRefreshArguments, refreshCodexPlugin, verifyInstalledMcp } from './refresh-codex-plugin.js'

const temporaryDirectories: string[] = []
afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'istra-codex-refresh-test-'))
  temporaryDirectories.push(directory)
  const repoRoot = join(directory, 'checkout')
  const builtRoot = join(repoRoot, 'plugins', 'istra')
  const source = join(directory, 'local-source', 'istra')
  const codexHome = join(directory, 'codex')
  const cacheRoot = join(codexHome, 'plugins', 'cache', 'personal', 'istra')
  const writePlugin = async (root: string, marker: string) => {
    await mkdir(join(root, '.codex-plugin'), { recursive: true })
    await mkdir(join(root, 'dist', 'mcp'), { recursive: true })
    await mkdir(join(root, 'skills'), { recursive: true })
    await writeFile(join(root, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'istra', version: '0.1.0' }))
    await writeFile(join(root, 'dist', 'mcp', 'stdio.mjs'), `// ${marker} MCP bundle\n`)
    await writeFile(join(root, 'dist', 'server.mjs'), `// ${marker} server bundle\n`)
    await writeFile(join(root, 'skills', 'SKILL.md'), marker)
  }
  await writePlugin(builtRoot, 'new')
  await writePlugin(source, 'old')
  await cp(source, join(cacheRoot, '0.1.0'), { recursive: true })
  const state = { pluginId: 'istra@personal', version: '0.1.0', enabled: true, source: { source: 'local', path: source } }
  const calls: string[][] = []
  const events: string[] = []
  let installs = 0
  const behaviour = {
    failTests: false, failFirstInstall: false, corruptCache: false, failRollback: false, changeSourceDuringTests: false,
  }
  const run = vi.fn(async ({ command, args }: { command: string; args: string[] }) => {
    calls.push([command, ...args])
    if (command === 'pnpm') {
      events.push(args[0]!)
      if (args[0] === 'test:plugin') {
        if (behaviour.changeSourceDuringTests) await writeFile(join(source, 'skills', 'SKILL.md'), 'concurrent edit')
        if (behaviour.failTests) throw new Error('package tests failed')
      }
      return ''
    }
    if (command !== 'codex') throw new Error(`Unexpected command ${command}`)
    if (args[1] === 'list') return JSON.stringify({ installed: [state] })
    if (args[1] !== 'add') throw new Error(`Unexpected Codex command ${args.join(' ')}`)
    installs += 1
    events.push(`install:${installs}`)
    if ((installs === 1 && behaviour.failFirstInstall) || (installs > 1 && behaviour.failRollback)) throw new Error('fixture install failure')
    const manifest = JSON.parse(await readFile(join(state.source.path, '.codex-plugin', 'plugin.json'), 'utf8')) as { version: string }
    state.version = manifest.version
    await cp(state.source.path, join(cacheRoot, state.version), { recursive: true })
    if (installs === 1 && behaviour.corruptCache) await writeFile(join(cacheRoot, state.version, 'dist', 'mcp', 'stdio.mjs'), 'corrupt')
    return '{}'
  })
  const smoke = vi.fn(async () => {
    events.push('smoke')
    return { toolCount: 69, storageBackend: 'sqlite' }
  })
  const log = vi.fn()
  const dependencies = { repoRoot, env: { CODEX_HOME: codexHome }, run, smoke, log }
  const options = { marketplace: 'personal', dryRun: false }
  return { directory, repoRoot, builtRoot, source, cacheRoot, state, behaviour, calls, events, run, smoke, log, dependencies, options }
}

describe('Codex plugin refresh', () => {
  it('verifies an actual copied MCP bundle with isolated SQLite storage', async () => {
    const f = await fixture()
    await rm(f.builtRoot, { recursive: true })
    await cp(resolve('plugins/istra'), f.builtRoot, { recursive: true })
    const result = await refreshCodexPlugin(f.options, {
      ...f.dependencies,
      env: {
        ...process.env,
        ...f.dependencies.env,
        npm_execpath: undefined,
        ISTRA_STORAGE: 'sqlite',
        ISTRA_DATABASE_URL: '',
        ISTRA_DATA_DIR: join(f.directory, 'isolated-data'),
      },
      smoke: verifyInstalledMcp,
    })
    expect(result?.storageBackend).toBe('sqlite')
    expect(result!.toolCount).toBeGreaterThan(0)
    expect(result?.bundleSha256).toBe(createHash('sha256').update(await readFile(join(result!.cache, 'dist', 'mcp', 'stdio.mjs'))).digest('hex'))
  }, 30_000)

  it('rebuilds and tests before installing, verifies the copy, and prints explicit live verification instructions', async () => {
    const f = await fixture()
    await writeFile(join(f.builtRoot, 'dist', 'stale-output.js'), 'must not be packaged')
    const result = await refreshCodexPlugin(f.options, f.dependencies)

    expect(result).not.toBeNull()
    expect(f.events).toEqual(['build:plugin', 'test:plugin', 'install:1', 'smoke'])
    expect(result?.version).toMatch(/^0\.1\.0\+codex\.refresh-\d+-[a-f0-9]{8}$/)
    expect(f.state.version).toBe(result?.version)
    const originalManifest = JSON.parse(await readFile(join(f.builtRoot, '.codex-plugin', 'plugin.json'), 'utf8')) as { version: string }
    expect(originalManifest.version).toBe('0.1.0')
    expect(await readFile(join(result!.previousSource, 'skills', 'SKILL.md'), 'utf8')).toBe('old')
    expect(await readFile(join(f.source, 'skills', 'SKILL.md'), 'utf8')).toBe('new')
    expect(await readdir(join(result!.cache, 'dist'))).toEqual(['mcp', 'server.mjs'])
    const hash = createHash('sha256').update(await readFile(join(result!.cache, 'dist', 'mcp', 'stdio.mjs'))).digest('hex')
    expect(result?.bundleSha256).toBe(hash)
    expect(f.smoke).toHaveBeenCalledWith(result?.cache, hash, f.dependencies.env, undefined)
    const instructions = f.log.mock.calls.map(([message]) => message).join('\n')
    expect(instructions).toContain('Fully quit and relaunch the desktop app')
    expect(instructions).toContain("current chat's MCP connection has NOT been verified")
    expect(instructions).toContain(`bundleSha256 equals ${hash}`)
    expect(instructions).toContain('get_storage_status')
    expect(f.calls.every(([command]) => ['pnpm', 'codex'].includes(command!))).toBe(true)
  })

  it('uses a new cache version for repeated refreshes, including an identical build', async () => {
    const f = await fixture()
    const first = await refreshCodexPlugin(f.options, f.dependencies)
    const second = await refreshCodexPlugin(f.options, f.dependencies)
    expect(first?.version).not.toBe(second?.version)
    expect(first?.bundleSha256).toBe(second?.bundleSha256)
    expect(await readFile(join(second!.previousSource, 'skills', 'SKILL.md'), 'utf8')).toBe('new')
  })

  it('provides a read-only dry run without building, installing, creating a lock or starting MCP', async () => {
    const f = await fixture()
    const before = await readdir(join(f.directory, 'local-source'))
    expect(await refreshCodexPlugin({ ...f.options, dryRun: true }, f.dependencies)).toBeNull()
    expect(f.calls).toHaveLength(1)
    expect(f.calls[0]?.slice(0, 3)).toEqual(['codex', 'plugin', 'list'])
    expect(f.smoke).not.toHaveBeenCalled()
    expect(await readdir(join(f.directory, 'local-source'))).toEqual(before)
  })

  it('leaves the installation untouched when package tests fail', async () => {
    const f = await fixture()
    f.behaviour.failTests = true
    await expect(refreshCodexPlugin(f.options, f.dependencies)).rejects.toThrow('package tests failed')
    expect(f.state.version).toBe('0.1.0')
    expect(await readFile(join(f.source, 'skills', 'SKILL.md'), 'utf8')).toBe('old')
    expect(f.events).toEqual(['build:plugin', 'test:plugin'])
    expect(await readdir(join(f.directory, 'local-source'))).toEqual(['istra'])
  })

  it.each(['installation', 'hash verification', 'smoke test'])(
    'restores the previous source and installation after a failed %s', async (phase) => {
      const f = await fixture()
      if (phase === 'installation') f.behaviour.failFirstInstall = true
      if (phase === 'hash verification') f.behaviour.corruptCache = true
      if (phase === 'smoke test') f.smoke.mockImplementation(async () => { throw new Error('smoke test failed') })
      await expect(refreshCodexPlugin(f.options, f.dependencies)).rejects.toThrow()
      expect(f.state.version).toBe('0.1.0')
      expect(await readFile(join(f.source, 'skills', 'SKILL.md'), 'utf8')).toBe('old')
      const failed = (await readdir(join(f.directory, 'local-source'))).find((name) => name.startsWith('istra.failed.refresh-'))
      expect(failed).toBeDefined()
      expect(await readFile(join(f.directory, 'local-source', failed!, 'skills', 'SKILL.md'), 'utf8')).toBe('new')
      expect(f.events).toContain('install:2')
      expect(f.log.mock.calls.flat().join('\n')).toContain('Restored istra@personal 0.1.0')
    },
  )

  it('reports an unverified rollback and retains the failed candidate for manual recovery', async () => {
    const f = await fixture()
    f.behaviour.failRollback = true
    f.smoke.mockImplementation(async () => { throw new Error('smoke test failed') })
    await expect(refreshCodexPlugin(f.options, f.dependencies)).rejects.toThrow('rollback could not be verified')
    expect(await readFile(join(f.source, 'skills', 'SKILL.md'), 'utf8')).toBe('old')
    expect((await readdir(join(f.directory, 'local-source'))).some((name) => name.startsWith('istra.failed.refresh-'))).toBe(true)
    expect(f.log.mock.calls.flat().join('\n')).not.toContain('Restored')
  })

  it.each(['checkout', 'cache', 'symlink', 'unrelated'])(
    'refuses an unsafe %s source before running build or installation commands', async (kind) => {
      const f = await fixture()
      if (kind === 'checkout') f.state.source.path = f.builtRoot
      if (kind === 'cache') f.state.source.path = join(f.cacheRoot, '0.1.0')
      if (kind === 'symlink') {
        const link = join(f.directory, 'linked-plugin')
        await symlink(f.source, link, 'dir')
        f.state.source.path = link
      }
      if (kind === 'unrelated') await writeFile(join(f.source, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'another-plugin', version: '0.1.0' }))
      await expect(refreshCodexPlugin(f.options, f.dependencies)).rejects.toThrow()
      expect(f.events).toEqual([])
      expect(f.smoke).not.toHaveBeenCalled()
    },
  )

  it('preserves a concurrent source edit instead of replacing it with the prepared candidate', async () => {
    const f = await fixture()
    f.behaviour.changeSourceDuringTests = true
    await expect(refreshCodexPlugin(f.options, f.dependencies)).rejects.toThrow('source changed during verification')
    expect(await readFile(join(f.source, 'skills', 'SKILL.md'), 'utf8')).toBe('concurrent edit')
    expect(f.state.version).toBe('0.1.0')
    expect(f.events).toEqual(['build:plugin', 'test:plugin'])
  })

  it('refuses a simultaneous refresh without removing the other run’s lock', async () => {
    const f = await fixture()
    await mkdir(`${f.source}.refresh.lock`)
    await expect(refreshCodexPlugin(f.options, f.dependencies)).rejects.toThrow()
    expect(await readdir(join(f.directory, 'local-source'))).toContain('istra.refresh.lock')
    expect(f.events).toEqual([])
  })

  it('cleans up a cancelled build and leaves the source untouched', async () => {
    const f = await fixture()
    const cancellation = new AbortController()
    const run = async (spec: Parameters<typeof f.run>[0]) => {
      const output = await f.run(spec)
      if (spec.command === 'pnpm') cancellation.abort()
      return output
    }
    await expect(refreshCodexPlugin(f.options, { ...f.dependencies, run, signal: cancellation.signal })).rejects.toThrow('interrupted')
    expect(await readdir(join(f.directory, 'local-source'))).toEqual(['istra'])
    expect(await readFile(join(f.source, 'skills', 'SKILL.md'), 'utf8')).toBe('old')
    expect(f.events).toEqual(['build:plugin'])
  })

  it('finishes rollback despite cancellation during installation', async () => {
    const f = await fixture()
    const cancellation = new AbortController()
    const run = async (spec: Parameters<typeof f.run>[0]) => {
      const output = await f.run(spec)
      if (spec.command === 'codex' && spec.args[1] === 'add') cancellation.abort()
      return output
    }
    await expect(refreshCodexPlugin(f.options, { ...f.dependencies, run, signal: cancellation.signal })).rejects.toThrow('interrupted')
    expect(f.state.version).toBe('0.1.0')
    expect(await readFile(join(f.source, 'skills', 'SKILL.md'), 'utf8')).toBe('old')
    expect(await readdir(join(f.directory, 'local-source'))).not.toContain('istra.refresh.lock')
    expect(f.events).toEqual(['build:plugin', 'test:plugin', 'install:1', 'install:2'])
  })

  it('accepts pnpm options and rejects unknown, duplicate or invalid marketplace options', () => {
    expect(parseRefreshArguments(['--', '--marketplace', 'local-istra', '--dry-run'])).toEqual({ marketplace: 'local-istra', dryRun: true, help: false })
    expect(parseRefreshArguments(['--help']).help).toBe(true)
    for (const argv of [['--skip-tests'], ['--dry-run', '--dry-run'], ['--marketplace'], ['--marketplace', '../cache']]) {
      expect(() => parseRefreshArguments(argv)).toThrow()
    }
  })
})
