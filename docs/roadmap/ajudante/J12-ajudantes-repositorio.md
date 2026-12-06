# J12 — Ajudantes de repositório e nível Autônomo

**Estado:** J12.0, J12.1, J12.2, J12.3, J12.4 e J12.7 feitas (código e testes, sem release); o resto é condicional a CP8, mas a fase começou antes por decisão do dono em 2026-12-06. **Checkpoint:** CP12. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** três ajudantes (revisor de PR, triagem de issue, conserta CI) trabalham numa worktree sem rede além do provedor do modelo; o que fazem vira rascunho com clique, ou é publicado sozinho e avisado depois nos repositórios em que o dono ligou o Autônomo. Ideia dos Mochis de repositório do upstream.

**Pré-requisito:** CP8 com decisão "seguir".

## Subfases
- [x] **J12.0 (só código e testes; o POST real fica pendente do dono, sem release)** Equipe GitHub do Lúmen, primeira subfase (decisão do dono de 2026-12-06; [spec](../../superpowers/specs/2026-12-06-j12-0-equipe-github.md) e [plano](../../superpowers/plans/2026-12-06-j12-0-equipe-github.md)): retomar o branch `dot/equipe-github-coucou-openbot-v1` do [PR #26](https://github.com/playertwo1/lumen/pull/26) "Equipe GitHub do Lúmen: abrir PR em rascunho com aprovação". O código já está feito: pílula GitHub → Nova PR em rascunho, token fine-grained dedicado no Credential Manager, prévia e aprovação de risco alto na ilha sem "Sempre permitir", sem push nem merge, recibo com link verificado. Feito em `feat/j12-0-equipe-github`: branch em dia com a main, chamada HTTP atrás de um trait com fake nos testes, recibo que lê a PR de volta, registro redigido e `cargo test --lib` passando. Falta só o POST real de PR em rascunho, do dono. O PR #26 será fechado e o branch fica guardado; a entrega sai por um PR novo. (D7, D23)
- [x] **J12.1 (só código e testes, sem release)** Tela de ajudantes: liga cada ajudante por repositório e liga/desliga o Autônomo por repositório. Tudo desligado por padrão; arquivo local, comandos só do Hub e página "Ajudantes de repositório" no Hub. Spec: [J12](../../superpowers/specs/2026-12-06-j12-ajudantes.md). (D7, D8)
- [x] **J12.2 (só código e testes, sem release; nada o dispara ainda)** Execução numa git worktree própria com o CLI oficial escolhido pela cota; dentro dela, nenhuma rede além do provedor do modelo: sem `git push`, `gh`, `curl`. Garantido por ferramentas restritas (Claude Code sem Bash) ou caixa de areia sem rede (Codex) e por ambiente sem credenciais; não há isolamento de rede pelo sistema operacional. (D7, D9, D23)
- [x] **J12.3 (só código e testes, sem release; nada é publicado)** Revisor de PR: revisa cada PR novo com o diff na entrada, no idioma do PR; 15 turnos e 10 minutos por revisão (spec). Descoberta pela API do GitHub com o token de leitura, dentro do ciclo do vigia (a cada 5 min, só com ajudante ligado), sem rascunho nem PR de bot e só do que foi aberto nos últimos 3 dias; a cópia local é a pasta que o dono associa na tela de Ajudantes (lista das sessões); a proposta vira cartão na aba Agentes da ilha grande, com estados e recibo. Texto do PR e diff entram como dado marcado como não confiável. Spec: [J12](../../superpowers/specs/2026-12-06-j12-ajudantes.md). (D8)
- [x] **J12.4 (só código e testes, sem release; nada é publicado)** Triagem de issue: propõe uma resposta para cada issue nova (o que falta, possível duplicada com o número da issue aberta); 8 turnos e 5 minutos. Mesma descoberta, mesma worktree e mesmo cartão da J12.3. (D8)
- [ ] **J12.5** Conserta CI: quando o CI da main falha, investiga e deixa um PR rascunho com a correção. (D8)
- [ ] **J12.6** Publicação pelo Lumen com o `gh` do dono: rascunho com clique; no Autônomo, publica sozinho, até 10 comentários por repositório por dia, com uma linha dizendo que foi escrito pelo assistente, e avisa no chat próprio e no kanban (Feito, com link). (D7, D23)
- [x] **J12.7 (só código e testes, sem release)** Nunca, nem no Autônomo: merge, push na main, aprovar PR, fechar issue, apagar branch, enviar e-mail. Enum fechado de três ações e testes que o travam; o limite de 10 comentários por dia já está na lógica pura (a publicação real é a J12.6). (D7)

## Referências (decisão do dono de 2026-12-06)
Os PRs de spec do OpenBot serão fechados; o texto fica nos branches. Reaproveitar, sem novo executor:
- [PR #21](https://github.com/playertwo1/lumen/pull/21) "Cartões de ação com prévia e recibo" (branch `dot/openbot-01-cartoes-de-acao`): estados proposto → aguardando → permitido/negado/expirado → executando → confirmado/falhou/indeterminado, sempre com recibo.
- [PR #23](https://github.com/playertwo1/lumen/pull/23) "Fila «Precisa de você»" (branch `dot/openbot-03-fila-precisa-de-voce`): uma fila única de decisões por origem, sessão e request.
- Sobreposição: o vigia de CI da [J9.9](J9-resumo-vigias.md) e a aba Agentes da ilha grande (PR #46) já cobrem parte disso. Reaproveitá-los em vez de duplicar.

## Aceite (CP12)
- Testes: worktree sem acesso a `gh`/`git push`; repositório sem Autônomo nunca publica sem clique; 11º comentário do dia vira rascunho; nenhuma das ações proibidas existe no código de publicação.
- J12.0: testes Rust do branch do PR #26 passam depois de atualizado com a main; o POST real abre um PR em rascunho só depois do clique de risco alto, sem push nem merge, e o recibo traz o link verificado.
- Real: o dono liga o Autônomo num repositório de teste e confere uma review e uma resposta de issue publicadas e avisadas. Fica aberto até o relato.
