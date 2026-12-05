# Ajudantes pessoais: o que aproveitar no Lumen

**Leitura feita em:** 2026-12-04. **Aproveitada em:** [etapa J — Lumen ajudante](../../roadmap/ajudante.md), decidida no [questionário de 2026-12-04](../../questionario/2026-12-04-lumen-ajudante.md).

Esta pesquisa junta os estudos que deram origem à etapa J: quatro assistentes pessoais fechados, quatro projetos abertos e o que o Coucou original (`upstream`) recebeu desde a última sincronização da fork (2026-11-13). Leitura de README e documentação; nenhum código de terceiros foi copiado.

## O padrão comum

Todos seguem a mesma ideia: **o assistente procura a pessoa quando precisa de uma decisão, prepara o trabalho e deixa o envio com ela.** Os fechados rodam numa máquina na nuvem sempre ligada; o Lumen fica local (D19).

## Assistentes fechados

| Produto | O que faz | O que entrou | Fontes |
|---|---|---|---|
| **Grok Bot** (xAI, ago/2026) | VM na nuvem sempre ligada, tarefas agendadas, conectores, aprender por demonstração, vários agentes que passam trabalho entre si | Vigias e agendamento (J9), vários ajudantes (J12), computer use (J15). Fora: nuvem, aprender por demonstração | [Vellum](https://www.vellum.ai/blog/official-grok-bot-breakdown), [MindStudio](https://www.mindstudio.ai/blog/grokbot-xai-agent-app) |
| **Dots** (OpenAI, set/2026) | Assistente sempre ligado que cria tarefas no Codex e continua conversas antigas; acesso ao PC local desligado por padrão | Delegar código (J11), ajudantes de repositório (J12) | [Flavio Copes](https://flaviocopes.com/openai-dots/), [36Kr](https://eu.36kr.com/en/p/4019234701480070) |
| **Claude Duet** (Anthropic, prévia out/2026) | Olha e-mail e agenda, prepara o trabalho e manda mensagem primeiro quando precisa de decisão | O centro da etapa: kanban (J2), pró-ativo (J6), chat próprio (J7), resumo do dia (J9) | [CNBC](https://www.cnbc.com/2026/10/21/anthropic-preview-of-claude-duet-personal-ai-agent-take-on-muse-dots.html), [DataCamp](https://www.datacamp.com/blog/claude-duet) |
| **Muse** (Meta, set/2026) | Agente pessoal; rascunha a mensagem e a pessoa envia | Regra "para outras pessoas, sempre rascunho com clique" (D3). Fora: compras | [Meta](https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/), [CNN](https://www.cnn.com/2026/09/23/tech/meta-muse-ai-agent) |

As informações de Grok Bot e Dots vêm quase todas de blogs, não de páginas oficiais.

## Projetos abertos

| Projeto | Licença | O que é | O que entrou | O que não entrou e por quê |
|---|---|---|---|---|
| [CopilotKit/OpenBot](https://github.com/CopilotKit/OpenBot) | MIT (CopilotKit Intelligence à parte) | Workspace de "colegas de IA" com computador isolado, rotinas, metas e check-ins, aprovações em 4 níveis, política Cedar | Regras das rotinas: desligar após 10 falhas, pular janela perdida (J9.3); cartões de ação (já na OpenBot 01, base da J2) | Servidor, contêineres e política no servidor: o Lumen é local e de uma pessoa |
| [elie222/rakazo](https://github.com/elie222/rakazo) | Apache-2.0 | Grok Bot auto-hospedado: rotinas por horário, e-mail ou webhook, memória geral e por bot, canais externos | Gatilhos, data de fim e histórico das rotinas (J9); "memória é contexto, não permissão" (J13); aviso expira sem ação | Canais Slack/Telegram, modo "Auto" com modelo aprovando, carteira de pagamento, VM na nuvem |
| [milind-soni/OpenMausBot](https://github.com/milind-soni/OpenMausBot) | Apache-2.0 (exceto `enterprise/`) | Mensageiro em que cada bot usa os CLIs `claude`/`codex` já logados; computer use pela árvore de acessibilidade (`cua-driver`) | CLIs com as ferramentas do Lumen por MCP (J11); agir sem tomar o mouse e chave geral "controlar este PC" (J15) | App Electron, Composio, chaves em arquivo de texto no modo servidor |
| [AFK-surf/Comma](https://github.com/AFK-surf/Comma) | AGPL-3.0 + CLA: **só ideias** | Agente em que a tarefa é o estado persistente e a conversa só a interface; "loops" que vigiam e só acordam o agente quando precisa | Vigias sem modelo de catálogo fixo (J9.2); kanban de tarefas (J2); parar após 5 resultados iguais (J9.7) | Código (licença); agente escrevendo e rodando programas; servidor; canais |

## Coucou original desde a fork (367 commits até 2026-12-04)

Quase tudo é do Mac (memória `brain`, Mochis, Coucou Cloud, Planos, onboarding, Botan e iPhone).

- **Entrou (J0):** `2a6893d3` (pipe do hook só aceita a conta do dono, ACLs, relay por SHA-256), `f23a0155` (canvases a 30/10 fps), `ffad4367` (clique na pílula abre a janela do agente). O resto entra por cherry-pick quando servir; o merge inteiro foi abandonado.
- **Entrou como ideia:** ajudantes de repositório em worktree sem rede com publicação por clique (J12), nível Autônomo (J12), canal "Mensagem para você mesmo" com escolhas numeradas (J7), resumo da manhã (J9), `brain` como referência para a J13.
- **Não entrou:** Coucou Cloud, Planos e Stripe (produto comercial do Mac); Telegram dos Mochis (canal externo); quarto do Mochi, guarda-roupa, skins e roupas (assets do Coucou não são livres, `LICENSE-ASSETS.md`); equipes com líder; Yandex Music, GNOME, Hyprland e Nix.
