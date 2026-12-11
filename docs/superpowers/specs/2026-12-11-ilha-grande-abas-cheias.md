# Ilha grande: abas mais cheias e a aba GitHub

**Data:** 2026-12-11. **Pedido do dono:** "melhore também a tela de e-mails, o WhatsApp de conversas, os agentes também não aparece quase nada, coloque outra de GitHub, melhore todas essas telas que ainda estão muito vazias, traga as funções que já tem no app e outras melhorias". **Base:** branch `feat/ilha-grande-mockups` (PR #136). **Estado:** spec aprovada pelo pedido; implementação por subagentes, auditada.

## Problema

As abas mostram uma lista e um detalhe com pouco dentro:
- o topo, entre o personagem e as pílulas, só tem a dica "Esc ou clique no personagem para fechar";
- Agentes mostra a permissão e uma linha de atividade, e nada quando não há sessão;
- E-mails e Conversas mostram listas de nome e assunto sem hora, sem foto e sem agrupamento;
- o GitHub, que o Lumen já lê (pílula `integration_github`, ajudantes de repositório da J12, vigia de CI), não aparece.

## Regras

- **Só dados e ações que já existem.** Nada de comando Rust novo. Cada bloco diz de onde vem o dado. Sem dado, o bloco some ou mostra um vazio que explica o que fazer, com botão para a página certa de Configurações (`Bridge.openSettingsWindow(page)`), nunca campo técnico.
- **Nada é enviado nem aprovado sem clique**, pelos caminhos atuais: "Aprovar" do WhatsApp, "Responder em rascunho", "Excluir" com desfazer, `decide` da permissão, `AjudantesBridge.publicar` e `abrirPr` com as confirmações que já têm.
- **Desempenho:** nenhum timer novo. As leituras novas entram na leitura que o painel já faz ao abrir e no timer de 20 s que já existe (`REFRESH_MS`). Fechado, nada roda e o conteúdo é esquecido (`initialState()`).
- **Texto** de conversa, e-mail, PR e proposta entra como `textContent`, nunca HTML. Links do GitHub passam por `safeGitHubUrl` e abrem com `Bridge.openUrl`.
- **Estilo:** o da ilha grande atual (cartões escuros `pn-pane`, pílulas, chips como `pn-step-at` e as tags de estado). Nada do compacto muda.
- **Acessibilidade:** tudo alcançável por Tab com anel de foco; as setas trocam de aba, agora quatro; com movimento reduzido, nenhuma animação nova.
- **i18n:** frases novas só em pt-BR (`windows/src/i18n/extra.json`, `PT_BR_ONLY` em `src-tauri/src/i18n.rs`, `LUMEN_PT_BR_ONLY` em `windows/tests/i18n.test.mjs`).
- **Prévia:** `windows/dev/painel-preview.html` ganha dados sintéticos com nomes fictícios para cada bloco novo e o cenário `?cenario=github`.

## 1. Faixa "Hoje" no topo

No espaço central do topo, acima das abas; a dica de fechar vira uma linha menor embaixo dela.
- **Próximo compromisso:** `nextEvent(IlhaInfo.events, agora)` com título, hora (`eventTime`) e contagem (`countdown`). "Entrar" aparece quando o evento tem link de reunião (`IlhaBridge.join`). Sem agenda conectada, o bloco não aparece.
- **Clima,** se ligado: `weatherLine(IlhaInfo.weather, agora)`, como na agenda da ilha.
- **Três contadores clicáveis**, cada um levando à aba: conversas esperando (`whatsappCards` na coluna `precisa`, mais as não lidas da ligação), e-mails não lidos (`unreadMails`) e agentes aguardando (linhas com `mood === "needs"`). Um contador zerado fica apagado, não some, para o layout não pular.

## 2. Conversas

**Lista**
- Avatar redondo com iniciais (`initials`) na cor da pessoa (`authorHue`).
- Hora da última mensagem à direita (`chatTime`) e bolinha de não lida.
- Tag "Rascunho pronto" quando há cartão do quadro com rascunho.
- Duas seções: **Esperando você** (cartões abertos do quadro) e **Recentes** (o resto, na ordem de `sortChats`).
- A busca do topo (`chatQuery`, `filterChats`) fica sempre visível, com ícone de lupa.

**Detalhe**
- Cabeçalho com avatar, nome e "última mensagem às HH:MM".
- Separadores de dia (`groupByDay`).
- O cartão de resposta sugerida e o campo de resposta da ligação continuam como estão.

**Sem conversa escolhida ou sem WhatsApp:** em vez do vazio, um cartão com o estado da ligação (`whatsappNote`, `whatsappLinkWarning`) e o botão "Abrir ajustes do WhatsApp".

## 3. E-mails

**Lista**
- Avatar com iniciais do remetente e data à direita (`mailDate`).
- Bolinha de não lido.
- Depois da triagem, o chip da tag (`triageTag`) em cada linha.
- Agrupamento por dia: Hoje, Ontem, Esta semana, Mais antigos.
- No topo, chips de filtro: Todas, Não lidas e, depois da triagem, os `TRIAGE_FILTERS`.
- Os cartões de e-mail do quadro com rascunho pronto (`mailCards`) aparecem numa seção **Rascunhos prontos** acima da lista.

**Detalhe**
- O que existe hoje, com o avatar maior no cabeçalho.
- "Excluir", "Abrir" e "Responder em rascunho" continuam iguais.

**Sem e-mail escolhido:** um painel "Caixa de entrada":
- quantas não lidas;
- os botões grandes "Resumir caixa" e "Fazer triagem";
- o último resumo, se houver.

## 4. Agentes

**Coluna da esquerda**
- **Sessões**, como hoje.
- Abaixo, **Cotas**: uma barra por agente com plano lido (Claude `State.planUsage`, Codex `State.codexPlanUsage`, Antigravity `State.agyPlanUsage`). Cada barra mostra 5 h e semana, com a cor de `planColor` e a renovação por `resetLabel`.

**Detalhe de uma sessão**
- O que existe hoje: permissão, atividade com horas, concluída às, Abrir.
- Um cabeçalho de chips: projeto, estado escrito e "há X min" (`time-ago`).

**Sem sessão escolhida, ou sem nenhuma:** um painel "Hoje nos agentes":
- **Tokens de hoje:** os tokens e o custo de hoje por agente (`UsoHoje`, as funções de `core/uso-hoje.ts`), lidos uma vez ao abrir.
- **Sessões recentes:** as últimas 8 do histórico local (`agent_usage_read` → `history`), com agente, projeto, estado (`HistoryState` em palavras) e hora. Sem fonte disponível (`sourceAvailable: false`), o bloco some.
- **Sessões delegadas no quadro:** os cartões `kind === "sessao"` abertos.

As propostas dos ajudantes saem desta aba e vão para a aba GitHub.

## 5. GitHub (aba nova)

A ordem das abas passa a ser Conversas, E-mails, Agentes e GitHub. `PainelArea` ganha `"github"`, e `setShown(false)` continua voltando para Conversas. O conteúdo vem de `State.integrations["integration_github"].data`, lido por `readPulse`, `readStats` e `readActivity`. Ao abrir a aba, o painel chama `Bridge.githubRefresh("pulse")` uma vez, para atualizar o que estiver velho.

**Lista**, em seções com contagem:
- **Meus PRs:** título, `shortRepo`#número, chip de CI (`ciWord`, `CI_COLORS`), chip de revisão e "rascunho".
- **Para revisar:** os PRs em que pedem a sua revisão.
- **CI da main:** um repositório por linha, com o estado.
- **Propostas dos ajudantes** (`st.proposals`, que vêm de `AjudantesBridge.propostas`): tipo (`tipoDaProposta`), alvo (`alvoDaProposta`) e situação (`situacaoDaProposta`).

**Detalhe**
- **PR:** título, repositório, CI e revisão em palavras, e o botão "Abrir no GitHub". Se o CI falhou, também "Ver Actions" (`actionsUrl`).
- **Repositório:** o estado do CI e "Abrir Actions".
- **Proposta:** o texto como já aparece hoje na aba Agentes, com Publicar, Abrir PR em rascunho e Descartar pelas mesmas funções e confirmações.

**Sem item escolhido:** o painel "Sua atividade", com a grade de contribuições (`lastWeeks`, `contributionColor`), os números de `readStats` e o login com link para o perfil (`profileUrl`).

**Sem GitHub conectado:** o cartão "Conecte o GitHub para ver seus PRs e o CI", com o botão "Conectar GitHub", que abre a página do GitHub em Configurações. Nada de token na tela.

## Aceite

- `npx tsc --noEmit`, `npm test` e `vite build` passam em `windows/`; `cargo test --lib` passa, por causa da lista de i18n.
- Testes novos em `windows/tests/painel.test.mjs`:
  - as quatro abas e a ordem das setas;
  - os contadores do topo;
  - o agrupamento por dia de e-mails e conversas;
  - as seções do GitHub a partir de dados sintéticos;
  - o vazio sem GitHub conectado;
  - o painel "Hoje nos agentes" sem sessões;
  - nenhum timer novo (`timers()` continua 1 com o painel à mostra, ou 2 com a conversa ao vivo).
- Capturas da prévia em 1920 × 1032, 125 % e 150 % em todas as abas e cenários, sem texto cortado sem rolagem.

## Fora desta spec

- Comandos Rust novos, como a lista de notificações do GitHub ou o corpo do PR.
- Responder a um PR ou aprovar um PR pela ilha.
- Mudar o modo compacto ou a ilha pequena.
