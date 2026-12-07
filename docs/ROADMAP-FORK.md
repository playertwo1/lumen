# Roadmap do Lumen (fork Windows do Coucou)

Atualizado em 2026-12-05. Este arquivo é só o índice: diz onde cada etapa está e o que ela faz ou fez. O detalhe (caixas, checkpoints e evidências) fica no arquivo de cada etapa. Regras: [AGENTS.md](../AGENTS.md). Estado e pendências: [STATE-FORK.md](STATE-FORK.md).

## Abertas e a fazer — `docs/roadmap/`

Em ordem de execução. Uma etapa por vez; etapas pausadas só voltam com decisão do dono.

| Ordem | Etapa | Estado | Resumo |
|---:|---|---|---|
| 1 | [J — Lumen ajudante](roadmap/ajudante.md) | **Da vez** (J0). Decidida no [questionário de 2026-12-04](questionario/2026-12-04-lumen-ajudante.md) | Assistente das mensagens (WhatsApp pessoal e e-mail num kanban com agenda e Orbit, pró-ativo), chat "Mensagem para você mesmo", conferência de utilidade, resumo do dia e vigias, tarefas pelo chat, delegar código, ajudantes de repositório com Autônomo, memória, voz, computer use, web e release. Substitui as antigas M3–M10. |
| — | [L8 — Ajustes do uso real](roadmap/l8-ajustes-uso-real.md) | Implementada na `0.7.12`; só falta o teste real do dono (D18) | Corrige o que incomodou no uso das 0.7.8–0.7.10: ditado "segure uma tecla", mãos livres, Anotador → Tarefa, escolha do motor da limpeza, Orca em Agentes e Abas ativas, WhatsApp pela ponte do Orbit (só leitura). |
| — | [M2 — Controle nativo do Windows](roadmap/m2-windows-nativo.md) | Implementada (`0.7.14`–`0.7.17`); faltam 3 casos de borda no teste real (D18) | Volume, brilho, apps, janelas, mídia e energia por APIs nativas, sem PowerShell montado por texto. |
| — | [M2b — Botões de comando](roadmap/m2b-botoes-de-comando.md) | Implementada (`0.7.19`, `0.7.22`); só falta o teste real do dono (D18) | Barra de botões próprios, no estilo do ditado mas com outra escolha, que dispara comandos do assistente com um clique, sem abrir o chat. |
| — | [L6.5 — Fotos nas tarefas](roadmap/l6-5-fotos-tarefas.md) | A fazer depois; depende do contrato v1.1 da Segunda Mente | Levar ao Lumen as fotos que as tarefas ganharam no celular, sem perder anexos desconhecidos. |
| — | [OpenBot 01 — Cartões de ação com prévia e recibo](roadmap/openbot-01-cartoes-de-acao.md) | Primeira rodada implementada em PR (2026-12-04), atrás de flag desligada; validação real pendente | Cartão de CI em leitura (fixture sintética) e ação simulada com selo Simulação, Permitir uma vez/Negar e recibo; Rust dono do cartão. Sem rede, sem execução real. |
| — | [Fase 0 — Validar o que já existe](roadmap/fase-0-validacao.md) | Pausada (D-053) | Validação real dos recursos do upstream 0.6 no Windows; faltam os registros por cenário. |
| — | [Fase 1 — Recursos do Mac](roadmap/fase-1-recursos-mac.md) | Pausada (D-053) | Trazer recursos do Mac: arrastar sobre janela, anexar janela da frente, captura de tela, "sente o PC". |
| — | [Fase 2 — Melhorias do Windows](roadmap/fase-2-melhorias-windows.md) | Pausada (D-053) | Notificações nativas, modo jogo, custo por sessão, pílula do Git, aba do terminal, histórico, lançador, vigia de builds e outras. |
| — | [Fase 2B — Paridade entre agentes](roadmap/fase-2b-paridade-agentes.md) | Pausada (D-053) | Claude, Codex, Antigravity e Hermes com as mesmas funções; herdr e Orca como ambientes. |
| — | [Fase 2C — Pílulas e posição livre](roadmap/fase-2c-pilulas-posicao.md) | Pausada (D-053) | Escolher pílulas visíveis, Grok Bot como agente e arrastar a ilha no topo. |
| — | [Parqueado](roadmap/parqueado.md) | Sem escopo | Ideias que só voltam com escopo e decisão do dono (Segunda Mente no Windows, ponte Notetaker → Drive, conectores, rotina por demonstração, ideias do MyBrain, do Speakr e do Leon) e o que foi rejeitado. |
| — | [Checklist de release](roadmap/release-checklist.md) | Procedimento | Passos para publicar uma versão Windows, só com pedido explícito. |

Desde 2026-12-05 a sequência do assistente é a etapa J (D5 e D33 do [questionário](questionario/2026-12-04-lumen-ajudante.md)): as antigas M4, M5, M6, M9 (só memória) e M10 viraram J14, J15, J16, J13 e J17; a M8 foi absorvida pela J9; M3 e M7 saíram dos planos. L8, M2, M2b e OpenBot 01 seguem abertas só para o teste real do dono (D18). Origem das fases M: [questionário de 2026-11-09](questionario/2026-11-09-mochi-assistant-roadmap.md).

## Definições concluídas com implementação pendente

| Definição | Fechada em | Próxima etapa |
|---|---|---|
| [Integração Google e histórico de sessões do Bento](superpowers/specs/2026-11-29-google-agenda-tasks-bento.md) | 2026-11-29 | Implementar a integração Google e a revisão de conflitos. Validar com a Segunda Mente. A parte do Bento (histórico por sessão) foi descartada em 2026-12-07, quando a placa saiu do Lumen. |

## Concluídas e arquivadas — `docs/arquivadas/etapas/`

| Etapa | Fechada em | Resumo do que fez |
|---|---|---|
| [L0 — Fechar o que estava quase pronto](arquivadas/etapas/l0-fechar-quase-pronto.md) | 2026-11-13 | Inventário das fases 0, 1 e 2: fechou o que tinha evidência e pausou o resto (D-053). |
| [L1 — Renomear para Lumen](arquivadas/etapas/l1-renomear-lumen.md) | 2026-11-15 | Nome, identifier e migração do Coucou para o Lumen; personagens originais por agente em Canvas; ícone cristal (até a `0.7.13`). |
| [L2 — Login do ChatGPT](arquivadas/etapas/l2-login-chatgpt.md) | 2026-11-14 | Sign in with ChatGPT (PKCE) e chat pelo plano ChatGPT, sem chave paga. |
| [L3 — Anotador](arquivadas/etapas/l3-anotador.md) | 2026-11-15 | Notas por voz ou texto, resumo e comentários das personas sem duplicar. |
| [L4 — Tarefas](arquivadas/etapas/l4-tarefas.md) | 2026-11-15 | Lista de tarefas no Hub, captura por voz e atalho com confirmação, avisos Toast com Adiar/Concluir. |
| [L5 — E-mail pessoal](arquivadas/etapas/l5-email-pessoal.md) | 2026-11-15 | MailCraft resume a caixa e prepara rascunho, nunca envia; Outlook clássico como opção. |
| [L6 — Sync com a Segunda Mente](arquivadas/etapas/l6-sync-segunda-mente.md) | 2026-11-15 | Caixa de correio no Worker, pareamento QR, cifra ponta a ponta e sync de tarefas com o celular. |
| [L7 — Google](arquivadas/etapas/l7-google.md) | 2026-11-15 | Login Google, backup semanal no Drive com restauração verificada e eventos no Calendar com confirmação. |
| [L9](arquivadas/etapas/l9-placa-esp32.md), [L10](arquivadas/etapas/l10-placa-mqtt.md) e [L11](arquivadas/etapas/l11-agentes-vibepulse.md) — Placa ESP32 | 2026-12-05 | Dispensadas pelo dono, sem prova real (D18 do questionário de 2026-12-04). Em 2026-12-07 o dono decidiu não usar a placa e o código dela (ponte, MQTT, relay, hooks da placa e configurações) foi removido do app Windows; specs e planos foram para `arquivadas/superpowers/`. O Google Agenda e a leitura de cota dos agentes ficaram. |
| [M3 — Obsidian](arquivadas/etapas/m3-obsidian.md) e [M7 — Android](arquivadas/etapas/m7-android.md) | 2026-12-05 | Retiradas dos planos (D6); ver o parqueado. |
| [M8 — Rotinas](arquivadas/etapas/m8-rotinas.md) | 2026-12-05 | Absorvida pela J9. |
| [M1 — Fundação do assistente](arquivadas/etapas/m1-fundacao.md) | 2026-11-17 | Pedido → cérebro → ferramenta → resultado com o `ping`: registro de ferramentas, permissões por risco, cartão de confirmação, registro local, servidor MCP local e pausa rápida. Parte do teste real dispensada pelo dono. |
| [M0 — Descoberta e licenças](arquivadas/etapas/m0-descoberta.md) | 2026-11-15 | Licenças, cérebro por provedor e provas de conceito do assistente, sem código de produto. |
| [Fase 3 — Identidade própria](arquivadas/etapas/fase-3-identidade.md) | 2026-11-13 | Decidida e absorvida pela L1. |
| [0.4 — Hook do Claude Code e Terminal](arquivadas/etapas/fase-0-4-hook-claude-terminal.md) | 2026-11-09 | Permitir, Negar e sem clique validados na ilha, com o foco da aba certa. |
| [1.2 — Arquivo → rascunho no Outlook](arquivadas/etapas/fase-1-2-rascunho-outlook.md) | 2026-11-11 | Soltar arquivo abre rascunho no Outlook clássico com anexo, sem enviar. |
| [1.3 e 1.4 — Cripto e Cal.com](arquivadas/etapas/fase-1-3-e-1-4-descartadas.md) | 2026-11-11 | Descartadas pelo dono. |

Também em `docs/arquivadas/`: o [STATE antigo](arquivadas/state/state-ate-2026-11-17.md), o [registro de releases](arquivadas/releases/releases-windows.md), a [decisão do ícone cristal](arquivadas/decisoes/2026-11-16-icone-cristal-lumen.md), as [pesquisas](arquivadas/pesquisas/) já aproveitadas e as [specs e planos](arquivadas/superpowers/) das etapas concluídas.
