# Plano: a ilha mostra quem trabalha

1. Em `windows/src/island/hooks.ts`, dentro de `handleHook`, um helper `takeFront` que aplica as guardas da spec e chama `State.setFocus(agentId)`.
2. Chamá-lo em `SessionStart`, `UserPromptSubmit` e `PreToolUse` (depois de `ensurePill` e da atualização de estado).
3. Testes em `windows/tests/hooks.test.mjs`: o foco sai de uma pílula de serviço; não rouba de um agente trabalhando; não mexe com cartão na tela.
4. Validar em `windows/`: `npx tsc --noEmit`, `npm test`, `node scripts/gen-strings.mjs --check`, `npm run build`.
