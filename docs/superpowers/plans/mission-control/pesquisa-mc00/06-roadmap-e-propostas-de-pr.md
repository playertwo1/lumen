# 06 · Roadmap e propostas de PR

**Princípio:** PRs pequenas, uma por fatia, cada uma com teste real no Windows antes da próxima. Nenhuma PR foi aberta nesta rodada.

## Separação de etapas

| Etapa | Tipo | Quem |
|---|---|---|
| Estudo (esta MC00) | pesquisa e documento | agente, sem código |
| Piloto MC01–MC02 | código de leitura | agente, após decisão D1 |
| Validação no Windows real | uso | **dono** |
| Implementação MC03 em diante | código | só após decisão D1 e validação do piloto |

## Comparação de recortes

| Recorte | Entrega ao dono | Custo | Risco | Recomendação |
|---|---|---|---|---|
| **Até MC02** | triagem de PRs e issues, leitura, cache | M + M | baixo; sem escrita remota | **recomendado** |
| **Até MC06** | delegação com aceite e gates | G + G + ... (MC03 a MC06) | alto: motor de tarefa, reserva, dependência e fonte de verdade dupla | só depois de avaliar o piloto |

**Por que parar em MC02:** entrega valor imediato (ver o que precisa de atenção) sem criar motor, sem reserva e sem escrita. Se o dono gostar, MC03 sai do papel. Se não gostar, o custo foi M.

## Fatias do piloto

### MC01 · Inventário GitHub (M)

- **Escopo:** conta via `gh`, lista de repositórios autorizados, paginação, deduplicação por ID estável, favoritos locais, cache por conta com hora.
- **Arquivos prováveis** (a confirmar na base escolhida): `windows/src-tauri/src/github_conta.rs`, `windows/src-tauri/src/github.rs`, `windows/src/painel/aba-github.ts`, `windows/src/core/github.ts`.
- **Fora de escopo:** escrita remota, novo login, nova stack.
- **Testes previstos** (**NOT_RUN** nesta rodada): `cargo test --lib`, `npx tsc --noEmit`, `npm test`, `npm run build`, `npm run synthetic:build`, `cargo fmt --all -- --check`, `cargo clippy ... -D warnings`, `python3 scripts/pre-commit-check.py --all-files --only-privacy-and-versions`.
- **Teste real:** conta com mais de uma página, duas páginas sobrepostas, troca de conta, limite de taxa simulado (com fixture sintética).
- **Rollback:** desligar a vista e apagar só o cache novo.

### MC02 · Triagem de PRs e issues (M)

- **Escopo:** PRs (aberta, draft, fechada sem merge, merged), issues, checks e revisão, com indicadores determinísticos e links.
- **Base existente:** `windows/src-tauri/src/github_prs.rs` (só leitura).
- **Regra:** "sem checks" e "checks desconhecidos" **não** são verdes.
- **Fora de escopo:** qualquer ação de escrita, inclusive "pedir a um agente" além do que já existe.
- **Testes previstos:** mesmos da MC01, mais cenários da matriz de [07](07-criterios-de-aceite-e-validacao.md).
- **Rollback:** desligar a vista.

## Pontos de decisão no meio

- **Depois de MC02:** o dono avalia o uso. Se quiser seguir, aprova MC03 com a lista de D-decisões de [08](08-decisoes-pendentes-e-riscos.md).
- **A qualquer momento:** pode ser aberta uma PR pequena só de **documento**, para registrar a decisão D4 sobre J11.4 (fim de sessão). Não é código.

## Fora deste roadmap (por enquanto)

- MC07 a MC11 (MCP de domínio, claim com lease, handoff, fila, vigias, GitHub App). Só com decisão do dono.
- Migração para SQLite. Só se MC07 exigir.
