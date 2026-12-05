# J11 — Delegar código

**Estado:** Condicional a CP8. **Checkpoint:** CP11. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** um pedido pelo chat, pela voz ou pelo chat próprio ("corrige o bug X no lumen") abre uma sessão do Claude Code ou do Codex na pasta certa com o pedido, e esses CLIs podem usar as ferramentas do Lumen pelo servidor MCP local, com as mesmas regras de risco. Ideia do Dots e do OpenMausBot.

**Pré-requisito:** CP8 com decisão "seguir".

## Subfases
- [ ] **J11.1** Ferramenta `delegar_codigo` (risco médio) que reaproveita o início de sessão pela ilha que já existe (`launch.rs`, `claude_code.rs`): projeto da lista de pastas das sessões, texto do pedido como argumento, nunca montado em shell. (D15)
- [ ] **J11.2** Agente escolhido pela cota (Claude Code ou Codex), como nos ajudantes. (D9)
- [ ] **J11.3** O servidor MCP local da M1 (`mochi/mcp_server.rs`) expõe ao CLI as ferramentas do Lumen; toda chamada passa pelo registro, risco e clique do Lumen. (D15)
- [ ] **J11.4** A sessão aberta aparece no kanban (Em andamento) e o fim dela vira cartão (Feito), pelo hook que já existe.
- [ ] **J11.5** Pedido vindo do chat próprio mostra o projeto e o texto antes de abrir (clique ou "1").
- [ ] **J11.6** `delegar_codigo` usa o mesmo `launch_session(folder, prompt, agent)` da Nova sessão com escolha do agente ([Fase 2B.6](../fase-2b-paridade-agentes.md), sintético aprovado na 0.6.7); fechar aqui a validação real dela. (Fase 2B.6, D35)

## Aceite (CP11)
- Testes: pedido com aspas, ponto e vírgula e quebra de linha chega intacto como argumento (nenhuma injeção de shell); projeto fora da lista é recusado; ferramenta do Lumen chamada pelo CLI pede clique quando o risco pede.
- Real 2B.6: cada CLI disponível (Claude Code, Codex, Antigravity, Hermes) abre na pasta certa com o prompt idêntico; agente, versão e resultado registrados.
- Real: o dono delega uma correção pequena pelo chat próprio e vê a sessão abrir. Fica aberto até o relato.
