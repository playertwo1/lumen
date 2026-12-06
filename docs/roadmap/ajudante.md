> Parte do roadmap do fork. Índice geral: [ROADMAP-FORK.md](../ROADMAP-FORK.md). Regras gerais e das fases M: [AGENTS.md](../../AGENTS.md).

# Etapa: Lumen ajudante (J)

**Estado:** J0–J7 publicadas na 0.7.47, J9 na 0.7.48 e J10 e J10b na 0.7.49, aguardando o teste real; J11 feita na `main`, sem release; J14 (J14.1 a J14.3) feita na `main` sem release (J9, J10, J10b, J11 e J14 começaram antes do CP8 por decisão do dono). A J8 segue aberta. Atualizado em 06/12/2026.

**Objetivo:** transformar o Lumen num ajudante que toma a iniciativa. A primeira entrega (J1–J6) é um assistente das mensagens: WhatsApp pessoal e e-mail juntos, num kanban com agenda e com o Orbit, que lê, resume, lembra, cobra, limpa a caixa e sugere o que o dono nem pensaria. Se a conferência da J8 mostrar que não está ajudando, o rumo é ajustado antes da J9.

**Decisões:** [questionário de 2026-12-04](../questionario/2026-12-04-lumen-ajudante.md) (D1–D35). **Princípio:** pró-ativo desde a primeira versão; para outras pessoas, nada sai sem clique.

Este arquivo é só um índice. Para trabalhar numa fase, leia apenas o documento dela.

| Fase | Resultado | Checkpoint | Estado | Documento |
|---|---|---|---|---|
| J0 | Correções de segurança e CPU do upstream no Lumen | CP0 | Publicada na 0.7.47; aguarda teste real | [J0 — Correções do upstream](ajudante/J0-correcoes-upstream.md) |
| J1 | 2ª ponte no número pessoal; conversas e áudios lidos e guardados cifrados | CP1 | Código pronto; aguarda teste real; publicada na 0.7.47 | [J1 — Ponte pessoal e leitura](ajudante/J1-ponte-pessoal-leitura.md) |
| J2 | Kanban com "quem precisa de resposta" e rascunhos aprovados | CP2 | Código pronto (partes A e B); aguarda teste real; publicada na 0.7.47 | [J2 — Quem precisa de resposta e kanban](ajudante/J2-resposta-kanban.md) |
| J3 | E-mail no mesmo kanban e limpeza da caixa em lote | CP3 | Código pronto; aguarda teste real; publicada na 0.7.47 | [J3 — E-mail e limpeza](ajudante/J3-email-limpeza.md) |
| J4 | Agenda unificada, eventos das conversas e plano do dia | CP4 | Código pronto; aguarda teste real; publicada na 0.7.47 | [J4 — Agenda e plano do dia](ajudante/J4-agenda-plano.md) |
| J5 | Orbit em mão dupla no kanban, no resumo e na agenda | CP5 | Código pronto; aguarda teste real; publicada na 0.7.47 | [J5 — Orbit](ajudante/J5-orbit.md) |
| J6 | Avisos de conversa esperando, cobrança de promessas e sugestões | CP6 | Código pronto; aguarda teste real; publicada na 0.7.47 | [J6 — Pró-ativo](ajudante/J6-proativo.md) |
| J7 | Chat "Mensagem para você mesmo" com avisos, pedidos e PIN | CP7 | Código pronto; aguarda teste real (depende do PR da ponte `whatsapp-pj-mcp#11`); publicada na 0.7.47 | [J7 — Chat próprio](ajudante/J7-chat-proprio.md) |
| J8 | Uma semana de uso real e decisão de seguir ou ajustar | CP8 | Não iniciada | [J8 — Conferência de utilidade](ajudante/J8-conferencia.md) |
| J9 | Resumo do dia, vigias, contexto antes do compromisso e rotinas | CP9 | J9.1 a J9.9 feitas (vigias ligados às rotinas) e publicadas na 0.7.48; CP9 aguarda o teste real do dono (resumo por 3 dias, CI com `gh`, CPU com 3 vigias, rotina real com horário, cliques de passo alto, prazo de 120 s com modelo real). Começou antes do CP8 por decisão do dono em 2026-12-05 (fura a D20) | [J9 — Resumo do dia e vigias](ajudante/J9-resumo-vigias.md) |
| J10 | Assistente busca, propõe e conclui tarefas pelo chat | CP10 | J10.1 a J10.8 feitas e publicadas na 0.7.49; CP10 aguarda o teste real. Começou antes do CP8 por decisão do dono em 2026-12-06 | [J10 — Tarefas pelo chat](ajudante/J10-tarefas-chat.md) |
| J10b | Janela da frente e recorte da tela mandados ao chat | CP10b | Condicional a CP8; publicada na 0.7.49; CP10b aguarda o teste real; começou antes do CP8 por decisão do dono em 2026-12-06 | [J10b — Contexto da tela no chat](ajudante/J10b-contexto-tela.md) |
| J11 | Pedido vira sessão do Claude Code/Codex com as ferramentas do Lumen | CP11 | Condicional a CP8; feita na `main`, sem release; CP11 aguarda o teste real; começou antes do CP8 por decisão do dono em 2026-12-06; J11.4 (kanban) pendente | [J11 — Delegar código](ajudante/J11-delegar-codigo.md) |
| J12 | Revisor de PR, triagem de issue e conserta CI, com Autônomo por repositório | CP12 | J12.0 na `main`, sem release; POST real pendente do dono. J12.1, J12.2 e J12.7 na `main` (PR #59), sem release ([spec](../superpowers/specs/2026-12-06-j12-ajudantes.md) e [plano](../superpowers/plans/2026-12-06-j12-ajudantes.md)). J12.3 e J12.4 (revisor e triagem) na `main`, sem release. J12.6 (publicação de comentários com clique ou no Autônomo, lida de volta, aviso no chat próprio) e J12.5 (conserta CI com o cartão do diff) na `main` (PR #61), só código e testes, sem release; o PR em rascunho a partir do cartão do conserta CI (branch nova pela API do GitHub, clique de risco alto, token com Contents: escrita) no PR `feat/j12-5-pr-rascunho`, também só código e testes; teste real (CP12) do dono. Começou antes do CP8 por decisão do dono em 2026-12-06 (PR em rascunho pela pílula GitHub, retomando o PR #26). O resto da J12 é condicional a CP8; guarda os PRs #21 e #23 como referência | [J12 — Ajudantes de repositório](ajudante/J12-ajudantes-repositorio.md) |
| J13 | Memória por significado avaliada e, se valer, integrada | CP13 | J13.2 avaliação feita; J13.3 decidida em 2026-12-06 (busca textual melhor primeiro, consolidação só se faltar, PR #22 depois); J13.1 aguarda as 10 perguntas do dono; começou antes do CP8 por decisão do dono em 2026-12-06 | [J13 — Memória](ajudante/J13-memoria.md) |
| J14 | Pedido falado chega às ferramentas | CP14 | J14.1 a J14.3 feitas na branch `feat/j14-voz` (PR aberto), só código e testes sintéticos, sem release; J14.4 só com a spec (teste falado do dono, `NOT_RUN`); J14.5 condicional. CP14 aguarda o teste real do dono. Começou antes do CP8 por decisão do dono em 2026-12-06 ([plano](../superpowers/plans/2026-12-06-j14-voz.md)) | [J14 — Voz nas ferramentas](ajudante/J14-voz.md) |
| J15 | Operar apps pela acessibilidade, sem tomar o mouse | CP15 | Condicional a CP8 | [J15 — Computer use](ajudante/J15-computer-use.md) |
| J16 | Navegar e ler páginas em perfil isolado | CP16 | Condicional a CP8 | [J16 — Automação web](ajudante/J16-web.md) |
| J17 | Conferência final de segurança, recursos e instalação limpa | CP17 | Condicional a CP8 | [J17 — Release do ajudante](ajudante/J17-release.md) |

## Regras da etapa
- **Ritmo (D20, D26):** desenvolvimento uma fase por vez, na ordem da tabela. Cada fase termina numa release `windows-vX.Y.Z` (com o [checklist](release-checklist.md)) e a próxima começa sem esperar o teste real; o checkpoint real fica aberto até o relato do dono. A única pausa é a J8.
- **Workflow (D21):** antes de cada fase, spec e plano curtos em `docs/superpowers/`. Um subagente (Sonnet, esforço médio) implementa num branch e PR por fase; o Claude audita, roda `npx tsc --noEmit`, `npm test` e `cargo test --lib`, e faz o merge. Mudanças em `whatsapp-pj-mcp` ou `orbit-pj` vão no repositório deles, com o fluxo de lá.
- **Dados (D2, D12, D24):** conteúdo de conversas, e-mails e clientes só no armazenamento cifrado local (chave no Credential Manager) e nos provedores do cérebro; nunca no repositório, docs, fixtures, logs, registro de ferramentas ou sync. Testes só com dados sintéticos.
- **Envio e risco (D3, D4, D7, D23):** mensagem ou e-mail para outra pessoa é sempre rascunho com clique; sem clique ou em timeout, nada acontece. O risco de cada ação é o nível fixo do registro da M1, nunca decidido pelo modelo. O Autônomo publica só nos repositórios ligados (J12).
