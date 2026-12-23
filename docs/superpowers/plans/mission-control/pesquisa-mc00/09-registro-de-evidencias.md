# 09 · Registro de evidências

**Data da consulta:** 23/12/2026. **Base do Lumen:** `a266a8e7`, branch `docs/r09-mc00`.
**Níveis:** E0 hipótese · E1 README, página ou afirmação do mantenedor · E2 código ou contrato lido · E3 teste reproduzido · E4 validado no Windows real. Termos: `PASS`, `FAIL`, `NOT_RUN`, `NOT_VERIFIED`, `N/A`.

## Fontes externas consultadas

| # | Fonte | Método | Resultado | Nível |
|---|---|---|---|---|
| F1 | https://api.github.com/repos/{owner}/{repo} (os nove) | consulta de metadados | **403 Forbidden** em todos. Não repeti. | — |
| F2 | https://github.com/emanuele-em/kanzo | página HTML | licença AGPL-3.0; descrição; afirmações de footprint (5 MB, 3 ms, Apple M4) | E1 |
| F3 | https://github.com/emanuele-em/kanzo/commits/main | página HTML | commits de 17/12/2026, último observado `c218e89` (forma curta) | E1 |
| F4 | https://raw.githubusercontent.com/emanuele-em/kanzo/main/LICENSE | arquivo de licença | AGPL-3.0, versão 3, sem termos adicionais no texto | E2 (licença) |
| F5 | https://raw.githubusercontent.com/kdlbs/kandev/main/LICENSE | arquivo de licença | AGPL-3.0, versão 3 | E2 (licença) |
| F6 | https://github.com/debba/gitdeck | página HTML | MIT; descrição; "early-stage" | E1 |
| F7 | https://github.com/BloopAI/vibe-kanban | página HTML | Apache-2.0; **README diz "sunsetting"** | E1 |
| F8 | https://github.com/kdlbs/kandev | página HTML | AGPL-3.0 (rótulo da página); multi-agente, worktrees | E1 |
| F9 | https://github.com/OrchestratorInc/agent-orchestrator | página HTML | Apache-2.0; desktop e apps móveis; CI e review devolvidos ao worker | E1 |
| F10 | https://github.com/graywrk/agent-kanban | página HTML | MIT; MCP para agentes; FastAPI, PostgreSQL, Docker | E1 |
| F11 | https://github.com/paperclipai/paperclip | página HTML | MIT; organograma, aprovações, orçamento | E1 |
| F12 | https://github.com/DanWahlin/ai-agent-board | página HTML | MIT; arrastar para "In Progress" inicia agente | E1 |
| F13 | https://github.com/XAMPPRocky/octocrab | página HTML | MIT e Apache-2.0 (arquivos LICENCE listados) | E1 |

**Observação sobre F2 e F3:** o commit `c218e89` é o último visível na página de commits no momento da consulta. Não confirmei o SHA completo nem o SHA do tip do branch por outro meio.

## Lumen (leitura local, sem compilar)

Todas as referências do pacote apontam para o SHA `a266a8e7`. Leituras feitas com `grep` e leitura de trechos. Nenhum arquivo foi alterado.

| Arquivo | Trecho | Para que serviu |
|---|---|---|
| `windows/src-tauri/src/github_conta.rs` | L1–L6, L109, L354–L371 | conta GitHub pela `gh` |
| `windows/src-tauri/src/github_drafts.rs` | L1–L2 | escrita separada |
| `windows/src-tauri/src/github.rs` | L1–L4 | interpretação de CI e review |
| `windows/src-tauri/src/github_prs.rs` | L1–L6 | PRs só leitura |
| `windows/src-tauri/src/integrations.rs` | L118–L175 | pollers e intervalos |
| `windows/src-tauri/src/delegar_quadro.rs` | L1–L16, L122–L162, L365–L375 | J11.4, fim de sessão |
| `windows/src-tauri/src/whatsapp/kanban.rs` | L43–L54 | colunas do kanban de conversas |
| `windows/src-tauri/src/tasks/model.rs` | L380–L389 | faixas de data das tarefas |
| `windows/src-tauri/src/tasks/store.rs` | L907–L917 | gravação atômica |
| `windows/src-tauri/src/action_cards.rs` | L1–L13, L451 | cartão de uso único (simulado) |
| `windows/src-tauri/src/mochi/mcp_server.rs` | L1–L6, L126–L128 | MCP loopback existente |
| `windows/src-tauri/src/orbit/mcp.rs` | L1–L9 | MCP stdio do Orbit |
| `windows/src-tauri/src/mail/mailcraft.rs` | L1–L5 | MailCraft só leitura e rascunho |
| `windows/src-tauri/src/ajudantes/publicar.rs` | L15–L16, L161 | reserva antes do POST |
| `windows/src-tauri/src/tasks/sync.rs` | L1–L5 | sync existente |
| `windows/Cargo.lock` | busca por `octocrab` e `rusqlite` | ausentes (0 ocorrências) |
| `LICENSE`, `CHANGELOG.md`, `windows/package.json`, `windows/src-tauri/tauri.conf.json` | — | licença MIT e versão 0.9.5 |
| `docs/STATE-FORK.md`, `docs/ROADMAP.md`, `docs/roadmap/R00-release.md`, `docs/roadmap/R18-mission-control.md`, `AGENTS.md` | — | estado, regras e roadmap |
| `docs/superpowers/plans/mission-control/` (briefing, MC00, MC01, fechamento, prompt) | — | escopo |

## Não feito nesta rodada

- Não cloneei nenhum dos nove repositórios.
- Não compilei nem rodei `cargo test`, `npm test`, `npx tsc`, `npm run build` ou `npm run synthetic:build`. **NOT_RUN.**
- Não executei o Lumen nem o servidor MCP. **NOT_RUN.**
- Não medi footprint, latência, CPU ou RAM de nenhum projeto. **NOT_VERIFIED** para as alegações dos mantenedores.
- Não testei corrida de reserva (`claim` concorrente) em nenhum projeto. **NOT_RUN.**
- Não li código-fonte dos nove projetos (só páginas e, em dois casos, licença). **NOT_VERIFIED.**
- Não usei subagentes nem ferramentas de outros provedores.
- Não usei a API autenticada do GitHub nem o `gh` para consultar os nove repositórios.
