> **Arquivado em 2026-12-07.** Registro do que foi feito nesta etapa (roteiros e evidências). O que ainda falta dela está no [roadmap](../../../ROADMAP-FORK.md), o único lugar com pendências.

# J0 — Correções do upstream

**Estado:** Publicada na 0.7.47 (PR `feat/j0-correcoes-upstream` mergeado); CP0 aguarda o teste real do dono. Spec: [2026-12-05-j0-correcoes-upstream](../../../superpowers/specs/2026-12-05-j0-correcoes-upstream.md). **Checkpoint:** CP0. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** três correções do Coucou original (`upstream` = `Louis-CFM/coucou`) estão no Lumen, trazidas commit por commit, sem merge do upstream inteiro (D15).

**Pré-requisito:** nenhum.

## Subfases
- [x] **J0.1** Trazer `2a6893d3` (o pipe do hook só aceita a conta do dono, pastas do app restritas ao dono, relay conferido por SHA-256), adaptando os nomes ao Lumen. (D15) *(feito: cherry-pick `-x`; o código do Lumen ainda usa `coucou-hook.exe`, pipe `coucou-<sid>` e pastas `Coucou`, mantidos. `cargo test --lib` 1147 passaram; `windows/hook` `cargo test` 52 passaram; inclui `private_pipe_authenticates_same_user_client` e `ensure_private_dir_applies_protected_owner_dacl`)*
- [x] **J0.2** Trazer de `f23a0155` só o que serve: atrás de outras janelas, canvases a 10 fps, com o passo das molas dividido (`stepEngine`); com a janela em foco, desenhar na taxa da tela (até 120 Hz, `requestAnimationFrame` sem pular quadros), em vez dos 30 fps do upstream. Janela escondida continua a 0. (D15, D34) *(feito: `hub-frames.test.mjs` 8 testes passam; `npm test` 860 passaram; contador só em dev, ausente de `dist/` no build de produção. A medição em 120 Hz e a CPU ficam no aceite abaixo)*
- [x] **J0.3** Trazer `ffad4367` (opção em Ajustes → Geral: clicar na pílula de uma sessão traz o terminal ou editor dela para a frente; pílula com pedido pendente continua abrindo o cartão). (D15) *(código feito; `tsc` e `cargo test --lib` passam, incluindo o teste de configurações com o campo novo; o clique real aguarda o dono)*
- [x] **J0.4** Frases novas só em pt-BR (`windows/src/i18n/extra.json`), conforme a regra de idioma da Fase L. *(feito: 3 frases na lista `PT_BR_ONLY`; `gen-strings.mjs --check` passa)*
- [x] **J0.5** Registrar no `AGENTS.md`, passo 2 de "Como executar uma etapa", que o upstream entra por cherry-pick seletivo, não por merge. *(feito na revisão do `AGENTS.md` de 2026-12-05, branch `docs/fase-ajudante`)*

## Aceite (CP0)
- `cargo test --lib`, `cargo test` em `windows/hook/`, `npx tsc --noEmit` e `npm test` passam.
- Um processo de outra conta do Windows não consegue falar com o pipe do hook (teste do commit original adaptado). *O teste automático cobre o cliente da mesma conta; a recusa de outra conta aguarda teste real.*
- Com o Hub em foco num monitor de 120 Hz, os canvases desenham perto de 120 quadros por segundo (medido com um contador de quadros no modo dev, registrado), e a CPU nesse estado fica medida e registrada. *Aguarda teste real (monitor de 120 Hz; log `[lumen] canvases do Hub` a cada 5 s com `npm run tauri dev`).*
- Com o Hub aberto e em segundo plano, CPU do Lumen abaixo de 10 % de um núcleo (medido no Gerenciador de Tarefas, registrado). *Aguarda teste real.*
- Clique na pílula com a opção ligada traz a janela certa; desligada, nada muda. *Aguarda teste real.*
- Nenhum outro arquivo do upstream entra.
