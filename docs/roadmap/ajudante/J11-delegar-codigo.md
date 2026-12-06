# J11 — Delegar código

**Estado:** feita na `main` (PR #56), sem release; risco médio com "sempre permitir" mantido pelo dono em 2026-12-06; J11.1, J11.2, J11.3, J11.5 e J11.6 feitas com testes sintéticos e J11.4 (kanban) pendente. O CP11 aguarda o teste real. Começou antes do CP8 por decisão do dono em 2026-12-06. **Checkpoint:** CP11. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** um pedido pelo chat, pela voz ou pelo chat próprio ("corrige o bug X no lumen") abre uma sessão do Claude Code ou do Codex na pasta certa com o pedido, e esses CLIs podem usar as ferramentas do Lumen pelo servidor MCP local, com as mesmas regras de risco. Ideia do Dots e do OpenMausBot.

> **Decisão do dono (2026-12-06):** a J11 começa antes do registro do CP8, como a J9, a J10 e a J10b. A J8 continua aberta.
>
> Spec em [2026-12-06-j11-delegar-codigo.md](../../superpowers/specs/2026-12-06-j11-delegar-codigo.md) e plano em [2026-12-06-j11-delegar-codigo.md](../../superpowers/plans/2026-12-06-j11-delegar-codigo.md). A ferramenta só aparece no chat do Lumen (capacidade própria), nunca no MCP dos agentes nem nas rotinas.

**Pré-requisito:** CP8 com decisão "seguir" (dispensado para a J11 pelo dono em 2026-12-06, ver o Estado).

## Subfases
- [x] **J11.1** Ferramenta `delegar_codigo` (risco médio) que reaproveita o início de sessão pela ilha que já existe (`launch.rs`, `claude_code.rs`): projeto da lista de pastas das sessões, texto do pedido como argumento, nunca montado em shell. (D15) *Feito (código e testes sintéticos, 2026-12-06; teste real pendente): `delegar.rs`, risco médio fixo no registro. A ilha manda a lista de projetos ao Rust, que a revalida; projeto fora dela, com nome repetido ou por caminho que sobe é recusado. Pedido que começa com `-`, `/`, `!` ou `#` é recusado (viraria opção, comando, shell ou memória no CLI).*
- [x] **J11.2** Agente escolhido pela cota (Claude Code ou Codex), como nos ajudantes. (D9) *Feito (código e testes sintéticos, 2026-12-06; teste real pendente): `auto` escolhe o de mais folga entre 5 h e semana, com empate abaixo de 5 pontos e padrão Claude Code quando falta leitura (uma janela, leitura velha, sem o relay); `claude` ou `codex` no pedido furam a cota. Lê a foto que o app já guarda, sem processo novo. O cartão mostra a escolha e a execução abre o mesmo agente.*
- [x] **J11.3** O servidor MCP local da M1 (`mochi/mcp_server.rs`) expõe ao CLI as ferramentas do Lumen; toda chamada passa pelo registro, risco e clique do Lumen. (D15) *Feito (teste sintético, 2026-12-06): o servidor já passava por `invoke_tool`; o teste `tools_call_asks_for_a_click_only_where_the_registry_risk_asks` prova baixo direto, médio um clique na primeira vez e alto um clique cada vez, e que o `delegar_codigo` não aparece ao CLI.*
- [ ] **J11.4** A sessão aberta aparece no kanban (Em andamento) e o fim dela vira cartão (Feito), pelo hook que já existe. *Pendente: o desenho está na spec (tipo de cartão `sessao`, fim pelo hook), mas mexe no quadro e na página do Hub e o vínculo entre a sessão aberta e o `session_id` do hook precisa do teste real.*
- [x] **J11.5** Pedido vindo do chat próprio mostra o projeto e o texto antes de abrir (clique ou "1"). *Feito (código e testes sintéticos, 2026-12-06; teste real pendente): o cartão de clique traz o agente, o nome do projeto e o texto inteiro; o chat próprio recebe o mesmo cartão sem cortar o texto (limite de 700 caracteres no resumo, contra 160 das outras ferramentas), e o "1" vale como clique no médio. Hoje o chat próprio não manda texto livre ao modelo, então o pedido nasce no chat do Lumen.*
- [x] **J11.6** `delegar_codigo` usa o mesmo `launch_session(folder, prompt, agent)` da Nova sessão com escolha do agente ([Fase 2B.6](../fase-2b-paridade-agentes.md), sintético aprovado na 0.6.7). (Fase 2B.6, D35) *Feito (testes sintéticos, 2026-12-06): a ferramenta chama o mesmo `launch_session`; o teste de `launch.rs` mostra o pedido hostil chegando ao `Command` como um argumento só, sem shell.*
  - [ ] Fechar aqui a validação real da 2B.6 (Claude Code, Codex, Antigravity e Hermes), ver o aceite.

## Aceite (CP11)
- [x] Testes: pedido com aspas, ponto e vírgula, `&`, `|`, `%VAR%`, `$(...)` e quebra de linha chega intacto como argumento (nenhuma injeção de shell); projeto fora da lista é recusado; ferramenta do Lumen chamada pelo CLI pede clique quando o risco pede. **Feito** (`cargo test --lib`: `launch.rs`, `delegar.rs`, `mcp_server.rs`). Nenhum teste abre CLI, terminal ou processo real.
- [ ] Real 2B.6: cada CLI disponível (Claude Code, Codex, Antigravity, Hermes) abre na pasta certa com o prompt idêntico; agente, versão e resultado registrados.
- [ ] Real: o dono delega uma correção pequena pelo chat próprio e vê a sessão abrir. Fica aberto até o relato.
