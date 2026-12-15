// @vitest-environment node

import { execFile } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
// Subprocess start-up is much slower than the 5 s default on a contended machine.
const subprocessTestTimeout = 30_000;
const repositoryRoot = resolve(".");
const hermesRoot = join(repositoryRoot, "hermes");
const packagedRuntime = join(repositoryRoot, "plugins/istra/dist/mcp/stdio.mjs");
const loadPlugin = `
import importlib.util, json
from pathlib import Path
module_path = Path('__init__.py').resolve()
spec = importlib.util.spec_from_file_location('istra_hermes_plugin', module_path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
`;

describe("Hermes Agent plugin", () => {
  it("declares an updateable repository-root plugin and registers namespaced skills", async () => {
    const manifest = await readFile(join(repositoryRoot, "plugin.yaml"), "utf8");
    const registration = await readFile(join(repositoryRoot, "__init__.py"), "utf8");

    expect(manifest).toMatch(/^manifest_version: 1$/m);
    expect(manifest).toMatch(/^name: istra$/m);
    expect(manifest).toMatch(/^version: 0\.1\.1$/m);
    expect(manifest).toMatch(/^kind: standalone$/m);
    expect(registration).toContain('Path(__file__).resolve().parent / "hermes"');
    expect(registration).toContain('"istra-project-memory"');
    expect(registration).toContain('"istra-error-reporting"');
    expect(registration).toContain('ctx.register_skill(name, hermes_dir / "skills" / name / "SKILL.md", description)');
  });

  it("loads the Python entrypoint and registers both skill files and the checkout hook", async () => {
    const python = `${loadPlugin}
class Context:
    def __init__(self):
        self.skills = []
        self.hooks = {}
    def register_skill(self, name, path, description):
        self.skills.append({'name': name, 'path': str(Path(path).resolve()), 'description': description})
    def register_hook(self, name, callback):
        self.hooks[name] = callback
context = Context()
module.register(context)
print(json.dumps({'skills': context.skills, 'hooks': list(context.hooks)}))
`;
    const { stdout } = await execFileAsync("python3", ["-c", python], {
      cwd: repositoryRoot,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    });
    const registrations = JSON.parse(stdout);

    expect(registrations.hooks).toEqual(["pre_tool_call"]);
    expect(registrations.skills).toEqual([
      {
        name: "istra-project-memory",
        path: join(hermesRoot, "skills/istra-project-memory/SKILL.md"),
        description: "Check .istrarc before using Istra as durable operational project memory.",
      },
      {
        name: "istra-error-reporting",
        path: join(hermesRoot, "skills/istra-error-reporting/SKILL.md"),
        description: "Check .istrarc before reporting a suspected fault in Istra itself.",
      },
    ]);
  }, subprocessTestTimeout);

  it("checks known local session workspaces before dispatching Istra tools", async () => {
    const python = `${loadPlugin}
import os, sys
from tempfile import TemporaryDirectory
from types import ModuleType, SimpleNamespace

context = SimpleNamespace(register_skill=lambda *args: None, session_cwd=lambda: context.cwd)
context.register_hook = lambda name, callback: setattr(context, name, callback)
module.register(context)

state = SimpleNamespace(backend='local', configured_cwd='', session_cwds={})
for name in ['agent', 'agent.runtime_cwd', 'tools', 'tools.terminal_scope', 'tools.terminal_tool']:
    sys.modules[name] = ModuleType(name)
sys.modules['agent.runtime_cwd'].resolve_context_cwd = lambda: Path(state.configured_cwd) if state.configured_cwd else None
sys.modules['tools.terminal_scope'].terminal_env = lambda key, default: state.backend
sys.modules['tools.terminal_scope'].TerminalPolicyUnavailable = type('TerminalPolicyUnavailable', (Exception,), {})
sys.modules['tools.terminal_tool'].get_session_cwd = state.session_cwds.get

def call(tool='mcp__istra__resolve_project', *, args=None, task_id='task', session_id='session'):
    return context.pre_tool_call(tool_name=tool, args=args or {}, task_id=task_id, session_id=session_id,
                                 tool_call_id='call_1', turn_id='turn_1', api_request_id='', middleware_trace=[])

with TemporaryDirectory(prefix='istra-hermes-checkout-') as temp:
    def checkout(name, contents=None):
        path = Path(temp) / name
        path.mkdir()
        if contents is not None:
            (path / '.istrarc').write_text(contents, encoding='utf-8')
        return str(path)

    disabled = checkout('disabled', '{"disabled": true}')
    blank = checkout('blank', '   ')
    malformed = checkout('malformed', '{"disabled":')
    missing = checkout('missing')
    empty_config = checkout('empty-config', '{}')
    linked = checkout('linked', '{"projectId": "550e8400-e29b-41d4-a716-446655440000"}')
    context.cwd = missing
    state.configured_cwd = linked
    state.session_cwds.update(task=disabled, session=blank)
    results = {
        'disabled': call(args={'workspacePath': missing}),
        'unrelated_tool': call('mcp__other__resolve_project'),
        'blank': call('mcp__istra__report_error', task_id=''),
    }
    state.session_cwds.clear()
    results['configured'] = call()
    state.configured_cwd = malformed
    results['malformed'] = call()
    state.configured_cwd = ''
    results['missing'] = call()
    context.cwd = empty_config
    results['empty_config'] = call()
    context.cwd = ''
    results['unknown'] = call(args={'workspacePath': disabled})
    context.cwd = disabled
    state.backend = 'ssh'
    results['remote'] = call()

    sys.modules['tools.terminal_scope'] = None
    del context.session_cwd
    os.environ['TERMINAL_ENV'] = 'local'
    state.session_cwds['task'] = disabled
    results['legacy_recorded'] = call()
    state.session_cwds.clear()
    results['legacy_unknown_cwd'] = call()
    state.configured_cwd = disabled
    results['legacy_configured'] = call()
    os.environ.pop('TERMINAL_ENV')
    results['legacy_unknown_backend'] = call()
    print(json.dumps(results))
`;
    const { stdout } = await execFileAsync("python3", ["-c", python], {
      cwd: repositoryRoot,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    });

    expect(JSON.parse(stdout)).toEqual({
      disabled: { action: "block", message: expect.stringContaining("disabled for this checkout") },
      unrelated_tool: null,
      blank: { action: "block", message: expect.stringContaining(".istrarc is blank") },
      configured: null,
      malformed: { action: "block", message: expect.stringContaining(".istrarc contains malformed JSON") },
      missing: null,
      empty_config: null,
      unknown: null,
      remote: null,
      legacy_recorded: { action: "block", message: expect.stringContaining("disabled for this checkout") },
      legacy_unknown_cwd: null,
      legacy_configured: { action: "block", message: expect.stringContaining("disabled for this checkout") },
      legacy_unknown_backend: null,
    });
  }, subprocessTestTimeout);

  it("uses Hermes MCP names and preserves host-specific write provenance", async () => {
    const projectMemory = await readFile(
      join(hermesRoot, "skills/istra-project-memory/SKILL.md"),
      "utf8",
    );
    const errorReporting = await readFile(
      join(hermesRoot, "skills/istra-error-reporting/SKILL.md"),
      "utf8",
    );

    expect(projectMemory).toContain('client: "hermes-plugin:istra"');
    expect(projectMemory).toContain("`mcp__istra__resolve_project`");
    expect(projectMemory).toContain("`mcp__istra__get_project_pulse_summary`");
    expect(projectMemory).toContain("`mcp__istra__create_run`");
    expect(projectMemory).toContain("`mcp__istra__save_checkpoint`");
    expect(projectMemory).toContain("`istra:istra-error-reporting`");
    expect(errorReporting).toContain("`mcp__istra__report_error`");
    expect(errorReporting).toContain('client: "hermes-plugin:istra"');
    expect(errorReporting).toContain("If the mistake is yours, say so");
  });

  it("documents the supported plugin-plus-MCP installation boundary", async () => {
    const guide = await readFile(join(hermesRoot, "README.md"), "utf8");

    await access(packagedRuntime);
    expect(guide).toContain("hermes plugins install olasundell/istra --enable");
    expect(guide).toContain("hermes mcp add istra --command node");
    expect(guide).toContain("plugins/istra/dist/mcp/stdio.mjs");
    expect(guide).toContain("hermes mcp test istra");
    expect(guide).toContain("Hermes installation lacks MCP support");
    expect(guide).toContain("install the `[mcp]` extra in its environment");
    expect(guide).toContain("hermes -s istra:istra-project-memory");
    expect(guide).toContain("`mcp__istra__resolve_project`");
    expect(guide).toMatch(/does not let a native plugin register an MCP server/i);
  });
});
