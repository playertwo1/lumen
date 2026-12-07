# Plano: a ilha mostra quem trabalha

1. Em `windows/src/island/hooks.ts`, dentro de `handleHook`, um helper `takeFront` que aplica as guardas da spec e chama `State.setFocus(agentId)`.
2. Chamá-lo só em `SessionStart` e `UserPromptSubmit` (início do turno), não em `PreToolUse`. Guardas: ilha aberta, cartão na tela, pílula ocupada (`working`, `thinking`, `searching`, `approval`, `question`) que não seja `n8n`.
3. Testes em `windows/tests/hooks.test.mjs`: o foco sai de uma pílula de serviço; não rouba de um agente trabalhando; não mexe com cartão na tela; `PreToolUse` não puxa o foco; ilha aberta não troca; agente em `error` não segura o foco.
4. Validar em `windows/`: `npx tsc --noEmit`, `npm test`, `node scripts/gen-strings.mjs --check`, `npm run build`.
