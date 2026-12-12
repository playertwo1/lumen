# Estudo do OpenMausBot para o Lumen (2026-12-12)

Pedido do dono (2026-12-12): "estude a fundo esse repositório e as últimas releases para trazer para nosso projeto". Em 2026-12-12 01:05 (horário de Brasília) ele pediu para abrir os PRs e pôr as ideias no roadmap. Relatório para leitura: [doc do estudo](https://claude.ai/artifact/1NScyo5C3q2fAuhnD1nriS).

Fonte: [`milind-soni/OpenMausBot`](https://github.com/milind-soni/OpenMausBot), `main` em 2026-12-12 (v0.1.204). Lidos: `README.md`, `LICENSE`, `LICENSING.md`, `NOTICE`, `announcements/releases.json` (0.1.181 a 0.1.201), o histórico da `main` de 0.1.202 a 0.1.204, `docs/proactive-routines.md`, `docs/memory.md`, `docs/decision-model.md`, `docs/notification-and-proactivity-qa.md`, `apps/docs/content/docs/connected-apps/google.mdx` (PR #9483) e `server/routine-request-script.ts`.

**O que é.** Um app de chat (Electron, React e um servidor Node em `127.0.0.1`) em que cada contato é um agente de verdade (Claude, Codex, Antigravity, Gemini, Grok Build e outros), com modelo, memória, computador e apps próprios. Ele se apresenta como a versão aberta do Grok Bot, do Meta Muse, do OpenAI dots e do Cue da Manus. Sai quase uma release por dia (0.1.199 a 0.1.204 entre 8 e 12/12).

**Licença.** Apache-2.0, menos a pasta `enterprise/` (licença comercial própria; não ler nem copiar). Nome e mascote são marca registrada. Apache-2.0 é compatível com o MIT do Lumen: um trecho copiado mantém o copyright, leva o texto da licença e um `NOTICE` com a origem, e marca o que mudou. Parte do código deles já vem do T3 Code (MIT). Na prática é tudo ideia: o servidor é Node e as regras abaixo são mais simples de reescrever.

**Relação com o que já foi estudado.** Nenhum estudo anterior fala do OpenMausBot. As branches `dot/openbot-01` a `04` e `dot/equipe-github-coucou-openbot-v1` são do OpenBot da CopilotKit ([estudo](2026-12-11-estudo-openbot-assistente.md)), outro projeto. A L-DU10 (esperando o outro) e a L-DU11 (resumo antes da reunião) já cobrem duas ideias dele; o OpenMausBot só confirma o desenho (preparação até 4 h antes de uma reunião com outras pessoas; lembrete de 10 minutos sem IA). O bom dia, as cutucadas, o fechar o dia e as checagens com IA (PRs #147 a #152) fazem o papel do "brief" dele.

**O que não serve.** Lista de bots, departamentos, "Chief of Staff" e salas; computador na nuvem, VM e Composio; MausBot Cloud, planos de time e o relay de push; `enterprise/`; nome, mascote e visual.

## O "Keep an eye on my day" deles, em resumo

Uma rotina comum que (1) roda **checagens em código** antes do modelo (agenda das próximas 36 h, e-mail novo desde o cursor, rotinas que terminaram); **nada novo não abre turno**, só grava "conferido às…"; (2) quando chama o modelo, pede **um JSON curto** (`{"quiet": true}` ou itens por id) e trata resposta ilegível como falha, nunca publicada; (3) roda a IA **cercada a ler e rascunhar** (só lê o que a checagem entregou, no máximo um rascunho por conversa, todo o resto recusado na hora); (4) entrega num **resumo do dia** feito sem IA, com "Precisa de você" no topo (e-mail esperando, rotina que falhou, "Não consegui ler o Gmail · Reconectar", IA deslogada, cota, pergunta pendente). Regras de confiabilidade: checagens perdidas viram uma; depois de falha, 15 min, dobrando até 4 h, com variação; um aviso por sequência de falhas; nada nos 2 primeiros minutos depois de ligar; no máximo 24 rodadas de IA por dia. Desde a 0.1.201, um script aprovado pode decidir se a rotina acorda o bot.

## Ideias para o Lumen

Tamanho: P pequeno, M médio. Cada uma num PR próprio. Nada grava nem envia sem clique.

### L-MB1, checagem com IA só quando o retrato mudou (P; ajuste da L-LB3, PR #152)

- **Hoje:** cada checagem com instrução chama o modelo uma vez no seu horário, mesmo que o retrato do dia seja idêntico ao da última vez.
- **Como fica:** `falas-instrucoes.json` guarda, por id de instrução, um resumo (hash SHA-256 truncado) do texto da instrução mais o retrato da última chamada que deu certo. Igual ao último: fim `sem_novidade`, sem chamar e sem contar no teto. Retrato vazio (nenhuma fonte com item) também pula. O arquivo continua sem instrução, retrato nem resposta: só o dia, a contagem e os resumos.
- **Aceite:** testes do Rust (mesmo retrato pula, retrato diferente chama, instrução editada chama, arquivo antigo sem resumos continua válido).

### L-MB2, resposta "quieto" em JSON (P; ajuste da L-LB3, PR #152)

- **Hoje:** qualquer texto que não seja vazio nem contenha `[NADA]` vira fala, inclusive um texto fora do pedido.
- **Como fica:** o modelo responde `{"avisar": false}` ou `{"avisar": true, "texto": "…"}`. O Rust aceita o primeiro objeto JSON da resposta (cerca de código em volta é tolerada) e o `[NADA]` antigo como quieto. Qualquer outra coisa é `falhou`, nunca vira fala. O texto continua limpo, numa linha, com até 280 caracteres.
- **Aceite:** testes de `ler_resposta`: quieto, aviso, cerca de código, `[NADA]`, texto solto recusado, `avisar` sem texto recusado.

### L-MB3, falas que aguentam falha (P; ajuste dos PRs #149 a #152)

- **Hoje:** a checagem com instrução marca o dia antes de chamar; uma falha do cérebro ou uma volta que esbarra em outra checagem em curso perde o dia.
- **Como fica:** marca o dia só quando o Rust termina com `avisou`, `pulou`, `sem_novidade`, `teto` ou `desligada`. Com `falhou`, `sem_cerebro` ou ocupado, tenta de novo na próxima volta depois de 15 min, depois 30 min, sempre dentro da janela de 1 h (no máximo 3 tentativas). `sem_cota` não tenta de novo no dia. Horário perdido com o PC desligado continua não recuperado, como decidido na spec do Lumen proativo. Sem timer novo: as voltas são as mesmas de hoje.
- **Aceite:** testes de `falas.ts` com relógio falso: falha tenta aos 15 e 30 min, para fora da janela, sucesso marca o dia, `sem_cota` marca o dia.
- **Em aberto (decisão do dono):** recuperar um horário perdido (PC dormindo) uma vez, até 4 h depois, como o OpenMausBot faz.

### L-MB4, "Precisa de você" com Reconectar no bom dia (P; ajuste do PR #147)

- **Hoje:** uma fonte que não respondeu só some do bom dia.
- **Como fica:** uma linha final no bom dia diz quais fontes não deu para ler ("Não consegui ler a agenda e o e-mail") e o botão "Reconectar" abre os Ajustes. Sem mudar o cartão: é mais uma linha e mais um botão do mesmo tipo que já existe.
- **Aceite:** testes de `bomDia` com fonte nula (a linha e o botão aparecem) e com todas as fontes (não aparecem).

### L-MB5, família Google pelos MCP oficiais do Google (M; item "Depois" do e-mail nativo)

O Google publica servidores MCP próprios (`gmailmcp`, `calendarmcp`, `drivemcp`, `docsmcp`, `sheetsmcp`, `slidesmcp`, `tasksmcp`, `chatmcp` e `people`, todos em `https://<nome>.googleapis.com/mcp/v1`). O OpenMausBot liga todos com um login só e pede o escopo de cada serviço só quando ele é ligado; desconectar revoga no Google. Para o Lumen: dar Tasks, Contatos, Drive e Docs ao cérebro do chat por MCP, em vez de um cliente por serviço. **Pegadinha:** o client OAuth precisa ser criado com "Use this client for an AI-powered agent" marcado, e isso não se marca depois; o client atual da Agenda provavelmente precisa ser trocado. Spec própria quando o Gmail (#158) fechar.

### L-MB6, rodada "ler e rascunhar" cercada (M; junto da L-DU11 e da J2)

Uma rodada do cérebro que só lê o e-mail e a agenda que a checagem entregou e pode criar no máximo um rascunho por conversa; web, memória e outras ferramentas são recusadas na hora, sem cartão. Serve ao resumo antes da reunião e a um "Rascunhar resposta" disparado por fala. Nada é enviado.

### L-MB7, memória em arquivos que o dono vê (M; critérios para a L-DU2 e a J13.4)

Se a J13.4 abrir: segredos (chave, token, senha) trocados por «redacted» antes de gravar, diário de cada mudança com Desfazer, medidor do quanto entra em cada conversa e "lembre"/"esqueça" no chat.

### L-MB8, triagem de e-mail com modelo auxiliar barato (M; precisa de decisão do dono)

Um modelo pequeno extrai remetente, pedido, prazo e valor; outro decide importante, responder ou pular, ouvindo os remetentes que o dono dispensou. Falha só adia. Esbarra na regra "sem chave de API paga obrigatória" (o OpenMausBot usa a cota grátis do Cloudflare Workers AI): só entra opcional, desligado, e com decisão do dono. Os "Dispensar" recentes como contexto da triagem também servem ao O2.

### L-MB9, respostas curtas por padrão no chat (P)

- **Hoje:** o prompt do chat (`chat.rs`, `system_prompt_for`) pede "Be thorough and complete — use as much detail as the task requires".
- **Como fica:** "Keep replies short and easy to scan: a few lines, under about 120 words, unless the user asks for more or the task needs it (code, a list they asked for, a draft)." O resto do prompt fica igual.
- **Aceite:** o teste do prompt confere a frase nova e que "thorough" saiu; teste real com três perguntas do dia a dia.

### L-MB10, ligar o cérebro enquanto o dono digita (P; junto da L-LE2)

A primeira mensagem já inicia o processo da IA durante a digitação. Medir junto da L-LE2 e só fazer se o primeiro pedido for lento.

## Ordem

L-MB1 a L-MB4 agora, como PRs empilhados sobre o #152 (é onde o código das falas está); L-MB9 sobre a `main`; L-MB5 quando o Gmail (#158) fechar; L-MB6 a L-MB8 quando o item a que pertencem abrir; L-MB10 com a medição da L-LE2.
