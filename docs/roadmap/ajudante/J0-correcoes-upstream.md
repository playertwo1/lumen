# J0 — Correções do upstream

**Estado:** Não iniciada. **Checkpoint:** CP0. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** três correções do Coucou original (`upstream` = `Louis-CFM/coucou`) estão no Lumen, trazidas commit por commit, sem merge do upstream inteiro (D15).

**Pré-requisito:** nenhum.

## Subfases
- [ ] **J0.1** Trazer `2a6893d3` (o pipe do hook só aceita a conta do dono, pastas do app restritas ao dono, relay conferido por SHA-256), adaptando os nomes ao Lumen (`lumen-hook`, pasta e pipe do Lumen). (D15)
- [ ] **J0.2** Trazer de `f23a0155` só o que serve: atrás de outras janelas, canvases a 10 fps, com o passo das molas dividido (`stepEngine`); com a janela em foco, desenhar na taxa da tela (até 120 Hz, `requestAnimationFrame` sem pular quadros), em vez dos 30 fps do upstream. Janela escondida continua a 0. (D15, D34)
- [ ] **J0.3** Trazer `ffad4367` (opção em Ajustes → Geral: clicar na pílula de uma sessão traz o terminal ou editor dela para a frente; pílula com pedido pendente continua abrindo o cartão). (D15)
- [ ] **J0.4** Frases novas só em pt-BR (`windows/src/i18n/extra.json`), conforme a regra de idioma da Fase L.
- [x] **J0.5** Registrar no `AGENTS.md`, passo 2 de "Como executar uma etapa", que o upstream entra por cherry-pick seletivo, não por merge. *(feito na revisão do `AGENTS.md` de 2026-12-05, branch `docs/fase-ajudante`)*

## Aceite (CP0)
- `cargo test --lib`, `cargo test` em `windows/hook/`, `npx tsc --noEmit` e `npm test` passam.
- Um processo de outra conta do Windows não consegue falar com o pipe do hook (teste do commit original adaptado).
- Com o Hub em foco num monitor de 120 Hz, os canvases desenham perto de 120 quadros por segundo (medido com um contador de quadros no modo dev, registrado), e a CPU nesse estado fica medida e registrada.
- Com o Hub aberto e em segundo plano, CPU do Lumen abaixo de 10 % de um núcleo (medido no Gerenciador de Tarefas, registrado).
- Clique na pílula com a opção ligada traz a janela certa; desligada, nada muda.
- Nenhum outro arquivo do upstream entra.
