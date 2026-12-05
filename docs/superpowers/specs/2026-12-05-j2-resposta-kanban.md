# J2 — Quem precisa de resposta e kanban (spec e plano curtos)

Etapa J, fase J2. Índice: [J2](../../roadmap/ajudante/J2-resposta-kanban.md). Decisões: D9, D11, D13, D23, D24, D30 e D33 do [questionário de 2026-12-04](../../questionario/2026-12-04-lumen-ajudante.md). Esta spec cobre a **parte A** (J2.1, J2.2, J2.3, J2.6) e, no fim, resume a **parte B** (J2.4, J2.5, J2.7). Depende da [J1](2026-12-05-j1-ponte-pessoal.md): a cópia cifrada, o `pessoal::audit` e o `Http` somente leitura.

Branch da parte A: `feat/j2a-kanban-resposta`. Nenhum envio nesta parte: nenhuma rota de escrita da ponte é chamada e o `Http` somente leitura da J1 continua como está.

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
- Cota (D9, D13, D23): `SystemBrain::engines` lê o saldo do que o app já guarda: o do Claude no `ClaudeQuotaCache` do `esp32_bridge` (preenchido pelo relé da status line e pela pílula de uso) e o do Codex nos rollouts locais dele (`build_live_tokens_snapshot`, só leitura de arquivo). Saldo de uma assinatura = 100 − o maior uso entre a janela de 5 h e a da semana; leitura velha (mais de 1 h) ou ausente = **desconhecido**, que vale 50 % para não parar por falta de leitura.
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

## Parte B (J2.4, J2.5, J2.7), em poucas linhas

- **Rota do rascunho (descoberta lendo `whatsapp-pj-mcp`, só leitura).** O `send_message` do MCP da ponte (`whatsapp-mcp-server/main.py`) faz `POST /api/sends` na **API da ponte** (porta 8092 da instância pessoal; a mesma API de leitura, sem token, só em loopback) com `{"recipient_jid", "text", "send_type": "text", "rationale"}`; `send_type: "reply_quote"` pede também `quoted_message_id`. Resposta: `draft_id`, `recipient_display`, `preview`, `expires_at`, `approval_required: true`, `approval_url`. Isso **cria um rascunho** (`status='draft'`, `handleCreateDraft` em `whatsapp-bridge/sends.go`); **nada é enviado**: quem envia é o Approval Gate (porta 8093, `approval.go`), depois de um humano autenticado aprovar (`POST /drafts/{id}/send` e a variante `/embed/…`). Cuidados para a J2.4: (1) o `Http` somente leitura da J1 recusa todo POST fora de `/api/media/content`; a J2.4 precisa liberar **só** `POST /api/sends`, sem query e com corpo fixo, e testar que o resto continua recusado; (2) o rascunho da ponte **expira em 1 h** (`draftTTLSeconds = 3600`), menos que as 24 h da J2.5: o Lumen deve criar o rascunho na ponte só no clique de "Aprovar" (não ao gerar o texto) e guardar o `draft_id`; (3) "Aprovar" no Lumen só **cria** o rascunho; o envio de verdade continua no Approval Gate da ponte, a última barreira, e o risco alto do registro da M1 vale para o clique; (4) `recipient_jid` vem do cartão, nunca do texto do modelo ("nenhum envio para quem não está no cartão aprovado").
- **J2.5:** o rascunho some quando chega mensagem nova (a parte A já o esconde) ou depois de 24 h; falta apagar de vez e contar o relógio.
- **J2.7:** citações `[M12 "palavras exatas"]` conferidas contra as mensagens do turno. O prompt da parte A já numera as mensagens (`[M<n> <quem>]`), o que prepara o terreno.
