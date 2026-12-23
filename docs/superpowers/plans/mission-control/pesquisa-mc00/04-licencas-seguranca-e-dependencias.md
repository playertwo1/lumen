# 04 · Licenças, segurança e dependências

## Licenças

| Projeto | Licença | Como foi verificada | O que significa para o Lumen |
|---|---|---|---|
| Lumen | MIT | `LICENSE` lido | base do projeto |
| R01 Kanzo | AGPL-3.0 | arquivo LICENSE lido (F4) | **não copiar código**; só conceito |
| R02 Gitdeck | MIT | rótulo da página (F6) | conceito; código só após ler o arquivo |
| R03 Vibe Kanban | Apache-2.0 | rótulo da página (F7) | em descontinuação; não usar |
| R04 Kandev | AGPL-3.0 | arquivo LICENSE lido (F5) | **não copiar código**; só conceito |
| R05 Agent Orchestrator | Apache-2.0 | rótulo da página (F9) | se algum dia copiar, precisa do aviso (NOTICE) |
| R06 Agent Kanban | MIT | rótulo da página (F10) | conceito |
| R07 Paperclip | MIT | rótulo e rodapé (F11) | conceito |
| R08 AI Agent Board | MIT | rótulo da página (F12) | conceito |
| R09 Octocrab | MIT e Apache-2.0 | arquivos listados (F13) | só se entrar como dependência (não recomendado agora) |

**Regra:** para qualquer item MIT ou Apache-2.0 com **código** copiado, abrir o arquivo de licença e o NOTICE antes. **Não verificado** para os itens marcados como "rótulo da página".

**AGPL-3.0:** qualquer incorporação de código de Kanzo ou Kandev exigiria revisão específica de licença, e o Lumen é MIT. Por isso, a recomendação é implementar um desenho independente.

## Dependências

- **Lumen hoje:** `reqwest` (rustls), `keyring` 3, `tokio`. Sem SQLite. Sem octocrab. ([Cargo.toml](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/Cargo.toml))
- **Octocrab:** traria árvore de dependências própria e features de TLS e JWT. **Não avaliadas** (MSRV, auditoria). Recomendação: não adotar no MVP.
- **Motores de tarefa (Kanzo, Agent Kanban):** exigem SQLite ou PostgreSQL e, no segundo caso, Docker. Contra o briefing.
- **Stacks externas (Node, Python, FastAPI):** não entram no Lumen. Seriam uma segunda plataforma.

## Segurança (riscos concretos observados)

| Risco | Onde aparece | Mitigação no Lumen |
|---|---|---|
| Token guardado no backend de outro app | Gitdeck (Node) | Lumen pega o token com `gh auth token` a cada uso e não grava |
| Token bearer por agente, sem expiração conhecida | Agent Kanban | **não verificado**; exige política de expiração e revogação se o MCP sair do desenho |
| Arrastar cartão inicia agente | AI Agent Board | proibido pelo briefing; exige botão de delegação |
| Telemetria opcional | Agent Orchestrator, Kandev (sem telemetria declarada) | Lumen não tem telemetria; regra do AGENTS.md |
| Conteúdo de PR tratado como instrução | todos | briefing seção 4.11: PR, issue e CI são **dado**, não ordem |
| Servidor MCP exposto na rede | não observado nos nove | o Lumen já escuta só em `127.0.0.1` com token |
| Projeto em descontinuação | Vibe Kanban | não adotar |

## Ferramentas e supply chain

- Nenhum plugin externo foi instalado nesta rodada.
- Nenhum script externo foi executado.
- Nenhum download foi feito.
