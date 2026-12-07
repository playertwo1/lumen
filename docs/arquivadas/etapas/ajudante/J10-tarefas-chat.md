> **Arquivado em 2026-12-07.** Registro do que foi feito nesta etapa (roteiros e evidências). O que ainda falta dela está no [roadmap](../../../ROADMAP-FORK.md), o único lugar com pendências.

# J10 — Tarefas pelo chat

**Estado:** Publicada na 0.7.49 (J10.1 a J10.8); CP10 aguarda o teste real do dono. Começou antes do CP8 por decisão do dono em 2026-12-06. **Checkpoint:** CP10. **Índice:** [Lumen ajudante](../ajudante.md).

> **Decisão do dono (2026-12-06):** a J10 começa antes do registro do CP8, como a J9. A J8 continua aberta e o relato dela ainda vale.
>
> Spec em [2026-12-06-j10-tarefas-chat.md](../../../superpowers/specs/2026-12-06-j10-tarefas-chat.md) e plano em [2026-12-06-j10-tarefas-chat.md](../../../superpowers/plans/2026-12-06-j10-tarefas-chat.md). As ferramentas só aparecem no chat do Lumen: nem no MCP dos agentes externos, nem nas rotinas. O chat próprio do WhatsApp só aceita frases fechadas e ganha as ferramentas quando passar a aceitar pedido livre.

**Resultado:** pelo chat do Lumen, o assistente busca, propõe (várias de uma vez) e conclui tarefas, e promessas das conversas podem virar tarefa; tudo sempre com cartão. Ideias L-MB1 a L-MB5 do [parqueado](../../decisoes/parqueado.md).

**Pré-requisito:** nenhum bloqueio; começou antes do CP8 por decisão do dono (2026-12-06).

## Subfases
- [x] **J10.1** Ferramenta `tarefas_buscar` (risco baixo, só leitura) no registro da M1 (`mochi/registry.rs`). (D15) *Feito (código e testes sintéticos, 2026-12-06; teste real pendente): `tasks/ferramentas.rs`, com filtro por hoje, amanhã, semana, atrasadas, sem data ou todas, texto no título sem acento e limite de 20.*
- [x] **J10.2** `tarefas_propor` (não grava): reaproveita `tasks/proposal.rs`; aceita uma lista de até 10 itens, cada um com caixa de seleção; data ambígua num item marca só aquele. (D15) *Feito (código e testes sintéticos, 2026-12-06; teste real pendente): normaliza cada item pela `parse_llm_proposal`, corta em 10 com aviso e descarta item sem título. O Rust anexa o bloco `lumen-todo` com a lista e o chat mostra um cartão com uma caixa por item: os ambíguos começam desmarcados e ganham um campo de data. O bloco de um item só continua abrindo o cartão de antes.*
- [x] **J10.3** `tarefas_concluir` (risco médio: clique na primeira vez com "sempre permitir"), enfileirando no sync como o botão da lista. (D15) *Feito (código e testes sintéticos, 2026-12-06; teste real pendente): passa pela mesma função do comando `tasks_toggle_done`, e o `verify` só aceita a tarefa relida como concluída.*
- [x] **J10.4** Promessa da J6 ganha "virar tarefa", que abre o cartão de proposta. (D27) *Feito (código e testes sintéticos, 2026-12-06; teste real pendente): na página Avisos, o botão abre ali mesmo o rascunho "Cumprir promessa a NOME", com a data da promessa se houver. A frase da conversa não vai para o título, porque a tarefa sincroniza com o celular.*
- [x] **J10.5** Abaixo da resposta do chat, uma linha com o resultado real lido pelo `verify` da ferramenta (ex.: "Tarefa criada: …" ou "falhou"), nunca o que o modelo disse. *Feito (código e testes sintéticos, 2026-12-06; teste real pendente): o laço guarda as saídas verificadas das ferramentas `tarefas_*` e anexa um bloco `lumen-recibo`. Os blocos que o modelo escreve saem antes.*
- [x] **J10.6** Registro local sem o título da tarefa (só id e resultado). *Feito (código e testes sintéticos, 2026-12-06): o `audit_summary` leva só a ferramenta, o id e números.*
- [x] **J10.7** Limpar as lápides de tarefas apagadas há 90 dias ou mais, ao carregar o `TaskStore` e no máximo uma vez por dia, sem timer novo; lápide na outbox ou em conflito aberto fica; na mesma passada sai o estado do sync que só servia a ela. O risco de um aparelho 90 dias sem sincronizar ressuscitar a tarefa é o mesmo que o celular já aceita. (L-MB1, D35) *Feito (código e testes sintéticos, 2026-12-06): `sync::purge_old_tombstones` roda na abertura, na recarga e uma vez por dia na volta do agendador de lembretes. Um envelope remoto de 90 dias ou mais de uma tarefa desconhecida é ignorado.*
- [x] **J10.8** Anexar uma tarefa ou nota ao chat: botão de anexo com as recentes e busca; o item vai marcado como dado, nunca como instrução; aparece na caixa antes de enviar e pode ser removido; acima do limite da spec, corta e avisa. (L-MB5, D35) *Feito (código e testes sintéticos, 2026-12-06; teste real pendente):*
  - *o clipe na barra do chat lista as 8 tarefas e as 8 notas mais recentes, com busca, e o item escolhido vira um chip com ×;*
  - *o front manda só o tipo e o id; o Rust lê o item e monta `<anexo_lumen>` com o JSON escapado;*
  - *o limite é de 4.000 caracteres: o chip avisa antes de enviar e a resposta avisa quando o texto foi cortado.*

## Aceite (CP10)
- Testes: lista com 11 itens corta em 10 e avisa; item sem título é descartado; JSON de um item continua compatível; nada é gravado sem clique; resumo de resultado vem do `verify`. **Feito** (`cargo test --lib`, `tests/tasks.test.mjs`).
- Lápides: com 91 dias some, com 89 fica, pendente na outbox fica, tarefa viva intocada, carregar duas vezes não muda nada, envelope remoto antigo não ressuscita a tarefa (`cargo test --lib`). **Feito**, inclusive com conflito aberto.
- Anexo vai delimitado como dado; nota longa é cortada com aviso. **Feito.**
- Real pelo chat: "o que tenho amanhã?", "me lembra de pagar a conta sexta" (cartão, sem gravar) e "marca X como feita" (clique na primeira vez). Fica aberto até o relato.

## Falta testar (real, pelo dono)
- "O que tenho amanhã?" no chat do Lumen, com a linha "N tarefas encontradas" abaixo da resposta.
- "Me lembra de pagar a conta sexta e de comprar pão": cartão com 2 itens, o de sexta desmarcado com o campo de data, e nada gravado antes de "Criar selecionadas".
- "Marca X como feita": clique na primeira vez, a tarefa concluída na lista e no celular, e a linha "Tarefa concluída: X".
- Virar tarefa numa promessa da página Avisos.
- Anexar uma nota longa: o chip avisa o corte e a resposta também.
