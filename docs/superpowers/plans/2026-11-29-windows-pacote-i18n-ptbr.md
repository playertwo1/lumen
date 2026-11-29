# Plano: pacote de traduções do Lumen Windows (PR #7)

Spec: [2026-11-29-windows-pacote-i18n-ptbr-design.md](../specs/2026-11-29-windows-pacote-i18n-ptbr-design.md).

## Ordem

1. **Docs** (este plano e a spec) antes do código.
2. **Função pura** `windows/scripts/i18n-projection.mjs` com `projectCatalog(json, keep = ["pt-BR", "en"])`: clona, filtra as línguas de cada entrada de `strings` e devolve o objeto novo. `vite.config.ts` passa a chamá-la no hook `load` (mesma condição `win32` e mesma regex de hoje).
3. **Teste** `windows/tests/i18n-projection.test.mjs` (arquivos reais, sem rede).
4. **Medição** (mesmo commit, mesma configuração, só o filtro alterna): build normal em win32 e build com o hook `load` neutralizado por um config temporário fora do repositório. Registrar raw/gzip de todos os chunks.
5. **Versão 0.7.40 preparada, sem publicar:** CHANGELOG, tabela do README, What's new, `package.json`, `package-lock.json`, `Cargo.toml`, `Cargo.lock` (`coucou` e `coucou-hook`) e `tauri.conf.json`, conforme o [checklist](../../roadmap/release-checklist.md). Sem commit, tag, push, merge nem registro em `releases-windows.md`.

## Validação

`npx tsc --noEmit`, `npm test`, `npm run build` (ou `npx vite build`) em `windows/`; `cargo test --lib` em `windows/src-tauri/`; `python scripts/test-whats-new.py windows` na raiz. Build "comum" (não-win32) simulado com `process.platform = "linux"` para provar que as 14 línguas continuam no chunk.

## Rollback

Reverter `i18n-projection.mjs`, o teste e a chamada no `vite.config.ts`; o comportamento volta ao trecho inline anterior. Sem migração.

## Notas e checklist da 0.7.40 (preparada, não publicada)

Versão sem mudança visível; só o pacote de textos do build Windows ganha teste. Estado em relação ao [checklist de release](../../roadmap/release-checklist.md):

1. [ ] Pedido do proprietário para publicar (não há; este PR não publica).
2. [x] Validações locais (resultados no relatório do PR): `python scripts/test-whats-new.py windows`, `npx tsc --noEmit`, `npm test`, build Vite, `cargo test --lib`.
3. [x] CHANGELOG, tabela do README e What's new da 0.7.40.
4. [x] Versão igual em `package.json`, `package-lock.json`, `Cargo.toml`, `Cargo.lock` (`coucou` e `coucou-hook`) e `tauri.conf.json`.
5. [ ] Preflight do workflow `Windows` no branch, Defender e upgrade sintético MSI/NSIS.
6. [ ] Merge, push para `origin`, tag `windows-v0.7.40` e conferência de assets e `windows-latest`.
7. [ ] SHA-256 dos instaladores finais e Defender.
8. [ ] Registro em `releases-windows.md` e STATE, com **NOT_RUN**: instalador e abertura a frio (nenhum ganho de tempo é afirmado) e a revisão visual das telas em pt-BR no app instalado (Configurações, Ilha, erros e plurais).
