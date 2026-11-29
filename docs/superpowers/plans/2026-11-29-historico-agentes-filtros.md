# Plano: histórico de agentes por projeto e filtros

Spec: [2026-11-29-historico-agentes-filtros-design.md](../specs/2026-11-29-historico-agentes-filtros-design.md).

## Ordem (storage antes de UI, em commits separáveis)

1. **Leitor (storage), `windows/src-tauri/src/agent_usage.rs`:** `HistorySession` ganha `agent`, `state` e `last_active_at` (serde camelCase). O parser passa a guardar, por sessão, o instante mais recente e o último marcador de término (`task_complete`, com ou sem erro, e `turn_aborted`). Nada novo é gravado em disco e nenhum texto de prompt entra nos campos.
2. **Lógica pura, `windows/src/core/agent-usage.ts`:** tipos `HistoryState`, `HistoryFilter`; `filterAgentHistory(sessions, filter, now)` (agente, estado, janela de 24 h, busca) devolvendo as sessões e quantas ficaram ocultas; `groupAgentHistoryByProject(sessions)` (recente primeiro, sem projeto agrupado como "Projeto não identificado"); `searchAgentHistory` continua exportada.
3. **UI, `windows/src/hub/pages/insights.ts`:** `sessionHistoryCard` mostra busca, seletores de agente e estado, janela "Últimas 24 h"/"Tudo" e "Limpar filtros", grupos por projeto e a nota de ocultas. Mantém o botão de abrir, o estado vazio e a falha de abertura.
4. **Sintético e textos:** `syntheticAgentUsage` com os campos novos e horários relativos a agora; frases pt-BR em `extra.json`; teste de i18n com a exceção explícita das frases só em português.
5. **Versão 0.7.39:** CHANGELOG, tabela do README, What's new, versão em package.json, package-lock.json, Cargo.toml, Cargo.lock (`coucou` e `coucou-hook`) e tauri.conf.json, conforme o [checklist](../../roadmap/release-checklist.md). Não publicar, não fazer tag nem registrar em `releases-windows.md` (isso é depois da release).

## Arquivos e testes

- `windows/tests/agent-usage.test.mjs`: fixture com dois projetos, dois agentes e uma sessão sem projeto; agrupamento, filtros combinados, reset, ordenação, corte de 24 h, sem horário, agente sem histórico, nenhum prompt/caminho nos dados.
- `windows/tests/agent-history-card.test.mjs` (DOM falso): busca preservada, filtro, limpar, estado vazio e teclado nativo (foco e Enter nos controles).
- Rust (`agent_usage.rs`): estados `done`/`error`/`interrupted`/`unknown`, `lastActiveAt` mais recente com arquivos duplicados, nenhum conteúdo de prompt, sessão sem projeto.
- `windows/tests/i18n.test.mjs`: lista fechada de frases só em português.
- `windows/tests/synthetic.test.mjs` e `whats-new`: continuam passando.

## Validação

`npx tsc --noEmit`, `npm test`, `npm run build` em `windows/`; `cargo test --lib` em `windows/src-tauri/`; `python scripts/test-whats-new.py windows` na raiz. Teste manual no Windows instalado fica para o dono (caixa real aberta).

## Rollback

Sem migração: reverter o conjunto de arquivos acima. O formato antigo do comando continua legível porque só se acrescentam campos.
