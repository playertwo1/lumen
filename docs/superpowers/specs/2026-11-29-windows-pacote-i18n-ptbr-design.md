# Pacote de traduções do Lumen Windows: projeção só pt-BR no build (PR #7)

Tarefa: [agent-tasks/2026-11-29-windows-pacote-i18n-ptbr.md](../../agent-tasks/2026-11-29-windows-pacote-i18n-ptbr.md). Sem mudança de comportamento para o usuário, sem release neste PR.

## Achado antes de editar

A base atual (`0f45a25d`) **já projeta** os catálogos no build Windows: o hook `load` do plugin `lumen-windows-sources` em `windows/vite.config.ts` remove, de `strings.json` e `extra.json`, todo idioma que não seja `pt-BR` ou `en` quando `process.platform === "win32"`. Medido no mesmo commit, na mesma configuração (win32), com e sem esse filtro:

| Chunk `i18n` | raw | gzip |
|---|---:|---:|
| Sem projeção (filtro desligado só para a medição) | 1.206,18 kB | 432,73 kB |
| Base atual (projeção ativa) | 133,99 kB | 42,27 kB |

Os outros chunks são idênticos nos dois builds. A medição do spec (1.205,17 kB) era de um build fora do Windows com o alvo Windows ligado: lá o filtro não rodava, porque ele depende de `process.platform`. O que falta não é reduzir o pacote, e sim tornar a projeção **verificável**: hoje ela é um trecho solto do `vite.config.ts`, sem teste, que só roda em win32.

## Escopo

1. Mover a projeção para uma função pura, `windows/scripts/i18n-projection.mjs` (`projectCatalog(json, keep)`), usada pelo `vite.config.ts` com o mesmo comportamento de hoje: mantém `pt-BR` e `en`, não altera os arquivos originais em disco, preserva a ordem das chaves e a precedência do `extra.json` (que continua sendo aplicada em `i18n.ts`, depois da projeção).
2. Teste novo `windows/tests/i18n-projection.test.mjs`: a projeção dos catálogos reais mantém todas as chaves, plurais e interpolações (`pt-BR` e `en` byte a byte), remove os demais idiomas, não muta a entrada e deixa `extra.json` vencer `strings.json` na tabela final; o alvo não-Windows continua com as 14 línguas (a função não é chamada fora do win32).
3. Medição reproduzível (comandos no plano) e registro dos números.

Fora do escopo: Rust (`src-tauri/src/i18n.rs` continua embutindo os JSON originais), bandeja nativa, alvos não-Windows, idiomas upstream, mudança de telas.

## Aceite

- Chunk `i18n` Windows ≈ 134 kB / 42 kB gzip contra 1.206 kB / 433 kB gzip sem projeção; demais chunks sem aumento.
- `tsc`, Vite, `npm test` e `cargo test --lib` passam; `strings.json` e `extra.json` intactos (`git diff` vazio).
- Fallback: chave sem tradução continua aparecendo em inglês (a própria chave); plural cai em `en`.
- Abertura a frio e instalador **não** medidos aqui; nenhum ganho de tempo é prometido.
