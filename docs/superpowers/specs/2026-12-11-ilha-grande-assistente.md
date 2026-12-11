# Ilha grande como assistente

**Data:** 2026-12-11. **Pedido do dono:** "resolva o que ainda está fraco, melhore, coloque mais funções, pense na usabilidade para o cliente, no Lumen como um assistente". **Base:** `main` depois dos PRs #136, #137 e #139; branch `feat/ilha-assistente`. **Continua:** [abas cheias](2026-12-11-ilha-grande-abas-cheias.md).

## O problema

Hoje a ilha grande mostra bem o que chegou: conversas, e-mails, agentes e GitHub. Mas pouco ajuda a **agir**:
- não há onde ver o dia (agenda e tarefas) nem marcar uma tarefa como feita;
- não dá para transformar uma conversa ou um e-mail em tarefa;
- "Pergunte ao Lumen" não existe no painel;
- três pontos ficaram fracos: o painel "Caixa de entrada" sem e-mail escolhido, o chip "há X min" da sessão e o detalhe de um repositório no GitHub.

## Regras

As mesmas da spec anterior:
- só comandos que já existem;
- nada é enviado nem gravado sem clique;
- nenhum timer novo;
- texto externo entra como `textContent`;
- frases novas só em pt-BR (`extra.json`, `PT_BR_ONLY` em `i18n.rs` e `LUMEN_PT_BR_ONLY` em `tests/i18n.test.mjs`);
- dados fictícios na prévia;
- nada do modo compacto muda.

Mais três regras:
- **O que só o Hub aceita** (limpeza da caixa `kanban_mail_*`, vigias `vigia_*`, resumo do dia) entra como botão que abre a página certa do Hub, com `Bridge.openSettingsWindow(page)`. Os ids de página estão em `windows/src/hub/shell.ts`. Nada de comando Rust novo para contornar isso.
- **Tarefas:** os comandos `TasksBridge` (`windows/src/core/bridge.ts`) aceitam a ilha. Concluir é reversível, com "Desfazer" no aviso rápido do painel. Criar uma tarefa sempre passa pela proposta (`proposeFromText` e depois `confirmProposal`), e a proposta aparece num cartão com "Criar" e "Cancelar". Data ambígua não é gravada; o cartão pede para escolher, ou leva à página Tarefas do Hub.
- **Modelo de IA** só é chamado num clique do dono ("Criar tarefa", "Gerar resposta" e as demais ações que já existem).

## 1. Aba "Meu dia" (nova)

A ordem passa a ser Meu dia, Conversas, E-mails, Agentes e GitHub. A ilha continua abrindo em Conversas, como o dono pediu na spec dos mockups. `PainelArea` ganha `"dia"`.

Duas colunas.

**Coluna da esquerda**
- **Agenda de hoje:** `eventsOnDay(IlhaInfo.events, hoje)`, com hora (`eventTime`), título e "Entrar" quando houver link (`IlhaBridge.join`). O evento em andamento ou o próximo fica destacado. Sem agenda conectada, "Conectar agenda" abre a página `agenda`. Sem eventos, a frase "Nada na agenda hoje."
- **Pendências:** os cartões abertos do quadro de tipo `promessa` e `tarefa` (as sugestões e promessas da J6), com título, resumo e "Abrir no quadro", que leva à página `kanban`.

**Coluna da direita**
- **Tarefas:** lidas uma vez ao abrir o painel (`TasksBridge.state()`), agrupadas com `groupTasks` em Atrasadas e Hoje (o resto fica de fora). Cada linha tem:
  - uma caixa "Concluir" (`toggleDone`), com aviso rápido e "Desfazer";
  - "Adiar 1 h" (`snooze(id, 60)`);
  - prazo e prioridade (`formatDueLabel`, `PRIORITY_LABELS`).
  "Ver todas" abre a página `tasks`.
- **Nova tarefa:** um campo de uma linha ("O que você precisa fazer?") com o botão "Criar". Ele chama `proposeFromText(texto)` e mostra a proposta (título, data e hora); um segundo clique em "Criar" chama `confirmProposal`. Data ambígua (`isAmbiguousProposal`): o cartão diz isso e oferece "Abrir em Tarefas". Veja como `windows/src/views/tasks.ts` já faz.
- **Pergunte ao Lumen:** um botão grande que encolhe o painel e abre o chat da ilha. É uma ação nova, `openChat()`, em `PainelActions`; a ilha a implementa com o mesmo caminho que hoje leva à vista `prompt` (`setView("prompt")`, em `windows/src/island/island.ts`).
- **Atalhos:** "Resumo e vigias" (página `vigia`) e "Rotinas" (página `rotinas`).

O contador "tarefas hoje" (atrasadas + hoje) entra na faixa Hoje do topo, ao lado dos outros, e leva a esta aba.

## 2. Conversas

- No detalhe de uma conversa, o botão **"Criar tarefa"** propõe uma tarefa a partir da última mensagem recebida (nome da pessoa + texto), com o mesmo cartão de proposta da aba Meu dia. Nada é gravado sem o segundo clique.

## 3. E-mails

- **Painel "Caixa de entrada"** (sem e-mail escolhido):
  - as não lidas;
  - **Quem mais escreveu:** os 5 remetentes com mais mensagens na lista, com contagem; o clique filtra a lista por eles;
  - **Rascunhos prontos:** quantos há, com um link para a seção;
  - o último resumo, se houver;
  - "Limpar a caixa", que abre a página do Hub onde a limpeza da J3 vive (confira em `windows/src/hub/pages/`);
  - os botões Resumir caixa e Fazer triagem.
- No detalhe de um e-mail, **"Criar tarefa"** propõe uma tarefa a partir do assunto e do começo do texto, com o mesmo cartão.

## 4. Agentes

- **Chip "há X min":** aparece sempre que houver uma hora conhecida (o último passo, `activityTimes`, ou o fim do turno, `endedAt`). A prévia ganha horas nos passos da sessão `Codex`.
- **Uso de hoje** no detalhe do Claude Code e do Codex: uma linha com os tokens e o custo de hoje desse agente (`UsoHoje`, `forAgent`, `todayLine`).

## 5. GitHub

- **Detalhe de um repositório do CI:** o estado em palavras, "Abrir Actions" e "Avisar quando o CI falhar", que abre a página `vigia`, onde o vigia de CI é criado.
- **Detalhe de um PR:** "Copiar link", pelo caminho de área de transferência que o app já usa (`windows/src/core/area-transferencia.ts`, se servir), além de "Abrir no GitHub".

## Aceite

- `npx tsc --noEmit`, `npm test` e `npx vite build` passam em `windows/`; `cargo test --lib i18n` passa.
- Testes novos em `windows/tests/painel.test.mjs`:
  - a ordem das cinco abas e a de abertura (Conversas);
  - os agrupamentos de "Meu dia" (agenda de hoje, Atrasadas e Hoje, pendências);
  - concluir com desfazer, chamando `toggleDone` duas vezes;
  - a proposta de tarefa exigindo o segundo clique, e a ambígua sem gravar;
  - `openChat` chamado pelo botão;
  - "Quem mais escreveu";
  - o chip "há X min";
  - nenhum timer novo.
- Capturas da prévia em 1×, 1,25× e 1,5× de todas as abas, sem corte sem rolagem.

## Fora desta spec

- Criar vigia, limpar a caixa ou mandar o resumo do dia direto da ilha. São do Hub por regra, e mudar isso pede uma spec de segurança.
- Comandos Rust novos.
