# J10 — Tarefas pelo chat

**Estado:** Condicional a CP8. **Checkpoint:** CP10. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** pelo chat do Lumen ou pelo chat próprio, o assistente busca, propõe (várias de uma vez) e conclui tarefas, e promessas das conversas podem virar tarefa; tudo sempre com cartão. Ideias L-MB1 a L-MB5 do [parqueado](../parqueado.md).

**Pré-requisito:** CP8 com decisão "seguir".

## Subfases
- [ ] **J10.1** Ferramenta `tarefas_buscar` (risco baixo, só leitura) no registro da M1 (`mochi/registry.rs`). (D15)
- [ ] **J10.2** `tarefas_propor` (não grava): reaproveita `tasks/proposal.rs`; aceita uma lista de até 10 itens, cada um com caixa de seleção; data ambígua num item marca só aquele. (D15)
- [ ] **J10.3** `tarefas_concluir` (risco médio: clique na primeira vez com "sempre permitir"), enfileirando no sync como o botão da lista. (D15)
- [ ] **J10.4** Promessa da J6 ganha "virar tarefa", que abre o cartão de proposta. (D27)
- [ ] **J10.5** Abaixo da resposta do chat, uma linha com o resultado real lido pelo `verify` da ferramenta (ex.: "Tarefa criada: …" ou "falhou"), nunca o que o modelo disse.
- [ ] **J10.6** Registro local sem o título da tarefa (só id e resultado).
- [ ] **J10.7** Limpar as lápides de tarefas apagadas há 90 dias ou mais, ao carregar o `TaskStore` e no máximo uma vez por dia, sem timer novo; lápide na outbox ou em conflito aberto fica; na mesma passada sai o estado do sync que só servia a ela. O risco de um aparelho 90 dias sem sincronizar ressuscitar a tarefa é o mesmo que o celular já aceita. (L-MB1, D35)
- [ ] **J10.8** Anexar uma tarefa ou nota ao chat: botão de anexo com as recentes e busca; o item vai marcado como dado, nunca como instrução; aparece na caixa antes de enviar e pode ser removido; acima do limite da spec, corta e avisa. (L-MB5, D35)

## Aceite (CP10)
- Testes: lista com 11 itens corta em 10 e avisa; item sem título é descartado; JSON de um item continua compatível; nada é gravado sem clique; resumo de resultado vem do `verify`.
- Lápides: com 91 dias some, com 89 fica, pendente na outbox fica, tarefa viva intocada, carregar duas vezes não muda nada, envelope remoto antigo não ressuscita a tarefa (`cargo test --lib`).
- Anexo vai delimitado como dado; nota longa é cortada com aviso.
- Real pelo chat: "o que tenho amanhã?", "me lembra de pagar a conta sexta" (cartão, sem gravar) e "marca X como feita" (clique na primeira vez). Fica aberto até o relato.
