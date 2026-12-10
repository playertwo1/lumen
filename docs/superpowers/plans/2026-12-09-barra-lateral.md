# Plano: barra lateral do Hub por função

Spec: [2026-12-09-barra-lateral](../specs/2026-12-09-barra-lateral.md).

## Arquivos
1. `windows/src/hub/shell.ts`: `SIDEBAR_GROUPS` (título + IDs na ordem) substitui as chamadas `group(...)`. As listas `*_PAGES` continuam definindo ícone, título e subtítulo. `redraw` retraduz todos os títulos de grupo; `show` marca `aria-current` e rola até o item.
2. `windows/src/hub/hub.css`: separador entre grupos e destaque do item ativo.
3. `windows/src/i18n/extra.json`: títulos dos grupos e "Dictation settings", em pt-BR (Fase L); as chaves entram na lista fechada de `windows/tests/i18n.test.mjs`.
4. `windows/tests/hub.test.mjs`: ordem nova; todo ID aparece uma vez; cada botão abre o seu ID; Linux sem as telas de Windows.

## Testes
`npx tsc --noEmit`, `npm test`, `npm run build`; depois `npm run tauri dev`, clicando em todos os itens.
