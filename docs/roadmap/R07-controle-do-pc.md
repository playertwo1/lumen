# R07 — Controle do PC

**Estado:** Em andamento. **Checkpoint:** CP-R07. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** o agente do PC ouve pelo Shift direito (ou por outro atalho), age nos apps autorizados e mostra o que faz.
**Pré-requisito:** CP-A (defeito do Shift direito) vem antes de CP-B e CP-C. Pedido do dono em 16/12/2026: "primeiro o defeito, depois o atalho, por último o acesso total".

## Checklist

### J15 (grupo c) e Agent Desktop

- [ ] **J15, CP15 (0.7.52):** em Controle do PC ligar a chave (pede confirmação), autorizar o Bloco de Notas e a Calculadora e seguir os 5 cenários do [plano](../superpowers/plans/2026-12-06-j15-computer-use.md), com registro, interrupção e autorização; fora da lista ou com a chave desligada o Lumen recusa explicando. [Roteiro](../arquivadas/etapas/ajudante/J15-computer-use.md) `teste do dono`
- [ ] **Agent Desktop 1.4.1 no Controle do PC (código na `main`, PR #134, `19b0fa50`):** com `agent-desktop@1.4.1`, pedir para escrever no Bloco de Notas com outra janela na frente e ver a via "acessibilidade"; num campo que recuse o valor direto, o Lumen digita sem foco antes de usar o teclado real; uma recusa que pode ter chegado não é repetida. [Spec](../superpowers/specs/2026-12-11-agent-desktop-1-4.md). `teste do dono`

### CP-A, o Shift direito (primeiro)

- [ ] **CP-A, o Shift direito não funciona (defeito).** Na 0.8.14 instalada, o log mostra o gancho ligado ("agente: Shift direito ligado" às 09:54 de 16/12), mas o microfone nunca abriu pelo caminho do agente, em nenhum dia do log. O pedido morre antes de gravar e sem registro: `CaptureArbiter::try_acquire` (`windows/src-tauri/src/flow/mod.rs`) recusa o dono `Agent` quando a ilha está com o foco ou quando há transcrição pendente (`pending > 0`), e nenhuma dessas recusas escreve no log nem avisa na ilha. Suspeita principal: o contador `pending` preso acima de zero depois de um ditado, o que bloqueia o agente para sempre. `código`
  - [x] Registrar no log cada recusa do agente, com o motivo (ilha com foco, transcrição pendente, outra gravação, pausa rápida, modelo de voz ausente), e mostrar um aviso curto na ilha. `código` — Evidência: os 4 primeiros motivos já estavam na `main` (commit `95ed189b`). Nesta branch `feat/r07-cp-a`, a pausa rápida passa pelo mesmo helper `recusa_agente` (`windows/src-tauri/src/flow/mod.rs`) e mostra o aviso na ilha; o pedido já falado e descartado pela pausa também avisa (`flow/agente.rs`). O modelo de voz ausente já tinha log e aviso na ilha (`flow/mod.rs`, ramo de `begin_com_foco`), sem duplicar. A frase pt-BR desse aviso passou de "Coucou" para "Lumen". Testes: `recusa_do_agente_leva_o_motivo_ao_log_e_a_ilha_em_todos_os_casos`, `sem_modelo_de_voz_o_agente_ja_tem_log_e_aviso_na_ilha`, `pausa_rapida_recusa_o_pedido_com_motivo_no_log_e_aviso_na_ilha`, passando em `cargo test --lib flow::` (306 ok). Aceite real: `teste do dono`.
  - [x] Achar e corrigir o vazamento do `pending`, se for ele, e não recusar só porque a ilha está com o foco quando quem apertou foi o Shift direito. `código` — Investigado: não há vazamento no build de release (`panic = "abort"` em `windows/Cargo.toml`, perfil release), e nada foi alterado nesse ponto. Incrementos e decrementos em `windows/src-tauri/src/flow/mod.rs`: +1 em `finish` (1529) com −1 em `settle` (1552 e 1559, depois de `process`, cobrindo erro e cancelamento); retornos cedo de `finish` (1516) acontecem antes do +1; +1 em `RetrySlotGuard::claim` (CAS, 2010) com −1 na corrida (2016), no `Drop` armado (2033), e em `settle` ao fim de `retry_last` (2106, depois de `disarm` em 2083). Retornos cedo de `retry_last`: 2041 sai sem slot; 2044 e 2063 fazem `drop(slot)` (desconto pelo `Drop`) antes de sair em 2053 e 2072. Ressalva: num build sem `panic = "abort"` (debug ou teste), um pânico em `process` deixaria o contador em 1. Foco: a ilha só conta como com o teclado se a janela dela estiver na frente (`95ed189b`).
  - [x] Teste sintético com cada motivo e o de "ditado terminou, agente abre em seguida". `código` — Evidência: `capture_refusal_names_why_and_agrees_with_try_acquire` (4 motivos e "ditado terminou, agente abre"), `recusa_do_agente_leva_o_motivo_ao_log_e_a_ilha_em_todos_os_casos` (log e ilha de cada motivo, pausa incluída), `pausa_rapida_recusa_o_pedido_com_motivo_no_log_e_aviso_na_ilha` (`flow/agente.rs`) e `sem_modelo_de_voz_o_agente_ja_tem_log_e_aviso_na_ilha`, que é teste de contrato do código-fonte porque `speech::profile_ready` lê o modelo instalado. Passando em `cargo test --lib flow::` (306 ok) nesta branch.
  - [ ] Aceite real: segurar o Shift direito, falar e soltar; o pedido chega ao chat no modo PC. O Shift esquerdo continua só ditado. `teste do dono`
  - Revisão de 23/12/2026 (ramo `fix/r07-shift-direito`, sem mudança de código): a causa do defeito **não foi confirmada**. Descartado por leitura do código:
    - `pending` preso: sobe só em `finish` (`windows/src-tauri/src/flow/mod.rs`, `pending.fetch_add`, linha 1543) e desce em `settle` (1566, 1572), que roda sempre depois de `process`. `RetrySlotGuard` (2026) desfaz a reserva em todo retorno antecipado. `process` tem espera limitada: limpeza com tempo máximo de 4 s e de 10 s pela relay (`flow/cleanup.rs`, linhas 19 e 22), e a transcrição é finita. O contador volta a zero.
    - Foco: a recusa por foco só vale com a ilha na frente e a barra aberta pelo teclado (`windows/src-tauri/src/flow/pill.rs`, `holds_keyboard`, 236-249; `windows/src/pill/main.ts`, `expandFromKeyboard`, 493-507, e o `blur` que recolhe a barra, 1845). O foco preso de 16/12 já foi tratado em `95ed189b`.
    - Silêncio: as recusas do arbiter e a pausa rápida já registram no log e avisam na ilha (`95ed189b`, `fab10142`, `recusa_agente` em `flow/mod.rs`, 1032).
    - Ainda silencioso, por desenho ou fora do arbiter: toque menor que 0,30 s (`flow/agente.rs`, 763); Shift com outro modificador segurado, suprimido no gancho (`flow/os_windows.rs`, 399-401; `flow/logic.rs`, 481); resposta vazia do chat, sem aviso (`flow/agente.rs`, 865).
    - Decisão em aberto (não implementada): a recusa com a barra aberta pelo teclado é intencional. Há teste dela (`agente_respeita_foco_da_pilula_e_nao_apaga_last_failed`, `flow/agente.rs`, 1286), e o Shift+Tab da barra abriria o microfone. O item pede que o Shift direito não seja recusado por foco, o que conflita com a navegação da barra. Precisa de decisão do dono antes de mudar.
    - O log do app instalado não tem nenhuma linha de microfone, de pedido ou de recusa do agente, então não prova nem descarta o caminho. A prova é o teste do dono com o build atual, lendo as linhas de recusa novas.
    - Linha de base nesta revisão: `cargo test --lib --locked flow::` com 308 ok, 0 falhas, 3 ignorados.

### CP-B, atalho programável (depois do defeito)

- [ ] **CP-B, atalho programável para o agente.** Hoje a tecla é fixa (Shift direito). Na página Controle do PC, um campo "Atalho do agente" em que o dono aperta a tecla ou a combinação que quer, como na tecla do ditado (reaproveitar `FlowKey` e a captura de combinação dos Ajustes do ditado), sem digitar nome de tecla. `teste do dono`
  - [ ] Modo "segurar para falar" (o atual) ou "tocar para começar e tocar para parar". `teste do dono`
  - [ ] Conflito com a tecla do ditado ou com outro atalho do Lumen é avisado na hora e não grava. `teste do dono`
  - [ ] Um botão na ilha que faz o mesmo que o atalho, para quem não quer tecla. `teste do dono`
  - [ ] O Shift direito vira só o padrão, e quem já o usa continua com ele. `teste do dono`
  - [ ] Aceite: trocar o atalho, reiniciar o Lumen e o novo atalho abre o agente; o antigo não faz mais nada. `teste do dono`
  - Parcial em 17/12/2026: botão na pílula no código (`aee4e867`, #588), sintético PASS; teste real pendente.
  - Parcial em 16/12/2026: código e sintético PASS; teste real pendente.

### CP-C, acesso total a todos os aplicativos (por último)

- [ ] **CP-C, acesso total a todos os aplicativos.** A opção já existe: em "Quais aplicativos" há "Todos os aplicativos" (`todos_apps` em `computer_use/autorizacao.rs`), mas fica escondida atrás do "Só os da lista" e nunca foi validada. `teste do dono`
  - [ ] Ao escolher "Todos os aplicativos", pedir confirmação explicando o que muda, e mostrar na página e na ilha que o acesso total está ligado. `teste do dono`
  - [ ] O agente abre e opera qualquer app instalado (abrir pelo nome do Menu Iniciar, ler a tela, clicar e digitar), não só os já abertos. `teste do dono`
  - [ ] Continuam bloqueados mesmo assim, como hoje: campos de senha, diálogos de credenciais, pedidos de elevação do Windows, janelas de administrador e o cofre de segredos do Lumen. `teste do dono`
  - [ ] Aceite real: com "Todos os aplicativos", pedir tarefas no Bloco de Notas, na Calculadora, no Explorador e num app que não estava aberto; cada uma é feita, e uma janela de senha é recusada com explicação. `teste do dono`
  - Parcial em 16/12/2026: código e sintético PASS; teste real pendente.

## Checkpoint CP-R07

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| CP-A: segurar o Shift direito, falar e soltar; o pedido chega ao chat no modo PC | PENDENTE | |
| CP-B: trocar o atalho e reiniciar; o novo abre o agente e o antigo não faz nada | PENDENTE | |
| CP-C: com "Todos os aplicativos", tarefas no Bloco de Notas, Calculadora, Explorador e num app fechado são feitas; senha recusada | PENDENTE | |
| J15: os 5 cenários do plano, com registro e interrupção; fora da lista o Lumen recusa | PENDENTE | |
| Agent Desktop 1.4.1: escrever no Bloco de Notas com outra janela na frente, pela via de acessibilidade | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
