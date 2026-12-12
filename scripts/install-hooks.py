#!/usr/bin/env python3
"""Configure native git hooks (.githooks) without overwriting custom hooks.

Sets `git config core.hooksPath .githooks` only when `core.hooksPath` is unset.
If a custom `core.hooksPath` is already configured, prints a warning and exits
without modifying git configuration so existing tooling hooks are preserved.
"""

from __future__ import annotations

import os
import stat
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HOOKS_DIR_REL = ".githooks"


def run_git(*args: str, check: bool = False) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *args],
        cwd=ROOT,
        text=True,
        capture_output=True,
        check=check,
    )


def ensure_executable(path: Path) -> None:
    if os.name == "nt" or not path.exists():
        return
    mode = path.stat().st_mode
    desired = mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH
    if mode != desired:
        path.chmod(desired)


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    hooks_dir = ROOT / HOOKS_DIR_REL
    pre_commit = hooks_dir / "pre-commit"
    if not pre_commit.is_file():
        print(f"Error: expected hook script at {pre_commit}", file=sys.stderr)
        return 1

    # Check effective core.hooksPath (local, global, or system) so we never
    # shadow or overwrite an existing hook configuration.
    current = run_git("config", "--get", "core.hooksPath")
    existing = current.stdout.strip() if current.returncode == 0 else ""

    if existing:
        existing_norm = existing.rstrip("/\\")
        if existing_norm == HOOKS_DIR_REL or Path(existing).resolve() == hooks_dir.resolve():
            ensure_executable(pre_commit)
            print(f"Git hooks are already configured (core.hooksPath = {existing}).")
            return 0

        print(
            f"Warning: git core.hooksPath is already set to {existing!r}.\n"
            f"Leaving it unchanged to preserve existing hooks.\n"
            f"You can still run checks manually with: python3 scripts/pre-commit-check.py --all-files",
            file=sys.stderr,
        )
        return 0

    result = run_git("config", "core.hooksPath", HOOKS_DIR_REL)
    if result.returncode != 0:
        print(f"Error: failed to set core.hooksPath: {result.stderr.strip()}", file=sys.stderr)
        return result.returncode

    ensure_executable(pre_commit)
    print(f"Configured git core.hooksPath = {HOOKS_DIR_REL}")
    print("Run manual full checks anytime with: python3 scripts/pre-commit-check.py --all-files")
    return 0


if __name__ == "__main__":
    sys.exit(main())
