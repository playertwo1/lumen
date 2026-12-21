# Lumen Windows `0.9.2`

**Data:** 2026-12-20

## Novidades

- **Família Lumen V3 (19 personagens ilustrados):** os 14 personagens de agentes/integrações e as 5 araras de voz agora usam atlas WebP RGBA ilustrados em 2.5D (`windows/public/lumen/mascots-v3/`, 304 quadros, `3,08 MB`).
- **Transparência refinada:** `de_lear`, `azul`, `orca`, `hermes` e os demais personagens mantêm contornos e penas escuras íntegros mesmo sobre fundo branco.
- **Motor de sprites com cache LRU:** carregamento sob demanda, relógio independente por instância/minibot, `reducedMotion` e fallback automático para o desenho clássico e para as 50 PNGs pixel art das araras.
- **Página Personagens no Hub:** escolha de estilo (`Lumen V3 — Ilustrado` / `Clássico — Original`), estilo das araras (`Ilustrado V3` / `Pixel art original` / `Sem mascote`), nível de movimento e galeria sob demanda dos 19 mascotes (22 px e 72 px).

## Validação

- `npx tsc --noEmit`: PASS
- `mascots-v3` e suítes de personagens/araras/reduced-motion/mood/spotify: PASS (90/90)
- `vite build` e build sintético: PASS
- Teste real no Windows (escalas 100–200 %, CPU em repouso, NVDA, voz real): **PENDING_OWNER**
