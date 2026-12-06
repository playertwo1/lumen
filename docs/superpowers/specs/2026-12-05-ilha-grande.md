# Ilha grande (o modo grande da ilha, no lugar da janela do painel)

**Pedido do dono (2026-12-05):** o mesmo corpo preto da ilha cresce a partir da borda superior do monitor, sem janela separada, barra de título nem popup, com o personagem do Lumen à esquerda, os quatro personagens à direita em duas linhas e três abas (Conversas, E-mails, Agentes). Referências aprovadas: `design/captures/17_ilha_grande*.png` e o GIF de movimento. **Substitui** a janela do [painel grande](2026-12-05-painel-grande.md) (PR #43): os dados, as telas e as regras de segurança daquela spec continuam; muda só o contêiner.

## Como a ilha cresce

- Clique no personagem da ilha **aberta** (ou o Esc, ou outro clique no personagem) alterna entre a ilha de sempre e a grande. O clique que só abre a ilha, a ilha fechada e o modo compacto não mudam.
- Tamanho: 70 % da largura e 63 % da altura do **monitor da ilha** (`island::big_size`, em px lógicos, a partir do tamanho físico e da escala dele; mínimo 640 × 360, nunca além do monitor). Em 1920 × 1080: 1344 × 680. A 125 % (monitor lógico 1536 × 864): 1075 × 544. A 150 % (1280 × 720): 896 × 454.
- A janela da ilha é a mesma. Enquanto a ilha grande está aberta ela ganha o tamanho da forma mais uma margem (80 px na largura e 40 px embaixo, para a sombra) e fica colada ao topo do monitor, centralizada (`apply_geometry` com o canto `top`). Fora da forma o clique atravessa (a forma é enviada ao vigia do cursor, como sempre).
- Forma: cantos superiores retos (a borda de cima fica colada à tela), inferiores com raio 40.
- Movimento: abertura curta (mola de 0,36 s, sem passar do alvo), ancorada no topo; o conteúdo aparece perto do fim (a transição das telas da ilha, 0,16 s de atraso). Fechar (clique no personagem ou Esc) encolhe direto até o notch compacto, como no GIF; 600 ms depois a janela volta ao tamanho de sempre. Com `prefers-reduced-motion` o tamanho muda sem animação e o conteúdo só faz um fade curto.
- Mudar de monitor ou de escala com a ilha grande aberta: `screen-changed` pede o tamanho de novo e a forma se reajusta.
- Pedido de permissão que chega com a ilha grande aberta: o cartão da ilha assume o lugar, como sempre; a decisão tomada na ilha grande **não** fecha a ilha grande.

## O que saiu da janela antiga

A janela `painel`, `painel.html`, `src/painel/main.ts`, `src/island/painel.ts`, os comandos `painel_toggle/close/shown`, `painel_agentes*` (o retrato dos agentes ia por evento ao Rust), o evento `painel-visible` e a entrada `painel` da capability `default`. Os dados das abas continuam vindo dos mesmos comandos de leitura, agora chamados pela ilha.

## Abas

Abre em **Conversas**. Setas trocam de aba; Tab percorre abas, pílulas e listas; o resto da ilha fica fora do teclado enquanto a grande está aberta. O foco do teclado se vê.

1. **Conversas.** Lista do WhatsApp à esquerda (quadro da J2, colunas abertas), mensagens da conversa à direita (últimas 50 da cópia cifrada da J1, mais "e mais N mensagens"), resumo do cartão e, havendo rascunho do Lumen, o cartão **Resposta sugerida** com **Aprovar**. Aprovar é o `aprovar::click` da J2.4: cria o rascunho na ponte e abre o Approval Gate; nada é enviado daqui. Desligado: a frase que diz onde ligar.
2. **E-mails.** Remetente e assunto à esquerda, corpo à direita (`mailcraft::message_detail`). Ações: **Excluir** (dois cliques, como no Hub: o primeiro arma "Excluir?", o segundo move para Excluídos e oferece **Desfazer**, o `mail_act` existente), **Abrir** e **Responder em rascunho** (o `mail_open` com `reply`, que prepara o rascunho no MailCraft; nada é enviado). **Resumir caixa** (`mail_summarize_inbox`) e **Fazer triagem** (`mail_classify`) trocam o lado direito dentro da própria ilha: o resumo mostra Prioridades, Pendências e Avisos (seções `##` do texto do MailCraft); a triagem mostra os filtros Todas, Importantes e Revisar, o rótulo (Importante, Revisar, Manter, Apagar), o motivo e Abrir/Excluir por mensagem. **A triagem só recomenda**: nenhuma ação roda sem clique, e Excluir segue os dois cliques.
3. **Agentes.** Sessões que a ilha já conhece (Claude Code, Codex, Gemini etc.; serviços e IAs de chat ficam de fora), com o estado **escrito** além da cor: Trabalhando, Aguardando, Terminou (e Erro/Parado). Quem espera vem primeiro. Em andamento: a atividade (os últimos passos que a ilha guarda). Permissão pendente: cartão com **Negar** e **Aprovar** que chamam o mesmo `decide` do cartão da ilha (`aprovar::click` no Rust), com o guarda de 600 ms contra clique acidental; pergunta do agente, fila e ferramentas do Lumen só têm **Ver o cartão** (a resposta é no cartão da ilha). Concluída: o resultado (a última mensagem do agente) e os passos. **Abrir** usa o `open_session`.

## De onde vem cada dado

| Aba | Dado | Fonte |
|---|---|---|
| Conversas | cartões, resumo, rascunho | `painel_board` → `whatsapp::kanban::board()` |
| Conversas | mensagens | `painel_messages` → `pessoal::with_store` (somente leitura) |
| E-mails | cartões, estado | `painel_board`, `painel_mail_state` |
| E-mails | corpo, Responder, Abrir, Excluir, Desfazer | `painel_mail_detail/reply/open/delete/desfazer` (chamam `mail_open` e `mail_act`) |
| E-mails | resumo e triagem | `mail_summarize_inbox`, `mail_classify` (os do Hub) |
| Agentes | sessões, atividade, resultado | o `State` da ilha (`tasks`, `steps`, `finalLine`, `pendingApproval`), sem comando novo |

## Desempenho e privacidade

- Ilha escondida ou grande fechada: nenhum timer e nenhum texto de conversa ou e-mail na página. Aberta, lê tudo uma vez e liga **um** timer de 20 s (WhatsApp e e-mail não têm evento); ao fechar, desliga e esquece. Agentes por evento do `State`.
- Todo comando do painel confere o rótulo da janela (`island`); um teste varre os arquivos. Texto de conversa e e-mail só entra na tela como texto, nunca em log, arquivo ou HTML. Sem dependência nova.
- Frases novas só em pt-BR (`extra.json`, `PT_BR_ONLY` em `i18n.rs` e em `tests/i18n.test.mjs`).

## Dependências registradas (sem simular)

- **Horário nas atividades e "Concluída às HH:MM"** (nas capturas): a ilha não guarda a hora de cada passo nem a de término; mostrar exigiria o hook registrar o horário, o que é mudança de contrato do hook e fica fora. Mostramos os passos sem hora.
- **"Responder" e "Responder em rascunho" são o mesmo fluxo hoje** (J3.2: preparar rascunho de resposta, sem enviar). Há um botão só, **Responder em rascunho**. Um "Responder" que escreve o texto é decisão futura, depois da conferência da J8.
- **Lista de conversas com a última mensagem** (como na captura): a lista mostra o resumo do cartão da J2; sem resumo, a hora da última mensagem.
- **J8 (7 dias de uso real) e J9+** seguem fechadas; esta mudança só troca o contêiner da 0.7.48 e não abre nada novo da etapa J.
- Os nomes, horários e textos das capturas são fictícios; nenhum dado de exemplo entra no app.

## Testes e aceite

- Rust: `big_size` (1080p, 4K a 150 %, laptop a 125 %, monitor pequeno, escala inválida), ancoragem no topo (origem negativa e barra de tarefas), recusa de outra janela, mensagens da conversa, esquecer o que foi excluído.
- TS (`tests/painel.test.mjs`): tamanho, projeção das sessões (agentes declarados entram, serviços não), estados escritos, resumo/triagem, montagem das abas, Aprovar com token, Excluir em dois cliques, Desfazer, guarda de cliques da permissão, pergunta sem Aprovar, teclado, Esc, sem timer escondido.
- No navegador (vite com dados falsos, `windows/dev/painel-preview.html`): as sete capturas lado a lado com as referências, Tab/Shift+Tab/Esc, troca de abas, clique no personagem, retorno ao compacto, movimento reduzido e 125 % / 150 %.
- Só o app real confirma: o crescimento e o encaixe da janela em cada monitor e escala (inclusive vários monitores), o clique atravessando fora da forma, o foco real do teclado, os dados reais (WhatsApp, MailCraft, hooks), Aprovar/Negar de verdade e Excluir no MailCraft.

## Rollback

O comportamento antigo (janela separada) está na `0.7.48`. Reverter o PR devolve a janela; não há migração de dados.
