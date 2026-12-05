# J2 — Quem precisa de resposta e kanban

**Estado:** Não iniciada. **Checkpoint:** CP2. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** um kanban único mostra as conversas que esperam o dono, cada uma com resumo de uma linha e rascunho de resposta; o dono aprova, edita ou descarta, e só a aprovação manda a mensagem.

**Pré-requisito:** J1 publicada.

## Subfases
- [ ] **J2.1** Regra "precisa de resposta": a última mensagem é da outra pessoa e não é só "ok", "obrigado", emoji ou figurinha (o modelo classifica só esse último caso). (D11, D23)
- [ ] **J2.2** Resumo de uma linha e rascunho por conversa, com o cérebro escolhido pela cota (Claude ou ChatGPT/Codex, pelo login ou CLI oficial). (D11, D13, D9)
- [ ] **J2.3** Kanban numa página do Hub: Precisa de você / A fazer / Esperando alguém / Feito / Não vou fazer; cartões de conversa, tarefa e promessa. Estado do cartão no Rust, reaproveitando a máquina de estados e o token de uso único dos cartões de ação (`src-tauri/src/action_cards.rs`, OpenBot 01). (D30)
- [ ] **J2.4** Aprovar envia pelo `send_message` da ponte pessoal (o Approval Gate dela continua como última barreira); risco alto no registro da M1. (D3, D23)
- [ ] **J2.5** Rascunho some quando chega mensagem nova naquela conversa ou depois de 24 h. (D23)
- [ ] **J2.6** Página nova segue o estilo do Hub; nada das telas existentes muda. Frases só em pt-BR.
- [ ] **J2.7** Citação verificada no resumo: cada mensagem lida entra com um id curto (`[M12 14:03 Ana]`) e o modelo cita `[M12 "palavras exatas"]`; o Lumen confere o trecho contra a mensagem lida naquele turno (sem diferença de maiúsculas e espaços). Confere: vira `[1]` clicável que abre a mensagem. Não confere: fica marcado "não verificada". O registro guarda só o id e se conferiu. (L-SP1 do [parqueado](../parqueado.md), D35)

## Aceite (CP2)
- Testes da regra com conversas sintéticas: 10 casos (última do outro, última do dono, "ok", emoji, figurinha, áudio transcrito, grupo ligado…), todos com o resultado esperado.
- Clique duplo em Aprovar envia uma vez só; rascunho expirado não envia; sem clique nada sai.
- Nenhum envio para quem não está no cartão aprovado.
- Testes do parser de citação: exata, com maiúsculas e espaços diferentes, trecho inexistente, mensagem inexistente, marcador cortado no fim do streaming, duas grafias da mesma citação com o mesmo número.
- Real: com 10+ conversas pendentes, o dono vê a lista e responde ao menos 3 por rascunho. Fica aberto até o relato.
