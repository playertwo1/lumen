# Relatório F8 — verificação integrada

Execução no Windows em 2026-12-31, na branch `feat/lumen-reduzido`, sobre `2f99115a`.

## Real (executado no Windows instalado)

**NOT_RUN.** Aguarda instalação e teste manual do dono nos nove fluxos: Lembretes, Agenda, Tempo, Personas, E-mail, WhatsApp, Ditado, nanobot e Agentes, GitHub; e medição real de CPU/RAM em repouso.

## Simulado / Automatizado (comprovado nesta entrega)

| Verificação | Resultado observado |
|---|---|
| Commits F0–F6 | `dd24a30e`, `b49f7cdc`, `668189dd`, `53e8ca0f`, `5d186677`, `cd73d05c`, `03858b98`, `50def96a`, `d9e96bad`, `4b503df4`, `97e91fcc`, `4fe7b53a`, `9daa1d71`, `304ba85e`, `02927fc7`, `0696ce5a`, `51b63041`, `456635c3`, `2f99115a` |
| Linhas no diff acumulado | Base `04e4fd27` → `2f99115a`: 6.883 adicionadas e 169.290 removidas (`git diff --numstat`; soma de linhas de arquivos textuais) |
| `cargo fmt --all -- --check` | PASS |
| `cargo clippy --workspace --all-targets --locked -- -D warnings` | PASS, 0 warnings |
| `cargo test --lib` (paralelo) | 2.804 passaram, 5 falharam, 16 ignorados; as cinco falhas envolveram timing/concorrência sob carga |
| `cargo test --lib -- --test-threads=1` | PASS: 2.809 passaram, 0 falhas, 16 ignorados (292,98 s). Inclui o teste do watchdog que falhou na execução paralela |
| `npx tsc --noEmit` | PASS |
| `npx tsc --noEmit -p synthetic/tsconfig.json` | PASS |
| `npx vite build` | PASS, 250 módulos transformados |
| `windows/dist/` | Antes: 15,79 MB. Depois: 6.687.543 bytes = 6,69 MB decimal = 6,38 MiB; 212 arquivos |
| `npm test` completo | 2.474 passaram, 1 falhou, 45 ignorados (2.520 total). A falha foi `announce throttles rapid polite bursts and delivers the latest phrase` em `live-region.test.mjs`; a execução também registrou disputa paralela de porta/processo Vite |
| `live-region.test.mjs` isolado | PASS: 22/22 testes |
| `python scripts/pre-commit-check.py` | PASS: `pre-commit: all checks passed` (saída do hook no commit também será observada) |
| PRs remotas | 27/27 resolvidas: 19 mescladas, 8 fechadas, 0 abertas (estado registrado no thread da execução) |

## Não comprovado

- CPU/RAM em repouso no aplicativo instalado; meta de CPU parada próxima de 0% continua sem medição real.
- Comportamento real de WebView2, tray, notificações, microfone, WhatsApp e Gmail ao vivo.
- Confirmação do dono sobre apagar ou manter no disco os arquivos legados das funções removidas.
