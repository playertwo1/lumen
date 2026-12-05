# J2 — Quem precisa de resposta e kanban

**Estado:** parte A em PR; parte B (J2.4, J2.5, J2.7) a fazer. O real fica aguardando teste real. Spec: [J2](../../superpowers/specs/2026-12-05-j2-resposta-kanban.md). **Checkpoint:** CP2. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** um kanban único mostra as conversas que esperam o dono, cada uma com resumo de uma linha e rascunho de resposta; o dono aprova, edita ou descarta, e só a aprovação manda a mensagem.

**Pré-requisito:** J1 publicada.

## Subfases
- [x] **J2.1** Regra "precisa de resposta": a última mensagem é da outra pessoa e não é só "ok", "obrigado", emoji ou figurinha (o modelo classifica só esse último caso). (D11, D23) — `whatsapp/resposta.rs` (`reply_verdict`, em Rust; o modelo só nos ambíguos). Evidência: `ten_synthetic_conversations_have_the_expected_verdict` (10 casos) e `the_edges_of_the_rule`; `cargo test --lib` 1203 ok.
- [x] **J2.2** Resumo de uma linha e rascunho por conversa, com o cérebro escolhido pela cota (Claude ou ChatGPT/Codex, pelo login ou CLI oficial). (D11, D13, D9) — `resposta.rs` chama `chat::complete_summary` (o caminho do Anotador), escolhe o motor pelo saldo, texto como dado, abaixo de 10 % não chama. Evidência com modelo falso: `the_conversation_text_goes_to_the_model_as_delimited_data`, `there_is_no_call_without_quota_and_the_status_says_so`, `a_conversation_is_not_summarised_again_without_a_new_message`, `the_engine_is_picked_by_what_is_left_and_nothing_under_10_percent_is_called`. O modelo real e a cota real aguardam o teste do dono.
- [x] **J2.3** Kanban numa página do Hub: Precisa de você / A fazer / Esperando alguém / Feito / Não vou fazer; cartões de conversa, tarefa e promessa. Estado do cartão no Rust, reaproveitando a máquina de estados e o token de uso único dos cartões de ação (`src-tauri/src/action_cards.rs`, OpenBot 01). (D30) — parte A: cartões de conversa (tarefa e promessa só com o tipo preparado); reaproveita o token de uso único (`random_hex`, `tokens_match`) e as regras de decisão, e tem tabela de movimentos própria porque `CardState` modela execução (volta na J2.4); "Aprovar" desabilitado com a dica visível. Evidência: `whatsapp/kanban.rs` (9 testes: mover muda o estado no Rust, token não aceito duas vezes) e `tests/kanban.test.mjs` (7).
- [ ] **J2.4** Aprovar envia pelo `send_message` da ponte pessoal (o Approval Gate dela continua como última barreira); risco alto no registro da M1. (D3, D23)
- [ ] **J2.5** Rascunho some quando chega mensagem nova naquela conversa ou depois de 24 h. (D23)
- [x] **J2.6** Página nova segue o estilo do Hub; nada das telas existentes muda. Frases só em pt-BR. — só o item "Quadro de conversas" no menu; frases em `extra.json`, `PT_BR_ONLY` e `tests/i18n.test.mjs`. Evidência: `npx tsc --noEmit` sem erro, `npm test` 872 ok, `node scripts/gen-strings.mjs --check` em dia.
- [ ] **J2.7** Citação verificada no resumo: cada mensagem lida entra com um id curto (`[M12 14:03 Ana]`) e o modelo cita `[M12 "palavras exatas"]`; o Lumen confere o trecho contra a mensagem lida naquele turno (sem diferença de maiúsculas e espaços). Confere: vira `[1]` clicável que abre a mensagem. Não confere: fica marcado "não verificada". O registro guarda só o id e se conferiu. (L-SP1 do [parqueado](../parqueado.md), D35)

## Aceite (CP2)
- Testes da regra com conversas sintéticas: 10 casos (última do outro, última do dono, "ok", emoji, figurinha, áudio transcrito, grupo ligado…), todos com o resultado esperado.
- Clique duplo em Aprovar envia uma vez só; rascunho expirado não envia; sem clique nada sai.
- Nenhum envio para quem não está no cartão aprovado.
- Testes do parser de citação: exata, com maiúsculas e espaços diferentes, trecho inexistente, mensagem inexistente, marcador cortado no fim do streaming, duas grafias da mesma citação com o mesmo número.
- Real: com 10+ conversas pendentes, o dono vê a lista e responde ao menos 3 por rascunho. Fica aberto até o relato.
