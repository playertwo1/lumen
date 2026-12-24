#!/usr/bin/env python3
"""Unit tests for scripts/pre-commit-check.py."""

from __future__ import annotations

import importlib.util
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
SCRIPT_PATH = ROOT / "scripts" / "pre-commit-check.py"


def load_module():
    spec = importlib.util.spec_from_file_location("pre_commit_check", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


mod = load_module()


class PreCommitCheckTests(unittest.TestCase):
    def test_firefox_extension_matches_windows_biome_scope(self) -> None:
        self.assertIn("windows/firefox-extension/", mod.BIOME_PROJECT_PREFIXES["windows"])
        self.assertTrue(
            mod.is_biome_file_for_project("windows/firefox-extension/fundo.js", "windows")
        )
        self.assertFalse(
            mod.is_biome_file_for_project("windows/firefox-extension/manifest.json", "windows")
        )

    def test_biome_lint_uses_error_on_warnings_and_format_does_not(self) -> None:
        recorded: list[list[str]] = []

        def fake_run(cmd, cwd=None, check=False):
            recorded.append(list(cmd))
            return mock.Mock(returncode=0)

        with tempfile.TemporaryDirectory() as td:
            tmp_root = Path(td)
            (tmp_root / "windows" / "node_modules").mkdir(parents=True)
            target = tmp_root / "windows" / "firefox-extension" / "fundo.js"
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text("// stub\n", encoding="utf-8")

            with (
                mock.patch.object(mod, "ROOT", tmp_root),
                mock.patch.object(mod, "resolve_local_bin", return_value="/fake/biome"),
                mock.patch.object(mod.subprocess, "run", side_effect=fake_run),
            ):
                errors = mod.run_scoped_biome_checks(
                    False,
                    ["windows/firefox-extension/fundo.js"],
                    ["windows/firefox-extension/fundo.js"],
                    ["windows"],
                )

        self.assertEqual(errors, [])
        self.assertEqual(len(recorded), 2)
        self.assertEqual(
            recorded[0],
            ["/fake/biome", "lint", "--error-on-warnings", "firefox-extension/fundo.js"],
        )
        self.assertEqual(
            recorded[1],
            ["/fake/biome", "format", "firefox-extension/fundo.js"],
        )

    def test_synthetic_host_rustfmt_triggers_independently(self) -> None:
        recorded: list[list[str]] = []

        def fake_run(cmd, cwd=None, check=False):
            recorded.append(list(cmd))
            return mock.Mock(returncode=0)

        with (
            mock.patch.object(mod, "resolve_command", side_effect=lambda c: list(c)),
            mock.patch.object(mod.subprocess, "run", side_effect=fake_run),
        ):
            errors = mod.run_scoped_rustfmt_check(
                False,
                ["windows/synthetic/host/src/main.rs"],
                ["windows"],
            )

        self.assertEqual(errors, [])
        self.assertEqual(
            recorded,
            [["cargo", "fmt", "--manifest-path", "synthetic/host/Cargo.toml", "--", "--check"]],
        )

    def test_pre_push_synthetic_host_requires_dist_and_skips_main_workspace(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp_root = Path(td)
            (tmp_root / "windows").mkdir()

            with (
                mock.patch.object(mod, "ROOT", tmp_root),
                mock.patch.object(
                    mod,
                    "collect_pre_push_changed_files",
                    return_value=["windows/synthetic/host/src/main.rs"],
                ),
                mock.patch.object(mod, "resolve_command", side_effect=lambda c: list(c)),
                mock.patch.object(mod.subprocess, "run") as run_mock,
            ):
                rc = mod.run_pre_push_checks(
                    False, io.StringIO("refs/heads/main aaa refs/heads/main bbb\n")
                )

            self.assertEqual(rc, 1)
            run_mock.assert_not_called()

            (tmp_root / "windows" / "synthetic" / "dist").mkdir(parents=True)
            recorded: list[list[str]] = []

            def fake_run(cmd, cwd=None, check=False):
                recorded.append(list(cmd))
                return mock.Mock(returncode=0)

            with (
                mock.patch.object(mod, "ROOT", tmp_root),
                mock.patch.object(
                    mod,
                    "collect_pre_push_changed_files",
                    return_value=["windows/synthetic/host/src/main.rs"],
                ),
                mock.patch.object(mod, "resolve_command", side_effect=lambda c: list(c)),
                mock.patch.object(mod.subprocess, "run", side_effect=fake_run),
            ):
                rc = mod.run_pre_push_checks(
                    False, io.StringIO("refs/heads/main aaa refs/heads/main bbb\n")
                )

            self.assertEqual(rc, 0)
            self.assertEqual(
                recorded,
                [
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
                ],
            )

    def test_cargo_lock_version_alignment_detects_lumen_firefox_host_mismatch(self) -> None:
        files = {
            "windows/package.json": json.dumps({"version": "0.9.4"}),
            "windows/package-lock.json": json.dumps(
                {"version": "0.9.4", "packages": {"": {"version": "0.9.4"}}}
            ),
            "windows/Cargo.toml": '[workspace.package]\nversion = "0.9.4"\n',
            "windows/Cargo.lock": (
                '[[package]]\nname = "coucou"\nversion = "0.9.4"\n\n'
                '[[package]]\nname = "coucou-hook"\nversion = "0.9.4"\n\n'
                '[[package]]\nname = "lumen-firefox-host"\nversion = "0.9.3"\n'
            ),
            "windows/src-tauri/tauri.conf.json": json.dumps({"version": "0.9.4"}),
        }
        with mock.patch.object(mod, "read_repo_file", side_effect=lambda p, staged=False: files[p]):
            errors = mod.check_windows_version_alignment(staged=False)

        self.assertEqual(len(errors), 1)
        self.assertIn("lumen-firefox-host", errors[0])
        self.assertIn("0.9.3", errors[0])


if __name__ == "__main__":
    unittest.main()
