# Lumen — guide for AI coding agents

Lumen (`playertwo1/lumen`) is a Tauri 2 desktop app for Windows (`windows/`), with companion Android support (`android/` and `android/relay/`). It shows AI coding agent sessions (Claude Code, Codex, Gemini CLI, Antigravity and more) and integrations in a floating island, letting the user approve, answer, chat and drop files without losing focus.

## Where things are
- `windows/` — the Tauri 2 app for Windows: Rust in `src-tauri/`, TypeScript in `src/`, the `coucou-hook` relay in `hook/`, tests in `tests/`, and the synthetic validation app in `synthetic/`.
- `windows/src/core/pills.ts` — single source of truth for declared pills (workspace tools, agents, AI providers, services).
- `android/` — Android companion app, with its Cloudflare Worker relay in `android/relay/`.
- `shared/sounds/` — shared WAV sound files referenced by desktop/Android tests.
- `docs/` — fork state (`docs/STATE-FORK.md`), roadmap (`docs/ROADMAP-FORK.md`), phone-link protocols (`docs/ANDROID_LINK.md`, `docs/RELAY_LINK.md`), and the GitHub Pages site (`docs/*.html`).
- `design/prototype/notch-buddy.html` — original prototype, visual reference. `design/captures/` — target screenshots.

## Build
Windows:
```
cd windows && npm install && npm run tauri dev
```

## Rules
- Secrets live in the Windows Credential Manager, never on disk or in git.
- No telemetry. Network calls only to services the user configured.
- Never block Claude Code or Codex: if the app doesn't answer, the hook exits immediately.
- Never overwrite `~/.claude/settings.json`: dated backup, merge, show the diff, write only after the user confirms.
- Never send an email or approve an agent permission without an explicit click.
- Performance: 0 % CPU when the island is hidden (unless a watcher is explicitly enabled).
- Never restyle existing views without an explicit request.
- Pill IDs are stable contract values (settings, hook routing): never rename an existing pill ID.
- Every Windows release adds its CHANGELOG.md section, a row in the README versions table, and its What's new entry in `windows/src/whats-new/lumen-whats-new.json` (pt-BR). `python3 scripts/test-whats-new.py` checks it; CI fails without it.

## Lumen (playertwo1/lumen)
Before working on this repository, read [AGENTS.md](AGENTS.md) (fork rules, in Portuguese), then `docs/STATE-FORK.md` and `docs/ROADMAP-FORK.md`. Push only to `origin` (`playertwo1/lumen`, the Lumen repository since 0.6.18; the old fork `playertwo1/coucou` is the `fork` remote), never to `upstream`.
