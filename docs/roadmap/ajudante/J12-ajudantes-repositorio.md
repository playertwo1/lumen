# J12 — Ajudantes de repositório e nível Autônomo

**Estado:** Condicional a CP8. **Checkpoint:** CP12. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** três ajudantes (revisor de PR, triagem de issue, conserta CI) trabalham numa worktree sem rede além do provedor do modelo; o que fazem vira rascunho com clique, ou é publicado sozinho e avisado depois nos repositórios em que o dono ligou o Autônomo. Ideia dos Mochis de repositório do upstream.

**Pré-requisito:** CP8 com decisão "seguir".

## Subfases
- [ ] **J12.1** Tela de ajudantes: liga cada ajudante por repositório e liga/desliga o Autônomo por repositório. (D7, D8)
- [ ] **J12.2** Execução numa git worktree própria com o CLI oficial escolhido pela cota; dentro dela, nenhuma rede além do provedor do modelo: sem `git push`, `gh`, `curl`. (D7, D9, D23)
- [ ] **J12.3** Revisor de PR: revisa cada PR novo com o diff na entrada, no idioma do PR; limite de turnos e tempo por revisão definido na spec. (D8)
- [ ] **J12.4** Triagem de issue: responde cada issue nova (o que falta, duplicada). (D8)
- [ ] **J12.5** Conserta CI: quando o CI da main falha, investiga e deixa um PR rascunho com a correção. (D8)
- [ ] **J12.6** Publicação pelo Lumen com o `gh` do dono: rascunho com clique; no Autônomo, publica sozinho, até 10 comentários por repositório por dia, com uma linha dizendo que foi escrito pelo assistente, e avisa no chat próprio e no kanban (Feito, com link). (D7, D23)
- [ ] **J12.7** Nunca, nem no Autônomo: merge, push na main, aprovar PR, fechar issue, apagar branch, enviar e-mail. (D7)

## Aceite (CP12)
- Testes: worktree sem acesso a `gh`/`git push`; repositório sem Autônomo nunca publica sem clique; 11º comentário do dia vira rascunho; nenhuma das ações proibidas existe no código de publicação.
- Real: o dono liga o Autônomo num repositório de teste e confere uma review e uma resposta de issue publicadas e avisadas. Fica aberto até o relato.
