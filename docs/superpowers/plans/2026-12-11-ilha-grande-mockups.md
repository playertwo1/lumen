# Plano: ilha grande nos mockups aprovados

Spec: [2026-12-11-ilha-grande-mockups](../specs/2026-12-11-ilha-grande-mockups.md). Branch `feat/ilha-grande-mockups`, numa worktree a partir da `main` (a branch `feat/whatsapp-silenciar` tem trabalho não commitado e não é tocada).

## Tarefas

1. **Tamanho pela área de trabalho** (`windows/src-tauri/src/island.rs`)
   - `big_size(area, scale)`: o primeiro argumento passa a ser a área de trabalho física; doc e nome do teste ajustados.
   - `big_size_for` e `apply_geometry` passam `m.work_area().size`.
   - Testes: 1920 × 1032 a 100 % → 1344 × 650; 1920 × 1032 a 125 % → 1075 × 520; 3840 × 2112 a 150 % → 1792 × 887; os de área pequena e escala inválida continuam.
   - Prévia: `painel_expandir`/`painel_tamanho` do `dev/painel-preview.html` usam 63 % da altura menos a barra (48 px).
2. **Horários observados** (`windows/src/core/state.ts`, `core/session-mood.ts`, `island/hooks.ts`)
   - `AgentTask.stepTimes?: number[]`; `appendStep` empurra `Date.now()` e corta junto com `steps`.
   - `SessionTrack.turnEndAt?: number | null`, gravado no `Stop` (o mesmo ponto que grava `turnEnd`) e zerado com ele em `resetTurnEnd`.
   - `clearSession` e `removeTask` apagam `stepTimes`.
3. **Projeção e tela** (`windows/src/core/painel.ts`, `windows/src/painel/painel.ts`, `painel.css`)
   - `AgentRow.activityTimes: (number | null)[]` alinhado com `activity` (null quando `stepTimes` não está alinhado com `steps`) e `endedAt: number | null`.
   - Atividade: um chip HH:MM antes de cada passo com hora; "Concluída às {time}" no cartão Sessão concluída.
   - Lista e detalhe de Agentes: humor só quando é `asked`.
   - Frase nova `Completed at {time}` só em pt-BR (`extra.json`, `PT_BR_ONLY` em `i18n.rs`, `LUMEN_PT_BR_ONLY` em `tests/i18n.test.mjs`).
4. **Testes** (`windows/tests/painel.test.mjs` e o teste de estado que já cobre `appendStep`): horas alinhadas, desalinhadas, limite de 20, `turnEndAt`, humor só `asked`.
5. **Verificação:** `npx tsc --noEmit`, `npm test`, `npm run build`, `cargo test --lib` (filtro `island` e `i18n`), prévia em 1920 × 1080, 125 % e 150 %, teclado, Esc, personagem, movimento reduzido. Só então ROADMAP (item no grupo (c)) e STATE.

## Riscos

- `steps` reescrito por outros módulos sem `stepTimes`: tratado pelo alinhamento (sem hora, nunca hora errada).
- Barra de tarefas lateral: a área de trabalho fica mais estreita, e a largura acompanha; a ancoragem continua no topo do monitor.
