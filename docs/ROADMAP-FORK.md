# Roadmap do Lumen (fork Windows do Coucou)

Atualizado em 2026-12-20. **Este é o único lugar com o que falta fazer**, na ordem de execução. Tudo o que já foi feito está em [`arquivadas/`](arquivadas/), com os roteiros e as evidências de cada etapa; os links "roteiro" abaixo apontam para lá. Regras: [AGENTS.md](../AGENTS.md). Estado e próxima ação em poucas linhas: [STATE-FORK.md](STATE-FORK.md).

**Última release:** `windows-v0.8.18`. Na `main`, sem release: nada além da 0.8.18.

Também na `main` desde 17/12: acessibilidade, tokens e estilo do Hub e da pílula (#479, #518, #525, #532, #571, #573, #574, #575); desempenho (#481, #482, #520, #584); refatorações e limpeza (#492, #553, #576); consertos (#511, #515, #530, #572, #587); Meu dia clicável (#528).

**Como marcar:** `[x]` só com a evidência pedida. Teste real só fecha com o relato do dono e a versão testada; o sintético não substitui. O resultado vai, em uma linha, para o [STATE](STATE-FORK.md).

**A ordem:** 1 e 2 são agora; 3 vem no fim da semana de teste; 4 e 5 andam junto, quando o dono puder; 6 só depois de 1 a 4, na ordem que o dono escolher; 7 e 8 só voltam com decisão do dono.

| # | Bloco | O que é |
|---|---|---|
| 1 | [Próxima release](#1-próxima-release) | Levar ao app instalado o que está na `main` |
| 2 | [Validação real](#2-validação-real) | O dono usa o que já saiu e relata, em 5 grupos |
| 3 | [J8, conferência de utilidade](#3-j8-conferência-de-utilidade) | A revisão de toda a etapa J, no fim da semana de teste |
| 4 | [Decisões do dono](#4-decisões-do-dono) | O que espera uma escolha para seguir |
| 5 | [Pendências técnicas](#5-pendências-técnicas) | Código que ficou devendo, sem decisão pendente |
| 6 | [Trabalho novo](#6-trabalho-novo) | Integração Google, fotos nas tarefas, busca do Anotador, assistente com o retorno do dono, ideias do LangBot, do Dot, Muse e Claude Duet e do OpenMausBot |
| 7 | [Pausadas](#7-pausadas-d-053) | Fases 0, 1, 2, 2B e 2C (D-053) |
| 8 | [Ideias parqueadas](#8-ideias-parqueadas) | Só voltam com caso de uso e escopo |
| — | [Feito e arquivado](#feito-e-arquivado) | O índice do que já passou |

## 1. Próxima release

- [ ] **Família Lumen V3 (MV3-0 a MV3-13):** código e assets concluídos na branch `feat/mascotes-v3` (19 atlas WebP RGBA, 304 quadros, `3,09 MB`, motor LRU, araras V3 + fallback pixel/none, galeria **Personagens** no Hub, 90/90 testes e auditoria MV3-12 **PASS**). [Histórico e roteiro](arquivadas/etapas/personagens-v3.md) · [Spec](superpowers/specs/2026-12-20-mascotes-v3.md). Falta validação real no Windows (`PENDING_OWNER`) e merge/release conforme checklist.
- [ ] Publicar a próxima `windows-vX.Y.Z`, depois da 0.8.18, quando houver mudanças na `main`, pelo [checklist de release](release-checklist.md): seção no CHANGELOG, linha na tabela de versões do README, a versão nova e o What's new (`python3 scripts/test-whats-new.py`). Sem ela, o app instalado não tem essas mudanças.

## 2. Validação real

### 0.8.18 (18/12/2026)

Notas da versão: [windows-v0.8.18-notes.md](arquivadas/releases/windows-v0.8.18-notes.md).

- [ ] **Instalar a extensão no Firefox** (depende do dono: conta no AMO, os segredos `AMO_JWT_ISSUER` e `AMO_JWT_SECRET` e a tag `firefox-v0.1.0`; até lá o botão aponta para um endereço que ainda não existe)

### 0.8.17 (17/12/2026)

Notas da versão: [windows-v0.8.17-notes.md](arquivadas/releases/windows-v0.8.17-notes.md).

- [ ] **Firefox** (só depois da NW-A.9: a extensão assinada; nesta versão o Firefox fica em preparação)
- [ ] **Ditado sem login**
- [ ] **✕ e Esc na voz do agente**
- [ ] **Esperando você com recuperação**

### 0.8.16 (17/12/2026)

Notas da versão: [windows-v0.8.16-notes.md](arquivadas/releases/windows-v0.8.16-notes.md).

- [ ] **Botão de voz na pílula**
- [ ] **Trava de risco na web**
- [ ] **Esperando você**
- [ ] **Rotina por frase e Só planejar**
- [ ] **Regras do e-mail**
- [ ] **Vínculos de notas**
- [ ] **Testar vigia**
- [ ] **Status do Lumen na ilha**
- [ ] **Memória**
- [ ] **Pauta e cobrança**

Tudo daqui já foi publicado (ou está na `main`), com testes sintéticos; falta o uso real do dono. Siga os grupos na ordem: (a) é a base do dia a dia; (b) é a semana de uso que alimenta a J8; (c) confere o que foi construído antes da J8, por decisão do dono; (d) é o piloto atrás de flag; (e) fica por último porque confere tudo. Instaladores sem assinatura Authenticode.

### (a) Base já em uso

- [ ] **Áudio do WhatsApp no painel (0.7.62):** abrir a aba Conversas e tocar um áudio recebido.
- [ ] **Barra lateral por função (0.7.62):** os itens estão em Meu dia, E-mail, Voz e ditado, Automação, Agentes e conexões e Ilha; conferir no uso se cada coisa está onde você procura. [Spec](superpowers/specs/2026-12-09-barra-lateral.md).
- [ ] **L8.1–L8.6 e Apagar/Spam da triagem (0.7.12):** ditado "segure uma tecla" e mãos livres (se falhar, o `coucou.log` mostra cada tecla e decisão, sem texto), Anotador → Tarefa, motor da limpeza, Orca em Agentes e Abas ativas, WhatsApp pela ponte do Orbit. [Roteiro](arquivadas/etapas/l8-ajustes-uso-real.md).
- [ ] **Cristal na abertura (0.7.10, 0.7.11 e 0.7.13):** ícone no Menu Iniciar, janela de abertura e saudação da ilha. [Roteiro](arquivadas/etapas/l8-ajustes-uso-real.md).
- [ ] **`ping` pelo chat (0.7.15):** pedir o `ping` e ver a resposta (na 0.7.14 o ChatGPT recusava; a correção deu 3 de 3 no modo dev). [M1](arquivadas/etapas/m1-fundacao.md).
- [ ] **M2 no notebook (0.7.14):** volume, brilho (e se o monitor externo responde por DDC/CI), apps, janelas, mídia e energia; ver se o notebook é "Modern Standby" e se `suspender` aparece. Com um monitor só, registrar HARDWARE INDISPONÍVEL para o teste de dois monitores. [Roteiro](arquivadas/etapas/m2-windows-nativo.md).
- [ ] **M2.7, 3 casos de borda:** retomar da suspensão, app ausente e troca do dispositivo de áudio. [Roteiro](arquivadas/etapas/m2-windows-nativo.md).
- [ ] **M2b, botões de comando (0.7.19):** passar o mouse na pílula, clicar o raio e testar os 12 botões (mídia, volume, brilho, janelas lado a lado, bloquear tela); a barra cabe na pílula, inclusive nas bordas; todo botão alcançável por Tab, com nome e dica; esconder e reordenar em Ditado → Ajustes e reiniciar para ver se a escolha fica. [Roteiro](arquivadas/etapas/m2b-botoes-de-comando.md).
- [ ] **M2b.6, comando de voz (0.7.22):** Ctrl+Alt+V e **falar** "brilho a 20%" e depois "tirar som"; a pílula mostra o resultado; a tecla muda em Notch → Atalhos. [Roteiro](arquivadas/etapas/m2b-botoes-de-comando.md).
- [ ] **WhatsApp e MailCraft na ilha (0.7.21):** faixa e mascote do WhatsApp, leitura e abertura da mensagem no MailCraft, foco pelo teclado e com NVDA.
- [ ] **MailCraft e ditado com Whisper (0.7.23 e 0.7.24):** a triagem analisa todas as mensagens (ex.: ~54); **Excluir** ao lado de **Abrir** confirma em dois cliques e move para Excluídos com **Desfazer**; o resumo rápido cobre a caixa toda, com Markdown legível e hora; `⋯`, `Limpar grupo` e rascunho encadeado funcionam; o ditado com Whisper não pede outro modelo.
- [ ] **Avisos progressivos de cota (0.7.25):** avisos de 50, 40, 30, 20 e 10 % restantes (5h e semana) para Claude, Codex e Antigravity; o clique no Toast abre o card certo; o toggle em Configurações → Uso do plano.
- [ ] **Personagens trabalhando (0.7.26):** com a principal em Claude Desktop, rodar o Claude Code no Orca e ver o personagem trabalhando; com várias sessões, uma terminar não para o personagem; com a pílula do Orca ativa, a sessão do Orca aparece nela.
- [ ] **Cotas do Codex e do Antigravity (0.7.28):** as pílulas mostram 5h e semana preenchidos.
- [ ] **Alertas de cota depois de um aviso comum (0.7.29):** com dois alertas na fila, salvar uma nota no meio do primeiro; o segundo aparece quando "Nota salva" some.
- [ ] **Google Agenda (0.7.36):** conectar a conta e ver a agenda principal ao lado do Cal.com, com o fuso do evento; reconexão se o Google revogar o acesso; uma leitura real depois do oitavo dia. O cache some ao fechar o Lumen. A F13-05 continua aberta.
- [ ] **Cotas do Antigravity por grupo (0.7.38):** percentuais e horários de renovação do cartão, com uma leitura recente de `agy /usage`.
- [ ] **Histórico local de agentes (0.7.39):** agrupamento, filtros combinados e navegação por teclado.
- [ ] **Traduções do Windows (0.7.40):** Configurações, Ilha, erros e plurais em português no app instalado.
- [ ] **Ditado, Anotador e persistência (0.7.42):** ditado Arara PT-BR com prévia ao vivo na pílula; o Alt insere no campo ativo com o clipboard restaurado (imagem ou arquivo copiado não vira texto vazio); Revisar no Anotador (manter, arquivar, restaurar, virar tarefa só depois de confirmar); falha de escrita não descarta gravações nem tarefas; abertura a frio (depois de reiniciar o Windows) e o Hub com 1.000 notas no app instalado.
- [ ] **Relato do dono sobre a 0.7.42, ainda aberto:** (1) a prévia ao vivo na pílula não apareceu; (2) o Alt insere de forma irregular (na 1ª vez não foi ao campo, na 2ª foi). O `coucou.log` mostra o tempo de cada trecho da prévia e o tempo até soltar o Alt. Falta também confirmar de onde vem o modelo do Arara PT-BR, que não pediu download (usa o Whisper, `requires_whisper`).
- [ ] **Anotador com o modelo do ditado (0.7.43 e 0.7.44):** "Ditar ideia" com o Arara PT-BR sem depender de modelo legado; o cartão "Modelo de voz opcional" sumiu; **Tentar novamente** nas gravações que falharam na 0.7.43.
- [ ] **Limpeza da placa ESP32 (0.7.53):** a limpeza das chaves antigas roda uma vez na abertura; o dono limpa à parte os hooks que a placa instalou em `~/.claude`, `~/.codex` e `~/.gemini`.

### (b) J0–J7 (0.7.47): a semana de uso da J8

Instalar a `0.7.47` ou mais nova e usar por 7 dias. Para a J7, atualizar e recompilar a ponte do WhatsApp pessoal (`whatsapp-pj-mcp#11`, `POST /api/self-send`, já mergeado).

- [ ] **J0, CP0:** recusa do pipe do hook a outra conta do Windows; canvases perto de 120 quadros por segundo em monitor de 120 Hz e CPU do Hub em segundo plano abaixo de 10 % de um núcleo; clique na pílula traz a janela certa. [Roteiro](arquivadas/etapas/ajudante/J0-correcoes-upstream.md).
- [ ] **J1, CP1:** parear o número pessoal, ler conversas e áudios, rede desligada. [Roteiro](arquivadas/etapas/ajudante/J1-ponte-pessoal-leitura.md).
- [ ] **J2, CP2:** aprovar rascunhos no Approval Gate de verdade, com 10 ou mais conversas. [Roteiro](arquivadas/etapas/ajudante/J2-resposta-kanban.md).
- [ ] **J3, CP3:** limpar a caixa em lotes, com o MailCraft e a pasta Arquivo, e dizer se algum e-mail importante caiu num grupo errado. [Roteiro](arquivadas/etapas/ajudante/J3-email-limpeza.md).
- [ ] **J4, CP4:** criar ao menos um evento a partir de uma conversa e um a partir de uma nota do Anotador, e usar o plano do dia uma vez. [Roteiro](arquivadas/etapas/ajudante/J4-agenda-plano.md).
- [ ] **J5, CP5:** concluir uma pendência PJ pelo Lumen e conferir no Orbit. [Roteiro](arquivadas/etapas/ajudante/J5-orbit.md).
- [ ] **J6, CP6:** numa semana, contar quantos avisos foram úteis e quantos foram ruído; e o toast nativo (antiga 2.1): visível, Permitir abre o cartão certo, Negar nega só o pedido certo, fechar ou expirar não decide, dois pedidos não se misturam, e continua funcionando depois de atualizar pelo instalador. [Roteiro](arquivadas/etapas/ajudante/J6-proativo.md).
- [ ] **J7, CP7:** subir a ponte pessoal nova, pedir um resumo e aprovar uma ação pelo chat "Mensagem para você mesmo", com número e PIN no risco alto. [Roteiro](arquivadas/etapas/ajudante/J7-chat-proprio.md).

### (c) J9 a J16 (0.7.48 a 0.7.53) e o que está na `main`

- [ ] **J9, CP9 (0.7.48):** resumo do dia por 3 dias; vigia de CI com o `gh` logado; CPU com 3 vigias ligados; uma rotina real com horário; cliques de risco alto toda vez; prazo de 120 s com o modelo real. [Roteiro](arquivadas/etapas/ajudante/J9-resumo-vigias.md), "Falta testar".
- [ ] **Ilha grande (0.7.48):** a própria ilha cresce; reabrir em menos de 600 ms não a deixa pequena; abas Conversas, E-mails e Agentes; personagens novos e ações ociosas; limite do GitHub no atualizador e QR no Hub. [Roteiro](arquivadas/etapas/ajudante/J9-resumo-vigias.md).
- [ ] **Ilha grande nos mockups (na `main` depois do PR `feat/ilha-grande-mockups`):** em 1920 × 1080 e com 125 % e 150 % de escala do Windows, a ilha grande ocupa cerca de 70 % × 63 % da área de trabalho, colada ao topo; abre sempre em Conversas; Agentes mostra só a etiqueta escrita do estado (e "Perguntou algo" quando cabe), a hora de cada passo e "Concluída às HH:MM" para sessões que terminaram com o Lumen aberto; o detalhe de Agentes rola e o **Abrir** fica alcançável. Conferir também com a barra de tarefas no topo ou na lateral e com dois monitores. [Spec](superpowers/specs/2026-12-11-ilha-grande-mockups.md).
- [ ] **Topo compacto da ilha grande** (branch `claude/project-thread-gj3sdr-ilha-compacta`): os contadores viraram números nas abas, o compromisso e o clima ficam numa linha e o personagem encolheu; o topo caiu de 146 px para 96 px. Conferir no Windows em 1280 × 720 e 1920 × 1080 que as cinco abas cabem sem encostar nas pílulas. O chat dentro do painel e a aba Quadro estão na branch `claude/project-thread-gj3sdr-quadro-chat`: conferir no Windows o chat por cima do corpo (Esc fecha o chat e depois o painel) e o "Mover para…" da aba Quadro com o quadro real.
- [ ] **Painel das não lidas (PR #83, na `main`):** com a pílula mostrando "WhatsApp · N novas" ou "E-mail · N não lidos", o painel grande lista as mesmas conversas e e-mails, mesmo com o quadro vazio. [Spec](superpowers/specs/2026-12-07-painel-nao-lidas.md).
- [ ] **J10, CP10 (0.7.49):** "o que tenho amanhã?"; "me lembra de pagar a conta sexta e de comprar pão" (cartão com 2 itens, nada gravado sem clique); "marca X como feita"; Virar tarefa numa promessa da página Avisos; anexo de uma nota longa. [Roteiro](arquivadas/etapas/ajudante/J10-tarefas-chat.md), "Falta testar".
- [ ] **J10b, CP10b (0.7.49):** Ctrl+Alt+F num navegador, em outro app e na área de trabalho (cobre o que faltava da antiga 1.5); o card da captura (colar, copiar, perguntar, cancelar) com um recorte real perguntado a cada cérebro usado, inclusive se o Claude Code lê o PNG. [Roteiro](arquivadas/etapas/ajudante/J10b-contexto-tela.md).
- [ ] **Correções da 0.7.49:** Alt esquerdo no Bloco de Notas (PR #51); Desfazer da limpeza do e-mail depois de uma interrupção (PR #35); pílula do ditado com o microfone demorando a fechar (commit `a6152c7e`).
- [ ] **J11, CP11 (0.7.50) e J11.4 (na `main`):** pelo chat próprio, "corrige o bug X no projeto Y" (cartão com projeto e texto, clique, sessão aberta na pasta certa com o pedido idêntico), com Claude Code e com Codex; a escolha do `auto` bate com as cotas da ilha; pedir pelo celular ("1") sem texto cortado; a sessão delegada aparece no kanban e vai para Feito pelo hook; e a antiga 2B.6: cada CLI disponível (Claude Code, Codex, Antigravity, Hermes) abre na pasta certa com o prompt idêntico, com agente, versão e resultado registrados. [Roteiro](arquivadas/etapas/ajudante/J11-delegar-codigo.md).
- [ ] **J12, CP12 (0.7.50):** revisor de PR, triagem de issue e conserta CI; publicar um comentário de verdade (clique ou Autônomo num repositório ligado), lido de volta, com aviso no chat próprio; o PR em rascunho a partir do cartão (risco alto, clique toda vez). O POST real depende da [decisão da J12.0](#4-decisões-do-dono). [Roteiro](arquivadas/etapas/ajudante/J12-ajudantes-repositorio.md). Código na `main` (PR #469, 17/12/2026), sintético PASS; teste real pendente.
- [ ] **J14, CP14 (0.7.51):** ligar "Pedidos falados usam o chat" na aba Voz; "OK Coucou, volume vinte por cento" muda o volume como o chat digitado; um pedido de risco médio mostra o cartão, o Lumen avisa "Aguardando o seu clique no cartão." e dizer "sim" não aprova; "Parar" na pílula e `Ctrl+Alt+V` cortam a fala e cancelam a ferramenta; o ponto vermelho aparece com o microfone aberto. [Roteiro](arquivadas/etapas/ajudante/J14-voz.md).
- [ ] **J14.4, teste falado:** as 20 frases, 2 vezes cada, contando quantas foram entendidas e executadas; repetir com ruído de fundo e com o microfone desconectado. O resultado decide a [J14.5](#4-decisões-do-dono). [Roteiro](arquivadas/etapas/ajudante/J14-voz.md).
- [ ] **J15, CP15 (0.7.52):** em Controle do PC ligar a chave (pede confirmação), autorizar o Bloco de Notas e a Calculadora e seguir os 5 cenários do [plano](superpowers/plans/2026-12-06-j15-computer-use.md), com registro, interrupção e autorização; fora da lista ou com a chave desligada o Lumen recusa explicando. [Roteiro](arquivadas/etapas/ajudante/J15-computer-use.md).
- [ ] **Agent Desktop 1.4.1 no Controle do PC (na branch `feat/agent-desktop-atualizacao`):** com `agent-desktop@1.4.1`, pedir para escrever no Bloco de Notas com outra janela na frente e ver a via "acessibilidade"; num campo que recuse o valor direto, o Lumen digita sem foco antes de usar o teclado real; uma recusa que pode ter chegado não é repetida. [Spec](superpowers/specs/2026-12-11-agent-desktop-1-4.md).
- [ ] **J16, CP16 (0.7.53):** com o Agent Browser 0.42, os 5 fluxos em sites públicos não sensíveis e a página maliciosa local do [plano](superpowers/plans/2026-12-06-j16-web.md#roteiros-do-teste-real-not_run); um formulário de teste preenchido que só é enviado depois do clique; o download de um arquivo público pequeno (risco alto); `ler_pagina`, `agir_na_pagina`, `enviar_formulario` e `baixar_arquivo` com cartão e só efeito confirmado. [Roteiro](arquivadas/etapas/ajudante/J16-web.md).

### (d) OpenBot 01, piloto (0.7.45)

- [ ] Com o Lumen fechado, pôr `"actionCardsPilot": true` no `settings.json`, abrir e conferir no Hub a página **Cartões de ação** (três cartões de CI fictícios, link só para o GitHub, os três cenários simulados com Permitir uma vez/Negar e recibo), com redução de movimento, teclado e zoom; com a opção em `false` o Hub fica igual. [Roteiro](arquivadas/etapas/openbot-01-cartoes-de-acao.md).

### (e) CP17, por último

Confere tudo o que veio acima. [Roteiro do dono](arquivadas/etapas/ajudante/J17-release.md) e [licenças](arquivadas/etapas/ajudante/J17-licencas.md).

- [ ] CPU e RAM em repouso, durante a voz e durante uma tarefa (Gerenciador de Tarefas); 0 % de CPU com a ilha escondida.
- [ ] Encerrar o app à força no meio de uma tarefa; ao reabrir, nada é retomado sozinho.
- [ ] Revisar os trechos de código de terceiros (os ativos já foram conferidos: nenhum novo desde a `0.7.46`).
- [ ] Instalar numa segunda máquina ou conta limpa do Windows e repetir os 10 comandos da M2.7.
- [ ] Atualizar a partir da versão anterior: settings, hooks e permissões preservados.
- [ ] Desinstalar: os registros do servidor MCP nas CLIs saem e os arquivos voltam como estavam.

## 3. J8, conferência de utilidade

A revisão de toda a etapa J, no fim da semana do grupo (b). Já não bloqueia nada. [Detalhe](arquivadas/etapas/ajudante/J8-conferencia.md).

- [ ] **J8.1** Usar J1–J7 por 7 dias seguidos.
- [ ] **J8.2** Conversa de conferência: quase todo dia o dono aprovou rascunhos e agiu em avisos? O que foi ruído? O que faltou? (D26)
- [ ] **J8.3** Registrar o resultado no [questionário de 2026-12-04](questionario/2026-12-04-lumen-ajudante.md) como decisão nova, revisando as que mudarem.
- [ ] **J8.4** Se não está ajudando: ajustar J1–J7 (spec curta por ajuste) e, se for o caso, as fases J9 a J17.

## 4. Decisões do dono

| Decisão | O que falta | Depois dela |
|---|---|---|
| **J12.0, POST real de PR em rascunho** | Um token fine-grained com Pull requests e Contents: escrita | O teste real do PR em rascunho no CP12. [J12](arquivadas/etapas/ajudante/J12-ajudantes-repositorio.md) |
| **J13.1, memória** | Juntar 10 perguntas reais em que a busca atual falhou ("o que eu combinei com X sobre Y?"); sem 10 falhas reais, registrar e marcar N/A | Se houver: **J13.4** integrar como opcional, com "apagar a memória" em Ajustes (busca textual melhor primeiro, a consolidação só se ainda faltar, o aprendizado do PR #22 por último) e **J13.5** medir as 10 perguntas antes e depois. [J13](arquivadas/etapas/ajudante/J13-memoria.md). Referência para a spec da J13.4: o desenho em duas camadas do LangBot (L-LB4 do [estudo](superpowers/specs/2026-12-11-estudo-langbot.md)). Como deixar a memória à vista: a [L-DU2](#6-trabalho-novo) |
| **L-LB3, rotina com instrução** | Decidir se uma rotina pode chamar o cérebro no horário, só com ferramentas de risco baixo e só leitura, e pular o aviso quando não houver nada ("todo dia útil às 8h, só me chame se houver algo de cliente ou do banco"). Esbarra na D10 (vigias sem modelo) e gasta assinatura sem pedido do momento | Se sim: spec curta, tipo `instrucao` desligado por padrão, teto por dia, sem chamada abaixo de 10 % de cota (D23), e o teste real de 5 dias úteis contando avisos úteis e pulos. [Estudo](superpowers/specs/2026-12-11-estudo-langbot.md). Desenho proposto: a [L-DU1](#6-trabalho-novo) |
| **J14.5, trocar o motor de voz** | Só se a J14.4 ficar abaixo da taxa mínima ou o dono rejeitar a voz de resposta | Rever as licenças (Piper é GPL) antes de testar; repetir as 20 frases com o whisper.cpp/Piper e trocar só se o ganho for claro. [J14](arquivadas/etapas/ajudante/J14-voz.md) |
| **J16, visita a domínio fora da lista** | Hoje a visita e o redirecionamento para fora da lista são recusados com explicação; decidir se vira um cartão de visita única | Se sim: spec curta e o cartão. [J16](arquivadas/etapas/ajudante/J16-web.md) |
| **Anotador, o que seguir** | Escolher entre A2, A3 e A6 ([seção 6](#6-trabalho-novo)); A4 e A5 já saíram do plano | A etapa escolhida |

## 5. Pendências técnicas

Código que ficou devendo, sem decisão pendente.

### Controle do PC: próximos passos (pedido do dono em 16/12/2026)

Nesta ordem: primeiro o defeito, depois o atalho, por último o acesso total.

- [ ] **CP-A, o Shift direito não funciona (defeito).** Na 0.8.14 instalada, o log mostra o gancho ligado ("agente: Shift direito ligado" às 09:54 de 16/12), mas o microfone nunca abriu pelo caminho do agente, em nenhum dia do log. O pedido morre antes de gravar e sem registro: `CaptureArbiter::try_acquire` (`windows/src-tauri/src/flow/mod.rs`) recusa o dono `Agent` quando a ilha está com o foco ou quando há transcrição pendente (`pending > 0`), e nenhuma dessas recusas escreve no log nem avisa na ilha. Suspeita principal: o contador `pending` preso acima de zero depois de um ditado, o que bloqueia o agente para sempre.
  - [ ] Registrar no log cada recusa do agente, com o motivo (ilha com foco, transcrição pendente, outra gravação, pausa rápida, modelo de voz ausente), e mostrar um aviso curto na ilha.
  - [ ] Achar e corrigir o vazamento do `pending`, se for ele, e não recusar só porque a ilha está com o foco quando quem apertou foi o Shift direito.
  - [ ] Teste sintético com cada motivo e o de "ditado terminou, agente abre em seguida".
  - [ ] Aceite real: segurar o Shift direito, falar e soltar; o pedido chega ao chat no modo PC. O Shift esquerdo continua só ditado.
- [ ] **CP-B, atalho programável para o agente.** Hoje a tecla é fixa (Shift direito). Na página Controle do PC, um campo "Atalho do agente" em que o dono aperta a tecla ou a combinação que quer, como na tecla do ditado (reaproveitar `FlowKey` e a captura de combinação dos Ajustes do ditado), sem digitar nome de tecla.
  - [ ] Modo "segurar para falar" (o atual) ou "tocar para começar e tocar para parar".
  - [ ] Conflito com a tecla do ditado ou com outro atalho do Lumen é avisado na hora e não grava.
  - [ ] Um botão na ilha que faz o mesmo que o atalho, para quem não quer tecla.
  - Parcial em 17/12/2026: botão na pílula no código, sintético PASS; teste real pendente.
  - [ ] O Shift direito vira só o padrão, e quem já o usa continua com ele.
  - [ ] Aceite: trocar o atalho, reiniciar o Lumen e o novo atalho abre o agente; o antigo não faz mais nada.
  - Parcial em 16/12/2026: código e sintético PASS; teste real pendente.
- [ ] **CP-C, acesso total a todos os aplicativos.** A opção já existe: em "Quais aplicativos" há "Todos os aplicativos" (`todos_apps` em `computer_use/autorizacao.rs`), mas fica escondida atrás do "Só os da lista" e nunca foi validada.
  - [ ] Ao escolher "Todos os aplicativos", pedir confirmação explicando o que muda, e mostrar na página e na ilha que o acesso total está ligado.
  - [ ] O agente abre e opera qualquer app instalado (abrir pelo nome do Menu Iniciar, ler a tela, clicar e digitar), não só os já abertos.
  - [ ] Continuam bloqueados mesmo assim, como hoje: campos de senha, diálogos de credenciais, pedidos de elevação do Windows, janelas de administrador e o cofre de segredos do Lumen.
  - [ ] Aceite real: com "Todos os aplicativos", pedir tarefas no Bloco de Notas, na Calculadora, no Explorador e num app que não estava aberto; cada uma é feita, e uma janela de senha é recusada com explicação.
  Parcial em 16/12/2026: código e sintético PASS; teste real pendente.

### Navegação web: próximos passos (pedido do dono em 16/12/2026)

Hoje a página Navegação web não serve para o dono. A lista de domínios começa vazia, então toda página é recusada. O Lumen só dirige um Chrome ou Edge aberto por ele numa janela própria, pela porta de depuração (CDP, `--remote-debugging-port=9222`, `web/adaptador.rs`), e nunca o navegador que o dono usa. Neste PC o padrão é o Edge e o Firefox está fixado na barra de tarefas. Referência estudada: [browser-use](https://github.com/browser-use/browser-use) (MIT, Python). Ele usa só o modelo, um REPL e o CDP, e liga ao Chrome que o dono já tem aberto, com os logins dele, depois que o dono ativa uma vez a depuração remota em `chrome://inspect/#remote-debugging`. Dele vale copiar a ideia, não a dependência: ele roda em Python, manda telemetria por padrão e leva para a nuvem deles. Nesta ordem:

- [ ] **NW-A, usar o navegador normal do dono.** Na página, o dono escolhe com um clique em qual navegador o Lumen age (Edge, Chrome ou Firefox), detectado no PC, com o padrão do Windows já marcado.
  - [ ] Edge e Chrome: ligar ao navegador que já está aberto, com as abas e os logins do dono, pela ativação única de `edge://inspect/#remote-debugging` ou `chrome://inspect/#remote-debugging`. O Lumen mostra o passo com o botão que abre essa página, sem pedir porta nem caminho, e a janela própria vira só o plano B.
  - [ ] Firefox: o Firefox não fala CDP. Avaliar uma extensão do Lumen para Firefox, que fala com o app por mensagens nativas, contra o WebDriver BiDi, que exige abrir o Firefox com `--remote-debugging-port`. Escolher o caminho que age no Firefox já aberto, sem reiniciá-lo.
    Avaliado em 17/12/2026: recomenda-se uma extensão do Lumen para Firefox com Native Messaging (manifesto do host em HKCU, só a extensão do Lumen conecta, comunicação por stdio, nenhuma porta de rede, funciona no Firefox já aberto). O WebDriver BiDi foi descartado porque só liga com o Firefox iniciado com `--remote-debugging-port` e abre uma porta local sem autenticação. Custo: G, com a extensão assinada pela Mozilla como não listada; a confirmar em teste: o destino do download pelo `downloads.download` e sites que recusam cliques gerados por script (`isTrusted`). Fica como decisão do dono se vale o esforço.
    Decidido em 17/12/2026: fazer a extensão do Lumen para Firefox com Native Messaging. Spec: [NW-A Firefox](superpowers/specs/2026-12-17-nwa-firefox-extensao.md); plano: [plano](superpowers/plans/2026-12-17-nwa-firefox-extensao.md). A assinatura na Mozilla (conta e chave no addons.mozilla.org) depende do dono.
    - [ ] **NW-A.1, host nativo mínimo** (sem o dono): `ping` e registro/remoção da chave HKCU pelo Lumen. (#597, na 0.8.17, testes sintéticos PASS)
    - [ ] **NW-A.2, canal autenticado host ↔ Lumen** (sem o dono): pipe nomeado com ACL do usuário e token no Credential Manager. (#599, na 0.8.17, testes sintéticos PASS)
    - [ ] **NW-A.3, extensão MV3 mínima** (sem o dono; carregar como temporária em `about:debugging`). (#600, na 0.8.17, testes sintéticos PASS; carregar como temporária em `about:debugging` é teste real do dono)
    - [ ] **NW-A.4, `ler_pagina` no Firefox** (sem o dono). (#605, na 0.8.17, testes sintéticos PASS)
    - [ ] **NW-A.5, `agir_na_pagina` e `enviar_formulario`** (sem o dono). (#606, na 0.8.17, testes sintéticos PASS)
    - [ ] **NW-A.6, `baixar_arquivo`** (sem o dono; medir o destino do download). (#607, na 0.8.17, testes sintéticos PASS; medir o destino real no teste do dono)
    - [ ] **NW-A.7, domínios e "Todos os sites" nas duas camadas** (sem o dono). (#608, na 0.8.17: cada pedido de aba leva `dominios` e `todos`; a extensão confere domínio e permissão antes de cada operação, menos `fechar`; testes sintéticos PASS; caixa só com o teste real do dono)
    - [ ] **NW-A.8, UI no Hub com os estados** (sem o dono). (#609, na 0.8.17: Conectar ao Firefox registra o host e liga o canal; a situação vem de um `ping` real da extensão, com `permitido`; a extensão abre a porta ao carregar, porque o Lumen não consegue acordá-la. Se o Lumen abrir depois do Firefox, a extensão tenta de novo a cada minuto pelo `browser.alarms`. Testes sintéticos PASS; caixa só com o teste real do dono.)
    - [ ] **NW-A.9, assinatura não listada e atualização** (depende do dono: conta, chave e release). (#611, na 0.8.18: `scripts/empacotar-firefox.py` gera o `.xpi` reprodutível e o `updates.json`, com teste; `firefox.yml` assina com `web-ext sign --channel=unlisted` só se os segredos `AMO_JWT_ISSUER` e `AMO_JWT_SECRET` existirem, senão só guarda o `.xpi` sem assinatura; o Hub mostra "Instalar a extensão no Firefox" em `sem_extensao`; passo a passo em [release-checklist](release-checklist.md#extensão-do-firefox). Testes sintéticos; a caixa só com a assinatura e a instalação reais do dono.)
  - [ ] Aceite real: com o navegador que o dono escolheu já aberto e logado, pedir no chat para ler uma página de um site logado; o Lumen lê na aba do dono, sem abrir outra janela.
  Parcial em 16/12/2026: Edge e Chrome no código, sintético PASS; Firefox e teste real pendentes.
- [ ] **NW-B, acesso total aos sites.** Uma opção "Todos os sites" ao lado da lista de domínios, como o "Todos os aplicativos" do Controle do PC. Ao ligar, o Lumen pede confirmação explicando o que muda, e a página mostra que o acesso total está ligado. A lista vira só para quem quiser restringir.
  - [ ] Continuam com o dono, mesmo com acesso total: digitar senha, código e dados de cartão; pagar ou comprar; e o clique final de enviar formulário e de baixar arquivo, como hoje.
  - [ ] Aceite real: com "Todos os sites", pedir uma pesquisa e a leitura de três sites que não estavam na lista; cada um abre, e um campo de senha é recusado com explicação.
  Parcial em 16/12/2026: código e sintético PASS; teste real pendente.
- [ ] **NW-C, atalho programável para a navegação web.** O mesmo campo de atalho da CP-B ganha o destino: "Controle do PC" ou "Navegação web". O dono pode ter um atalho para cada um, apertando a tecla que quiser. Falar segurando o atalho da web manda o pedido ao chat no modo web, com o navegador escolhido na NW-A. Um botão na ilha faz o mesmo.
  - [ ] Aceite: configurar um atalho só para a web, segurar, falar "pesquise X" e ver a pesquisa no navegador do dono.
  Parcial em 16/12/2026: atalho no código, sintético PASS; botão na pílula no código, sintético PASS; teste real pendente.
  Pontas do botão (✕ cancela o atalho, Esc cancela o botão, Ajustes só com o lado ligado) na PR de `fix/nwc-pontas` (17/12/2026), testes unitários PASS.

- [ ] **L8.4:** testes de cada motor da limpeza com mock; motor sem login cai no texto cru com aviso claro; o estilo "Do jeito que foi dito" nunca chama motor. [L8](arquivadas/etapas/l8-ajustes-uso-real.md). Código na branch `feat/l84-motores-limpeza` (17/12/2026), sintético PASS; teste real pendente.
- [ ] **L8.5:** o fluxo de hooks do Orca (instalar, reinstalar e desinstalar com backup e diff, como os outros agentes; nunca apagar entradas do Orca). A linha com o estado já existe. [L8](arquivadas/etapas/l8-ajustes-uso-real.md).
- [ ] **M2.7:** atualizar o `windows/README.md` com o que a M2 trouxe. [M2](arquivadas/etapas/m2-windows-nativo.md).
- [ ] **Anotador A0:** a mesma medição do baseline em build `release` (`cargo test --lib --release`); não terminou de compilar em tempo útil por causa de LTO e `codegen-units = 1`. [Anotador](arquivadas/etapas/anotador-inbox-busca.md).
- [ ] **Upgrade sintético:** `scripts/test-lumen-upgrade.ps1` não rodou para a `0.7.25` (os binários dela foram compilados e publicados localmente via CLI); desde a `0.7.42` o upgrade MSI/NSIS passa no workflow da tag. Conferir se ainda falta algo e fechar.

## 6. Trabalho novo

Só depois de 1 a 4; o dono escolhe a ordem.

- [ ] **Integração Google e revisão de conflitos**, validadas com a Segunda Mente. Definição fechada em 2026-11-29; a parte do Bento foi descartada em 2026-12-07. [Spec](superpowers/specs/2026-11-29-google-agenda-tasks-bento.md).
- [ ] **L6.5, fotos nas tarefas** (pedido de 2026-11-16). Na Segunda Mente as tarefas têm fotos (`attachments`, refs `fs://`) que ficam só no celular e não entram no envelope `task` v1. Depende do contrato v1.1 da Segunda Mente; o checkpoint é definido na spec, junto com o contrato.
  - [ ] Definir no contrato v1.1 (`segundamente/docs/lumen/CONTRATO-SYNC.md` §9) como a foto viaja: mensagem própria em pedaços, por causa do teto de 64 KiB por mensagem e dos 16 MiB por sala.
  - [ ] Mostrar as fotos no inspetor de Tarefas do Lumen.
  - [ ] Preservar anexos que o outro lado ainda não conhece.
- [ ] **Anotador** (A0 e A1 feitas na 0.7.42; [spec](superpowers/specs/2026-12-03-anotador-inbox-busca.md), [plano](superpowers/plans/2026-12-03-anotador-inbox-busca.md), [histórico](arquivadas/etapas/anotador-inbox-busca.md)). Cada uma num PR, com revisão independente, medição e o que ficou `NOT_RUN`.
  - [ ] **A2, busca local:** filtros, trechos e resultado que abre a origem; offline e com histórico, sem travar; validar no Windows. Encerra o MVP.
  - [ ] **A3, vínculos:** vínculos manuais e links de volta, com IDs estáveis, sem duplicar; renomear ou arquivar não quebra. Código na `main` (PR #540, 17/12/2026), sintético PASS; teste real pendente.
  - [ ] **A6, busca semântica:** investigar notas relacionadas e só propor se mostrar ganho sobre a busca textual, com custo aceitável e fontes confiáveis.

- [ ] **Ponte do Orbit com a placa pelo relay** (pedido de 2026-12-09; [decisões](questionario/2026-12-09-ponte-relay-orbit.md), [spec](superpowers/specs/2026-12-09-ponte-relay-orbit.md)). Código na branch `feat/ponte-relay-orbit`, sem validação real. Teste real: salvar os quatro campos em Configurações → Ponte do Orbit com a placa, ver a placa fora da rede de casa mostrar o Orbit "Atualizado" e concluir uma tarefa na placa aparecer no Orbit.

- [ ] **Silenciar o WhatsApp, pessoas e grupos** (pedido de 2026-12-11; [spec](superpowers/specs/2026-12-11-whatsapp-silenciar.md), [plano](superpowers/plans/2026-12-11-whatsapp-silenciar.md)). Código na branch `feat/whatsapp-silenciar`, sem validação real. Teste real: (1) Ajustes → WhatsApp → "1 hora", chegar mensagem e nada aparecer na ilha, e "Reativar agora" trazer a pílula de volta; (2) silenciar uma pessoa pela lista dos Ajustes e outra pelo botão na conversa aberta (ilha e painel), e as mensagens delas não aparecerem mais; (3) um silêncio por tempo acabar sozinho e a pílula voltar sem mensagem nova.

- [ ] **Lumen proativo** (pedido e decisão do dono em 2026-12-12, inclusive voz e L-LB3; [spec](superpowers/specs/2026-12-12-lumen-proativo.md)). Um PR por item:
  - [ ] **1. Bom dia na ilha** (código na branch `claude/project-thread-gj3sdr-bom-dia`; falta o teste real).
  - [ ] **2. Cutucadas** (teto de 3 por dia, "Menos disso"; código na branch `claude/project-thread-gj3sdr-cutucadas`, falta o teste real).
  - [ ] **3. Fechar o dia** (18h, "Adiar tudo para amanhã"; código na branch `claude/project-thread-gj3sdr-fechar-dia`, falta o teste real).
  - [ ] **4. Ler as falas em voz alta** (código na branch `claude/project-thread-gj3sdr-voz`, falta o teste real).
  - [ ] **5. L-LB3, rotina com instrução** (teto de 6 chamadas por dia, corte abaixo de 10 %; código na branch `claude/project-thread-gj3sdr-instrucao`, falta o teste real de 5 dias úteis).

- [ ] **E-mail nativo e família Google** (pedido de 2026-12-12: o MailCraft "não está bom"; [spec](superpowers/specs/2026-12-12-email-nativo-google.md), [plano](superpowers/plans/2026-12-12-email-nativo-google.md)). Fonte "Contas conectadas" ao lado do MailCraft e do Outlook clássico; nada é enviado.
  - [ ] **PR 1, Outlook pela Microsoft Graph:** registrar o app na Microsoft (passo a passo na spec), conectar a conta, ver a caixa no painel, resumir, triar, Excluir com Desfazer e salvar rascunho sem enviar.
  - [ ] **PR 2, Gmail no login Google:** ativar a Gmail API e o escopo `gmail.modify` no projeto da Agenda, ligar o Gmail e repetir o teste do PR 1.
  - [ ] **Depois:** Google Tasks, Contatos, Drive (leitura) e Docs como serviços do mesmo login, cada um com spec curta. Avaliar antes os servidores MCP oficiais do Google para Gmail, Drive, Docs e Tasks (pedem um cliente OAuth criado como "AI-powered agent"; informação de 2026-12-12, a conferir) contra a API direta que o Lumen já usa.

- [ ] **Ideias do LangBot** (pedido de 2026-12-11; [estudo](superpowers/specs/2026-12-11-estudo-langbot.md)). Cada uma com spec curta antes do código e num PR próprio. A L-LB3 espera a [decisão sobre a D10](#4-decisões-do-dono), a L-LB4 é referência da J13.4 e a L-LB6 está nas [parqueadas](#8-ideias-parqueadas).
  - [ ] **L-LB1, hora, fuso e dia da semana no prompt (P)** (código e teste do texto na branch `claude/project-thread-gj3sdr`; falta o teste real): hoje o `chat.rs` põe só a data; acrescentar hora, dia da semana e fuso do dono, e a regra "nunca dizer que criou tarefa, lembrete ou evento sem a ferramenta ter confirmado". Aceite: teste do texto do prompt (inclusive na virada do dia) e teste real com "me lembra daqui a 2 horas" e "o que tenho sexta?" numa quinta à noite.
  - [ ] **L-LB2, vigia de palavra-chave nos grupos do WhatsApp (P a M):** um `Kind` novo de vigia, sem modelo, sobre a cópia cifrada da J1: até 10 palavras, grupos escolhidos por clique, comparação sem acento e sem maiúsculas, espera entre avisos por grupo, aviso pela dose da J6 (urgente opcional). Sem palavras nem trechos no log. Aceite: testes de casamento, espera e silêncio; teste real com um grupo e uma palavra combinada.
  - [ ] **L-LB5, pergunta ao dono com campos (M):** o `perguntar_ao_dono` ganha escolha múltipla e número ou data validados, sem quebrar o formato atual; cartão na ilha e, no chat próprio, "q1 3". Aceite: testes do schema (formato antigo válido, opção fora da lista e número fora da faixa recusados); teste real pela ilha e pelo celular.

- [ ] **Ideias do Dot, do Muse e do Claude Duet** (pedido de 2026-12-11: "transformar o Lumen em um dot, muse, claude duet" sem reinventar a roda; [estudo](superpowers/specs/2026-12-12-estudo-dot-muse-duet.md) com os produtos e os repositórios abertos de onde cada ideia vem). Cada uma com spec curta antes do código e num PR próprio. Nada grava nem envia sem clique; nenhuma chama o cérebro sozinha sem a decisão da L-LB3. Código de terceiros só com licença compatível (Tandem, OpenClaudeDuet, open-duet e Pipali são MIT ou Apache-2.0; Inbox Zero, Khoj e Basic Memory são AGPL e entram só como ideia).
  - [ ] **L-DU1, checagem silenciosa (M; espera a [decisão da L-LB3](#4-decisões-do-dono)):** o desenho proposto para a L-LB3. Os vigias atuais filtram primeiro, sem modelo; o cérebro só olha o que eles marcaram e responde "avisar" ou "ficar quieto". Teto de chamadas por dia visível em Ajustes, horário de silêncio, nada abaixo de 10 % de cota (D23); desligada por padrão. Referências: Tandem e OpenClaudeDuet. Aceite: testes com cérebro falso (quieto não avisa, teto e silêncio seguram); teste real de 5 dias úteis contando avisos úteis e pulos.
  - [ ] **L-DU2, memória à vista (M a G; dentro da J13):** anotar as 10 perguntas da J13.1 durante a semana da J8. Se a J13.4 abrir: memórias fixadas sempre no contexto, busca textual por mensagem e resumo de conversa longa (Tandem), separadas em "O que eu pedi para lembrar" e "Sugestões", cada nota visível, editável e apagável (o oposto das notas escondidas do dots). Comparar na spec SQLite FTS5 e `tantivy` (MIT, Rust puro), que também serve à A2.
  - [ ] **L-DU3, "Esperando você" na ilha grande (P):** uma lista só com os cartões de aprovação, as perguntas (L-LB5) e os rascunhos pendentes; só o dono conclui (Claude Duet). Aceite: teste da lista montada a partir das filas atuais; teste real com um cartão de cada tipo. Código na `main` (PR #586, 17/12/2026), sintético PASS; teste real pendente.
  - [ ] **L-DU4, risco pelo rótulo do botão na web (P):** no `agir_na_pagina` da J16, clicar em algo rotulado "Pagar", "Comprar", "Enviar", "Excluir" ou "Assinar" sobe para risco alto (Tandem). Aceite: testes de classificação por rótulo, inclusive em inglês e sem acento. Código na `main` (PR #578, 17/12/2026), sintético PASS; teste real pendente.
  - [ ] **L-DU5, rotina como responsabilidade (P a M; junto da O6):** a caixa da O6 aceita o formato do dots (o que deve continuar verdade, fontes, o que merece aviso, o que não fazer) e devolve o formulário preenchido. Aceite: os testes da O6 com uma responsabilidade de exemplo.
  - [ ] **L-DU6, aprovação que não trava o resto (M; junto da O7):** com um cartão esperando, o chat próprio segue com as partes que não dependem dele e avisa o que ficou parado (Claude Duet, Tandem). Aceite: teste com cérebro falso em que um passo espera o clique e outro termina antes.
  - [ ] **L-DU7, status do próprio Lumen na ilha (P):** uma etiqueta curta quando o cérebro do Lumen está trabalhando ("lendo e-mails", "esperando seu clique"), além dos agentes de código (dots). Visual novo segue o estilo da ilha atual. Aceite: teste dos estados e teste real com uma pergunta pelo chat próprio. Código na `main` (PR #554, 17/12/2026), sintético PASS; teste real pendente.
  - [ ] **L-DU8, "Só planejar" na delegação (P; depois do CP11):** a J11 ganha a opção em que o agente devolve o plano antes de mexer no projeto (open-duet). Aceite: teste do pedido montado e teste real com Claude Code e Codex. Código na `main` (PR #537, 17/12/2026), sintético PASS; teste real pendente.
  - [ ] **L-DU9, conhecer o dono (P; dentro da O9):** em vez de uma entrevista longa (Dot da New Computer), a O9 traz a memória de outro assistente e oferece até 5 perguntas opcionais, cada resposta aprovada antes de virar memória. O Lumen fica assistente, sem personalidade de amigo.
  - [ ] **L-DU10, esperando o outro (M):** e-mails e conversas em que o dono falou por último e ninguém voltou depois de N dias (3 por padrão) viram uma linha no resumo do dia, com "Cobrar" que abre um rascunho (Reply Zero do Inbox Zero). Sem modelo para achar; o rascunho segue a J2. Aceite: testes com relógio falso; teste real de uma semana. Código na `main` (PR #582, 17/12/2026), sintético PASS; teste real pendente.
  - [ ] **L-DU11, resumo antes da reunião (M):** X minutos antes de um evento com outra pessoa, um cartão com o último e-mail, a última conversa e as tarefas ligadas a ela (Inbox Zero). Aceite: teste com agenda e conversas sintéticas; teste real com uma reunião.
  - [ ] **L-DU12, regras do e-mail em português (M):** o dono escreve "newsletter de banco vai para Arquivo"; o cérebro lê uma vez e propõe a regra comum da triagem, gravada só depois do clique (Inbox Zero). Depois a regra roda sem modelo. Aceite: testes da proposta com cérebro falso e da regra aplicada; teste real com 3 regras. Código na `main` (PR #555, 17/12/2026), sintético PASS; teste real pendente.

- [ ] **Ideias do OpenMausBot** (pedido de 2026-12-12; [estudo](superpowers/specs/2026-12-12-estudo-openmausbot.md), [plano](superpowers/plans/2026-12-12-ideias-openmausbot.md)). Cada uma num PR próprio. As quatro primeiras ajustam as falas do Lumen proativo (PRs #147 a #152) e saem empilhadas sobre elas. Código só como ideia (Apache-2.0 fora de `enterprise/`, que fica de fora).
  - [ ] **L-MB1, checagem com IA só quando o retrato mudou (P):** igual à última chamada, ou vazio, pula sem gastar o teto. Aceite: testes do Rust; teste real de uma semana contando os pulos.
  - [ ] **L-MB2, resposta "quieto" em JSON (P):** `{"avisar": …}` validado; texto fora do formato vira falha, nunca fala. Aceite: testes de `ler_resposta`.
  - [ ] **L-MB3, falas que aguentam falha (P):** a checagem com IA tenta de novo aos 15 e 30 min dentro da janela; o dia só é marcado no fim que encerra. Em aberto (decisão do dono): recuperar uma vez um horário perdido com o PC dormindo. Aceite: testes com relógio falso.
  - [ ] **L-MB4, "Reconectar" no bom dia (P):** uma linha diz que fonte não deu para ler e o botão abre os Ajustes. Aceite: testes de `bomDia`; teste real com uma fonte desconectada.
  - [ ] **L-MB9, respostas curtas no chat (P):** o prompt troca "seja completo" por poucas linhas, até cerca de 120 palavras, salvo pedido ou código. Aceite: teste do prompt; teste real com três perguntas.
  - [ ] **L-MB5, família Google pelos MCP oficiais do Google (M; depois do Gmail, #158):** Tasks, Contatos, Drive e Docs para o cérebro do chat, um login e escopo por serviço. O client OAuth precisa de "Use this client for an AI-powered agent".
  - [ ] **L-MB6, rodada "ler e rascunhar" cercada (M; junto da L-DU11 e da J2).**
  - [ ] **L-MB7, memória com segredos redigidos, diário com Desfazer e medidor (M; critérios da L-DU2 se a J13.4 abrir).**
  - [ ] **L-MB8, triagem de e-mail com modelo auxiliar barato (M; espera decisão do dono, esbarra em "sem chave de API").**
  - [ ] **L-MB10, ligar o cérebro enquanto o dono digita (P; só se a medição da L-LE2 mostrar demora).**

- [ ] **Player de música de qualquer app e perfis por app** (código na `main` depois do PR `feat/musica-perfis`; sem validação real). Teste real no Windows: (1) ligar a pílula "Player de música" e ver capa, título, tocar/pausar/próxima/anterior e progresso com YouTube no navegador, Apple Music e VLC; (2) ligar "Mostrar letra" e ver a linha acompanhar a música (a rede só é usada com ele ligado, só para a LRCLIB); (3) em Configurações → Geral → Perfis por app, escolher um app aberto, ver "Esconder a ilha" sumir com a ilha enquanto ele está na frente e "Só avisos importantes" segurar o que abre sozinho, com pedido de permissão aparecendo sempre; (4) ligar "Segurar Ctrl+Alt para clicar através da ilha" e clicar atrás da ilha com as teclas apertadas, sem estragar o ditado nem o Shift direito.

- [ ] **Assistente com o retorno do dono** (pedido de 2026-12-11; [estudo do OpenBot](superpowers/specs/2026-12-11-estudo-openbot-assistente.md)). Cada item num PR próprio, com spec curta antes do código e frases novas só em pt-BR. Nada grava nem envia sem clique; nenhum item chama modelo sozinho nem cria timer novo.
  - [ ] **L-LE2, medir a lista de ferramentas** (pode entrar já; saiu do parqueado em 2026-12-11): medir tokens e tempo do primeiro pedido do chat próprio com todas as ferramentas habilitadas (tarefas da J10, delegar da J11, computer use da J15, web da J16, controle do Windows). Só se a medição mostrar ganho claro, abrir a spec de carregar por grupos ([L-LE2](arquivadas/decisoes/parqueado.md)): o primeiro pedido leva só os grupos e uma ferramenta interna abre o grupo pedido, sem habilitar nada. Aceite: a tabela da medição registrada na spec, com o número de ferramentas, os tokens e o tempo; sem ganho, registrar N/A.
  - [ ] **O2, "Útil" e "Não foi útil" nos avisos** (depois do CP6): "Não foi útil" oferece "Não avisar mais sobre esta conversa" ou "Esperar mais antes de avisar". A regra vira uma frase em Ajustes, com botão para apagar. Sem painel de números (D26); a contagem, se houver, fica só local. Aceite: testes de `proativo/` com a regra aplicada e apagada; uma semana de uso real com pelo menos uma regra criada.
  - [ ] **O3, "Avisar agora" no que a dose segurou** (depois do CP6): o que o silêncio ou o grupo das 2 h seguraram aparece numa linha da aba de avisos, com "Avisar agora". Aceite: teste de `proativo/dose.rs` em que o item segurado sai na hora pelo clique e não sai de novo no grupo.
  - [ ] **O4, avisos pausam sozinhos** (depois do CP6): depois de N dias sem nenhum clique em aviso (5 por padrão, na spec), um último aviso diz por que parou e oferece "Religar". Aceite: teste com relógio falso de 4 dias (continua), 5 dias (pausa com um aviso só) e religar (zera a contagem).
  - [ ] **O5, "Testar" um vigia** (depois do CP6): ao criar um vigia, mostra o que ele teria avisado nos últimos 7 dias, pelo histórico que o Lumen já tem (runs do `gh`, cópia cifrada da J1). Não chama modelo, não grava e não conta como falha. Aceite: teste com histórico sintético e teste real com o vigia de CI. Código na `main` (PR #529, 17/12/2026), sintético PASS; teste real pendente.
  - [ ] **O6, rotina por frase** (depois do CP9): uma caixa no topo de Rotinas manda a frase ao cérebro conectado, que devolve pronta, falta algo, recusada ou não é rotina. A leitura não grava nada; "pronta" abre o formulário atual preenchido, e o dono aprova os passos como hoje. O que não cabe é recusado com o porquê, nunca aproximado. "Desfazer" logo depois de salvar. Sem cérebro, a caixa some. Aceite: testes das quatro respostas com cérebro falso, de "a cada 5 min" recusada e de Desfazer; uma rotina real criada por frase. Código na `main` (PR #556, 17/12/2026), sintético PASS; teste real pendente.
  - [ ] **O7, escrever enquanto o Lumen trabalha** (depois da validação da J7): no chat próprio, a mensagem enviada durante um turno fica "Na fila" e entra na rodada seguinte; "Enviar agora" encerra o turno e manda em seguida; "Remover" desiste. Aceite: teste com cérebro falso de três rodadas e uma mensagem na fila entre a 1ª e a 2ª. Código na `main` (PR #538, 17/12/2026), sintético PASS; teste real pendente.
  - [ ] **O9, trazer memória de outro assistente** (só pela J13.4, se a J13 abrir): copiar um prompt, colar no ChatGPT, Claude ou Gemini, colar a resposta de volta e aprovar fato por fato. Colar de novo não duplica. Aceite: teste de dedupe e de que nada entra sem aprovação.

### Mission Control

Planejamento de 14/12/2026. Começar pela pesquisa do [briefing](superpowers/plans/mission-control/briefing.md) e parar para decisão do dono. MC01–02 permitem avaliar a triagem isoladamente. MC03–06 completam o piloto proposto com um repositório. MC07–11 ficam fora do MVP. A ordem pode mudar com as evidências de MC00.

Cada ficha divide o trabalho em fatias e exige as cinco rodadas do [Impeccable](superpowers/plans/mission-control/fechamento.md). As caixas abaixo são o controle único de progresso.

- [ ] [MC00 · Pesquisa e decisão](superpowers/plans/mission-control/MC00.md) (G)
- [ ] [MC01 · Inventário GitHub](superpowers/plans/mission-control/MC01.md) (M)
- [ ] [MC02 · Triagem de PRs e issues](superpowers/plans/mission-control/MC02.md) (M)
- [ ] [MC03 · Quadro técnico](superpowers/plans/mission-control/MC03.md) (M)
- [ ] [MC04 · Contrato, dependências e reserva](superpowers/plans/mission-control/MC04.md) (G)
- [ ] [MC05 · Delegação manual isolada](superpowers/plans/mission-control/MC05.md) (G)
- [ ] [MC06 · Aceite técnico e aprovação](superpowers/plans/mission-control/MC06.md) (G)
- [ ] [MC07 · MCP local e concorrência](superpowers/plans/mission-control/MC07.md) (G)
- [ ] [MC08 · Transferência supervisionada](superpowers/plans/mission-control/MC08.md) (M)
- [ ] [MC09 · Fila autorizada e cotas](superpowers/plans/mission-control/MC09.md) (M)
- [ ] [MC10 · Vigias e resumo](superpowers/plans/mission-control/MC10.md) (M)
- [ ] [MC11 · Decisão sobre expansão](superpowers/plans/mission-control/MC11.md) (P)

### Assistente pessoal proativo no Windows

Planejamento confirmado em 14/12/2026 para a frente posterior ao Mission Control. O piloto reúne pauta diária, pesquisa na web, ajuda contextual e uma missão entre navegador e editor. Começar pela AP00 quando chegar a vez da frente. As caixas representam o aceite da etapa. As fatias e as provas ficam nas fichas.

[17 decisões](questionario/2026-12-14-lumen-proativo.md) · [Estudo dos seis projetos](superpowers/specs/2026-12-14-lumen-proativo.md) · [Arquitetura e contratos](superpowers/specs/2026-12-14-proativo-contratos.md) · [Plano](superpowers/plans/proativo/plano.md) · [Matriz de testes](superpowers/plans/proativo/validacao.md) · [Prompt para Claude](superpowers/plans/proativo/prompt-claude.md)

- [ ] [AP00 · Base e limites](superpowers/plans/proativo/AP00.md) (P)
- [ ] [AP01 · Dia e pendências](superpowers/plans/proativo/AP01.md) (M) Código na `main` (PR #582, 17/12/2026), sintético PASS; teste real pendente.
- [ ] [AP02 · Radar de pesquisas e mudanças na internet](superpowers/plans/proativo/AP02.md) (G)
- [ ] [AP03 · Ajuda contextual no Windows](superpowers/plans/proativo/AP03.md) (M) Código na `main` (PR #583, 17/12/2026), sintético PASS; teste real pendente.
- [ ] [AP04 · Rotina entre navegador e PC](superpowers/plans/proativo/AP04.md) (G) Código na `main` (PR #583, 17/12/2026), sintético PASS; teste real pendente.
- [ ] [AP05 · Ensaio, silêncio e retomada](superpowers/plans/proativo/AP05.md) (M) Código na `main` (PR #577, 17/12/2026), sintético PASS; teste real pendente.
- [ ] [AP05a · Memória pessoal e privacidade](superpowers/plans/proativo/AP05a.md) (G)
- [ ] [AP05b · Comunicação entre canais e dispositivos](superpowers/plans/proativo/AP05b.md) (M)
- [ ] [AP05c · Criação e evolução de automações](superpowers/plans/proativo/AP05c.md) (G) Código na `main` (PR #577, 17/12/2026), sintético PASS; teste real pendente.
- [ ] [AP05d · Seleção de agentes e gestão de cotas](superpowers/plans/proativo/AP05d.md) (G)
- [ ] [AP06 · Piloto integrado no Windows](superpowers/plans/proativo/AP06.md) (M)

### Voz, Arara e DeskDive

Ampliação de 20/12/2026 · [Freefall, DeskDive e Lumen Nativo](superpowers/specs/voz-lumen/motores.md) · 28 novas subfatias com imagens. O nativo continua padrão. Motores externos dependem de homologação por capacidade.

Pedido de 18/12/2026 · Windows · [Comparação, imagens, contratos e testes](superpowers/specs/voz-lumen/README.md). Ordem interna abaixo, uma fatia por vez. AV0 investiga o relato da seção 2. Nenhum aceite real foi antecipado.

IDs preservados. Corrigir primeiro no motor instalado. [Auditoria e testes de base](superpowers/specs/voz-lumen/auditoria.md) · [54 referências de interface](superpowers/specs/voz-lumen/telas/README.md) · [Galeria](superpowers/specs/voz-lumen/galeria.html).

- [ ] [AV0 · Reproduzir a prévia ausente e a colagem irregular](superpowers/specs/voz-lumen/AV0.md)
- [ ] [AV3 · Exibir a fala e confirmar trecho por trecho](superpowers/specs/voz-lumen/AV3.md)
- [ ] [AV4 · Transformar a própria pílula ao falar, com cinco araras, texto ao vivo e retorno ao repouso](superpowers/specs/voz-lumen/AV4.md)
- [ ] [AV5a · Corrigir a entrega no campo e recuperar sem duplicar](superpowers/specs/voz-lumen/AV5a.md)
- [ ] [AV1 · Dar identidade e origem a cada modelo](superpowers/specs/voz-lumen/AV1.md)
- [ ] [AV2 · Acelerar com Vulkan e oferecer o Rápido](superpowers/specs/voz-lumen/AV2.md)
- [ ] [AV5 · Guiar o primeiro ditado e completar as preferências](superpowers/specs/voz-lumen/AV5.md)
- [ ] [AV6 · Completar histórico, dicionário e frases](superpowers/specs/voz-lumen/AV6.md)
- [ ] [AV7 · Acompanhar releases e baixar pacotes compatíveis](superpowers/specs/voz-lumen/AV7.md) · AV7.4–7.8 · Catálogo e instalação
- [ ] [AV8 · Usar a voz dentro do Lumen e em outros apps](superpowers/specs/voz-lumen/AV8.md) · AV8.4–8.10 · Modos e conversa contínua
- [ ] [AV9 · Parar, revisar e verificar como no DeskDive](superpowers/specs/voz-lumen/AV9.md) · AV9.4–9.9 · Escopo, segundo plano e recuperação
- [ ] [AV10 · Escolher, homologar e comparar motores de automação](superpowers/specs/voz-lumen/AV10.md) · AV10.1–10.10
- [ ] **Aceite integrado no Windows instalado** — executar o [roteiro final](superpowers/specs/voz-lumen/README.md#aceite-integrado) e registrar versão e resultado por cenário com o dono.

### AG-UI e continuidade entre painéis

**Piloto aprovado pelo dono em 20/12/2026.** A autorização cobre AU0 → AU1a → AU1b → AU2a → AU2b, nessa ordem. As cinco entregas estão pendentes. Começar por AU0 quando chegar a vez deste item após as seções 1 a 4. AU3 a AU9 exigem nova decisão. A ponte externa do OpenBot da seção 8 continua parqueada. Nenhum conector novo ou envio habilitado. Cada caixa é uma entrega independente, com spec e plano antes do código, testes sintéticos, release e validação do dono separada. Só avançar após o aceite anterior. Não reabre fases pausadas.

**Visão de longo prazo (AU9, fora do piloto).** “O que preciso resolver antes da reunião?” A ilha mostra uma PR com check pendente, um compromisso e uma promessa identificada numa conversa autorizada. O dono abre as fontes, escolhe a promessa e ajusta o horário. Se a agenda estiver desconectada, o Lumen informa que não verificou conflitos. Só depois da confirmação cria a tarefa e mostra o registro recuperado. Uma falha no calendário não repete a tarefa. Esse resultado depende das integrações e das regras de produto, inclusive se dispensarmos AG-UI.

**Base da decisão.** Lumen em `19b0fa50`. O [protocolo](https://github.com/ag-ui-protocol/ag-ui/tree/1ff38611f020c2d171c289bcfe4e570b7927c269) descreve a conversa entre agente e interface. Ver [eventos](https://github.com/ag-ui-protocol/ag-ui/blob/1ff38611f020c2d171c289bcfe4e570b7927c269/docs/concepts/events.mdx), [interrupções](https://github.com/ag-ui-protocol/ag-ui/blob/1ff38611f020c2d171c289bcfe4e570b7927c269/docs/concepts/interrupts.mdx) e [testes de sequência do cliente](https://github.com/ag-ui-protocol/ag-ui/blob/1ff38611f020c2d171c289bcfe4e570b7927c269/sdks/typescript/packages/client/src/verify/__tests__/subagent-verify.test.ts). A vantagem potencial é compartilhar progresso e retomada entre chat, ilha e painel. OAuth, escopos, consultas, qualidade dos resumos e sincronização continuam sob responsabilidade do Lumen. Para uma consulta simples em uma tela, manter o comando Tauri atual.

#### Piloto aprovado — GitHub e PRs em leitura

**Roteiro comum.** No chat, perguntar “Qual PR precisa da minha atenção e por quê?”. Abrir a ilha, identificar o bloqueio, conferir a origem e voltar ao painel. Em cada rodada usar a mesma conta sintética, os mesmos dados e a mesma configuração. Se o fluxo atual não oferecer alguma ação, registrar a lacuna e medir o caminho disponível. Não atribuir duração zero a uma tentativa incompleta.

| Fatia | Evidência para encerrar | Condição que impede avançar |
|---|---|---|
| AU0 | Tabela por cenário com tentativas, conclusões, medianas e erros do fluxo atual | Não há caminho de comparação documentado |
| AU1a | Sequências sintéticas de sucesso, falha e espera reproduzidas nos dois caminhos, com versão do cliente registrada | Divergência de estado ou exposição de dados |
| AU1b | Teste de reabertura com duas PRs distintas e contagem de chamadas antes e depois | Consulta repetida, troca de contexto ou reativação após cancelar |
| AU2a | Demonstração em leitura com bloqueio, revisão solicitada e fonte indisponível identificados corretamente | A tela indica sucesso quando faltam dados ou exibe análise de outro commit |
| AU2b | Comparação entre fluxo atual, nova interface nativa e mesma interface com AG-UI, seguida da decisão do dono | Sem evidência suficiente, manter expansão bloqueada |

Medir o tempo da pergunta até a identificação correta do estado da PR. Contar trocas de tela até o retorno ao painel. Comparar as medianas por cenário concluído e apresentar falhas à parte. Separar no registro os resultados sintéticos e a validação real do dono.

- [ ] **AU0 · P · Medir o fluxo atual.** Reproduzir em perfil sintético uma PR com CI pendente, outra com revisão solicitada e uma fonte indisponível. Do chat até identificar o bloqueio e voltar ao painel, contar trocas de tela, consultas repetidas, tempo e erros em cinco repetições por cenário. Registrar só agregados locais. Mapear eventos Tauri já disponíveis, permissões e lacunas de dados. Aceite com linha de base reproduzível e lista do que requer API adicional.
- [ ] **AU1a · P · Contrato local.** Rust mantém a execução. Comparar o mesmo roteiro com eventos nativos e uma tradução opcional para AG-UI sobre IPC existente, sem servidor ou SDK em produção. Mapear conversa, execução e chamada para threadId, runId e toolCallId. RUN_STARTED inicia, TOOL_CALL_START/END delimita a chamada, TOOL_CALL_RESULT traz resultado redigido, RUN_ERROR sinaliza falha. RUN_FINISHED com interrupção significa espera. Validar sequências sintéticas com cliente de referência em desenvolvimento. Aceite se ambos os caminhos produzirem os mesmos estados e rejeitarem eventos de outra execução.
- [ ] **AU1b · P · Recuperar a visão.** Um redutor TypeScript para chat e ilha. Começar com STATE_SNAPSHOT sanitizado, sem deltas. Guardar revisão e ordem no envelope local. Ao perder eventos, reabrir ou receber duplicata, pedir o estado ao Rust sem repetir ferramentas. Testar duas execuções simultâneas, cancelamento e resultado tardio. Aceite sem mistura, nova consulta externa ou novo vigia em repouso.
- [ ] **AU2a · P · PR em leitura.** Partir de `windows/src-tauri/src/github.rs`, `github_conta.rs` e `windows/tests/github.test.mjs`. Mostrar repositório, número, revisão do código, checks e pedidos de revisão quando disponíveis, horário da consulta e link. Distinguir bloqueio confirmado, pendência e informação ausente. Atualizar só por ação explícita ou rotina já autorizada. Aceite com resposta GraphQL parcial, limite de API, troca de conta e novo commit invalidando a análise antiga.
- [ ] **AU2b · P · Decisão do dono.** Repetir AU0 com o mesmo conjunto e comparar as duas versões de AU1. Meta proposta de uma troca de tela a menos na mediana ou 20% menos tempo, sem erros adicionais, consultas duplicadas, vazamento ou atividade ociosa extra. Medir também tamanho do pacote e tempo de primeira resposta. O ganho de UX valida a tela. Manter o adaptador só se o cliente de referência reproduzir a execução sem lógica específica e houver segundo consumidor concreto que evite duplicação. Se só a tela ganhar, manter IPC nativo e retirar o adaptador. Se nenhum ganhar, desligar o piloto e preservar o fluxo atual.

#### Expansão opcional, sujeita a nova decisão após AU2b

Cada item funciona também sobre IPC nativo. Antes de qualquer escrita, concluir AU3. As fontes de leitura podem ser escolhidas separadamente pelo dono.

- [ ] **AU3 · P · Confirmar e retomar.** Vincular a proposta à conta, destino, versão, conteúdo, prazo e identificador de operação no Rust. Retomar com novo runId correlacionado. Evento de interface isolado nunca concede permissão. Respeitar risco, clique, PIN e pausa rápida existentes. Testar recusa, expiração, clique duplo e queda após envio. Em resultado incerto consultar a fonte e bloquear repetição automática. Aceite com uma única ação verificada ou estado explícito de incerteza.
- [ ] **AU4 · P · GitHub acionável.** Reaproveitar `github_drafts.rs` e `windows/tests/github-draft.test.mjs`. Do bloqueio abrir rascunho de comentário com destino e prévia. Revalidar conta e SHA ao confirmar, recuperar o comentário publicado. Aceite se mudança de SHA exigir nova prévia. Economiza reconstruir contexto. Sem merge, aprovação, push ou expansão do Autônomo.
- [ ] **AU5a · P · E-mail pessoal.** Usar `mail/`, MailCraft e testes `mail-hub` e `mail-politica`. Agrupar por conversa, separar pedido sem resposta de alerta dispensado e abrir original. Aceite com assunto idêntico em conversas distintas, conta desconectada e política de silêncio preservada. Reduz releitura.
- [ ] **AU5b · P · Resposta de e-mail.** Da conversa selecionada preparar rascunho, exibir destinatários, cópias e anexos. Confirmar envio pelo fluxo existente e conferir em enviados. Aceite com troca de destinatário invalidando confirmação e timeout sem reenvio. Evita responder à conversa errada.
- [ ] **AU6a · P · WhatsApp.** Partir de `whatsapp/pessoal.rs`, `kanban.rs` e `windows/tests/whatsapp-pessoal.test.mjs`. Exibir promessas já propostas com referência local à mensagem e estado da ponte. Filtrar antes da análise. Aceite com grupo desligado, contato excluído, mensagem repetida e ponte offline. Recupera compromissos sem ampliar a leitura.
- [ ] **AU6b · P · Responder no contexto.** Integrar `whatsapp/rascunho_tool.rs` e `citacao.rs`. Prévia com conversa e citação, clique para terceiros e verificação pela ponte. Testar homônimos, troca de chat e desconexão. Sem comprovante, indicar resultado desconhecido. Não ampliar exceções do chat próprio.
- [ ] **AU7 · P · Agenda.** Reusar `windows/tests/agenda.test.mjs` e a [spec Google](superpowers/specs/2026-11-29-google-agenda-tasks-bento.md). Cruzar duração e disponibilidade das fontes ligadas. Mostrar fuso, conflito e dois horários se existirem. Aceite com horário ambíguo, dia cheio e fonte ausente. Abrir não cria evento. Integração Google real continua no item próprio.
- [ ] **AU8a · P · Tarefas.** De PR, e-mail ou cartão autorizado abrir proposta em `tasks/` com título editável, prazo e detecção de duplicata. Manter vínculo privado só local, sem copiar conversa para sync. Confirmar ambiguidades e reler tarefa criada. Testar repetição, edição concorrente e celular offline em complemento a `windows/tests/tasks.test.mjs`. Distinguir salva localmente de sincronizada.
- [ ] **AU8b · P · Reservar horário.** Após AU7 e AU8a, oferecer reserva separada. Reconsultar disponibilidade ao confirmar e exigir clique para convidados. Aceite se conflito novo impedir a reserva, preservar a tarefa e permitir refazer só a reserva. Reduz dupla digitação sem esconder falha parcial.
- [ ] **AU9 · P · Visão do dia.** Combinar somente fontes aprovadas no caso de uso inicial, com links, motivo da prioridade, atualização e falhas por fonte. Não unir pessoas só pelo nome. Testar conteúdo externo malicioso, fonte lenta e pausa rápida. Comparar tempo e omissões com abertura manual dos painéis. Retirar a agregação se ocultar pendências ou custar mais tempo.

**Limites e reversão por fatia.** Ativação individual inicialmente desligada. Sem redesenhar pílulas nem alterar IDs. Sem argumentos brutos, raciocínio interno, texto privado, tokens ou caminhos no fluxo compartilhado, logs ou sync. Detalhes privados só na visão autorizada sob as regras de armazenamento do fork. Sem telemetria. Desligar cancela pendências e volta aos comandos anteriores, sem desfazer ações externas já confirmadas. Validar Rust, TypeScript, testes Windows e build sintético conforme AGENTS.md. Registrar separadamente o teste real de cada fonte pelo dono.

## 7. Pausadas (D-053)

Só voltam com decisão do dono. O detalhe de cada uma está em [`arquivadas/pausadas/`](arquivadas/pausadas/); aqui fica só o que falta.

- **[Fase 0, validar o que já existe](arquivadas/pausadas/fase-0-validacao.md):** registros de validação real dos recursos do upstream 0.6 no Windows: Spotify (0.5a), uso do plano (0.5b), resumo semanal (0.5c), inicialização com o Windows (0.6), Coucoudoro (timer, linha ditada e playlist do YouTube Music, 0.7 a 0.9), posição nos cantos e monitor (0.11), Ctrl+Alt+L (0.12), busca nas notas (0.15) e o fechamento (0.16).
- **[Fase 1, recursos do Mac](arquivadas/pausadas/fase-1-recursos-mac.md):** 1.1 arrastar o personagem sobre uma janela para anexar contexto (teste manual); 1.7 "sente o PC" (1.7c, a linha sob a ilha, opção, traduções e busca; teste com carga real, bateria e zona térmica). A 1.5 e a 1.6 seguem pela J10b, no grupo (c).
- **[Fase 2, melhorias do Windows](arquivadas/pausadas/fase-2-melhorias-windows.md):** 2.2 modo jogo (teste com jogo ou vídeo real, Alt+Tab, troca de monitor); 2.4 pílula do Git (validação real); 2.8b CI remoto (decidir provedor e autorização, mini-spec de polling); 2.9 sugestões de regras de permissão (depois de 12 aprovações do mesmo comando, propor a regra com diff e backup, gravar só com clique); 2.10 vários monitores (teste com hardware de dois monitores). A validação real da 2.1 segue pelo CP6, no grupo (b).
- **[Fase 2B, paridade entre agentes](arquivadas/pausadas/fase-2b-paridade-agentes.md):** 2B.0 descoberta e fixtures (Codex, Antigravity, Hermes, CLI local, herdr, Orca e a matriz de capacidades); 2B.1 soltar arquivo e abrir terminal (só se a 2B.0 reproduzir falha); 2B.2 diff ao vivo; 2B.3 perguntas com opções; 2B.4 Permitir/Negar no Hermes; 2B.5 uso do plano Antigravity; 2B.7A herdr e 2B.7B Orca como ambientes; 2B.8 documentação, suíte e release. A validação real da 2B.6 segue pela J11, no grupo (c).
- **[Fase 2C, pílulas e posição livre](arquivadas/pausadas/fase-2c-pilulas-posicao.md):** 2C.0 confirmar o hook do Grok Bot; 2C.1 escolher as pílulas visíveis e os padrões; 2C.2 arrastar a ilha na horizontal no topo; 2C.3 verificação e documentação.

## 8. Ideias parqueadas

Só voltam com um caso de uso real e o escopo escolhido pelo dono. O registro completo, com o que foi rejeitado e por quê, está em [parqueado](arquivadas/decisoes/parqueado.md).

- **Segunda Mente no Windows:** escolher o escopo (captura e relatório, somente leitura ou paridade total), ler a D-042 e listar os plugins Flutter sem suporte no Windows.
- **Ponte Notetaker → Segunda Mente pelo Google Drive**, com a gravação de reunião (microfone e som do computador, L-SP3): decidir salvar ao parar ou perguntar a cada chamada; aviso visível, opt-in e nada enviado sem ele.
- **Conectores externos** (n8n, PowerToys, LocalSend, KDE Connect): só com um caso de uso descrito pelo dono, depois de rever licença e custo de manter.
- **Ponte AG-UI (OpenBot, PR #24 fechado):** só se um agente externo precisar mostrar estado no Hub.
- **OpenBot 01, consulta real** a um repositório público pelo cliente GitHub existente, sem chamadas em segundo plano.
- **Conversar com o agente de código pelo ACP (L-LB6):** acompanhar e continuar uma sessão delegada pelo chat próprio ou pelo painel, com o pedido de permissão virando cartão do Lumen. Só se o teste real da J11 mostrar que falta. [Estudo](superpowers/specs/2026-12-11-estudo-langbot.md).

## Feito e arquivado

Tudo em [`arquivadas/`](arquivadas/): etapas em `etapas/`, fases pausadas em `pausadas/`, decisões e ideias em `decisoes/`, o [STATE antigo](arquivadas/state/state-ate-2026-11-17.md), o [registro de releases](arquivadas/releases/releases-windows.md), as [pesquisas](arquivadas/pesquisas/) já aproveitadas e as [specs e planos](arquivadas/superpowers/) de etapas antigas. As etapas abaixo com "validação no grupo …" estão implementadas e publicadas; o teste real delas é a [seção 2](#2-validação-real).

| Etapa | Fechada em | O que fez |
|---|---|---|
| [Etapa J, Lumen ajudante (J0–J17)](arquivadas/etapas/ajudante.md) | Publicada da 0.7.47 à 0.7.53; validação nos grupos (b), (c) e (e) | Mensagens (WhatsApp pessoal e e-mail num kanban com agenda e Orbit), resumo e vigias, tarefas e tela no chat, delegar código, ajudantes de repositório, voz, controle do PC e web. Vem do [questionário de 2026-12-04](questionario/2026-12-04-lumen-ajudante.md) e substitui as antigas M3 a M10. |
| [OpenBot 01, cartões de ação](arquivadas/etapas/openbot-01-cartoes-de-acao.md) | Publicado na 0.7.45; validação no grupo (d) | Piloto dos cartões de ação, atrás de flag desligada. |
| [Anotador A0 e A1](arquivadas/etapas/anotador-inbox-busca.md) | Publicadas na 0.7.42; validação no grupo (a) | Baseline sintético e o painel Revisar no Hub. A2, A3 e A6 estão na [seção 6](#6-trabalho-novo). |
| [M2b, botões de comando](arquivadas/etapas/m2b-botoes-de-comando.md) | Publicada na 0.7.19 e 0.7.22; validação no grupo (a) | Os 12 botões na pílula e o comando de voz por atalho. |
| [M2, Windows nativo](arquivadas/etapas/m2-windows-nativo.md) | Publicada na 0.7.14; validação no grupo (a) | Volume, brilho, apps, janelas, mídia e energia pelo assistente. |
| [L8, ajustes do uso real](arquivadas/etapas/l8-ajustes-uso-real.md) | Publicada na 0.7.12; validação no grupo (a) | Ditado, mãos livres, Anotador → Tarefa, motor da limpeza, Orca e WhatsApp pela ponte do Orbit. |
| [L9](arquivadas/etapas/l9-placa-esp32.md), [L10](arquivadas/etapas/l10-placa-mqtt.md) e [L11](arquivadas/etapas/l11-agentes-vibepulse.md), placa ESP32 | 2026-12-05 | Dispensadas pelo dono (D18). Em 2026-12-07 o código da placa saiu do app Windows; o Google Agenda e a leitura de cota dos agentes ficaram. |
| [M3, Obsidian](arquivadas/etapas/m3-obsidian.md) e [M7, Android](arquivadas/etapas/m7-android.md) | 2026-12-05 | Retiradas dos planos (D6). |
| [M8, rotinas](arquivadas/etapas/m8-rotinas.md) | 2026-12-05 | Absorvida pela J9. |
| [M1, fundação do assistente](arquivadas/etapas/m1-fundacao.md) | 2026-11-17 | Registro de ferramentas, permissões por risco, cartão de confirmação, registro local, servidor MCP local e pausa rápida. |
| [M0, descoberta e licenças](arquivadas/etapas/m0-descoberta.md) | 2026-11-15 | Licenças, cérebro por provedor e provas de conceito, sem código de produto. Origem das fases M: [questionário de 2026-11-09](questionario/2026-11-09-mochi-assistant-roadmap.md). |
| [L7, Google](arquivadas/etapas/l7-google.md) | 2026-11-15 | Login Google, backup semanal no Drive e eventos no Calendar com confirmação. |
| [L6, sync com a Segunda Mente](arquivadas/etapas/l6-sync-segunda-mente.md) | 2026-11-15 | Caixa de correio no Worker, pareamento QR, cifra ponta a ponta e sync de tarefas. |
| [L5, e-mail pessoal](arquivadas/etapas/l5-email-pessoal.md) | 2026-11-15 | MailCraft resume a caixa e prepara rascunho, nunca envia; Outlook clássico como opção. |
| [L4, tarefas](arquivadas/etapas/l4-tarefas.md) | 2026-11-15 | Tarefas no Hub, captura por voz e avisos com Adiar/Concluir. |
| [L3, Anotador](arquivadas/etapas/l3-anotador.md) | 2026-11-15 | Notas por voz ou texto, resumo e comentários das personas. |
| [L2, login do ChatGPT](arquivadas/etapas/l2-login-chatgpt.md) | 2026-11-14 | Sign in with ChatGPT e chat pelo plano, sem chave paga. |
| [L1, renomear para Lumen](arquivadas/etapas/l1-renomear-lumen.md) | 2026-11-15 | Nome, identifier, migração, personagens próprios e ícone cristal. |
| [L0, fechar o que estava quase pronto](arquivadas/etapas/l0-fechar-quase-pronto.md) | 2026-11-13 | Fechou o que tinha evidência nas fases 0, 1 e 2 e pausou o resto (D-053). |
| [Fase 3, identidade própria](arquivadas/etapas/fase-3-identidade.md) | 2026-11-13 | Absorvida pela L1. |
| [0.4, hook do Claude Code e Terminal](arquivadas/etapas/fase-0-4-hook-claude-terminal.md) | 2026-11-09 | Permitir, Negar e sem clique validados na ilha. |
| [1.2, arquivo → rascunho no Outlook](arquivadas/etapas/fase-1-2-rascunho-outlook.md) | 2026-11-11 | Soltar arquivo abre rascunho no Outlook clássico com anexo, sem enviar. |
| [1.3 e 1.4, cripto e Cal.com](arquivadas/etapas/fase-1-3-e-1-4-descartadas.md) | 2026-11-11 | Descartadas pelo dono. |
