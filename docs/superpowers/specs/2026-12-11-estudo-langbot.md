# Estudo do LangBot para o Lumen (2026-12-11)

Fonte: [`langbot-app/LangBot`](https://github.com/langbot-app/LangBot), commit `225c241` (2026-12-12, horário do autor). Plataforma em Python (Quart) para pôr agentes de IA dentro de apps de chat (Discord, Telegram, Slack, WeChat, QQ, Lark…), com painel web, workflows, agendamentos, RAG, plugins e servidor MCP. Lidos: `ARCHITECTURE.md`, `dev-docs/architecture/scheduled-conversations.md`, `workflow-system.md`, `workspace-alerts.md`, `dev-docs/CODEX_SUBSCRIPTION.md`, `LLM_REQUEST_POLICY.md`, `src/langbot/pkg/schedule/`, `agent/runner/interaction_manager.py`, `pipeline/aggregator.py`, `provider/tools/loaders/skill_authoring.py`, e os plugins `LongTermMemory`, `LocalAgent`, `acp-agent-runner`, `claude-code-agent`, `codex-agent`, `KeywordAlert`, `GroupChatSummary`, `ScheNotify`, `HumanTakeover`, `HandoffBridge`, `FAQManager`, `GitHubKit`, `WordFSRS`.

**Licença: Apache-2.0** (núcleo e `plugins/`). Dá para copiar código com o texto da licença e os avisos, mas o LangBot é Python e o Lumen é Rust/TypeScript: na prática tudo aqui é ideia. Nome e logotipo do LangBot não entram.

**O que o LangBot é, e o que não é para nós.** Ele resolve "um bot servindo muitos grupos e muitas pessoas", multi-tenant, na nuvem ou num servidor. O Lumen é um app de uma pessoa, local, com risco por ferramenta e clique. Por isso a maior parte do LangBot (adaptadores de 15 plataformas, workspaces, RLS, marketplace, sandbox Docker, canvas de workflow) não serve. O que serve são decisões de desenho pequenas e bem testadas dele, principalmente nos agendamentos com julgamento do modelo e na memória.

Nenhuma ideia abaixo reabre sem decisão do dono e spec em `docs/superpowers/specs/`. Ordem sugerida, se o dono aprovar: L-LB1 → L-LB2 → L-LB3 (decisão sobre a D10) → L-LB4 (dentro da J13.4) → L-LB5 → L-LB6.

## Ideias que servem ao Lumen

### L-LB1 — Hora, fuso e dia da semana no prompt; não prometer lembrete sem a ferramenta (P)

- **No LangBot:** todo run recebe o fuso (`RunnerContext.runtime.metadata.timezone`); o LocalAgent põe no prompt a data **e a hora** locais com fuso, deslocamento UTC e dia da semana, e acrescenta a regra "só prometa um lembrete depois que a chamada da ferramenta de lembrete deu certo" (`scheduled-conversations.md`, "Runner time zone").
- **No Lumen hoje:** `chat.rs` (`with_date_and_location`) põe só `Today's date: aaaa-mm-dd`. Sem hora, sem dia da semana, sem fuso. "Daqui a 2 horas", "hoje à noite" e "sexta que vem" dependem do modelo adivinhar.
- **Como seria:** trocar a linha por data, hora, dia da semana e fuso do dono (`America/Sao_Paulo`, o mesmo `TODO_TIME_ZONE` das tarefas) e acrescentar uma frase: "Nunca diga que criou tarefa, lembrete ou evento sem a ferramenta ter confirmado; se ela falhou, diga que falhou." Combina com a regra "verificar depois de agir".
- **Aceite:** teste em `chat.rs` do texto do prompt (hora e dia da semana presentes, fuso certo na virada do dia); teste real: "me lembra daqui a 2 horas" e "o que tenho sexta?" no fim de uma quinta à noite.

### L-LB2 — Vigia de palavra-chave nos grupos do WhatsApp (P a M)

- **No LangBot:** o plugin `KeywordAlert` vigia grupos escolhidos (ou todos) por uma lista de palavras e manda um aviso privado com o contexto, com tempo de espera entre avisos e opção de diferenciar maiúsculas.
- **No Lumen hoje:** os vigias (`vigia/estado.rs`) têm `Message` (mensagem nova **de uma pessoa**), `Mail`, `Ci`, `TaskToday` e `Quota`. Não há "qualquer mensagem que contenha X nestes grupos". Em grupo grande, o vigia por pessoa não ajuda.
- **Como seria:** um `Kind` novo, sem modelo (D10), que lê a cópia cifrada da J1: palavras (até 10), grupos escolhidos por clique na lista, comparação sem acento e sem maiúsculas (`fold` do `chat_proprio`), espera mínima entre avisos por grupo. O aviso passa pela dose da J6 (silêncio das 22h às 7h, grupos a cada 2 h), salvo se o dono marcar a palavra como urgente. Nada de palavras nem trechos no log, só a contagem.
- **Aceite:** testes do casamento (acento, maiúscula, palavra dentro de outra não conta), da espera e do silêncio; teste real com um grupo e uma palavra combinada.

### L-LB3 — Rotina com instrução, que pode decidir não avisar (M; precisa de decisão sobre a D10)

É a peça que mais faz o LangBot parecer um assistente: "nesta hora, olhe e decida se vale me chamar".

- **No LangBot:** uma tarefa agendada do tipo `conversation` leva uma **instrução** ("veja X e me avise se Y"). Na hora, entra na conversa como evento de sistema `schedule.triggered`, com hora marcada, atraso e dia da semana, sem inventar mensagem do usuário. Com `allow_skip`, o modelo pode responder só `[NO_REPLY]`: nada é enviado e o run fica registrado como `agent_skipped`. O token nunca é enviado, mesmo com `allow_skip` desligado. Horários perdidos com o processo fechado não são repetidos. A instrução do dono vale como instrução; a de um plugin ou de terceiro fica como dado. Limites: 20 por conversa, repetição mínima de 5 min, um ano à frente, cadeia de 3 níveis, silêncio 23h–7h só para intervalos fixos (um horário pedido pelo dono é respeitado).
- **No Lumen hoje:** a rotina (`rotinas/modelo.rs`) é uma lista fixa de chamadas de ferramenta, aprovada pela impressão, sem modelo na hora de rodar. Os vigias também são sem modelo (D10). O resumo do dia (J9) é o único com modelo e é fixo. Não existe "todo dia útil às 8h, olhe e-mail e WhatsApp e só me chame se houver algo de cliente ou do banco".
- **Como seria:** um tipo novo de rotina, `instrucao`, ligado por clique e desligado por padrão:
  - o texto da instrução é do dono e entra na impressão aprovada; mudou o texto, volta a pedir aprovação;
  - na hora, uma chamada ao cérebro escolhido pela cota, só com ferramentas de **risco baixo e só leitura** (e-mail, conversas, agenda, tarefas); nenhuma de risco médio ou alto, nem `perguntar_ao_dono`;
  - resposta vazia ou `[NADA]` não gera aviso e fica no registro como "pulou"; o resto sai pela dose da J6 (ilha ou chat "Mensagem para você mesmo");
  - abaixo de 10 % nas duas assinaturas não chama ninguém (D23); no máximo N por dia (definir na spec); horário perdido não é recuperado, como já faz o `agendador.rs`;
  - registro só com o código do fim (`pulou`, `avisou`, `sem_cota`, `falhou`), nunca a resposta.
- **Conflito a decidir:** a D10 diz que vigias rodam sem modelo. Aqui é a rotina, não o vigia, e só no horário (sem laço de 1 minuto), mas gasta assinatura sem pedido do momento. Só entra com decisão do dono.
- **Aceite:** testes do executor com modelo falso que devolve `[NADA]`, texto vazio, texto normal e um pedido de ferramenta de risco médio (recusado); teste real com uma instrução por 5 dias úteis, contando avisos úteis e pulos.

### L-LB4 — Desenho da memória em duas camadas, para a J13.4 (referência; não pula a J13.1)

A J13 continua parada nas 10 perguntas reais da J13.1. Se ela entrar, o plugin `LongTermMemory` é a referência mais completa que já vimos, e várias decisões dele batem com a J13.3 (fato entra como sugestão até o dono aprovar).

- **No LangBot:**
  - **L1, perfil:** fatos estáveis (nome, preferências, estilo) num JSON pequeno, injetado sempre no prompt, com teto de 2.000 caracteres por bloco.
  - **L2, episódios:** fatos com data (planos, prazos, decisões) num índice, buscados por relevância antes de responder; teto de 8.000 caracteres, e registro grande demais é omitido inteiro, nunca cortado pela metade.
  - **Política de escrita:** não guardar saudação, piada, fato só desta resposta, segredo, código de uso único, nem fofoca sobre terceiros.
  - **Ciclo de vida:** `active`, `superseded`, `archived`. Uma correção só substitui um episódio velho **pelo id**; semelhança de texto nunca esconde um fato. Validade `[valid_from, valid_until)`.
  - **Candidatos:** a extração automática vira candidato com aceitar/recusar; a consolidação tem `preview` que não muda nada antes do `run`.
  - **Auditoria** de cada mudança de memória (operação, alvo, hora, resumo) e exportação.
  - O próprio README diz que, para **assistente pessoal de um usuário só**, memória em texto legível (estilo `MEMORY.md`) é a melhor escolha; eles só não usam porque atendem muitos grupos.
- **Para o Lumen:** confirma o caminho já desenhado (o `OWNER.md` legível do Leon na L-LE5 e a consolidação própria da J13.3). Levar para a spec da J13.4: L1 como arquivo legível e editável em Ajustes; L2 só com aprovação por clique; substituição só por id; validade; omitir e não cortar; a lista do que nunca guardar; "apagar a memória" e exportar.
- **Aceite:** o da J13 (CP13): as 10 perguntas medidas antes e depois.

### L-LB5 — Pergunta ao dono com campos (M)

- **No LangBot:** `interaction_manager.py` valida pedidos estruturados do agente: campos `text`, `textarea`, `select`, `multiselect`, `number`, `boolean` e `file`, com rótulo, obrigatório, padrão e até 100 opções; vale 30 minutos por padrão (no máximo 24 h).
- **No Lumen hoje:** `perguntar_ao_dono` (`mochi/chat_bridge.rs`) aceita uma pergunta e até 5 opções de texto; no chat próprio, a resposta é "q2".
- **Como seria:** acrescentar, sem quebrar o formato atual, escolha múltipla e um número ou data com validação, mostrados num cartão na ilha; no chat próprio, escolha múltipla como "q1 3". O resto continua texto livre. Útil para "quais destes 4 e-mails apago?" e "que horário: 9h, 10h ou outro?".
- **Aceite:** testes do schema (formato antigo continua válido, opção fora da lista recusada, número fora da faixa recusado); teste real com uma escolha múltipla pela ilha e pelo celular.

### L-LB6 — Conversar com o agente de código pelo ACP (G; parquear até a J11 ser validada)

- **No LangBot:** o `acp-agent-runner` fala o Agent Client Protocol por stdio (JSON-RPC: `initialize`, `session/new`, `session/load` ou `session/resume`, `session/prompt`) com Claude Code, Codex, Gemini CLI ou opencode, recebe o texto em streaming por `session/update` e expõe as ferramentas do host ao agente por uma ponte MCP. Tem `!new`, `!list`, `!switch` e `!stop`.
- **No Lumen hoje:** a J11 abre a sessão delegada no terminal, na pasta certa, e acompanha pelo hook; pelo celular dá para pedir e aprovar, não para conversar com a sessão.
- **Como seria:** acompanhar e continuar uma sessão delegada pelo chat próprio ou pelo painel, com o pedido de permissão do agente virando o cartão do Lumen. É grande e mexe com a regra "nunca bloquear o agente"; só faz sentido se o teste real da J11 mostrar que falta.
- **Aceite:** a definir na spec, se o dono quiser.

## Talvez, conferir antes

- **Compactar a conversa longa:** o LocalAgent resume o histórico num bloco `<conversation_summary>` estruturado quando a conversa se aproxima do limite do modelo. Conferir antes como o chat do Lumen trata conversas longas hoje.
- **Base de respostas para os rascunhos do WhatsApp:** o `FAQManager` guarda pares pergunta-resposta editados pelo dono e o modelo busca neles. Poderia alimentar os rascunhos da J2 com respostas que o dono já aprovou. Só com caso real; o conteúdo ficaria na cópia cifrada.
- **Testar a rotina antes de aprovar:** o assistente do LangBot simula cada passo antes de salvar e salva o workflow desligado. Conferir se o cartão do `propor_rotina` já mostra o dry-run de cada ferramenta.

## Já coberto no Lumen (não fazer)

- **Avisos com silêncio e agrupamento:** `proativo/dose.rs` já segura tudo das 22h às 7h e agrupa o não urgente a cada 2 h.
- **Lembrete por chat:** a J10 propõe tarefa com data e lembrete por cartão; o `ScheNotify` e o `reminder_create` do LangBot gravam direto, o que aqui é proibido ("IA propõe, usuário confirma").
- **Resumo de conversa e "o que eu perdi":** o `GroupChatSummary` equivale ao "resume a conversa com X" do chat próprio e ao resumo do dia da J9.
- **Rodar rotina por comando:** "rodar NOME" no chat próprio (J9.6).
- **Login do ChatGPT sem chave paga:** a L2 já faz; o LangBot usa o mesmo fluxo por código de dispositivo.
- **Servidor MCP local:** M1.
- **Prazo do turno e chamadas repetidas:** J9.7 e J9.8 (vindas do Leon).
- **Eventos do GitHub no chat:** o vigia de CI e os ajudantes de repositório (J9, J12).
- **Alertas ligados por padrão:** a lição do LangBot (a nuvem deles ligou alertas por padrão, mandou cerca de 2.300 e-mails em dois dias e voltou atrás) confirma o opt-in que o Lumen já usa.

## Rejeitado

- **Adaptadores para Telegram, Discord, Slack e outros, e webhooks públicos de entrada:** acesso de fora da rede, já excluído; o canal externo do Lumen é o WhatsApp pessoal.
- **Canvas de workflow com ramos, laços, tabelas de dados e templates:** a rotina do Lumen é uma lista plana de propósito (parqueado, "subagentes, playbooks e workers").
- **Sandbox (Box) e skills que rodam scripts:** contraria "ferramenta, não shell".
- **Multi-tenant, RLS, marketplace, runtime de plugins e telemetria de uso:** app de uma pessoa, sem telemetria.
- **HumanTakeover e HandoffBridge:** atendimento ao cliente com operador humano; não é o caso de uso.
- **WordFSRS (revisão espaçada de vocabulário):** fora do escopo do Lumen.
- **Reuso de código:** Python; nada encaixa no Tauri/Rust.
