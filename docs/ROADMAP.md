# Roadmap do Lumen (fork Windows do Coucou)

Atualizado em 2026-12-23. Regras do fork: [AGENTS.md](../AGENTS.md). Estado e próxima ação: [STATE-FORK.md](STATE-FORK.md).

Como usar:
1. Leia só este índice e a fatia que você vai mexer.
2. Cada fatia tem o checklist (o que falta) e o checkpoint (o aceite, com PASS ou FAIL).
3. Pendência nova entra na fatia do assunto, nunca só aqui.

## Agora

| Fatia | Resultado | Quem age | Checkpoint | Estado |
|---|---|---|---|---|
| [R00 · Release 0.9.5](roadmap/R00-release.md) | A 0.9.5 sai com a família V3 validada no Windows | dono | PENDENTE | Em andamento |

## Validar o que existe

| Fatia | Resultado | Quem age | Checkpoint | Estado |
|---|---|---|---|---|
| [R01 · Voz, ditado e Anotador em uso](roadmap/R01-voz-ditado-anotador.md) | Ditado, voz e Anotador funcionam no uso real | dono | PENDENTE | Em andamento |
| [R02 · WhatsApp e e-mail em uso](roadmap/R02-whatsapp-email.md) | WhatsApp e MailCraft funcionam no uso real | dono | PENDENTE | Em andamento |
| [R03 · Ilha, personagens e cotas](roadmap/R03-ilha-personagens-cotas.md) | Ilha grande, personagens, cotas e player funcionam como nos mockups | dono | PENDENTE | Em andamento |
| [R04 · Windows nativo, agenda e abertura](roadmap/R04-windows-nativo-agenda.md) | Abertura, notebook, botões de comando e agenda no app instalado | dono | PENDENTE | Em andamento |
| [R05 · Semana J0–J7 e a J8](roadmap/R05-semana-j0-j8.md) | A etapa J passa por sete dias de uso e pela conferência | dono | PENDENTE | Em andamento |
| [R06 · Rotinas, vigias, tarefas e delegação](roadmap/R06-rotinas-vigias-tarefas-delegacao.md) | Rotinas, vigias, tarefas e delegação funcionam no uso real | dono | PENDENTE | Em andamento |
| [R07 · Controle do PC](roadmap/R07-controle-do-pc.md) | Shift direito, atalho programável e acesso total, nessa ordem | código + dono | PENDENTE | Em andamento |
| [R08 · Navegação web e Firefox](roadmap/R08-navegacao-web-firefox.md) | O Lumen age no navegador que o dono usa | código + dono | PENDENTE | Em andamento |
| [R09 · Instalação e desempenho (CP17)](roadmap/R09-instalacao-desempenho.md) | CPU, RAM, instalação, atualização e desinstalação conferidas, por último | dono | PENDENTE | Condicional a validação de R01 a R08 |

## Destravar

| Fatia | Resultado | Quem age | Checkpoint | Estado |
|---|---|---|---|---|
| [R10 · Decisões do dono](roadmap/R10-decisoes-do-dono.md) | Cada decisão que espera o dono está tomada | dono | PENDENTE | Condicional a decisões do dono |
| [R11 · Pendências técnicas](roadmap/R11-pendencias-tecnicas.md) | Código que ficou devendo, fechado | código + dono | PENDENTE | Em andamento |

## Construir

| Fatia | Resultado | Quem age | Checkpoint | Estado |
|---|---|---|---|---|
| [R12 · Anotador: A2, A3 e A6](roadmap/R12-anotador-a2-a3-a6.md) | Busca local, vínculos e, se valer, busca semântica | código + dono | PENDENTE | Em andamento |
| [R13 · Integração Google e e-mail nativo](roadmap/R13-integracao-google-email.md) | Agenda, tarefas, Outlook e Gmail com nada enviado sem clique | código + dono | PENDENTE | Em andamento |
| [R14 · Lumen proativo](roadmap/R14-lumen-proativo.md) | Avisos com silêncio, cutucadas limitadas e controle do dono | código + dono | PENDENTE | Em andamento |
| [R15 · Chat e memória](roadmap/R15-chat-memoria.md) | Chat com data e hora, memória e ideias do LangBot, do Dot e do Duet | código + dono | PENDENTE | Em andamento |
| [R16 · Celular, Orbit, fotos e silenciar WhatsApp](roadmap/R16-celular-orbit-fotos.md) | Placa e Orbit fora de casa, fotos nas tarefas e WhatsApp silenciável | código + dono | PENDENTE | Em andamento |
| [R17 · Voz, Arara e DeskDive](roadmap/R17-voz-arara-deskdive.md) | Voz homologada no Windows instalado, por capacidade | dono | PENDENTE | Em andamento |
| [R18 · Mission Control](roadmap/R18-mission-control.md) | Triagem de PRs e issues e delegação com aceite, num piloto | código + dono | PENDENTE | Não iniciada |
| [R19 · Assistente pessoal proativo](roadmap/R19-assistente-pessoal.md) | Pauta, pesquisa, ajuda contextual e rotina no piloto integrado | código + dono | PENDENTE | Em andamento |
| [R21 · nanobot nos agentes](roadmap/R21-nanobot.md) | Na aba Agentes, o dono conversa com o nanobot e mantém sessões do Claude Code, Codex e Antigravity | código + dono | PENDENTE | Não iniciada |

## Guardado

| Fatia | Resultado | Quem age | Checkpoint | Estado |
|---|---|---|---|---|
| [R20 · Pausadas e parqueadas](roadmap/R20-pausadas-parqueadas.md) | Nada volta sem decisão do dono | decisão do dono | PENDENTE | Pausada |

## Regras

1. **Ordem dos grupos.** Agora e Validar o que existe vêm primeiro, e Destravar depois. Construir só começa depois de Validar e Destravar, na ordem que o dono escolher. Guardado só volta com decisão do dono.
2. **Sintético não substitui teste real.** `código` é o que falta programar. `teste do dono` é código pronto que falta o uso real. Nenhuma fatia fecha só com teste sintético.
3. **Como marcar PASS e FAIL.** A caixa vira `[x]` só com a evidência pedida. O checkpoint vira PASS só com todos os critérios em PASS, com versão e data. Se um critério falhar, é FAIL: o item volta ao checklist com o que falhou, e a fatia não fecha.
4. **Quem age.** `código`: falta programar. `dono`: falta o uso real ou uma decisão. `decisão`: o dono escolhe antes de seguir.

Feito e arquivado: [arquivadas/feito.md](arquivadas/feito.md).
