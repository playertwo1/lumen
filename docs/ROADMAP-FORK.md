# Roadmap do Lumen (fork Windows do Coucou)

Atualizado em 2026-12-07. Este arquivo é só o índice, na ordem de execução: diz onde cada etapa está, o estado real e o que falta. O detalhe (caixas, checkpoints e evidências) fica no arquivo de cada etapa. Regras: [AGENTS.md](../AGENTS.md). Estado e próxima ação: [STATE-FORK.md](STATE-FORK.md). Última release: `windows-v0.7.53`; na `main`, sem release: J11.4 (kanban, PR #82) e o painel com as conversas e e-mails não lidos (PR #83).

## 1. Agora — validação real do que já saiu

Tudo da etapa J (J0 a J17) foi construído e publicado, e falta o uso real do dono. Uma lista só, em ordem: [validação real](roadmap/validacao-real.md). Os arquivos de cada fase guardam o checkpoint e o roteiro.

| Item | Estado real | O que falta |
|---|---|---|
| (a) Base já em uso: [L8](roadmap/l8-ajustes-uso-real.md), ditado e Anotador (0.7.42–0.7.44), [M2](roadmap/m2-windows-nativo.md), [M2b](roadmap/m2b-botoes-de-comando.md), MailCraft e WhatsApp na ilha, cotas e avisos, Google Agenda | Implementadas e publicadas (0.7.12 a 0.7.44) | Teste real do dono, incluindo os 3 casos de borda da M2 |
| (b) [J0–J7](roadmap/ajudante.md) | Publicadas na 0.7.47 | Teste real; é a semana de uso da J8 |
| (c) [J9](roadmap/ajudante/J9-resumo-vigias.md), [J10](roadmap/ajudante/J10-tarefas-chat.md), [J10b](roadmap/ajudante/J10b-contexto-tela.md), [J11](roadmap/ajudante/J11-delegar-codigo.md), [J12](roadmap/ajudante/J12-ajudantes-repositorio.md), [J14](roadmap/ajudante/J14-voz.md), [J15](roadmap/ajudante/J15-computer-use.md), [J16](roadmap/ajudante/J16-web.md) | Publicadas da 0.7.48 à 0.7.53 (J11.4 na `main`, sem release) | Teste real de cada CP |
| (d) [OpenBot 01 — piloto](roadmap/openbot-01-cartoes-de-acao.md) | Publicado na 0.7.45, atrás de flag desligada | Teste real do piloto |
| (e) [J17 — Release do ajudante](roadmap/ajudante/J17-release.md); anexo: [licenças](roadmap/ajudante/J17-licencas.md) | Parte automatizável na 0.7.53 | CP17 por último: instalação limpa, CPU e RAM, licenças |

## 2. Depois — J8, conferência de utilidade

| Item | Estado real | O que falta |
|---|---|---|
| [J8 — Conferência de utilidade](roadmap/ajudante/J8-conferencia.md) | Não iniciada; já não bloqueia nada | No fim da semana de teste da J0–J7, a conversa de conferência; o resultado pode ajustar qualquer fase depois |

## 3. Decisões pendentes do dono

| Decisão | Onde | O que falta |
|---|---|---|
| J12.0, POST real de PR em rascunho | [J12](roadmap/ajudante/J12-ajudantes-repositorio.md) | Token com Pull requests e Contents: escrita |
| J13.1 (10 perguntas reais) e J13.3 | [J13](roadmap/ajudante/J13-memoria.md) | Dono anota as falhas; a J13.3 foi decidida em 2026-12-06 |
| J16, visita a domínio fora da lista | [J16](roadmap/ajudante/J16-web.md) | Hoje é recusada; decidir se vira cartão de visita única |
| J14.4 (teste falado) e J14.5 (condicional) | [J14](roadmap/ajudante/J14-voz.md) | 20 frases, 2 vezes cada; a J14.5 só se a taxa ficar abaixo do mínimo |
| Anotador A2 a A6 (A4 e A5 fora do plano) | [Anotador](roadmap/anotador-inbox-busca.md) | Re-escopo e escolha do que seguir |

## 4. Próximo trabalho novo

Só depois de 1 a 3, e o dono escolhe.

| Etapa | Estado | Resumo |
|---|---|---|
| [Integração Google](superpowers/specs/2026-11-29-google-agenda-tasks-bento.md) | Definição fechada em 2026-11-29; implementação pendente | Integração Google e revisão de conflitos, validadas com a Segunda Mente. A parte do Bento foi descartada em 2026-12-07. |
| [L6.5 — Fotos nas tarefas](roadmap/l6-5-fotos-tarefas.md) | A fazer; depende do contrato v1.1 da Segunda Mente | Levar ao Lumen as fotos que as tarefas ganharam no celular, sem perder anexos desconhecidos. |
| [Anotador A2 — busca local](roadmap/anotador-inbox-busca.md) | Não iniciada | Busca com filtros e trechos, offline, que abre a origem. |

## 5. Pausadas (D-053)

Só voltam com decisão do dono.

| Etapa | Resumo |
|---|---|
| [Fase 0 — Validar o que já existe](roadmap/fase-0-validacao.md) | Validação real dos recursos do upstream 0.6 no Windows; faltam os registros por cenário. |
| [Fase 1 — Recursos do Mac](roadmap/fase-1-recursos-mac.md) | Arrastar sobre janela, anexar janela da frente, captura de tela, "sente o PC". |
| [Fase 2 — Melhorias do Windows](roadmap/fase-2-melhorias-windows.md) | Notificações nativas, modo jogo, custo por sessão, pílula do Git, aba do terminal, histórico, lançador, vigia de builds e outras. |
| [Fase 2B — Paridade entre agentes](roadmap/fase-2b-paridade-agentes.md) | Claude, Codex, Antigravity e Hermes com as mesmas funções; herdr e Orca como ambientes. |
| [Fase 2C — Pílulas e posição livre](roadmap/fase-2c-pilulas-posicao.md) | Escolher pílulas visíveis, Grok Bot como agente e arrastar a ilha no topo. |

## 6. Parqueado e release

- [Parqueado](roadmap/parqueado.md): ideias que só voltam com escopo e decisão do dono, e o que foi rejeitado.
- [Checklist de release](roadmap/release-checklist.md): passos para publicar uma versão Windows, só com pedido explícito.

A etapa J ([índice](roadmap/ajudante.md)) vem do [questionário de 2026-12-04](questionario/2026-12-04-lumen-ajudante.md) (D5 e D33) e substitui as antigas M3 a M10: M4, M5, M6, M9 (só memória) e M10 viraram J14, J15, J16, J13 e J17; a M8 foi absorvida pela J9; M3 e M7 saíram dos planos. Origem das fases M: [questionário de 2026-11-09](questionario/2026-11-09-mochi-assistant-roadmap.md).

## 7. Concluídas e arquivadas — `docs/arquivadas/etapas/`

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
