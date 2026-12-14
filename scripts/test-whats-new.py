#!/usr/bin/env python3
"""What's new after an update: every release must bring its entry.

Lumen shows, once after it updated itself, what the new version brings (an icon, a title and a
line per item). The entries live in:
  windows/src/whats-new/lumen-whats-new.json  (Lumen Windows, pt-BR)
This test fails when the version the app is about to ship has no entry, or an entry is
incomplete.

    python3 scripts/test-whats-new.py
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# The icons the app knows (windows/src/whats-new/icons.ts maps them to SVG).
ICONS = {
    "update", "languages", "terminal", "checklist", "bell", "chat", "mic", "phone", "shield",
    "sparkles", "bolt", "puzzle", "paint", "eye", "keyboard", "heart", "clock", "download", "bug",
}

MAX_ITEMS = 4
MAX_TITLE = 48     # characters, any language: one line in the card
MAX_DETAIL = 110   # characters: two short lines at most

failures = []


def fail(msg):
    failures.append(msg)
    print(f"  ✗ {msg}")


def windows_version():
    return json.loads((ROOT / "windows/package.json").read_text(encoding="utf-8"))["version"]


def vkey(v):
    return tuple(int(x) for x in v.split("."))


def check(label, path, version, langs, older_langs=None):
    print(f"\n{label}: {path.relative_to(ROOT)} for {version}")
    before = len(failures)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception as e:  # noqa: BLE001
        fail(f"{path.name} does not read as JSON: {e}")
        return
    releases = data.get("releases")
    if not isinstance(releases, list) or not releases:
        fail("no releases")
        return
    versions = [r.get("version", "") for r in releases]
    if len(set(versions)) != len(versions):
        fail(f"a version appears twice: {versions}")
    if any(not re.fullmatch(r"\d+(\.\d+){1,3}", v) for v in versions):
        fail(f"a version is not numbers and dots: {versions}")
        return
    if versions != sorted(versions, key=vkey, reverse=True):
        fail(f"newest first, please: {versions}")
    current = next((r for r in releases if r["version"] == version), None)
    if current is None:
        fail(f"no entry for {version}: add it to {path.relative_to(ROOT)} (see CLAUDE.md, Releases)")
        return
    for r in releases:
        items = r.get("items")
        where = r["version"]
        if not isinstance(items, list) or not (1 <= len(items) <= MAX_ITEMS):
            fail(f"{where}: 1 to {MAX_ITEMS} items")
            continue
        for i, item in enumerate(items, 1):
            if item.get("icon") not in ICONS:
                fail(f"{where} item {i}: icon {item.get('icon')!r} is not one of {sorted(ICONS)}")
            for field, limit in (("title", MAX_TITLE), ("detail", MAX_DETAIL)):
                values = item.get(field)
                if not isinstance(values, dict):
                    fail(f"{where} item {i}: no {field}")
                    continue
                # Older entries may miss a language added later (English is shown instead);
                # the version being shipped must have them all.
                needed = langs if r is current else (older_langs or ["en"])
                for lang in needed:
                    v = values.get(lang)
                    if not isinstance(v, str) or not v.strip():
                        fail(f"{where} item {i}: {field} has no {lang}")
                    elif len(v) > limit:
                        fail(f"{where} item {i}: {field} in {lang} is {len(v)} characters (at most {limit})")
                for lang in values:
                    if lang not in langs:
                        fail(f"{where} item {i}: {field} has {lang!r}, which the app does not speak")
    if len(failures) == before:
        print(f"  ✓ {version}: {len(current['items'])} items in {len(langs)} languages")


def main():
    # Windows runners print in cp1252 by default: ✓ and the translations need UTF-8.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    only = sys.argv[1] if len(sys.argv) > 1 else None
    if only in (None, "windows"):
        check(
            "Lumen Windows",
            ROOT / "windows/src/whats-new/lumen-whats-new.json",
            windows_version(),
            ["pt-BR"],
            older_langs=["pt-BR"],
        )
    else:
        fail(f"unknown target {only!r} (expected 'windows' or no argument)")
    if failures:
        print(f"\n{len(failures)} failure(s)")
        sys.exit(1)
    print("\nWhat's new is ready")


if __name__ == "__main__":
    main()
