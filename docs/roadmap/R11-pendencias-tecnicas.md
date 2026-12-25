# R11 — Pendências técnicas

**Estado:** Em andamento. **Checkpoint:** CP-R11. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** o código que ficou devendo está fechado, sem decisão pendente.
**Pré-requisito:** nenhum. Cada item diz o que falta.

Código que ficou devendo, sem decisão pendente.

## Checklist

- [ ] **L8.4:** testes de cada motor da limpeza com mock; motor sem login cai no texto cru com aviso claro; o estilo "Do jeito que foi dito" nunca chama motor. [L8](../arquivadas/etapas/l8-ajustes-uso-real.md). Código na `main` (#593, `d7d4797a`), sintético PASS; teste real pendente. `teste do dono`
- [x] **L8.5, não se aplica:** o Orca não aceita hooks de terceiros, só liga e desliga os próprios, e os arquivos dos agentes já têm backup e diff em Agentes. Decidido em 07/12, sem código novo ([spec, adendo](../superpowers/specs/2026-11-17-l8-5-orca.md)). A linha do Orca continua só com o estado. `código`
- [x] **M2.7:** atualizar o `windows/README.md` com o que a M2 trouxe. [M2](../arquivadas/etapas/m2-windows-nativo.md). Evidência: `windows/README.md`, seção «Comandos do PC (Lumen, Windows)» (linhas 393 a 405), cada afirmação conferida com `windows/src-tauri/src/mochi/tools/` (audio.rs, brightness.rs, apps.rs, arrange.rs, media.rs, power.rs) e `windows/src-tauri/src/mochi/permissions.rs` (níveis de risco). Só leitura de código e texto, sem build. `código`
- [ ] **Anotador A0:** a mesma medição do baseline em build `release` (`cargo test --lib --release`); não terminou de compilar em tempo útil por causa de LTO e `codegen-units = 1`. [Anotador](../arquivadas/etapas/anotador-inbox-busca.md). `código` **Conferido em 24/12/2026:** a medição em `release` está registrada em 07/12/2026 no histórico do Anotador.
- [x] **Upgrade sintético:** `test-lumen-upgrade.ps1` passou em 23/12 no ensaio da `0.9.5` ([run 51342599431](https://github.com/playertwo1/lumen/actions/runs/51342599431)): MSI e NSIS atualizam da `0.7.10` para a `0.9.5` e preservam os dados sintéticos. A `0.7.25` não volta a ser testada: o passo roda em toda tag desde a `0.7.42`. `código`
- [ ] **Limpeza da placa ESP32 (0.7.53):** a limpeza das chaves antigas roda uma vez na abertura; o dono limpa à parte os hooks que a placa instalou em `~/.claude`, `~/.codex` e `~/.gemini`. `teste do dono`
- [x] **Resumo e vigias não mostra a pausa automática** (visto na 0.9.5 instalada, 23/12): depois de cinco resumos sem clique o Lumen pausa os avisos, mas a página segue com "Resumo do dia" ligado e o histórico anota "enviado". Mostrar a pausa e o "Religar" ali, como em Avisos. `código` Evidência (23/12, código): `windows/src/hub/pages/vigia.ts` mostra a faixa "Avisos pausados" com "Religar" (a mesma `autoPausedCard` de `hub/ui.ts`, usada também em `avisos.ts`) e atualiza com `proativo-changed`; `windows/src-tauri/src/vigia/mod.rs` `anotar_nao_entregues` troca "enviado" por "pulado" quando o plano sai vazio, com o teste `resumo_que_nao_saiu_fica_pulado_no_historico_e_o_envio_antigo_fica`. Testes: `cargo test --lib vigia::` (148 passaram), `node --test` de `vigia.test.mjs` e `avisos.test.mjs` (passaram), `tsc --noEmit` e `biome lint` sem erro. Regra da pausa e reenvio de resumos antigos não mexidos.
- [x] **Agenda logo depois de abrir o app** (0.9.5, 23/12): o Orbit aparece como "Conectar o Orbit" e o dia como "Nada marcado" até a conexão terminar. Mostrar "Conectando" e recarregar sozinha. `código` Evidência (23/12, código): o Orbit configurado que não respondeu virava "não conectada" (`windows/src-tauri/src/orbit/mod.rs`, `OrbitSource::read`); agora é `offline` ("indisponível"), e só `NotConfigured` diz "não conectada". Quando a leitura volta depois de uma falha, o Rust emite `agenda-changed` para o Hub e a ilha, e `windows/src/hub/pages/agenda.ts` relê sozinha. Testes: `cargo test --lib orbit::` (66 passaram, inclui `a_primeira_leitura_boa_depois_de_uma_ruim_avisa_a_volta`), `cargo test --lib agenda::` (39 passaram), `node --test tests/agenda.test.mjs` (6 passaram, inclui o teste de Orbit subindo), `tsc --noEmit` e `biome lint` sem erro nos arquivos tocados. Causa exata da falha de inicialização (tempo de partida do Deno ou concorrência) não confirmada no app ao vivo.
- [x] **Personagens por cima do texto do banner** (0.9.5, 23/12): em OK Lumen, Agentes, Chat e Celular Android eles passavam sobre o subtítulo; no Quadro alguns ficavam cortados embaixo. O texto agora reserva a largura real da faixa dos personagens (`--troupe-w`, de `hero.ts` para `hub.css`) e o chão subiu. Conferido por imagem em Chat, Agentes, Quadro e Resumo e vigias, de 700 a 1000 px. `código`
- [ ] **Pico de CPU sem causa achada** (0.9.5, 23/12): 63 a 84% de um núcleo por cerca de meio minuto, quase todo no kernel, com a máquina a 100% por outra compilação. Não se repetiu: em uso normal ficou em 3 a 8%, e em 11 a 25% com o Hub aberto. Medir de novo com a máquina livre. `código`

## Checkpoint CP-R11

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| L8.4: testes de cada motor da limpeza passam com mock, e o dono confirma no uso real | PENDENTE | |
| L8.5: hooks do Orca implementados ou encerrados com motivo | PASS | Encerrado como não aplicável na spec, 07/12 |
| M2.7: `windows/README.md` atualizado com o que a M2 trouxe | PASS | Seção "Comandos do PC" conferida com o código, 23/12 (entra depois da 0.9.5) |
| A0: medição do baseline em build `release` registrada | PENDENTE | |
| Upgrade sintético: `scripts/test-lumen-upgrade.ps1` passa e o que falta fica fechado | PASS | 0.9.5, run 51342599431, 23/12 |
| Limpeza da placa ESP32 confirmada pelo dono | PENDENTE | |
| Achados do teste de tela da 0.9.5 (pausa no Resumo, Agenda na abertura, banner, pico de CPU) corrigidos ou medidos | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
