> **Arquivado em 2026-12-07.** Registro do que foi feito nesta etapa (roteiros e evidências). O que ainda falta dela está no [roadmap](../../ROADMAP-FORK.md), o único lugar com pendências.

> Parte do roadmap do fork. Índice e ordem: [ROADMAP-FORK.md](../../ROADMAP-FORK.md). Regras gerais: [AGENTS.md](../../../AGENTS.md).

## OpenBot no Lúmen 01 — Cartões de ação com prévia e recibo (M)

Objetivo: mostrar a evidência de um check de CI e deixar explícito quando um cartão é consulta, proposta, ação simulada ou resultado. Spec: [openbot-01-cartoes-de-acao](../../superpowers/specs/openbot-01-cartoes-de-acao.md). Plano: [plano](../../superpowers/plans/openbot-01-cartoes-de-acao.md). As etapas 02–04 do pedido original não fazem parte desta.

Depende de: nada deste recorte. Plataforma: Windows. Não reclassifica nenhuma outra etapa do roadmap.

Regras desta etapa:
- **Flag desligada por padrão** (`actionCardsPilot` em `settings.json`, de posse do Rust: o webview não a altera). Desligada, o Hub fica exatamente como era: sem item de menu, sem página, sem comando disparado ao iniciar.
- **Rede e GitHub:** nenhuma chamada nesta rodada. A leitura vem de fixture sintética (`windows/src-tauri/fixtures/ci_checks.json`, repositório fictício). `CiSource` é o ponto de extensão para uma consulta real futura; hoje só `FixtureCiSource` o implementa.
- **Ação simulada:** o executor e a verificação são simulados e dizem isso no recibo. Nada é executado em lugar nenhum. O estado do cartão só existe em memória, então um reinício nunca retoma uma mutação.
- **Texto é dado:** resumo de check, motivo e alvo passam por `sanitize_external_text`, entram na página como texto e nunca decidem nada.

### OPENBOT01.1 — Cartão de CI em leitura

- [x] Fixture sintética com uma execução verde, uma falha de código e uma indisponibilidade de runner.
- [x] Projeção do cartão (`src/core/action-cards.ts`) com testes antes do componente: repositório, workflow, job, SHA curto, conclusão, hora, fonte, link validado.
- [x] Estados explícitos: carregando, vazio, desatualizado (mais de 10 min), falha.
- [x] Link externo só `https://github.com/...`, validado no TypeScript e de novo no Rust (`action_cards_open_link`).
- [x] Página "Cartões de ação" no Hub (grupo "Piloto"), só com a flag ligada.
- Checkpoint 1: o cartão mostra as três fixtures e os quatro estados. *(Sintético, `tests/action-cards.test.mjs`. **Windows real: NOT_RUN**.)*

### OPENBOT01.2 — Ação simulada com decisão única e recibo

- [x] Contrato no Rust (`src-tauri/src/action_cards.rs`): ID opaco, versão, origem, ferramenta cadastrada, alvo normalizado, prazo e estado.
- [x] Máquina de estados: proposto → aguardando → permitido/negado/expirado; permitido → executando → confirmado/falhou/indeterminado. Tabela de transições testada.
- [x] Token de decisão de uso único e preso ao cartão; alvo visto na tela conferido; payload congelado; dedupe da proposta e da execução.
- [x] Testes no backend: token de outro cartão, ação expirada, alvo alterado, payload adulterado, clique duplo, corrida negar/permitir (threads), cancelamento, falha, indeterminado, texto de check como dado, reinício.
- [x] Cartão com alvo exato, motivo, selo **Simulação** antes e depois do clique, **Permitir uma vez**, **Negar** e recibo.
- Checkpoint 2: nenhum caminho executa duas vezes e nada vira "confirmado" sem a verificação (simulada) concordar. *(Sintético, `cargo test --lib action_cards`. **Windows real: NOT_RUN**.)*

### OPENBOT01.3 — Validação real e consulta real (pendente)

- [ ] Validar no Windows real, com redução de movimento, teclado e zoom (ligar `actionCardsPilot` no `settings.json`).
- [ ] Consulta real opcional a um repositório público escolhido, pelo cliente GitHub existente, sem chamadas em background. Fora desta rodada.
- Checkpoint 3: o dono confirma o cartão no uso real. Fica aberto até o relato.

Reversão: desligar `actionCardsPilot` volta ao Hub anterior. Não há armazenamento em disco para limpar.
