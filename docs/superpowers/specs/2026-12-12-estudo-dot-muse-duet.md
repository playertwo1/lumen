# Estudo: o Lumen como Dot, Muse e Claude Duet (2026-12-12)

Pedido do dono em 2026-12-11: "quero transformar ele em um dot, muse, claude duet" e "não precisamos reinventar a roda, procure projetos, repositórios, githubs para podermos aproveitar ideias". Somente documentação: nada foi instalado e nenhum código mudou. As ideias entram no [ROADMAP-FORK](../../ROADMAP-FORK.md) como **L-DU1 a L-DU12**, em "Trabalho novo", e cada uma precisa de spec curta antes do código.

Leitura assumida: "dot" é o **OpenAI dots** (set/2026), "muse" é o **Meta Muse** (set/2026) e "claude duet" é o **Claude Duet** da Anthropic (out/2026). O **Dot da New Computer** (app de companhia de 2024, encerrado em out/2025) entrou como referência de "IA que te conhece". Já estudados e não repetidos aqui: [OpenBot](2026-12-11-estudo-openbot-assistente.md) (o CopilotKit/OpenDuet é um modelo montado em cima dele), [LangBot](2026-12-11-estudo-langbot.md), [SecondBrain](2026-12-05-estudo-secondbrain-memoria.md) e as opções de memória da [J13](2026-12-06-j13-avaliacao-memoria.md) (Mem0, Graphiti, Leon).

## O que os três produtos têm em comum

1. **Falam primeiro:** resumo da manhã e checagem das contas a cada poucas horas, que fica quieta quando não há nada.
2. **Lembram do dono** entre uma conversa e outra.
3. **Pedem aprovação antes de agir para fora**, com cartão que mostra destino, conteúdo e destinatários.

O Lumen já tem a terceira parte (risco por ferramenta, Approval Gate, só o dono conclui tarefa) e parte da primeira (resumo do dia da J9, vigias sem modelo da D10). O que falta está em duas decisões que já existem: a rotina com instrução (L-LB3) e a memória (J13).

## Produtos

| Produto | O que faz bem | Para o Lumen |
|---|---|---|
| Claude Duet | Resumo da manhã; checa as contas a cada poucas horas; aba Tarefas com "esperando você", em que só o dono conclui; cartão de aprovação com destino, conteúdo e destinatários, e o resto do trabalho segue enquanto ele espera; ações bloqueadas mesmo com aprovação; checagem automática fora do modelo; senha nunca chega ao modelo | L-DU1, L-DU3, L-DU6 |
| OpenAI dots | Recebe uma **responsabilidade**, não um pedido: o que deve continuar verdade, fontes, o que merece atenção, o que não fazer ainda. Decide quando voltar a olhar; chip de status do que está fazendo; regras por ação em quatro níveis. Defeito: as notas dele não podem ser vistas nem apagadas uma a uma | L-DU2 (o contrário do defeito), L-DU5, L-DU7 |
| Meta Muse | Funciona pelo WhatsApp, sem configuração; "Active Memory" percebe quando um detalhe antigo volta a importar; agente separado aprova o que sai para a internet. Houve relatos de ele tentar ler e-mails e mensagens sem permissão | Confirma o chat próprio da J7; reforça permissão por clique |
| Dot (New Computer) | Entrevista inicial para conhecer a pessoa; "crônicas" das conversas como diário; tom empático. Fechou por divergência dos fundadores, em meio a críticas sobre dependência emocional em apps de companhia | L-DU9; o Lumen fica assistente, não amigo |

## Repositórios para aproveitar

O Lumen é Rust e TypeScript, sem modelo local e sem serviço novo residente. Projetos em Python ou Node entram como ideia; código só se a licença deixar e couber no app.

| Repositório | Licença | O que aproveitar |
|---|---|---|
| [arjunkshah12345-hash/tandem](https://github.com/arjunkshah12345-hash/tandem) | Apache-2.0 (novo, poucas estrelas) | A melhor referência de desenho para L-DU1, L-DU2, L-DU4 e L-DU6: checagem em que o modelo só responde avisar ou ficar quieto; memória em SQLite com FTS5 (fixadas sempre no contexto, as relevantes buscadas por mensagem, conversa longa resumida); 8 portões em ordem por chamada de ferramenta; risco do clique pelo rótulo do botão; teto diário para trabalho em segundo plano; aprovação que não trava o resto |
| [nickylin/OpenClaudeDuet](https://github.com/nickylin/OpenClaudeDuet) | MIT (início) | Regras antes do modelo (o modelo só classifica o que as regras não decidem); orçamento diário visível; horário de silêncio; marcador por conector para não ler nada duas vezes. Base da L-DU1 |
| [Anil-matcha/open-duet](https://github.com/Anil-matcha/open-duet) | Apache-2.0 (cerca de 6,6 mil estrelas em nov/2026) | Usa Claude Code, Codex e Gemini CLI como motores; modos Perguntar antes, Aceitar edições e Só planejar (L-DU8); "uma rotina nunca aprova uma ação sozinha", que o Lumen já segue |
| [elie222/inbox-zero](https://github.com/elie222/inbox-zero) | AGPL-3.0 (só ideia, o código não entra no Lumen) | Assistente de e-mail aberto mais completo: **Reply Zero** (o que eu preciso responder e o que está esperando o outro, L-DU10), resumo antes de cada reunião tirado do e-mail e da agenda (L-DU11), regras do e-mail escritas em português (L-DU12), descadastro em lote |
| [khoj-ai/pipali](https://github.com/khoj-ai/pipali) | Apache-2.0 | Colega de trabalho de IA no desktop do Khoj: tarefas assíncronas que avisam quando precisam do dono, rotinas por horário, comandos em sandbox local para reduzir o cansaço de confirmar. O Khoj em si é AGPL-3.0 |
| [basicmachines-co/basic-memory](https://github.com/basicmachines-co/basic-memory) | AGPL-3.0 (só ideia) | Memória em Markdown que o dono e a IA leem e editam, com busca e ferramentas marcadas como só leitura, destrutivas ou idempotentes. Reforça a memória à vista da L-DU2 |
| [quickwit-oss/tantivy](https://github.com/quickwit-oss/tantivy) | MIT | Busca textual em Rust puro, sem serviço. Candidata a código para a A2 do Anotador e a busca melhor da J13.4, a comparar com SQLite FTS5 na spec |
| [volcengine/MineContext](https://github.com/volcengine/MineContext) | Apache-2.0 | Captura a tela a cada 5 s e tira resumos e tarefas. Não trazer: fere os 0 % de CPU e a privacidade; a J10b sob demanda é a versão certa |

Estrelas e estado vêm das páginas dos projetos e de matérias de out a dez/2026; a API do GitHub não estava disponível nesta pesquisa.

## Ideias, em ordem

| Id | Ideia | De onde | Encaixa em | Tamanho |
|---|---|---|---|---|
| L-DU1 | Checagem silenciosa: os vigias atuais filtram primeiro; o cérebro só olha o que eles marcaram e responde "avisar" ou "ficar quieto"; teto de chamadas por dia, horário de silêncio, nada abaixo de 10 % de cota (D23); desligada por padrão | Duet, Tandem, OpenClaudeDuet | Decisão L-LB3 e D10 | M |
| L-DU2 | Memória à vista: anotar já as 10 perguntas da J13.1 durante a semana da J8; se a J13.4 abrir, fixadas + busca textual + resumo de conversa longa, separadas em "O que eu pedi para lembrar" e "Sugestões", cada nota visível, editável e apagável | Tandem, dots, basic-memory | J13.1, J13.4, O9 | M a G |
| L-DU3 | "Esperando você": uma lista só na ilha grande com cartões de aprovação, perguntas (L-LB5) e rascunhos pendentes | Duet | Ilha grande, J2, O3 | P |
| L-DU4 | Risco pelo rótulo do botão no `agir_na_pagina`: "Pagar", "Enviar", "Excluir", "Assinar" sobem para risco alto | Tandem | J16 | P |
| L-DU5 | Rotina como responsabilidade: a caixa da O6 aceita o formato do dots e devolve o formulário preenchido | dots | O6, O5 | P a M |
| L-DU6 | Aprovação que não trava o resto: com um cartão esperando, o chat próprio segue com o que não depende dele | Duet, Tandem | O7, J7 | M |
| L-DU7 | Status do próprio Lumen na ilha ("lendo e-mails", "esperando seu clique") | dots | Ilha, J9 | P |
| L-DU8 | "Só planejar" na delegação: o agente devolve o plano antes de mexer no projeto | open-duet | J11, depois do CP11 | P |
| L-DU9 | Conhecer o dono pela O9 e por poucas perguntas opcionais, sem entrevista longa | Dot (New Computer) | O9, J13.4 | P |
| L-DU10 | Esperando o outro: e-mails e conversas em que o dono respondeu por último e ninguém voltou depois de N dias viram uma linha no resumo do dia, com "Cobrar" que abre um rascunho | inbox-zero | J2, J3, J9 | M |
| L-DU11 | Resumo antes da reunião: X minutos antes de um evento com outra pessoa, um cartão com o último e-mail, a última conversa e as tarefas ligadas a ela | inbox-zero | J4, J6 | M |
| L-DU12 | Regras do e-mail em português ("newsletter de banco vai para Arquivo"), lidas pelo cérebro uma vez e gravadas como regra comum da triagem depois do clique | inbox-zero | J3, triagem | M |

## Não trazer

- Captura contínua da tela (MineContext, screenpipe).
- Computador próprio na nuvem e pagamentos (Duet, Muse).
- Personalidade de amigo e conversa emocional (Dot).
- Canais por assunto do Duet, a menos que a memória exista e o chat próprio fique cheio demais.

## Fontes

- Claude Duet: [Anthropic](https://claude.com/resources/articles/claude-duet), [DataCamp](https://www.datacamp.com/blog/claude-duet), [TechCrunch](https://techcrunch.com/2026/10/22/claude-duet-app-is-anthropics-bet-on-agents/)
- OpenAI dots: [OpenAI](https://openai.com/index/introducing-dots/), [Flavio Copes](https://flaviocopes.com/openai-dots/)
- Meta Muse: [Built In](https://builtin.com/articles/meta-muse), [comparação Fullstack](https://www.fullstack.com/blog/dots-duet-and-the-rise-of-ai-ssistants)
- Dot (New Computer): [TechCrunch 2024](https://techcrunch.com/2024/06/21/dots-ai-really-really-wants-to-get-to-know-you), [TechCrunch 2025](https://techcrunch.com/2025/09/05/personalized-ai-companion-app-dot-is-shutting-down)
- open-duet: [AgentStackWatch](https://agentstackwatch.com/news/2026-11-03-open-duet-free-open-source-claude-duet-alternative/)
