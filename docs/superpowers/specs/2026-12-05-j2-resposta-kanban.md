# J2 — Quem precisa de resposta e kanban (spec e plano curtos)

Etapa J, fase J2. Índice: [J2](../../arquivadas/etapas/ajudante/J2-resposta-kanban.md). Decisões: D9, D11, D13, D23, D24, D30 e D33 do [questionário de 2026-12-04](../../questionario/2026-12-04-lumen-ajudante.md). Esta spec cobre a **parte A** (J2.1, J2.2, J2.3, J2.6) e a **parte B** (J2.4, J2.5, J2.7), a última na seção "Parte B". Depende da [J1](2026-12-05-j1-ponte-pessoal.md): a cópia cifrada, o `pessoal::audit` e o `Http` somente leitura.

Branch da parte A: `feat/j2a-kanban-resposta`. Nenhum envio nesta parte: nenhuma rota de escrita da ponte é chamada e o `Http` somente leitura da J1 continua como está. (A parte B muda isto: ver a seção "Parte B"; o botão "Aprovar" desabilitado descrito abaixo era só da parte A.)

## Arquivos

| Arquivo | O que muda |
|---|---|
| `windows/src-tauri/src/whatsapp/resposta.rs` (novo) | J2.1 a regra; J2.2 o cérebro, os prompts, o ciclo (`plan`, `execute`, `apply`) |
| `windows/src-tauri/src/whatsapp/kanban.rs` (novo) | J2.3 colunas, cartões, token de uso único, comandos `kanban_board` e `kanban_move` |
| `windows/src-tauri/src/whatsapp/pessoal.rs` | `with_store`, `with_store_saved`, `audit`/`changed`/`only_hub` visíveis ao módulo, e a chamada do ciclo da J2 ao fim de cada leitura |
| `windows/src-tauri/src/whatsapp/store.rs` | `Store::item(id)` |
| `windows/src-tauri/src/action_cards.rs` | só `random_hex` e `tokens_match` passam a `pub(crate)` |
| `windows/src/core/kanban.ts`, `windows/src/hub/pages/kanban.ts` (novos) | projeção pura e a página do Hub |
| `windows/src/hub/{shell,pages,hero}.ts`, `hub.css` | item de navegação "Quadro de conversas" (grupo "Assistente", só Windows), registro da página, tema do herói e estilos `.kb-*` |
| `windows/src/i18n/extra.json`, `windows/src-tauri/src/i18n.rs`, `windows/tests/i18n.test.mjs` | frases novas só em pt-BR |

Nenhuma tela existente muda além do item de navegação.

## J2.1 — A regra "precisa de resposta"

`resposta::reply_verdict(mensagens) -> Verdict`, função pura sobre as mensagens da cópia (em ordem de hora). A última mensagem decide:

1. Sem mensagens, ou a última é do dono: **não precisa** (`Empty`, `LastIsMine`).
2. `[figurinha]`: não precisa (`Sticker`).
3. Áudio transcrito (`[áudio] texto`) conta **pelo texto**; áudio ainda sem transcrição (`[áudio]`) e mídia sem texto (`[imagem]`, `[documento]`…) **precisam** (alguém mandou e espera).
4. Texto: sem nenhuma letra ou número (só emoji e sinais): não precisa (`OnlyEmoji`). Com `?`: **precisa**.
5. Todas as palavras (minúsculas, sem acento) estão na **lista fechada** de agradecimentos e confirmações (`ok`, `blz`, `valeu`, `obrigado/a`, `show`, `combinado`, `entendi`… 32 palavras; "tudo" e "bom" ficam de fora porque abrem perguntas) e são até 6: não precisa (`Acknowledgement`).
6. Até 6 palavras, **com** alguma da lista e outras que não: **ambígua** ("ok, vou ver e te falo"). Só aqui o modelo entra.
7. Todo o resto **precisa**.

"ok, mas e o orçamento?" cai na regra 4 (tem `?`) e precisa de resposta sem modelo. Grupo ligado é igual a conversa individual. Os 10 casos do aceite estão em `ten_synthetic_conversations_have_the_expected_verdict`; as bordas em `the_edges_of_the_rule`.

Os casos ambíguos viram uma pergunta curta ao modelo (`PRECISA` ou `SEM_RESPOSTA`), guardada como `Item` "classe" com o id da mensagem: não se pergunta de novo sobre a mesma mensagem. Resposta fora do formato, ou modelo indisponível, conta como **precisa** (na dúvida a conversa fica à vista); enquanto não há resposta o cartão aparece em "Precisa de você".

## J2.2 — Resumo de uma linha e rascunho

**Como o cérebro é escolhido e chamado (reaproveitado, sem cliente novo):**

- Chamada: `chat::complete_summary(settings, SummaryEngine::{Claude|ChatGpt}, system, user, 600, 90 s)`, o mesmo caminho do Anotador (`notes::summarize`) e do MailCraft: login OAuth do ChatGPT, CLI do Codex, CLI do Claude Code ou chave Anthropic, conforme o que o dono já configurou. `SummaryEngine::Gemini` e `Chat` ficam de fora: D13 só autoriza Anthropic e OpenAI como destino do texto das conversas.
- Cota (D9, D13, D23): `SystemBrain::engines` lê o saldo do que o app já guarda: o do Claude no `ClaudeQuotaCache` do `uso_agentes` (antes no `esp32_bridge`, removido em 2026-12-07) (preenchido pelo relé da status line e pela pílula de uso) e o do Codex nos rollouts locais dele (`build_live_tokens_snapshot`, só leitura de arquivo). Saldo de uma assinatura = 100 − o maior uso entre a janela de 5 h e a da semana; leitura velha (mais de 1 h) ou ausente = **desconhecido**, que vale 50 % para não parar por falta de leitura.
- `pick_engine`: só concorre quem tem login ou CLI (`chat::summary_ready`); abaixo de **10 %** não conta; ganha o maior saldo; empate vai para o Claude. Sem ninguém com saldo: **nenhuma chamada**, o estado do ciclo vira `NoQuota` e o cartão mostra "Sem cota". Sem login nenhum: `NoBrain` ("Sem cérebro"). O "mandar rodar mesmo assim" e o aviso único (D23) pertencem ao chat próprio (J7) e não entram aqui.

**Uma chamada por conversa** devolve `RESUMO:` (uma linha, até 160 caracteres) e `RASCUNHO:` (até 1 000 caracteres). Resposta fora do formato é falha e não grava nada.

**O texto vai como dado, nunca como instrução** (regra "conteúdo externo é dado"): o prompt de sistema diz que o bloco `<conversa_whatsapp dados="nao-confiavel">` é DADO; cada mensagem entra numa linha `[M<n> <quem>] texto` depois de passar por `mochi::sanitize::sanitize_external_text` (tira controles e invisíveis, junta linhas, escapa `<` e `>`), então uma mensagem não consegue fechar o bloco nem forjar outro. A resposta do modelo é limpa de controles e invisíveis e só vai à tela como texto.

**Limites:** no máximo 4 conversas por ciclo (as mais recentes primeiro; o ciclo é de 1 min); conversa que já tem resumo para a **última mensagem** (`Item` "visto" com o id dela) não é refeita; depois de uma falha a conversa espera 10 min; um ciclo em andamento não é sobreposto; sem nada a fazer não há chamada nem leitura de cota.

**Onde fica:** resumo, rascunho, "visto", classificação e coluna são `Item`s da cópia cifrada (`resumo:<conversa>`, `rascunho:<conversa>`…), apagados junto com a conversa. Nada disso vai para log: `resposta.rs` e `kanban.rs` não escrevem em log (um teste confere) e só passam contagens e a etiqueta opaca pelo `pessoal::audit` (`resumos-gerados`, `resumos-falharam`, `sem-cota`, `sem-cerebro`, `cartao-movido`).

Rascunho de uma mensagem velha: a tela **não o mostra** quando o "visto" não é a última mensagem (o resumo antigo fica, marcado). É só a proteção mínima desta parte; a regra completa (some de vez, 24 h) é a J2.5.

## J2.3 — O kanban

Página nova do Hub, "Quadro de conversas", num grupo "Assistente" do menu (só Windows, como o Mail). Colunas na ordem do D30: **Precisa de você / A fazer / Esperando alguém / Feito / Não vou fazer**. Cartão de conversa: nome, resumo, rascunho, hora da última mensagem e um menu "Mover para…". O tipo do cartão (`conversa | tarefa | promessa`) já existe no contrato; só `conversa` é produzido (tarefa e promessa entram com a J5 e a J6).

**Estado no Rust.** A coluna é derivada da cópia: conversa que precisa de resposta nasce em "Precisa de você"; mover grava a coluna num `Item` com a hora do movimento; chegar **mensagem nova da outra pessoa que pede resposta** depois disso traz o cartão de volta para "Precisa de você" (um "obrigado!" não traz). Conversa que o dono respondeu e nunca moveu sai do quadro. Mover é só ação do dono: o comando `kanban_move` só existe na janela do Hub e exige o token.

**O que reaproveita de `action_cards.rs` (OpenBot 01), e o que não:**

- Reaproveita `random_hex` (token de 16 bytes do `SystemRandom`) e `tokens_match` (comparação em tempo constante), agora `pub(crate)`, e as regras de decisão: o token é de **um cartão só**; é **consumido** na primeira tentativa que o confere (clique duplo e token de outro cartão não mudam nada; o token errado não gasta o do cartão); cada visão do quadro mantém o token até ser usado e entrega outro depois; o estado só existe no Rust, a página recebe uma visão.
- **Não** reaproveita `CardState`/`ActionCardStore`: aquela máquina descreve a **execução** de uma ação (aguardando → permitido → executando → confirmado, com payload congelado, verificação e recibo) e é simulada. Mover entre colunas não executa nada, então o quadro tem a sua tabela (`Column::can_move`: qualquer coluna para qualquer outra, nunca para a mesma). O envio da J2.4 volta a usar a máquina de lá: "Aprovar" vira uma ferramenta registrada de risco alto (`RegisteredTool`) com executor real no lugar do simulado.

**"Aprovar" nesta parte:** decisão — o botão **existe e fica desabilitado**, com a dica "Envio na próxima versão" **sempre visível** ao lado (sem depender de passar o mouse), para o dono ver onde o fluxo termina. O rascunho tem "Copiar rascunho" (área de transferência do Windows, nada de rede). Nenhum comando de envio existe no Rust nesta parte; o teste da página confere que nenhum comando com "send/approve/enviar" é chamado.

## J2.6 — Estilo e frases

A página segue o Hub: `ctx.hero`, `hub-note`, `hub-tag`, `hub-btn`, variáveis `--hub-*` e o cartão no estilo dos cartões de ação (`.kb-*` espelha `.ac-*`). Todo texto de conversa entra com `textContent`. Frases novas só em pt-BR (chaves em inglês em `extra.json`, `PT_BR_ONLY` em `i18n.rs` e `tests/i18n.test.mjs`); "Nothing here" já existia no catálogo do Mac e foi reaproveitado. `node scripts/gen-strings.mjs --check` passa.

## Testes (aceite do CP2, parte A)

- `resposta.rs`: as 10 conversas da regra; as bordas; a escolha do motor e do saldo; o texto vai delimitado como dado (mensagem hostil que tenta fechar o bloco); resumo e rascunho na cópia cifrada e não em claro no arquivo; **sem cota não há chamada**; **sem mensagem nova não há chamada repetida** (3 ciclos, 1 chamada); 4 por ciclo; ambígua pergunta uma vez; modelo caído não é martelado; resposta limpa e limitada; o arquivo não escreve em log nem tem cliente HTTP. Modelo falso (`Fake`) implementa o `Brain`.
- `kanban.rs`: nascimento em "Precisa de você"; mover muda o estado e fica na cópia; token de uso único não aceito duas vezes nem para outro cartão; mesma coluna recusada; mensagem nova traz de volta; rascunho oculto quando velho; contrato do JSON; apagar a conversa apaga o cartão e o token.
- `windows/tests/kanban.test.mjs`: ordem e títulos das colunas, "Aprovar" desabilitado, mover manda o token certo, movimento recusado relê o quadro, estado "sem a cópia aberta".
- Ao vivo, com 10+ conversas pendentes e o dono respondendo 3 por rascunho (CP2): **aguarda o teste real**, e a parte A não envia nada, então o "responde 3" só fecha com a parte B.

## Rollback

Sem migração: os `Item`s novos vivem na cópia cifrada que já existe e são ignorados por quem não os conhece. Desligar "Ler meu WhatsApp pessoal" para o ciclo; "Apagar todas as cópias" leva resumos, rascunhos e colunas.

## Parte B (J2.4, J2.5, J2.7)

Branch: `feat/j2b-aprovar-citacao`. Depende da parte A. Contrato da ponte lido em `whatsapp-bridge/sends.go` e no Approval Gate (`approval.go`), só leitura.

**Rota (contrato confirmado).** `POST /api/sends` na API da ponte pessoal, corpo `{send_type: "text", recipient_jid, text, rationale}` (`reply_quote` com `quoted_message_id` existe e fica fora desta parte). Resposta: `draft_id`, `recipient_display`, `preview`, `expires_at` (1 h, `draftTTLSeconds = 3600`), `approval_required` e `approval_url`. A rota **só cria um rascunho** (`status='draft'`); quem envia é o Approval Gate (porta 8093), depois que um humano aprova lá.

### J2.4 — Aprovar

| Arquivo | O que muda |
|---|---|
| `whatsapp/provider.rs` | `SENDS_PATH`; o `Http` somente leitura libera **só** `POST /api/sends` exato e sem query, além do POST de mídia; `create_send_draft` (só na ponte pessoal) |
| `whatsapp/aprovar.rs` (novo) | `approve` (o fluxo, com relógio e dependências injetáveis), `trusted_approval_url`, a ferramenta `whatsapp_aprovar_resposta` do registro da M1 e `click` |
| `whatsapp/kanban.rs` | comando `kanban_approve`; o cartão ganha `receipt`, `draftExpiresAt`, `summaryParts` e `sources` |
| `mochi/registry.rs` | registra a ferramenta no registro padrão |
| `whatsapp/pessoal.rs`, `store.rs` | `provider()`, `approval_port()`; `Store::remove_item` |

Fluxo do clique, nesta ordem, e nada antes dele:

1. A página manda `(id do cartão, token de uso único, texto)`. O texto é o do rascunho como o dono o deixou, editado ou não (o rascunho vira um campo editável no cartão). Texto vazio, maior que 2 000 caracteres ou com caractere de controle é recusado **antes** de gastar o token.
2. `kanban_approve` só existe na janela do Hub e passa pelo pipeline do registro: ferramenta `whatsapp_aprovar_resposta`, **risco alto fixo no registro** (nunca decidido pelo modelo), com pausa rápida, dry-run, schema estrito (sem campo de destino nem de risco), verificação e auditoria com resumo fixo e sem texto. A ferramenta só aparece para quem leva a capacidade `whatsapp_card_click`, que só esse comando acrescenta: para o modelo e para o MCP ela nem é listada. O clique do dono no botão é a aprovação da porta de risco alto (`CardClick`, vale uma vez, nunca vira "sempre permitir").
3. Dentro de uma seção crítica: acha a conversa pelo id do cartão, confere o token em tempo constante e o **gasta**, e confere que o rascunho do Lumen ainda vale (J2.5). Dois cliques ao mesmo tempo: um passa. Token errado, usado, de outro cartão ou ausente: nada é chamado.
4. `POST /api/sends` com `recipient_jid` = **a conversa do cartão** (lida da cópia cifrada, nunca do texto, do rascunho ou da página) e o texto do dono. `rationale` é uma frase fixa.
5. O `approval_url` devolvido só é aberto no navegador padrão se for `http://127.0.0.1:<porta de aprovação configurada>/…`, sem usuário, senha ou fragmento. Outro host, porta ou esquema: recusado, e o log recebe só o código `aprovacao-url-recusada`.
6. O cartão vai para "Esperando alguém" com o **recibo**: hora e id do rascunho da ponte, sem texto. O rascunho do Lumen é gasto (não dá para aprovar de novo). Um segundo clique, mesmo com token novo, cai em "rascunho expirado".

O envio de verdade continua sendo da ponte: o Lumen não chama nenhuma rota que envia, e um teste confere que `create_send_draft` só é chamado do fluxo de aprovar. Falha da ponte (fora do ar, erro): nada é gravado e o cartão fica como estava.

### J2.5 — O rascunho do Lumen expira

`resposta::live_draft(store, conversa, agora)`: vale enquanto é da última mensagem (chegou mensagem nova, não vale) e tem **no máximo 24 h** (`DRAFT_TTL_MS`). O relógio entra de fora (`now`), então os testes não dormem. O ciclo de 1 min apaga de vez os que não valem (`expire_drafts`; só a contagem vai ao log) e o cartão mostra "O rascunho expirou…" no lugar do campo. O Rust recusa aprovar rascunho que não vale (a página só desabilita o botão). Mensagem nova gera rascunho novo no ciclo seguinte e apaga o recibo anterior; passadas as 24 h **sem** mensagem nova o Lumen não refaz o rascunho sozinho (decisão a confirmar com o dono: refazer custa uma chamada ao modelo por conversa por dia). O rascunho da ponte, de 1 h, só nasce no clique, então não há rascunho "velho" da ponte no Lumen.

### J2.7 — Citação verificada

Formato no resumo: `[M12 "palavras exatas"]`, com o `M12` igual ao do prompt (`[M12 quem] texto`; o número é a posição na janela de até 30 mensagens que foi ao modelo **naquele pedido**). O parser fica em Rust (`whatsapp/citacao.rs`) e confere o trecho contra a mensagem M12 daquele pedido (`prompt_sources`, o mesmo texto já limpo que o modelo viu), ignorando maiúsculas e espaços repetidos.

- Confere: vira a citação numerada `[1]`, clicável; ao clicar o cartão abre ali mesmo a mensagem de origem (nome, hora e texto, só como texto). Não há outra tela de conversa no Lumen para "rolar até" a mensagem.
- Não confere (trecho que não está na mensagem, ou M que não foi lida): fica marcada "não verificada" e o trecho do modelo não é mostrado nem guardado.
- Duas grafias da mesma citação (mesma mensagem e mesmo trecho depois de normalizar) ficam com o mesmo número; a numeração é pela ordem em que aparecem.
- Marcador cortado no fim (resposta truncada ou limite de caracteres) é descartado; `[M12 sem aspas]`, `[1]` e outros colchetes ficam como texto. Trecho com menos de 2 letras ou números nunca confere.
- O que fica guardado, na cópia cifrada: o resumo com a citação trocada por um marcador interno e, por citação conferida, só `número` e `id da mensagem`. Nunca o trecho. O log recebe só duas contagens (`citacoes-conferidas`, `citacoes-nao-verificadas`).

### Frases e estilo

Só pt-BR (`extra.json`, `PT_BR_ONLY` em `i18n.rs`, `tests/i18n.test.mjs`); as duas frases da parte A que diziam "nada é enviado" foram trocadas. Mesmo estilo `.kb-*` do quadro; nenhuma outra tela muda.

### Testes (aceite do CP2, parte B)

Ponte falsa em loopback que responde `/api/sends` (nenhuma ponte nem Gate reais): clique duplo cria um rascunho só (em sequência e em duas threads); mensagem nova ou 24 h não chamam a ponte (24 h exatas ainda valem); sem clique, token errado, usado ou de outro cartão: zero chamadas; o `recipient_jid` é o do cartão mesmo com outro número no rascunho e no texto; `approval_url` de outro host, porta ou esquema não é aberto; qualquer outro POST (e PUT, PATCH, DELETE) é recusado antes da rede; a ferramenta é de risco alto, não aparece sem a capacidade e a porta que nega não executa; o parser cobre citação exata, maiúsculas e espaços, trecho inexistente, mensagem inexistente, marcador cortado e duas grafias com o mesmo número. O CP2 real (10+ conversas, responder 3 por rascunho, aprovar no Approval Gate de verdade) **aguarda o teste real**.

### Rollback

Sem migração. Os itens novos da cópia (`citacoes`, `recibo`) são ignorados por quem não os conhece; resumos antigos, sem marcador, continuam valendo. Para desfazer, basta tirar o registro da ferramenta e a liberação de `POST /api/sends` no `Http`.
