# STATE do fork — ponto de retomada

**Atualizado:** 2026-12-07 · **Última release:** [`windows-v0.7.53`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.53) · **Etapa da vez:** [validação real](roadmap/validacao-real.md) do que já saiu. Na `main` sem release: J11.4 (kanban, PR #82) e o painel com as conversas e e-mails não lidos (PR #83).

Este arquivo guarda só o estado atual, o que espera o dono e a próxima ação. O que cada etapa faz está no [ROADMAP-FORK](ROADMAP-FORK.md); o histórico deste arquivo até a reorganização está em [arquivadas/state/](arquivadas/state/state-ate-2026-11-17.md).

## Onde estamos

| Etapas | Estado |
|---|---|
| L0–L7, M0, M1, L9–L11 | Concluídas e arquivadas (L9–L11 dispensadas pelo dono, e a placa ESP32 saiu do app na `0.7.53`) |
| L8, M2, M2b, ditado e Anotador, MailCraft, cotas, Google Agenda, OpenBot 01 | Publicadas; teste real pendente (grupos (a) e (d) da [validação real](roadmap/validacao-real.md)) |
| J0–J7 | Publicadas na `0.7.47`; teste real pendente, é a semana de uso da J8 (grupo (b)) |
| J9, J10, J10b, J11, J12, J14, J15, J16 | Publicadas da `0.7.48` à `0.7.53`, por decisão do dono antes do CP8; teste real pendente (grupo (c)). J11.4 na `main` sem release |
| J17 | Parte automatizável na `0.7.53`; CP17 é o último teste (grupo (e)) |
| J8 | Não iniciada; é a conferência de toda a etapa J no fim da semana de teste da J0–J7. Não bloqueia nada |
| J13 | Sem código; J13.1 aguarda as 10 perguntas do dono |
| Integração Google, L6.5, Anotador A2 | Próximo trabalho novo, só depois da validação e das decisões |
| 0, 1, 2, 2B, 2C | Pausadas (D-053) |

## Próxima ação

1. **Validação real, em ordem:** [validação real](roadmap/validacao-real.md) (base em uso, J0–J7, J9 a J16, OpenBot 01 e CP17 por último).
2. **J8:** a conferência de utilidade ao fim da semana de teste da J0–J7 ([J8](roadmap/ajudante/J8-conferencia.md)); o resultado pode ajustar qualquer fase.
3. **Decisões pendentes do dono:** as listadas no [ROADMAP-FORK](ROADMAP-FORK.md#3-decisões-pendentes-do-dono) (POST real da J12.0, J13.1, visita fora da lista na J16, J14.4 e J14.5, re-escopo do Anotador).

## Pendências do dono

Toda a validação real está em [validação real](roadmap/validacao-real.md). Nada fica aqui.

## Pendências técnicas conhecidas

- L8.4 ainda sem os testes com mock de cada motor; L8.5 deixou o fluxo de hooks do Orca para depois (ver o arquivo da L8).
- Na `0.7.25`, `lumen.exe`, `lumen-hook.exe`, `Lumen-Windows-setup.exe` e `Lumen-Windows.msi` em `windows-v0.7.25` e `windows-latest` foram compilados e publicados localmente via CLI (`CARGO_PROFILE_RELEASE_LTO=thin` e `CARGO_PROFILE_RELEASE_CODEGEN_UNITS=4`); o script sintético de upgrade `scripts/test-lumen-upgrade.ps1` ainda não rodou para `0.7.25`.
- Resolvida: o exe de teste da lib saía com `0xc0000139` (sem o manifesto de Common Controls v6, que o `tauri-build` só embute no binário). Corrigido em `windows/src-tauri/src/lib.rs` (`global_asm!` em `cfg(test)`); `cargo test --lib` passa sem RUSTFLAGS e o "Windows CI" está verde no `main` (commit `3c1034a`).
