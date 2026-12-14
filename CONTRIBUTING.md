# Contributing to Lumen

Thanks for wanting to contribute to Lumen!

## Getting started

Prerequisites on Windows: [Rust](https://rustup.rs), Node.js 22+, and MSVC Build Tools.

```bash
cd windows
npm ci
npm test
npx tsc --noEmit
```

To run the desktop app in development mode:

```bash
cd windows
npm run tauri dev
```

To run Rust unit tests:

```bash
cd windows/src-tauri && cargo test --lib
cd windows/hook && cargo test
```

For Android companion and relay work:

```bash
cd android/relay && npm ci && npm test
```

## Good first contributions

- A new service integration (poller + entry in `windows/src/core/pills.ts` + detail card).
- A new agent: any agent gets an automatic pill by sending `coucou_agent` in its hook payload (see `docs/AGENTS.md`).
- Bug fixes — please describe how to reproduce.

## Rules of the house

- Secrets go in the Windows Credential Manager, never on disk or in git.
- No telemetry, no network calls except to services the user configured.
- Never block coding agents: if the app doesn't answer, `coucou-hook` must exit right away.
- Never write `~/.claude/settings.json` without a backup and the user's confirmation.
- Keep it light: 0 % CPU when the island is hidden.

## Pull requests

- Enable the native pre-commit hooks once per clone (`python3 scripts/install-hooks.py`, which sets `core.hooksPath` only if unset) or run the full check manually before opening a PR (`python3 scripts/pre-commit-check.py --all-files`).
- Verify `python3 scripts/test-whats-new.py` passes when touching release versions.
- One topic per PR, with a short GIF or screenshot for anything visual.
- Build and tests must pass with no new warnings.
