#!/usr/bin/env python3
"""Native pre-commit, pre-push, and CI validation checks for Lumen (Python 3 stdlib only).

Modes:
  default       Inspect staged git changes (diffs, paths, workflow pins, version files,
                Biome, TypeScript, and Rust formatting).
  --all-files   Inspect all tracked repository files, GitHub Actions SHA pinning,
                Windows version alignment, What's new metadata, Biome, TypeScript,
                and Rust formatting.
  --pre-push    Inspect pushed git commit ranges from stdin and run strict
                `cargo clippy` in windows/ when Rust sources or Cargo manifests
                changed.

Scoping flags:
  --project <name>              Limit project checks (windows, android/relay).
  --skip-project <name>         Exclude project(s) from project checks.
  --only-privacy-and-versions   Run only privacy/secret scans, workflow checks, and Windows version alignment.

Exit status is non-zero whenever any violation is detected.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import TextIO

try:
    import tomllib  # Python 3.11+
except ImportError:  # pragma: no cover
    tomllib = None  # type: ignore[assignment]

ROOT = Path(__file__).resolve().parent.parent

FORBIDDEN_DIR_NAMES = {".claude", "_prive"}

WINDOWS_VERSION_FILES = (
    "windows/package.json",
    "windows/package-lock.json",
    "windows/Cargo.toml",
    "windows/Cargo.lock",
    "windows/src-tauri/tauri.conf.json",
)

WHATS_NEW_TRIGGER_FILES = {
    "windows/src/whats-new/lumen-whats-new.json",
    *WINDOWS_VERSION_FILES,
}

WORKFLOW_REQUIRED_PATHS: dict[str, tuple[str, ...]] = {
    ".github/workflows/windows-ci.yml": (
        "biome.json",
        "scripts/test-whats-new.py",
        "scripts/empacotar-firefox.py",
        "scripts/test-empacotar-firefox.py",
    ),
    ".github/workflows/phone-link.yml": (
        "biome.json",
        "windows/package.json",
        "windows/package-lock.json",
        "windows/Cargo.toml",
        "windows/Cargo.lock",
        "windows/src-tauri/Cargo.toml",
        "windows/hook/**",
        "android/app/build.gradle.kts",
        "android/build.gradle.kts",
        "android/settings.gradle.kts",
        "android/gradle/**",
        "android/gradle.properties",
        "android/gradlew",
        "android/scripts/**",
        "android/i18n/**",
    ),
    ".github/workflows/android.yml": (
        "android/**",
        "docs/ANDROID_LINK.md",
        ".github/workflows/android.yml",
    ),
}

# Secret patterns (assembled in parts where needed so this file does not match itself).
SECRET_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("OpenAI/Anthropic key", re.compile(r"\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}")),
    ("GitHub token", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}\b")),
    ("GitHub fine-grained PAT", re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b")),
    ("AWS access key ID", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("Slack token", re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}\b")),
    ("Google API key", re.compile(r"\bAIza[0-9A-Za-z_-]{35}\b")),
    ("Stripe key", re.compile(r"\b[sr]k_(?:live|test)_[0-9A-Za-z]{20,}\b")),
    ("Bearer token", re.compile(r"\bBearer\s+[A-Za-z0-9._~+/=-]{24,}")),
]

PRIVATE_KEY_PATTERN = re.compile(
    r"-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE " + r"KEY-----"
)

# Synthetic/fixture token markers aligned with windows/tests/repo-scan.test.mjs.
SYNTHETIC_TOKEN_MARKER = re.compile(
    r"(sintetic|secret|segredo|fake|falso|nope|exemplo|example|dummy|sig1234|1234567890|abcdef|xxxx|0000|42424242)",
    re.IGNORECASE,
)

# Personal absolute user path patterns (assembled in parts to avoid self-matching).
WINDOWS_USER_PATH_RE = re.compile(r"[A-Za-z]:[\\/]+" + r"Users[\\/]+([^\\/\s\"'`<>|*?:]+)")
MAC_USER_PATH_RE = re.compile(r"(?<![A-Za-z0-9._:/-])/" + r"Users/([^\\/\s\"'`<>|*?:]+)")
LINUX_HOME_PATH_RE = re.compile(r"(?<![A-Za-z0-9._:/-])/" + r"home/([^\\/\s\"'`<>|*?:]+)")

# Generic/synthetic usernames accepted in docs, tests, and fixtures.
ALLOWED_USERNAMES = {
    "",
    "...",
    "a",
    "l",
    "u",
    "x",
    "you",
    "me",
    "user",
    "usuario",
    "usuário",
    "voce",
    "você",
    "nome",
    "name",
    "teste",
    "test",
    "exemplo",
    "example",
    "dono",
    "owner",
    "public",
    "default",
    "all",
    "all users",
    "settings.json",
    "%username%",
    "<user>",
    "<nome>",
    "alice",
    "ana",
    "jane",
    "tester",
    "sintetico",
    "foo",
    "dev",
    "someone",
}

# Files that intentionally contain scanner self-test strings.
SCANNER_SELF_TEST_FILES = {
    "windows/tests/repo-scan.test.mjs",
}

HUNK_HEADER_RE = re.compile(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@")

WORKFLOW_USES_RE = re.compile(r"^(\s*)(?:-\s+)?uses\s*:\s*(.+)$")
BLOCK_SCALAR_HEADER_RE = re.compile(r":\s*[|>](?:\d+[+-]?|[+-]?\d+)?(?:\s+#.*)?$")
FULL_COMMIT_SHA_RE = re.compile(r"^[0-9a-f]{40}$")

TS_PROJECTS: list[tuple[str, list[str]]] = [
    ("windows", ["npx", "tsc", "--noEmit"]),
    ("android/relay", ["npm", "run", "typecheck"]),
]

PROJECT_NAMES: tuple[str, ...] = tuple(name for name, _ in TS_PROJECTS)

BIOME_CONFIG_FILE = "biome.json"
BIOME_EXTENSIONS = (".ts", ".mjs", ".js")
BIOME_EXCLUDED_PARTS = frozenset({"node_modules", "dist", "target", "src-tauri"})
BIOME_PROJECT_PREFIXES: dict[str, tuple[str, ...]] = {
    "windows": (
        "windows/src/",
        "windows/tests/",
        "windows/scripts/",
        "windows/synthetic/",
        "windows/dev/",
        "windows/firefox-extension/",
    ),
    "android/relay": ("android/relay/",),
}
BIOME_SCOPED_FILE_LIMIT = 200

RUSTFMT_MAIN_TRIGGER_FILES = frozenset(
    {
        "windows/Cargo.toml",
        "windows/Cargo.lock",
        "windows/rustfmt.toml",
    }
)
RUSTFMT_SYNTHETIC_TRIGGER_FILES = frozenset(
    {
        "windows/synthetic/host/Cargo.toml",
        "windows/synthetic/host/Cargo.lock",
        "windows/rustfmt.toml",
    }
)
CLIPPY_TRIGGER_MANIFESTS = frozenset(
    {
        "windows/Cargo.toml",
        "windows/Cargo.lock",
        "windows/src-tauri/Cargo.toml",
        "windows/hook/Cargo.toml",
        "windows/firefox-host/Cargo.toml",
    }
)
CLIPPY_WORKSPACE_PREFIXES = ("windows/src-tauri/", "windows/hook/", "windows/firefox-host/")
SYNTHETIC_HOST_PREFIX = "windows/synthetic/host/"
SYNTHETIC_DIST_DIR = "windows/synthetic/dist"
TAURI_CLIPPY_PREREQUISITES_WINDOWS = (
    "windows/target/release/coucou-hook.exe",
    "windows/target/release/lumen-firefox-host.exe",
    "windows/target/release/agent-desktop.exe",
    "windows/target/release/agent-desktop-LICENSE.txt",
)


@dataclass(frozen=True)
class Finding:
    path: str
    line: int | None
    category: str
    detail: str


def run_git(*args: str, binary: bool = False) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", "-c", "core.quotepath=false", *args],
        cwd=ROOT,
        capture_output=True,
        text=not binary,
        check=False,
    )


def get_staged_files(diff_filter: str = "ACMR") -> list[str]:
    proc = run_git("diff", "--cached", "--name-only", f"--diff-filter={diff_filter}", "-z")
    if proc.returncode != 0:
        raise RuntimeError(f"git diff --cached failed: {proc.stderr.strip()}")
    return [p for p in proc.stdout.split("\0") if p]


def get_all_tracked_files() -> list[str]:
    proc = run_git("ls-files", "-z")
    if proc.returncode != 0:
        raise RuntimeError(f"git ls-files failed: {proc.stderr.strip()}")
    return [p for p in proc.stdout.split("\0") if p]


def check_forbidden_paths(paths: list[str]) -> list[Finding]:
    findings: list[Finding] = []
    for rel_path in paths:
        parts = Path(rel_path).parts
        for forbidden in FORBIDDEN_DIR_NAMES:
            if forbidden in parts:
                findings.append(
                    Finding(
                        path=rel_path,
                        line=None,
                        category="forbidden directory",
                        detail=f"files under '{forbidden}/' must never be committed",
                    )
                )
                break
    return findings


def is_allowed_username(raw_user: str) -> bool:
    cleaned = raw_user.strip().lower().rstrip(".,;)]}")
    return cleaned in ALLOWED_USERNAMES


def scan_line(rel_path: str, line_no: int, line: str) -> list[Finding]:
    if rel_path in SCANNER_SELF_TEST_FILES:
        return []

    findings: list[Finding] = []

    if PRIVATE_KEY_PATTERN.search(line):
        findings.append(
            Finding(
                path=rel_path,
                line=line_no,
                category="private key",
                detail="PEM private key header detected",
            )
        )

    for label, pattern in SECRET_PATTERNS:
        for match in pattern.finditer(line):
            if not SYNTHETIC_TOKEN_MARKER.search(match.group(0)):
                findings.append(
                    Finding(
                        path=rel_path,
                        line=line_no,
                        category="secret",
                        detail=f"potential {label} detected (redacted)",
                    )
                )
                break

    for kind, pattern in (
        ("Windows user path", WINDOWS_USER_PATH_RE),
        ("macOS user path", MAC_USER_PATH_RE),
        ("Linux home path", LINUX_HOME_PATH_RE),
    ):
        for match in pattern.finditer(line):
            username = match.group(1)
            if is_allowed_username(username):
                continue
            findings.append(
                Finding(
                    path=rel_path,
                    line=line_no,
                    category="personal path",
                    detail=f"personal {kind} detected (use a synthetic placeholder)",
                )
            )
            break

    return findings


def scan_staged_diffs() -> list[Finding]:
    proc = run_git(
        "diff",
        "--cached",
        "--unified=0",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--diff-filter=ACMR",
    )
    if proc.returncode != 0:
        raise RuntimeError(f"git diff --cached failed: {proc.stderr.strip()}")

    findings: list[Finding] = []
    current_file: str | None = None
    current_line = 0

    for raw_line in proc.stdout.splitlines():
        if raw_line.startswith("+++ b/"):
            current_file = raw_line[6:]
            current_line = 0
            continue
        if raw_line.startswith("+++ /dev/null"):
            current_file = None
            continue
        if raw_line.startswith("@@ "):
            m = HUNK_HEADER_RE.match(raw_line)
            if m:
                current_line = int(m.group(1))
            continue
        if current_file is None:
            continue
        if raw_line.startswith("+") and not raw_line.startswith("+++"):
            findings.extend(scan_line(current_file, current_line, raw_line[1:]))
            current_line += 1

    return findings


def scan_all_files(paths: list[str]) -> list[Finding]:
    findings: list[Finding] = []
    for rel_path in paths:
        full_path = ROOT / rel_path
        if not full_path.is_file():
            continue
        try:
            raw = full_path.read_bytes()
        except OSError:
            continue
        if b"\x00" in raw[:8192]:
            continue
        text = raw.decode("utf-8", errors="replace")
        for line_no, line in enumerate(text.splitlines(), 1):
            findings.extend(scan_line(rel_path, line_no, line))
    return findings


def read_repo_file(rel_path: str, staged: bool) -> str:
    if staged:
        proc = run_git("show", f":{rel_path}")
        if proc.returncode == 0:
            return proc.stdout
    return (ROOT / rel_path).read_text(encoding="utf-8")


def is_workflow_file(rel_path: str) -> bool:
    normalized = rel_path.replace("\\", "/")
    return normalized.startswith(".github/workflows/") and normalized.endswith((".yml", ".yaml"))


def get_all_workflow_files() -> list[str]:
    workflows_dir = ROOT / ".github" / "workflows"
    if not workflows_dir.is_dir():
        return []
    files: list[str] = []
    for path in sorted(workflows_dir.iterdir()):
        if path.is_file() and path.suffix in {".yml", ".yaml"}:
            files.append(path.relative_to(ROOT).as_posix())
    return files


def extract_uses_value(raw_value: str) -> str:
    value = raw_value.strip()
    if not value:
        return ""
    if value[0] in {"'", '"'}:
        quote = value[0]
        end = value.find(quote, 1)
        if end != -1:
            return value[1:end].strip()
        return value[1:].strip()
    return re.sub(r"\s+#.*$", "", value).strip()


def scan_workflow_uses(rel_path: str, text: str) -> list[Finding]:
    findings: list[Finding] = []
    block_indent: int | None = None

    for line_no, raw_line in enumerate(text.splitlines(), 1):
        stripped = raw_line.strip()
        indent = len(raw_line) - len(raw_line.lstrip(" "))

        if block_indent is not None:
            if not stripped or indent > block_indent:
                continue
            block_indent = None

        if not stripped or stripped.startswith("#"):
            continue

        if BLOCK_SCALAR_HEADER_RE.search(raw_line):
            block_indent = indent
            continue

        m = WORKFLOW_USES_RE.match(raw_line)
        if not m:
            continue

        ref_str = extract_uses_value(m.group(2))
        if not ref_str:
            findings.append(
                Finding(
                    path=rel_path,
                    line=line_no,
                    category="unpinned action",
                    detail="empty 'uses:' reference",
                )
            )
            continue

        # Allow local composite actions and same-repository reusable workflows, plus docker:// refs.
        if ref_str.startswith("./") or ref_str.startswith("docker://"):
            continue

        if "@" not in ref_str:
            findings.append(
                Finding(
                    path=rel_path,
                    line=line_no,
                    category="unpinned action",
                    detail=f"'{ref_str}' is missing '@<40-char-sha>'",
                )
            )
            continue

        _, ref = ref_str.split("@", 1)
        if not FULL_COMMIT_SHA_RE.fullmatch(ref):
            findings.append(
                Finding(
                    path=rel_path,
                    line=line_no,
                    category="unpinned action",
                    detail=f"'{ref_str}' must be pinned to a 40-character hexadecimal commit SHA",
                )
            )

    return findings


def check_workflow_action_pins(workflow_paths: list[str], staged: bool) -> list[Finding]:
    findings: list[Finding] = []
    for rel_path in workflow_paths:
        try:
            text = read_repo_file(rel_path, staged=staged)
        except OSError as exc:
            findings.append(
                Finding(
                    path=rel_path,
                    line=None,
                    category="unpinned action",
                    detail=f"failed to read workflow file ({exc})",
                )
            )
            continue
        findings.extend(scan_workflow_uses(rel_path, text))
    return findings


def parse_cargo_toml_version(text: str) -> str | None:
    if tomllib is not None:
        data = tomllib.loads(text)
        ws = data.get("workspace", {})
        if isinstance(ws, dict):
            pkg = ws.get("package", {})
            if isinstance(pkg, dict) and isinstance(pkg.get("version"), str):
                return pkg["version"]
        pkg = data.get("package", {})
        if isinstance(pkg, dict) and isinstance(pkg.get("version"), str):
            return pkg["version"]
        return None

    in_ws_pkg = False
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("["):
            in_ws_pkg = stripped == "[workspace.package]"
            continue
        if in_ws_pkg:
            m = re.match(r'^version\s*=\s*"([^"]+)"', stripped)
            if m:
                return m.group(1)
    return None


def parse_cargo_lock_versions(text: str, targets: tuple[str, ...]) -> dict[str, str | None]:
    found: dict[str, str | None] = {name: None for name in targets}
    if tomllib is not None:
        data = tomllib.loads(text)
        for pkg in data.get("package", []):
            if isinstance(pkg, dict):
                name = pkg.get("name")
                if name in found and isinstance(pkg.get("version"), str):
                    found[name] = pkg["version"]
        return found

    current_name: str | None = None
    in_pkg = False
    for line in text.splitlines():
        stripped = line.strip()
        if stripped == "[[package]]":
            in_pkg = True
            current_name = None
            continue
        if stripped.startswith("["):
            in_pkg = False
            continue
        if not in_pkg:
            continue
        m_name = re.match(r'^name\s*=\s*"([^"]+)"', stripped)
        if m_name:
            current_name = m_name.group(1)
            continue
        m_ver = re.match(r'^version\s*=\s*"([^"]+)"', stripped)
        if m_ver and current_name in found:
            found[current_name] = m_ver.group(1)
    return found


def check_windows_version_alignment(staged: bool) -> list[str]:
    versions: dict[str, str | None] = {}
    errors: list[str] = []

    try:
        pkg = json.loads(read_repo_file("windows/package.json", staged=staged))
        versions["windows/package.json"] = pkg.get("version")
    except Exception as exc:  # noqa: BLE001
        errors.append(f"windows/package.json: failed to parse JSON ({exc})")

    try:
        lock = json.loads(read_repo_file("windows/package-lock.json", staged=staged))
        versions["windows/package-lock.json (version)"] = lock.get("version")
        root_pkg = lock.get("packages", {}).get("", {})
        if isinstance(root_pkg, dict) and "version" in root_pkg:
            versions['windows/package-lock.json (packages[""].version)'] = root_pkg.get("version")
    except Exception as exc:  # noqa: BLE001
        errors.append(f"windows/package-lock.json: failed to parse JSON ({exc})")

    try:
        cargo_text = read_repo_file("windows/Cargo.toml", staged=staged)
        versions["windows/Cargo.toml"] = parse_cargo_toml_version(cargo_text)
    except Exception as exc:  # noqa: BLE001
        errors.append(f"windows/Cargo.toml: failed to parse TOML ({exc})")

    try:
        cargo_lock_text = read_repo_file("windows/Cargo.lock", staged=staged)
        lock_versions = parse_cargo_lock_versions(
            cargo_lock_text, ("coucou", "coucou-hook", "lumen-firefox-host")
        )
        versions["windows/Cargo.lock (coucou)"] = lock_versions["coucou"]
        versions["windows/Cargo.lock (coucou-hook)"] = lock_versions["coucou-hook"]
        versions["windows/Cargo.lock (lumen-firefox-host)"] = lock_versions["lumen-firefox-host"]
    except Exception as exc:  # noqa: BLE001
        errors.append(f"windows/Cargo.lock: failed to parse TOML ({exc})")

    try:
        tauri_conf = json.loads(read_repo_file("windows/src-tauri/tauri.conf.json", staged=staged))
        versions["windows/src-tauri/tauri.conf.json"] = tauri_conf.get("version")
    except Exception as exc:  # noqa: BLE001
        errors.append(f"windows/src-tauri/tauri.conf.json: failed to parse JSON ({exc})")

    missing = [k for k, v in versions.items() if not v]
    for k in missing:
        errors.append(f"{k}: missing version field")

    distinct = {v for v in versions.values() if v}
    if len(distinct) > 1:
        summary = "\n".join(f"    {k}: {v}" for k, v in versions.items())
        errors.append(f"Windows version mismatch across release manifests:\n{summary}")

    return errors


def _parse_yaml_scalar(raw: str) -> str:
    value = raw.strip()
    if not value:
        return ""
    if value[0] in ("'", '"'):
        quote = value[0]
        end = 1
        while end < len(value):
            if value[end] == quote:
                if quote == "'" and end + 1 < len(value) and value[end + 1] == "'":
                    end += 2
                    continue
                if quote == '"' and value[end - 1] == "\\":
                    end += 1
                    continue
                inner = value[1:end]
                if quote == "'":
                    return inner.replace("''", "'")
                return inner
            end += 1
        return value[1:]
    if " #" in value:
        value = value.split(" #", 1)[0]
    elif "\t#" in value:
        value = value.split("\t#", 1)[0]
    return value.strip()


def _parse_yaml_flow_list(raw: str) -> list[str]:
    inner = raw.strip()
    if inner.startswith("[") and inner.endswith("]"):
        inner = inner[1:-1]
    items: list[str] = []
    current: list[str] = []
    quote: str | None = None
    i = 0
    while i < len(inner):
        ch = inner[i]
        if quote is not None:
            current.append(ch)
            if ch == quote:
                if quote == "'" and i + 1 < len(inner) and inner[i + 1] == "'":
                    current.append(inner[i + 1])
                    i += 2
                    continue
                if not (quote == '"' and i > 0 and inner[i - 1] == "\\"):
                    quote = None
        else:
            if ch in ("'", '"'):
                quote = ch
                current.append(ch)
            elif ch == ",":
                parsed = _parse_yaml_scalar("".join(current))
                if parsed:
                    items.append(parsed)
                current = []
            else:
                current.append(ch)
        i += 1
    parsed = _parse_yaml_scalar("".join(current))
    if parsed:
        items.append(parsed)
    return items


def parse_workflow_trigger_paths(text: str) -> dict[str, list[str]]:
    """Extract on.pull_request.paths and on.push.paths from a GitHub Actions workflow."""
    triggers: dict[str, list[str]] = {}
    in_on = False
    on_indent = -1
    current_trigger: str | None = None
    trigger_indent = -1
    in_paths = False
    paths_indent = -1

    for raw_line in text.splitlines():
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue

        indent = len(raw_line) - len(raw_line.lstrip(" "))

        if not in_on:
            if indent == 0 and re.match(r"^on\s*:(?:\s*#.*)?$", stripped):
                in_on = True
                on_indent = indent
            continue

        if indent <= on_indent:
            break

        if in_paths:
            if stripped.startswith("- ") or stripped.startswith("-\t"):
                if indent >= paths_indent:
                    item = _parse_yaml_scalar(stripped[1:])
                    if item and current_trigger is not None:
                        triggers.setdefault(current_trigger, []).append(item)
                    continue
            if indent <= paths_indent:
                in_paths = False
                paths_indent = -1
            else:
                continue

        if current_trigger is not None and indent <= trigger_indent:
            current_trigger = None
            trigger_indent = -1

        if current_trigger is None:
            m_trigger = re.match(r"^(pull_request|push)\s*:(?:\s*#.*)?$", stripped)
            if m_trigger:
                current_trigger = m_trigger.group(1)
                trigger_indent = indent
            continue

        m_paths = re.match(r"^paths\s*:(.*)$", stripped)
        if m_paths:
            rest = m_paths.group(1).strip()
            if rest.startswith("#") or not rest:
                in_paths = True
                paths_indent = indent
                triggers.setdefault(current_trigger, [])
            elif rest.startswith("["):
                if " #" in rest:
                    rest = rest.split(" #", 1)[0].strip()
                triggers[current_trigger] = _parse_yaml_flow_list(rest)

    return triggers


def check_workflow_path_parity(staged: bool) -> list[str]:
    errors: list[str] = []
    for workflow_path, required_paths in WORKFLOW_REQUIRED_PATHS.items():
        try:
            text = read_repo_file(workflow_path, staged=staged)
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{workflow_path}: failed to read workflow ({exc})")
            continue

        triggers = parse_workflow_trigger_paths(text)
        pr_paths = triggers.get("pull_request")
        push_paths = triggers.get("push")

        if not pr_paths:
            errors.append(f"{workflow_path}: missing or empty on.pull_request.paths")
        if not push_paths:
            errors.append(f"{workflow_path}: missing or empty on.push.paths")
        if not pr_paths or not push_paths:
            continue

        for trigger_name, path_list in (
            ("pull_request.paths", pr_paths),
            ("push.paths", push_paths),
        ):
            seen: set[str] = set()
            duplicates: list[str] = []
            for entry in path_list:
                if entry in seen and entry not in duplicates:
                    duplicates.append(entry)
                seen.add(entry)
            if duplicates:
                errors.append(
                    f"{workflow_path}: duplicate entries in {trigger_name}: "
                    + ", ".join(sorted(duplicates))
                )

        pr_set = set(pr_paths)
        push_set = set(push_paths)

        only_in_pr = sorted(pr_set - push_set)
        only_in_push = sorted(push_set - pr_set)
        if only_in_pr:
            errors.append(
                f"{workflow_path}: paths in pull_request.paths missing from push.paths: "
                + ", ".join(only_in_pr)
            )
        if only_in_push:
            errors.append(
                f"{workflow_path}: paths in push.paths missing from pull_request.paths: "
                + ", ".join(only_in_push)
            )

        for req in required_paths:
            missing_triggers = [
                name
                for name, path_set in (("pull_request.paths", pr_set), ("push.paths", push_set))
                if req not in path_set
            ]
            if missing_triggers:
                errors.append(
                    f"{workflow_path}: required shared input '{req}' missing from "
                    + " and ".join(missing_triggers)
                )

    return errors


def run_whats_new_check() -> bool:
    print("-> Running scripts/test-whats-new.py windows", flush=True)
    proc = subprocess.run(
        [sys.executable, str(ROOT / "scripts" / "test-whats-new.py"), "windows"],
        cwd=ROOT,
        check=False,
    )
    return proc.returncode == 0


def resolve_command(cmd: list[str]) -> list[str] | None:
    exe = cmd[0]
    candidates = [exe]
    if os.name == "nt":
        candidates = [f"{exe}.cmd", f"{exe}.exe", exe]
    for candidate in candidates:
        found = shutil.which(candidate)
        if found:
            return [found, *cmd[1:]]
    return None


def resolve_local_bin(project_dir: Path, name: str) -> str | None:
    bin_dir = project_dir / "node_modules" / ".bin"
    candidates = [f"{name}.cmd", f"{name}.exe", name] if os.name == "nt" else [name]
    for candidate in candidates:
        candidate_path = bin_dir / candidate
        if candidate_path.is_file():
            return str(candidate_path)
    return None


def resolve_selected_projects(
    include: list[str] | None, skip: list[str] | None
) -> list[str]:
    selected = list(PROJECT_NAMES)
    if include:
        include_set = set(include)
        selected = [p for p in selected if p in include_set]
    if skip:
        skip_set = set(skip)
        selected = [p for p in selected if p not in skip_set]
    return selected


def is_ts_file_in_dir(rel_path: str, directory: str) -> bool:
    prefix = f"{directory}/"
    if not rel_path.startswith(prefix):
        return False
    # Avoid treating android/relay files as relay/ or vice versa (prefix check is exact).
    name = Path(rel_path).name
    return rel_path.endswith((".ts", ".tsx", ".mts", ".cts")) or (
        name.startswith("tsconfig") and name.endswith(".json")
    )


def is_synthetic_ts_trigger_file(rel_path: str) -> bool:
    if rel_path == "windows/dev/tauri-mock.ts":
        return True
    name = Path(rel_path).name
    if rel_path.startswith("windows/") and name.startswith("tsconfig") and name.endswith(".json"):
        return True
    if rel_path.startswith(("windows/src/", "windows/synthetic/")):
        return rel_path.endswith((".ts", ".tsx", ".mts", ".cts"))
    return False


def is_biome_file_for_project(rel_path: str, project: str) -> bool:
    prefixes = BIOME_PROJECT_PREFIXES.get(project, ())
    if not rel_path.startswith(prefixes):
        return False
    if not rel_path.endswith(BIOME_EXTENSIONS):
        return False
    if any(part in BIOME_EXCLUDED_PARTS for part in Path(rel_path).parts):
        return False
    return True


def is_main_rustfmt_trigger_file(rel_path: str) -> bool:
    if rel_path in RUSTFMT_MAIN_TRIGGER_FILES:
        return True
    if (
        rel_path.startswith("windows/")
        and not rel_path.startswith(SYNTHETIC_HOST_PREFIX)
        and rel_path.endswith(".rs")
    ):
        return "target" not in Path(rel_path).parts
    return False


def is_synthetic_rustfmt_trigger_file(rel_path: str) -> bool:
    if rel_path in RUSTFMT_SYNTHETIC_TRIGGER_FILES:
        return True
    if rel_path.startswith(SYNTHETIC_HOST_PREFIX) and rel_path.endswith(".rs"):
        return "target" not in Path(rel_path).parts
    return False


def is_clippy_trigger_file(rel_path: str) -> bool:
    if rel_path in CLIPPY_TRIGGER_MANIFESTS:
        return True
    if rel_path.startswith(CLIPPY_WORKSPACE_PREFIXES):
        parts = Path(rel_path).parts
        if "target" in parts:
            return False
        name = Path(rel_path).name
        return rel_path.endswith(".rs") or name in {"Cargo.toml", "Cargo.lock"}
    return False


def is_synthetic_clippy_trigger_file(rel_path: str) -> bool:
    if not rel_path.startswith(SYNTHETIC_HOST_PREFIX):
        return False
    parts = Path(rel_path).parts
    if "target" in parts:
        return False
    name = Path(rel_path).name
    return rel_path.endswith(".rs") or name in {"Cargo.toml", "Cargo.lock"}


def run_scoped_biome_checks(
    all_files: bool,
    changed_acmr: list[str],
    changed_all: list[str],
    selected_projects: list[str],
) -> list[str]:
    errors: list[str] = []
    biome_config_changed = BIOME_CONFIG_FILE in changed_all

    for rel_dir in selected_projects:
        matched_files = sorted(
            f
            for f in changed_acmr
            if is_biome_file_for_project(f, rel_dir) and (ROOT / f).is_file()
        )
        run_full_project = (
            all_files
            or biome_config_changed
            or len(matched_files) > BIOME_SCOPED_FILE_LIMIT
        )
        if not run_full_project and not matched_files:
            continue

        project_dir = ROOT / rel_dir
        node_modules = project_dir / "node_modules"
        if not node_modules.is_dir():
            errors.append(
                f"{rel_dir}: missing {rel_dir}/node_modules (run 'npm ci' in {rel_dir}/)"
            )
            continue

        biome_bin = resolve_local_bin(project_dir, "biome")
        if biome_bin is None:
            errors.append(
                f"{rel_dir}: required tool 'biome' not found in {rel_dir}/node_modules/.bin "
                f"(run 'npm ci' in {rel_dir}/)"
            )
            continue

        if run_full_project:
            npm_cmd = resolve_command(["npm"])
            if npm_cmd is None:
                errors.append(f"{rel_dir}: required tool 'npm' not found on PATH")
                continue

            for script_name in ("lint", "format:check"):
                cmd = [*npm_cmd, "run", script_name]
                print(f"-> Biome {rel_dir}/ (npm run {script_name})", flush=True)
                proc = subprocess.run(cmd, cwd=project_dir, check=False)
                if proc.returncode != 0:
                    errors.append(
                        f"{rel_dir}: 'npm run {script_name}' failed with exit code {proc.returncode}"
                    )
        else:
            rel_files = [Path(f).relative_to(rel_dir).as_posix() for f in matched_files]
            for subcmd, extra_args in (("lint", ["--error-on-warnings"]), ("format", [])):
                cmd = [biome_bin, subcmd, *extra_args, *rel_files]
                print(
                    f"-> Biome {subcmd} {rel_dir}/ ({len(rel_files)} file(s))",
                    flush=True,
                )
                proc = subprocess.run(cmd, cwd=project_dir, check=False)
                if proc.returncode != 0:
                    errors.append(
                        f"{rel_dir}: 'biome {subcmd}' failed with exit code {proc.returncode}"
                    )

    return errors


def run_scoped_typechecks(
    all_files: bool, changed_files: list[str], selected_projects: list[str]
) -> list[str]:
    errors: list[str] = []
    selected_set = set(selected_projects)
    for rel_dir, cmd in TS_PROJECTS:
        if rel_dir not in selected_set:
            continue
        should_run = all_files or any(is_ts_file_in_dir(f, rel_dir) for f in changed_files)
        if not should_run:
            continue

        project_dir = ROOT / rel_dir
        node_modules = project_dir / "node_modules"
        if not node_modules.is_dir():
            errors.append(
                f"{rel_dir}: missing {rel_dir}/node_modules (run 'npm ci' in {rel_dir}/)"
            )
            continue

        resolved = resolve_command(cmd)
        if resolved is None:
            errors.append(f"{rel_dir}: required tool '{cmd[0]}' not found on PATH")
            continue

        print(f"-> Typechecking {rel_dir}/ ({' '.join(cmd)})", flush=True)
        proc = subprocess.run(resolved, cwd=project_dir, check=False)
        if proc.returncode != 0:
            errors.append(f"{rel_dir}: '{' '.join(cmd)}' failed with exit code {proc.returncode}")

    if "windows" in selected_set:
        should_run_synthetic_ts = all_files or any(
            is_synthetic_ts_trigger_file(f) for f in changed_files
        )
        if should_run_synthetic_ts:
            project_dir = ROOT / "windows"
            node_modules = project_dir / "node_modules"
            if not node_modules.is_dir():
                if not any(e.startswith("windows: missing windows/node_modules") for e in errors):
                    errors.append(
                        "windows: missing windows/node_modules (run 'npm ci' in windows/)"
                    )
            else:
                syn_cmd = ["npx", "tsc", "--noEmit", "-p", "synthetic/tsconfig.json"]
                resolved_syn = resolve_command(syn_cmd)
                if resolved_syn is None:
                    errors.append("windows: required tool 'npx' not found on PATH")
                else:
                    print(f"-> Typechecking windows/ ({' '.join(syn_cmd)})", flush=True)
                    proc = subprocess.run(resolved_syn, cwd=project_dir, check=False)
                    if proc.returncode != 0:
                        errors.append(
                            f"windows: '{' '.join(syn_cmd)}' failed with exit code {proc.returncode}"
                        )

    return errors


def run_scoped_rustfmt_check(
    all_files: bool, changed_files: list[str], selected_projects: list[str]
) -> list[str]:
    if "windows" not in selected_projects:
        return []
    run_main = all_files or any(is_main_rustfmt_trigger_file(f) for f in changed_files)
    run_synthetic = all_files or any(is_synthetic_rustfmt_trigger_file(f) for f in changed_files)
    if not run_main and not run_synthetic:
        return []

    if resolve_command(["cargo"]) is None:
        return ["windows: required tool 'cargo' not found on PATH"]
    if resolve_command(["rustfmt"]) is None:
        return [
            "windows: required tool 'rustfmt' not found on PATH "
            "(install with 'rustup component add rustfmt')"
        ]

    errors: list[str] = []
    if run_main:
        main_cmd = resolve_command(["cargo", "fmt", "--all", "--", "--check"])
        assert main_cmd is not None
        print("-> Rust formatting windows/ (cargo fmt --all -- --check)", flush=True)
        proc = subprocess.run(main_cmd, cwd=ROOT / "windows", check=False)
        if proc.returncode != 0:
            errors.append(
                f"windows: 'cargo fmt --all -- --check' failed with exit code {proc.returncode}"
            )

    if run_synthetic:
        syn_cmd = resolve_command(
            ["cargo", "fmt", "--manifest-path", "synthetic/host/Cargo.toml", "--", "--check"]
        )
        assert syn_cmd is not None
        print(
            "-> Rust formatting windows/ (cargo fmt --manifest-path synthetic/host/Cargo.toml -- --check)",
            flush=True,
        )
        proc = subprocess.run(syn_cmd, cwd=ROOT / "windows", check=False)
        if proc.returncode != 0:
            errors.append(
                "windows: 'cargo fmt --manifest-path synthetic/host/Cargo.toml -- --check' "
                f"failed with exit code {proc.returncode}"
            )

    return errors


def is_zero_sha(sha: str) -> bool:
    return bool(sha) and set(sha) == {"0"}


def _split_nul_paths(raw_output: str) -> list[str]:
    paths: list[str] = []
    for entry in raw_output.split("\0"):
        cleaned = entry.strip("\r\n")
        if cleaned:
            paths.append(cleaned)
    return paths


def collect_pre_push_changed_files(stdin_text: str) -> list[str]:
    changed: set[str] = set()
    for line in stdin_text.splitlines():
        parts = line.strip().split()
        if len(parts) < 4:
            continue
        _local_ref, local_sha, _remote_ref, remote_sha = parts[:4]
        if is_zero_sha(local_sha):
            # Deleting a remote branch/tag pushes no commits.
            continue

        remote_exists = (
            not is_zero_sha(remote_sha)
            and run_git("cat-file", "-e", f"{remote_sha}^{{commit}}").returncode == 0
        )
        if remote_exists:
            proc = run_git("diff", "--name-only", "-z", remote_sha, local_sha)
            if proc.returncode != 0:
                raise RuntimeError(
                    f"git diff {remote_sha} {local_sha} failed: {proc.stderr.strip()}"
                )
            changed.update(_split_nul_paths(proc.stdout))
        else:
            proc = run_git(
                "log", "--format=", "--name-only", "-z", "--root", "-m", local_sha, "--not", "--remotes"
            )
            if proc.returncode != 0:
                raise RuntimeError(
                    f"git log {local_sha} --not --remotes failed: {proc.stderr.strip()}"
                )
            changed.update(_split_nul_paths(proc.stdout))

    return sorted(changed)


def find_missing_tauri_clippy_prerequisites() -> list[str]:
    if os.name == "nt":
        return [
            rel_path
            for rel_path in TAURI_CLIPPY_PREREQUISITES_WINDOWS
            if not (ROOT / rel_path).is_file()
        ]
    # On non-Windows hosts, coucou-hook may be built without the .exe suffix.
    hook_candidates = (
        ROOT / "windows/target/release/coucou-hook.exe",
        ROOT / "windows/target/release/coucou-hook",
    )
    if not any(path.is_file() for path in hook_candidates):
        return ["windows/target/release/coucou-hook.exe"]
    return []


def format_tauri_prerequisite_message(missing: list[str]) -> str:
    missing_list = "\n".join(f"  - {item}" for item in missing)
    return (
        "pre-push: missing Tauri build prerequisites required by windows/src-tauri/build.rs "
        "before running cargo clippy:\n"
        f"{missing_list}\n"
        "Run these commands in windows/ first:\n"
        "  cargo build --release -p coucou-hook -p lumen-firefox-host\n"
        "  ./scripts/fetch-agent-desktop.ps1"
    )


def run_pre_push_checks(all_files: bool, stdin_stream: TextIO) -> int:
    if all_files:
        should_run_main = True
        should_run_synthetic = True
    else:
        if stdin_stream.isatty():
            upstream = run_git("rev-parse", "--verify", "@{u}")
            if upstream.returncode != 0:
                print(
                    "pre-push: no ref updates on stdin and no upstream branch configured; "
                    "pass --all-files to force cargo clippy."
                )
                return 0
            diff_proc = run_git("diff", "--name-only", "-z", "@{u}", "HEAD")
            if diff_proc.returncode != 0:
                print(f"pre-push: git diff @{{u}} HEAD failed: {diff_proc.stderr.strip()}", file=sys.stderr)
                return 1
            changed_files = _split_nul_paths(diff_proc.stdout)
        else:
            stdin_text = stdin_stream.read()
            if not stdin_text.strip():
                print("pre-push: no ref updates to check.")
                return 0
            changed_files = collect_pre_push_changed_files(stdin_text)

        should_run_main = any(is_clippy_trigger_file(f) for f in changed_files)
        should_run_synthetic = any(is_synthetic_clippy_trigger_file(f) for f in changed_files)

    if not should_run_main and not should_run_synthetic:
        print("pre-push: no Rust/Cargo changes under windows/; skipping cargo clippy.")
        return 0

    if resolve_command(["cargo"]) is None:
        print("pre-push: required tool 'cargo' not found on PATH.", file=sys.stderr)
        return 1

    failed = False

    if should_run_main:
        missing_prereqs = find_missing_tauri_clippy_prerequisites()
        if missing_prereqs:
            print(format_tauri_prerequisite_message(missing_prereqs), file=sys.stderr)
            failed = True
        else:
            cargo_cmd = resolve_command(
                ["cargo", "clippy", "--workspace", "--all-targets", "--locked", "--", "-D", "warnings"]
            )
            assert cargo_cmd is not None
            print(
                "-> Rust lint windows/ (cargo clippy --workspace --all-targets --locked -- -D warnings)",
                flush=True,
            )
            proc = subprocess.run(cargo_cmd, cwd=ROOT / "windows", check=False)
            if proc.returncode != 0:
                missing_win = [
                    rel_path
                    for rel_path in TAURI_CLIPPY_PREREQUISITES_WINDOWS
                    if not (ROOT / rel_path).is_file()
                ]
                if missing_win:
                    print(format_tauri_prerequisite_message(missing_win), file=sys.stderr)
                print(
                    f"\npre-push: cargo clippy failed with exit code {proc.returncode}. "
                    "Fix the issues above before pushing.",
                    file=sys.stderr,
                )
                failed = True

    if should_run_synthetic:
        if not (ROOT / SYNTHETIC_DIST_DIR).is_dir():
            print(
                "pre-push: missing windows/synthetic/dist required by "
                "windows/synthetic/host/build.rs before running synthetic host cargo clippy.\n"
                "Run this command in windows/ first:\n"
                "  npm run synthetic:build",
                file=sys.stderr,
            )
            failed = True
        else:
            syn_cmd = resolve_command(
                [
                    "cargo",
                    "clippy",
                    "--manifest-path",
                    "synthetic/host/Cargo.toml",
                    "--target-dir",
                    "target/synthetic-host",
                    "--all-targets",
                    "--locked",
                    "--",
                    "-D",
                    "warnings",
                ]
            )
            assert syn_cmd is not None
            print(
                "-> Synthetic host Rust lint windows/ "
                "(cargo clippy --manifest-path synthetic/host/Cargo.toml --target-dir target/synthetic-host --all-targets --locked -- -D warnings)",
                flush=True,
            )
            proc = subprocess.run(syn_cmd, cwd=ROOT / "windows", check=False)
            if proc.returncode != 0:
                print(
                    f"\npre-push: synthetic host cargo clippy failed with exit code {proc.returncode}. "
                    "Fix the issues above before pushing.",
                    file=sys.stderr,
                )
                failed = True

    if failed:
        return 1

    print("pre-push: cargo clippy passed.")
    return 0


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    parser = argparse.ArgumentParser(
        description=(
            "Run Lumen pre-commit privacy, workflow SHA pinning, version alignment, Biome, "
            "TypeScript, and Rust formatting checks (or --pre-push Clippy gate)."
        )
    )
    parser.add_argument(
        "--all-files",
        action="store_true",
        help="Scan all tracked repository files and run full validation checks.",
    )
    parser.add_argument(
        "--project",
        action="append",
        choices=PROJECT_NAMES,
        default=None,
        help="Limit project-scoped checks (Biome, TypeScript, Rust fmt) to the given project(s).",
    )
    parser.add_argument(
        "--skip-project",
        action="append",
        choices=PROJECT_NAMES,
        default=None,
        help="Exclude the given project(s) from project-scoped checks.",
    )
    parser.add_argument(
        "--only-privacy-and-versions",
        action="store_true",
        help="Run only privacy/secret/path scans and Windows version alignment checks.",
    )
    parser.add_argument(
        "--pre-push",
        action="store_true",
        help="Run pre-push Clippy gate based on git ref updates read from stdin.",
    )
    parser.add_argument(
        "hook_args",
        nargs="*",
        help=argparse.SUPPRESS,
    )
    args = parser.parse_args(argv)

    if args.pre_push:
        return run_pre_push_checks(all_files=args.all_files, stdin_stream=sys.stdin)

    selected_projects = resolve_selected_projects(args.project, args.skip_project)
    failed = False

    if args.all_files:
        tracked = get_all_tracked_files()
        path_findings = check_forbidden_paths(tracked)
        content_findings = scan_all_files(tracked)
        workflow_paths = get_all_workflow_files()
        staged_acmr: list[str] = []
        staged_for_triggers: list[str] = []
    else:
        staged_acmr = get_staged_files("ACMR")
        staged_all = get_staged_files("ACMRD")
        if not staged_all:
            print("pre-commit: no staged changes to check.")
            return 0
        path_findings = check_forbidden_paths(staged_acmr)
        content_findings = scan_staged_diffs()
        workflow_paths = [p for p in staged_acmr if is_workflow_file(p)]
        staged_for_triggers = staged_all

    all_findings = [*path_findings, *content_findings]
    if all_findings:
        failed = True
        print("pre-commit: privacy/security violations detected:", file=sys.stderr)
        for finding in all_findings:
            loc = f"{finding.path}:{finding.line}" if finding.line is not None else finding.path
            print(f"  - {loc} [{finding.category}]: {finding.detail}", file=sys.stderr)

    if workflow_paths:
        workflow_findings = check_workflow_action_pins(workflow_paths, staged=not args.all_files)
        if workflow_findings:
            failed = True
            print("pre-commit: GitHub Actions SHA pinning check failed:", file=sys.stderr)
            for finding in workflow_findings:
                loc = f"{finding.path}:{finding.line}" if finding.line is not None else finding.path
                print(f"  - {loc} [{finding.category}]: {finding.detail}", file=sys.stderr)
        else:
            print(f"-> GitHub Actions SHA pinning OK ({len(workflow_paths)} workflow file(s))")

    run_version_check = args.all_files or any(
        f in WINDOWS_VERSION_FILES for f in staged_for_triggers
    )
    if run_version_check:
        version_errors = check_windows_version_alignment(staged=not args.all_files)
        if version_errors:
            failed = True
            print("pre-commit: Windows version alignment check failed:", file=sys.stderr)
            for err in version_errors:
                print(f"  - {err}", file=sys.stderr)
        else:
            print("-> Windows version alignment OK")

    run_workflow_parity = args.all_files or any(
        f.startswith(".github/workflows/") or f == "scripts/pre-commit-check.py"
        for f in staged_for_triggers
    )
    if run_workflow_parity:
        workflow_errors = check_workflow_path_parity(staged=not args.all_files)
        if workflow_errors:
            failed = True
            print("pre-commit: CI workflow path-filter parity check failed:", file=sys.stderr)
            for err in workflow_errors:
                print(f"  - {err}", file=sys.stderr)
        else:
            print("-> CI workflow path-filter parity OK")

    if not args.only_privacy_and_versions:
        run_whats_new = args.all_files or any(
            f in WHATS_NEW_TRIGGER_FILES for f in staged_for_triggers
        )
        if run_whats_new:
            if not run_whats_new_check():
                failed = True
                print("pre-commit: scripts/test-whats-new.py windows failed.", file=sys.stderr)

        biome_errors = run_scoped_biome_checks(
            all_files=args.all_files,
            changed_acmr=staged_acmr,
            changed_all=staged_for_triggers,
            selected_projects=selected_projects,
        )
        if biome_errors:
            failed = True
            print("pre-commit: Biome lint/format check failed:", file=sys.stderr)
            for err in biome_errors:
                print(f"  - {err}", file=sys.stderr)

        ts_errors = run_scoped_typechecks(
            all_files=args.all_files,
            changed_files=staged_for_triggers,
            selected_projects=selected_projects,
        )
        if ts_errors:
            failed = True
            print("pre-commit: TypeScript typecheck failed:", file=sys.stderr)
            for err in ts_errors:
                print(f"  - {err}", file=sys.stderr)

        rustfmt_errors = run_scoped_rustfmt_check(
            all_files=args.all_files,
            changed_files=staged_for_triggers,
            selected_projects=selected_projects,
        )
        if rustfmt_errors:
            failed = True
            print("pre-commit: Rust formatting check failed:", file=sys.stderr)
            for err in rustfmt_errors:
                print(f"  - {err}", file=sys.stderr)

    if failed:
        print("\npre-commit: checks failed. Fix the issues above before committing.", file=sys.stderr)
        return 1

    print("pre-commit: all checks passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
