# Etapa MV3 — Família Lumen V3 (19 personagens ilustrados)

**Data:** 2026-12-20
**Branch:** `feat/mascotes-v3`
**Spec:** [2026-12-20-mascotes-v3.md](../../superpowers/specs/2026-12-20-mascotes-v3.md)
**Plano:** [2026-12-20-mascotes-v3.md](../../superpowers/plans/2026-12-20-mascotes-v3.md)
**Commit das referências aprovadas:** `4ae1336b184ff041cea73f28a9263a6984d12f97`

## 1. Resumo da entrega

Os 19 personagens da **Família Lumen V3** (14 agentes/integrações + 5 araras de voz) foram extraídos das pranchas `1254×1254` RGB (grade 4×4, 304 quadros totais), convertidos em atlas WebP RGBA transparentes em `windows/public/lumen/mascots-v3/` (`3,09 MB` totais), e integrados ao aplicativo Windows via motor de sprites compartilhado com cache LRU, mantendo:

- fallback automático para o desenho Canvas **Clássico — Original** e para as 50 PNGs pixel art originais em `windows/public/araras/` + SVG inline;
- opção **Sem mascote** nas araras de voz;
- zero regressão nos contratos existentes (`LumenCharacter`, `BotStateName`, `IdleAction`, `CALM_STATES`, `CompassEngine`/`BotEngine`, `MASCOT_FOLDERS`, `MASCOT_FRAMES`);
- zero timers/rAF órfãos com a ilha escondida ou com `prefers-reduced-motion`;
- página **Personagens** no Hub (`windows/src/hub/pages/personagens.ts`) com preferências persistentes e galeria sob demanda dos 19 mascotes (22 px e 72 px).

## 2. Inventário e qualidade dos 19 atlas de produção

| Personagem | ID | Arquivo | Tamanho (KB) | Transparência média | Step médio | Seam `16→1` (razão) | Observação visual |
|---|---|---|---:|---:|---:|---:|---|
| Claude Code | `claude` | `claude.webp` | 169,2 | 0,58 | 9,73 | 6,62 (0,68x) | Nítido em branco e ilha |
| Claude Desktop | `claude-desktop` | `claude-desktop.webp` | 166,3 | 0,52 | 15,44 | 4,34 (0,28x) | Nítido em branco e ilha |
| Codex | `codex` | `codex.webp` | 193,6 | 0,63 | 27,57 | 8,80 (0,32x) | Nítido em branco e ilha |
| ChatGPT | `chatgpt` | `chatgpt.webp` | 190,8 | 0,57 | 13,03 | 14,11 (1,08x) | Nítido em branco e ilha |
| Antigravity | `antigravity` | `antigravity.webp` | 178,5 | 0,66 | 16,94 | 10,91 (0,64x) | Estrela e brilhos preservados |
| Gemini CLI | `gemini` | `gemini.webp` | 164,8 | 0,58 | 4,30 | 4,32 (1,00x) | Nítido em branco e ilha |
| OpenCode | `opencode` | `opencode.webp` | 162,9 | 0,65 | 16,62 | 4,88 (0,29x) | Nítido em branco e ilha |
| Grok | `grok` | `grok.webp` | 148,9 | 0,62 | 24,44 | 12,82 (0,53x) | Nítido em branco e ilha |
| Hermes | `hermes` | `hermes.webp` | 216,5 | 0,52 | 9,85 | 11,90 (1,21x) | Nítido em branco e ilha |
| YouTube Music | `youtube-music` | `youtube-music.webp` | 178,5 | 0,57 | 15,09 | 7,98 (0,53x) | Equalizador preservado |
| E-mail | `mail` | `mail.webp` | 172,8 | 0,61 | 12,20 | 3,19 (0,26x) | Nítido em branco e ilha |
| Genérico | `generic` | `generic.webp` | 190,5 | 0,51 | 13,50 | 10,53 (0,78x) | Nítido em branco e ilha |
| WhatsApp | `whatsapp` | `whatsapp.webp` | 126,5 | 0,69 | 8,13 | 3,18 (0,39x) | Nítido em branco e ilha |
| Orca | `orca` | `orca.webp` | 135,5 | 0,69 | 24,14 | 6,76 (0,28x) | Nítido em branco e ilha |
| Arara-canindé | `caninde` | `caninde.webp` | 157,4 | 0,64 | 12,99 | 8,63 (0,66x) | Nítido em branco e ilha |
| Arara-azul | `azul` | `azul.webp` | 170,0 | 0,65 | 9,22 | 4,32 (0,47x) | Penas azul-escuras preservadas |
| Arara-vermelha | `vermelha` | `vermelha.webp` | 145,9 | 0,67 | 20,20 | 6,45 (0,32x) | Nítido em branco e ilha |
| Arara-de-lear | `de_lear` | `de_lear.webp` | 152,7 | 0,63 | 8,51 | 5,51 (0,65x) | Leve erosão lateral azul-escura sobre fundo branco; invisível no fundo da ilha |
| Maracanã | `maracana` | `maracana.webp` | 143,7 | 0,69 | 10,32 | 7,68 (0,74x) | Nítido em branco e ilha |

**Total:** 19 atlas WebP (`768×768`, 4×4 quadros de `192×192`), **304 quadros**, **3,09 MB**.

## 3. Limitações transparentes

- As 19 pranchas atuais oferecem **16 poses de uma animação característica** cada. Os estados sem arte exclusiva (`thinking`, `approval`, `error`, `sleeping`, `finished`) reutilizam quadros coerentes dessa mesma prancha acompanhados dos badges e indicadores acessíveis do motor.
- O TTS (`voice-say`) não expõe amplitude real de áudio hoje; portanto, as araras reagem à energia real do microfone (`pill-bands`) e à fase do fluxo, sem abrir segundo microfone.
- Poses dedicadas extras de boca multi-abertura isolada e voo sem galho para todas as 5 araras ficam registradas como melhoria futura de arte (sem bloquear o uso da V3 nem substituir por desenhos genéricos).
- Em `de_lear`, há pequena erosão em penas azul-escuras na borda externa sobre fundo branco puro; sobre o fundo escuro da ilha o contorno permanece íntegro.

## 4. Arquivos principais

- Pipeline reproduzível: `windows/scripts/prepare-mascots-v3.py`
- Assets e manifesto: `windows/public/lumen/mascots-v3/*.webp` e `manifest.json`
- Motor de sprites: `windows/src/lumen/mascots/{types,registry,preferences,sprite-cache,sprite-renderer,index}.ts`
- Integração motor/ilha: `windows/src/lumen/compass-engine.ts`, `windows/src/island/island.ts`
- Araras de voz: `windows/src/pill/mascot.ts`, `windows/src/pill/mascot.css`
- Galeria e personalização no Hub: `windows/src/hub/pages/personagens.ts`, `pages.ts`, `shell.ts`, `hero.ts`, `search.ts`
- Testes: `windows/tests/mascots-v3.test.mjs`

## 5. Resultados técnicos

- `npx tsc --noEmit`: **PASS** (0 erros)
- Biome `format` e `lint --error-on-warnings`: **PASS** (0 erros, 0 avisos nos arquivos alterados)
- Suítes de teste (`mascots-v3`, `flow-av4-pill`, `lumen-character-engine`, `lumen-idle-loop`, `reduced-motion`, `mood`, `spotify`): **PASS** (90/90)
- Build de produção (`vite build`): **PASS**
- Build sintético (`vite.synthetic.config.ts`): **PASS**
- Validação real no Windows (CPU em repouso, escalas 100–200 %, NVDA, uso real das araras e dos 19 personagens): **PENDING_OWNER**

## 6. Roteiro consolidado de validação humana (`PENDING_OWNER`)

1. Abrir a ilha compacta e expandida e confirmar os personagens V3 em 22 px e no tamanho normal sem cortes, halos ou sobreposição com badges.
2. Abrir o Hub → **Ilha → Personagens**, testar a galeria dos 19 mascotes, alternar entre `Repouso`, `Trabalho`, `Conclusão`, `Erro` e `Característica` e conferir o botão `Mostrar 22 px`.
3. Alternar o estilo para **Clássico — Original** e confirmar retorno imediato na ilha; restaurar padrão para **Lumen V3 — Ilustrado**.
4. Testar as 5 araras na pílula de voz (`Ilustrado V3`, `Pixel art original` e `Sem mascote`) durante fala real e silêncio.
5. Conferir comportamento com **Movimento reduzido** do Windows e com a ilha escondida (CPU em repouso no Gerenciador de Tarefas).
6. Conferir em escalas 100 %, 125 %, 150 %, 175 % e 200 % disponíveis.

## 7. Rollback

- Pelo app: Hub → **Personagens** → selecionar `Clássico — Original` e `Pixel art original` (efeito imediato e persistente).
- Pelo Git: reverter os commits da branch `feat/mascotes-v3` (as referências em `docs/media/ag-ui/` e as PNGs pixel art em `windows/public/araras/` permanecem intactas).
