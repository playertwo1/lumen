> Parte do roadmap do fork. Índice geral: [ROADMAP-FORK.md](../ROADMAP-FORK.md). Estado e próxima ação: [STATE-FORK.md](../STATE-FORK.md).

# Agora: validação real do que já saiu

**Estado:** aberta em 2026-12-07, com a última release `windows-v0.7.53`. Tudo o que está abaixo já foi publicado ou está na `main`, com testes sintéticos; falta só o uso real do dono. Cada item tem uma linha do que testar e o arquivo onde está o roteiro e o checkpoint.

**Como usar:** siga os grupos na ordem (a, b, c, d, e). Marque `[x]` só com o relato do dono e a versão testada. O que não foi testado fica `[ ]`. O resultado vai para o arquivo da etapa (a caixa do checkpoint) e, em uma linha, para o [STATE](../STATE-FORK.md). Instaladores são sem assinatura Authenticode.

**Por que esta ordem:** o grupo (a) é a base que o dono já usa no dia a dia; o grupo (b) é a semana de uso da [J8](ajudante/J8-conferencia.md), cujo relato ajusta o que vem depois; o (c) confere as fases construídas antes da J8, por decisão do dono; o (d) é o piloto isolado atrás de flag; o (e) fica por último porque confere tudo (CPU, RAM, instalação limpa, licenças).

## (a) Base já em uso

- [ ] **L8.1–L8.6 e Apagar/Spam da triagem do MailCraft (0.7.12):** ditado "segure uma tecla", mãos livres, Anotador → Tarefa, motor da limpeza, Orca em Agentes e Abas ativas, WhatsApp pela ponte do Orbit. Roteiros em [L8](l8-ajustes-uso-real.md).
- [ ] **Cristal na abertura (0.7.10, 0.7.11 e 0.7.13):** ícone no Menu Iniciar, janela de abertura e saudação da ilha. Ver [L8](l8-ajustes-uso-real.md).
- [ ] **`ping` pelo chat (0.7.15):** pedir o `ping` no chat e ver a resposta (na 0.7.14 o ChatGPT recusava; a correção deu 3 de 3 no modo dev). Ver [M1](../arquivadas/etapas/m1-fundacao.md).
- [ ] **M2 no notebook (0.7.14):** volume, brilho (e se o monitor externo responde por DDC/CI), apps, janelas, mídia e energia; conferir se o notebook é "Modern Standby" e se `suspender` aparece. Ver [M2](m2-windows-nativo.md).
- [ ] **M2, 3 casos de borda da M2.7:** retomar da suspensão, app ausente e troca de áudio. Ver [M2.7](m2-windows-nativo.md).
- [ ] **M2b, botões de comando (0.7.19):** passar o mouse na pílula, clicar o raio e testar os 12 botões (mídia, volume, brilho, janelas lado a lado, bloquear tela); a barra cabe na pílula, inclusive nas bordas; esconder e reordenar em Ditado → Ajustes e reiniciar para ver se a escolha fica. Ver [M2b.5](m2b-botoes-de-comando.md).
- [ ] **M2b.6, comando de voz (0.7.22):** Ctrl+Alt+V e falar "brilho a 20%" e depois "tirar som"; a pílula mostra o resultado; a tecla muda em Notch → Atalhos. Ver [M2b.6](m2b-botoes-de-comando.md).
- [ ] **WhatsApp e MailCraft na ilha (0.7.21):** faixa e mascote do WhatsApp, leitura e abertura da mensagem no MailCraft, foco pelo teclado e com NVDA.
- [ ] **MailCraft e ditado com Whisper (0.7.23 e 0.7.24):** a triagem analisa todas as mensagens (ex.: ~54); **Excluir** ao lado de **Abrir** confirma em dois cliques e move para Excluídos com **Desfazer**; o resumo rápido cobre a caixa toda, com Markdown legível e hora; `⋯`, `Limpar grupo` e rascunho encadeado funcionam; o ditado com Whisper não pede o Parakeet.
- [ ] **Avisos progressivos de cota (0.7.25):** avisos de 50, 40, 30, 20 e 10 % restantes (5h e semana) para Claude, Codex e Antigravity; o clique no Windows Toast abre o card certo; o toggle em Configurações → Uso do plano.
- [ ] **Personagens trabalhando (0.7.26):** com a principal em Claude Desktop, rodar o Claude Code no Orca e ver o personagem trabalhando; com várias sessões, uma terminar não pode parar o personagem; com a pílula do Orca ativa, a sessão do Orca aparece nela (o hook está atualizado desde a 0.7.27).
- [ ] **Cotas do Codex e do Antigravity (0.7.28):** as pílulas mostram 5h e semana preenchidos.
- [ ] **Alertas de cota depois de um aviso comum (0.7.29):** com dois alertas na fila, salvar uma nota no meio do primeiro; o segundo aparece quando "Nota salva" some.
- [ ] **Google Agenda (0.7.36):** conectar a conta e ver a agenda principal ao lado do Cal.com, com o fuso do evento; reconexão se o Google revogar o acesso; uma leitura real depois do oitavo dia. O cache some ao fechar o Lumen. A F13-05 continua aberta.
- [ ] **Cotas do Antigravity por grupo (0.7.38):** percentuais e horários de renovação do cartão, com uma leitura recente de `agy /usage`.
- [ ] **Histórico local de agentes (0.7.39):** agrupamento, filtros combinados e navegação por teclado.
- [ ] **Traduções do Windows (0.7.40):** Configurações, Ilha, erros e plurais em português no app instalado. A abertura a frio ficou sem medição.
- [ ] **Ditado, Anotador e persistência (0.7.42):** ditado Arara PT-BR com prévia ao vivo na pílula (e as ararinhas); o Alt insere no campo ativo com o clipboard restaurado (imagem ou arquivo copiado não vira texto vazio); Revisar no Anotador (manter, arquivar, restaurar, virar tarefa só depois de confirmar); falha de escrita não descarta gravações nem tarefas. A release saiu sem preflight em branch; o upgrade sintético MSI/NSIS passou no workflow da tag.
- [ ] **Relato do dono sobre a 0.7.42:** (1) a prévia ao vivo na pílula não apareceu; (2) o perfil Arara PT-BR não pediu download (usa o motor Whisper, `requires_whisper`): confirmar de onde vem o modelo; (3) o Alt insere de forma irregular (na 1ª vez não foi ao campo, na 2ª foi). Os itens 1 e 3 seguem abertos; o `coucou.log` mostra o tempo de cada trecho da prévia e o tempo até soltar o Alt.
- [ ] **Anotador com o modelo do ditado (0.7.43):** "Ditar ideia" com o Arara PT-BR sem o Parakeet baixado, e o cartão "Modelo de voz opcional" sumiu.
- [ ] **Ditar ideia (0.7.44):** ditar e parar uma ideia com o Arara PT-BR sem o Parakeet, e **Tentar novamente** nas gravações que falharam na 0.7.43.
- [ ] **Limpeza da placa ESP32 (0.7.53):** o código da placa saiu do app e a limpeza das chaves antigas roda uma vez na abertura; o dono limpa à parte os hooks que a placa instalou em `~/.claude`, `~/.codex` e `~/.gemini`.

## (b) J0–J7 (0.7.47): é a semana de uso da J8

Instalar a `0.7.47` ou mais nova e usar por 7 dias. Para o chat próprio da J7, atualizar e recompilar a cópia da ponte do WhatsApp pessoal (`whatsapp-pj-mcp#11`, `POST /api/self-send`, já mergeado). No fim da semana, a conversa de conferência é a [J8](ajudante/J8-conferencia.md).

- [ ] **J0, CP0:** recusa do pipe do hook a outra conta do Windows; canvases perto de 120 quadros por segundo em monitor de 120 Hz e CPU do Hub em segundo plano abaixo de 10 % de um núcleo; clique na pílula traz a janela certa com a opção ligada. Ver [J0](ajudante/J0-correcoes-upstream.md).
- [ ] **J1, CP1:** parear o número pessoal, ler conversas e áudios, rede desligada. Ver [J1](ajudante/J1-ponte-pessoal-leitura.md).
- [ ] **J2, CP2:** aprovar rascunhos no Approval Gate de verdade, com 10 ou mais conversas. Ver [J2](ajudante/J2-resposta-kanban.md).
- [ ] **J3, CP3:** limpar a caixa de verdade em lotes, com o MailCraft e a pasta Arquivo. Ver [J3](ajudante/J3-email-limpeza.md).
- [ ] **J4, CP4:** agenda unificada, eventos tirados das conversas e plano do dia. Ver [J4](ajudante/J4-agenda-plano.md).
- [ ] **J5, CP5:** Orbit em mão dupla no kanban, no resumo e na agenda. Ver [J5](ajudante/J5-orbit.md).
- [ ] **J6, CP6:** aviso de conversa esperando, cobrança de promessa e sugestões, na dose certa. Ver [J6](ajudante/J6-proativo.md).
- [ ] **J7, CP7:** avisos e pedidos no chat "Mensagem para você mesmo", respostas com número e PIN no risco alto. Ver [J7](ajudante/J7-chat-proprio.md).

## (c) J9 a J16 (0.7.48 a 0.7.53)

- [ ] **J9, CP9 (0.7.48):** resumo do dia por 3 dias; vigia de CI com o `gh` logado; CPU com 3 vigias ligados; uma rotina real com horário; cliques de risco alto toda vez; prazo de 120 s com o modelo real. Ver [J9](ajudante/J9-resumo-vigias.md), "Falta testar".
- [ ] **Ilha grande (0.7.48):** a própria ilha cresce (sem janela separada); reabrir em menos de 600 ms não a deixa pequena; abas Conversas, E-mails e Agentes; personagens novos e ações ociosas; limite do GitHub no atualizador e QR no Hub. Ver [J9](ajudante/J9-resumo-vigias.md).
- [ ] **J10, CP10 (0.7.49):** "o que tenho amanhã?"; "me lembra de pagar a conta sexta e de comprar pão" (cartão com 2 itens, nada gravado sem clique); "marca X como feita"; Virar tarefa numa promessa da página Avisos; anexo de uma nota longa. Ver [J10](ajudante/J10-tarefas-chat.md), "Falta testar".
- [ ] **J10b, CP10b (0.7.49):** Ctrl+Alt+F num navegador, em outro app e na área de trabalho; um recorte real perguntado a cada cérebro usado, inclusive se o Claude Code lê o PNG. O Ctrl+Alt+F nasce ligado desde a Fase 1.5. Ver [J10b](ajudante/J10b-contexto-tela.md).
- [ ] **Correções da 0.7.49:** Alt esquerdo no Bloco de Notas (PR #51); Desfazer da limpeza do e-mail depois de uma interrupção (PR #35); pílula do ditado com o microfone demorando a fechar (commit `a6152c7e`).
- [ ] **J11, CP11 (0.7.50) e J11.4 (kanban, na `main`, sem release):** pelo chat, "corrige o bug X no projeto Y" (cartão com projeto e texto, clique, sessão aberta na pasta certa com o pedido idêntico), com Claude Code e com Codex; a escolha do `auto` bate com as cotas da ilha; pedir pelo celular ("1") e o texto não vem cortado; a sessão delegada aparece no kanban e vai para Feito pelo hook (o vínculo ao hook é o ponto a validar); fechar a validação real da 2B.6 nos quatro CLIs. Ver [J11](ajudante/J11-delegar-codigo.md).
- [ ] **J12, CP12 (0.7.50):** revisor de PR, triagem de issue e conserta CI; publicar um comentário de verdade (clique ou Autônomo num repositório ligado), lido de volta, com aviso no chat próprio; o PR em rascunho a partir do cartão (risco alto, clique toda vez). O POST real depende da decisão da J12.0 (ver o [roadmap](../ROADMAP-FORK.md), decisões pendentes). Ver [J12](ajudante/J12-ajudantes-repositorio.md).
- [ ] **J14, CP14 (0.7.51):** ligar "Pedidos falados usam o chat" na aba Voz; "OK Coucou, volume vinte por cento" muda o volume como o chat digitado; um pedido de risco médio mostra o cartão, o Lumen avisa "Aguardando o seu clique no cartão." e dizer "sim" não aprova; "Parar" na pílula e `Ctrl+Alt+V` cortam a fala e cancelam a ferramenta; o ponto vermelho aparece com o microfone aberto. Ver [J14](ajudante/J14-voz.md). A J14.4 (20 frases, 2 vezes cada) é a decisão do dono.
- [ ] **J15, CP15 (0.7.52):** em Controle do PC ligar a chave (pede confirmação), autorizar o Bloco de Notas e a Calculadora e seguir os 5 cenários do [plano](../superpowers/plans/2026-12-06-j15-computer-use.md); fora da lista ou com a chave desligada o Lumen recusa explicando. Ver [J15](ajudante/J15-computer-use.md).
- [ ] **J16, CP16 (0.7.53):** com o Agent Browser 0.42, os 5 fluxos em sites públicos e a página maliciosa local, do [plano](../superpowers/plans/2026-12-06-j16-web.md) (todos `NOT_RUN`); `ler_pagina`, `agir_na_pagina`, `enviar_formulario` e `baixar_arquivo` com cartão e só efeito confirmado. Ver [J16](ajudante/J16-web.md).

## (d) OpenBot 01, piloto (0.7.45)

- [ ] Com o Lumen fechado, pôr `"actionCardsPilot": true` no `settings.json`, abrir e conferir no Hub a página **Cartões de ação** (três cartões de CI fictícios, link só para o GitHub, os três cenários simulados com Permitir uma vez/Negar e recibo, teclado e zoom); com a opção em `false` o Hub fica igual. Ver [OpenBot 01](openbot-01-cartoes-de-acao.md), OPENBOT01.3.

## (e) CP17 por último

- [ ] **J17, CP17:** instalação limpa, CPU e RAM, queda real e revisão das licenças (o que o dono precisa revisar). Confere tudo o que veio acima, por isso fica por último. Ver [J17](ajudante/J17-release.md), "Roteiro do dono (CP17)", e as [licenças](ajudante/J17-licencas.md).
