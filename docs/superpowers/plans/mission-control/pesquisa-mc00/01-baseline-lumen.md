# 01 · Linha de base do Lumen

**Base:** branch `docs/r09-mc00`, commit `a266a8e7` (23/12/2026). Links apontam para esse SHA.

## Versão e publicação

| Fonte | O que diz | Situação |
|---|---|---|
| `windows/package.json` e `windows/src-tauri/tauri.conf.json` | versão `0.9.5` | confirmado no arquivo |
| `CHANGELOG.md` | "Windows 0.9.5 — 23 de dezembro de 2026 (validação real pendente)" | confirmado no arquivo |
| tag git local `windows-v0.9.5` | existe | confirmado com `git tag`; publicação remota **não verificada por mim** |
| `docs/roadmap/R00-release.md` | release publicada em 23/12 com a tag `windows-v0.9.5` em `f01e6274` | afirmação do próprio roadmap |
| `docs/STATE-FORK.md` | "Não publicada: push, tag e release aguardam o pedido do dono" | **contradiz** o R00 e a tag |
| briefing, seção 1 | baseline `windows-v0.8.10` (14/12) | **desatualizado** |

**Divergência D-BL1:** o STATE-FORK diz que a 0.9.5 não foi publicada; o R00 e a tag local dizem que foi. Não corrigi o documento, como o briefing pede. Fica para o dono (D7).

## Quadros e listas que já existem (três, não um)

| Nome no código | Arquivo | O que é | Observação |
|---|---|---|---|
| Tarefas (Todo) | `windows/src-tauri/src/tasks/` | lista com faixas de data (`Overdue`, `Today`, `Upcoming`, `NoDate`, `Done`) | sem estados de execução, sem dependências, sem WIP |
| Kanban das conversas | `windows/src-tauri/src/whatsapp/kanban.rs` | colunas `precisa`, `afazer`, `esperando`, `feito`, `nao` | a coluna `nao` ("Não vou") já existe e serve de base para "Não fazer agora" |
| Quadro de delegação | `windows/src-tauri/src/delegar_quadro.rs` | cartões de sessões abertas (J11.4), colunas `afazer`, `feito`, `nao` | fim de sessão leva a "Feito" |

Para o Mission Control, o briefing pede "Kanban técnico" com sete colunas. Nenhum dos três quadros acima tem essa forma. Isso é trabalho novo (MC03), não um ajuste.

## Integração GitHub

- **Autenticação:** `gh` já logada. O Lumen guarda só a preferência "usar o gh". O token vem de `gh auth token` a cada uso. ([github_conta.rs L1-L6](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/github_conta.rs#L1-L6), chamada ao `gh` em [L109](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/github_conta.rs#L109)).
- **Leitura:** `github.rs` faz interpretação pura de CI e review; os pollers estão em `integrations.rs`, com intervalos de 60 s ou 300 s e atrasos iniciais ([integrations.rs L118-L175](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/integrations.rs#L118-L175)).
- **Escrita:** `github_drafts.rs` usa `reqwest` direto na API e exige aprovação. Fica separada da leitura ([L1-L2](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/github_drafts.rs#L1-L2)).
- **PRs no Hub:** `github_prs.rs` é só leitura, e "Pedir a um agente" abre uma sessão normal ([L1-L6](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/github_prs.rs#L1-L6)).
- **Paginação e cache por conta:** **não verificado** nesta rodada. Os pontos a conferir são `github_conta.rs`, `github.rs` e `src/painel/aba-github.ts`, como o MC01 indica.
- **Octocrab:** ausente de `windows/Cargo.lock`. O cliente é `reqwest`.

## Agentes, sessões e hooks

- **Delegação de código:** o J11.4 liga a sessão ao cartão. O vínculo é conservador: só liga com um candidato único, dentro de 10 minutos, na mesma pasta ([delegar_quadro.rs L1-L16](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/delegar_quadro.rs#L1-L16)).
- **Fim de sessão:** `SessionEnd` leva o cartão ligado à sessão para "Feito". `/clear` e `resume` não encerram ([observar, L122-L152](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/delegar_quadro.rs#L122-L152); [encerrar, L154-L162](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/delegar_quadro.rs#L154-L162)).
- **Antigravity:** não manda `SessionStart`. O cartão liga no primeiro envio de prompt, e o fim é o `Stop` do turno.
- **Testes do J11.4:** existem no mesmo arquivo (módulo de testes perto de L500–L603). **Não executados nesta rodada.**
- **Teste real:** o STATE-FORK diz que está pendente. Não há validação real do J11.4 com o dono.

## MCP e reserva

- **Servidor MCP local:** existe, em `127.0.0.1:0`, com token de 32 bytes comparado em tempo constante ([mochi/mcp_server.rs L1-L6](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/mochi/mcp_server.rs#L1-L6), bind em [L126-L128](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/mochi/mcp_server.rs#L126-L128)). A lista de ferramentas vem de um registro existente. Nenhuma ferramenta de tarefa de domínio foi encontrada.
- **Cliente MCP do Orbit:** só stdio, com lista fixa de ferramentas ([orbit/mcp.rs L1-L9](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/orbit/mcp.rs#L1-L9)).
- **Cliente MCP do MailCraft:** só leitura e rascunho, nunca envio ([mail/mailcraft.rs L1-L5](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/mail/mailcraft.rs#L1-L5)).
- **Reserva:** `action_cards.rs` tem cartão de uso único sob mutex, mas a execução é simulada ([L1-L13](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/action_cards.rs#L1-L13), `claim` em [L451](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/action_cards.rs#L451)).
- **Reserva antes do envio:** `ajudantes/publicar.rs` grava a reserva do dia **antes** do POST e só devolve se o GitHub recusar de forma clara ([L15-L16](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/ajudantes/publicar.rs#L15-L16)). Padrão útil para idempotência.
- **Sincronização:** `tasks/sync.rs` já tem motor de caixa de correio com reconciliação de três vias. **Não criar um segundo sync.**

## Armazenamento e dependências

- Estado local em arquivos JSON com escrita atômica. Não há SQLite ([tasks/store.rs L907-L917](https://github.com/playertwo1/lumen/blob/a266a8e7/windows/src-tauri/src/tasks/store.rs#L907-L917)).
- Dependências relevantes: `reqwest` (rustls), `keyring` 3, `tokio`. Octocrab e rusqlite não aparecem no `Cargo.lock`.

## Licença

- `LICENSE` na raiz: **MIT**. Verificado no arquivo.

## Lacunas do baseline (o que não confirmei)

- Paginação e cache das listas do GitHub.
- Mecanismo de execução de worktree por tarefa (há `git.rs`, não li).
- Testes do J11.4 e do servidor MCP (não rodei).
- Medidas de CPU, RAM e instalação no Windows real.
- Estado real do J12 (revisão de PR e triagem): o STATE diz "publicado, teste real pendente". Não verifiquei o código dele.
