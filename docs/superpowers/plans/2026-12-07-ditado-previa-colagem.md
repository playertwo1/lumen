# Plano: prévia tolerante e colagem que confere a janela

1. `flow/live_preview.rs`: função pura `should_disable(first, elapsed, ok, &mut slow_streak)`, campos `slow_streak` e `shown` na `Session`, log `preview shown (N chars)`, testes.
2. `flow/os_windows.rs` e `os_linux.rs`: `foreground_window() -> Option<u64>` (HWND como número; `None` no Linux).
3. `flow/mod.rs`: `Listening.window` capturado com a tecla; passado por `process` ao `deliver`.
4. `flow/paste.rs`: `Env::front_window` (padrão `None`), `deliver(..., window)` devolve `WindowChanged` se o programa ou a janela mudou; notas de `paste timing`; testes com o `Env` falso.
5. Validar (tsc, npm test, gen-strings, cargo test --lib), commit, push, PR.
