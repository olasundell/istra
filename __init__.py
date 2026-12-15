"""Hermes Agent registration for Istra's workflow skills and checkout guard."""

import json
import os
import subprocess
from pathlib import Path


_SKILLS = {
    "istra-project-memory": "Check .istrarc before using Istra as durable operational project memory.",
    "istra-error-reporting": "Check .istrarc before reporting a suspected fault in Istra itself.",
}


def _local_checkout_directory(ctx, task_id: str, session_id: str) -> str:
    try:
        from agent.runtime_cwd import resolve_context_cwd
        from tools.terminal_tool import get_session_cwd
    except ImportError:
        return ""

    try:
        from tools.terminal_scope import TerminalPolicyUnavailable, terminal_env
    except ImportError:
        # Older Hermes uses TERMINAL_ENV directly. Require an explicit local backend.
        backend = os.environ.get("TERMINAL_ENV", "")
    else:
        try:
            backend = terminal_env("TERMINAL_ENV", "local")
        except TerminalPolicyUnavailable:
            return ""
    if backend.strip().lower() != "local":
        return ""

    try:
        for key in dict.fromkeys((task_id, session_id)):
            if key and (directory := get_session_cwd(key)):
                return directory
        # A configured workspace can differ from the classic CLI's launch directory.
        if directory := resolve_context_cwd():
            return str(directory)
        return ctx.session_cwd()
    except (AttributeError, OSError):
        return ""


def _checkout_block(directory: str, reader: Path) -> dict | None:
    try:
        result = subprocess.run(
            ["node", str(reader), directory],
            capture_output=True, check=True, encoding="utf-8", timeout=4,
        )
        config = json.loads(result.stdout)
    except (OSError, ValueError, subprocess.SubprocessError):
        return {"action": "block", "message": "Istra skipped for this checkout because .istrarc could not be checked. Continue the task."}

    if config is None or config["state"] == "enabled":
        return None
    if config["state"] == "disabled":
        return {"action": "block", "message": "Istra is disabled for this checkout. Continue the task."}
    return {"action": "block", "message": f"Istra skipped for this checkout. {config['reason']} Report this once per session and continue the task."}


def register(ctx) -> None:
    """Register the Hermes-specific Istra workflow skills and tool guard."""

    hermes_dir = Path(__file__).resolve().parent / "hermes"
    for name, description in _SKILLS.items():
        ctx.register_skill(name, hermes_dir / "skills" / name / "SKILL.md", description)

    def check_istrarc(tool_name: str, task_id: str = "", session_id: str = "", **_):
        if not tool_name.startswith("mcp__istra__"):
            return None
        directory = _local_checkout_directory(ctx, task_id, session_id)
        if not directory or not Path(directory).is_absolute():
            return None
        return _checkout_block(directory, hermes_dir / "check-checkout.mjs")

    ctx.register_hook("pre_tool_call", check_istrarc)
