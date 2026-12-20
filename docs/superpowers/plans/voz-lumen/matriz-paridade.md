# Matriz de paridade · Arara-voice, DeskDive e Freefall vs. Lumen Windows

**Data da auditoria:** 2026-12-20 · **Foco:** Plano de referência para [AV0–AV10](../../specs/voz-lumen/README.md) e [Decisões de motores](../../specs/voz-lumen/motores.md)

Este documento compara os três repositórios externos de referência com o estado real verificado na árvore do Lumen Windows (`windows/`) e classifica cada capacidade para orientar a execução ordenada das fatias **AV0 a AV10** sem duplicar código nem importar incompatibilidades.

---

## Revisões conferidas e novidades após as bases documentadas

| Projeto | Repositório | Base documentada no Lumen | Estado atual em `main` (2026-12-20) | Novidades após a base documentada |
|---|---|---|---|---|
| **Arara-voice** | `davimatosms/Arara-voice` | [`74555e2`](https://github.com/davimatosms/Arara-voice/tree/74555e2a3e969959b2b14c43f93e2188cf02e465) (`v0.7.0` em `bc49491` / `6cb49f8`) | **`74555e2`** (14/12/2026) | **Nenhuma.** `74555e2` segue sendo o `HEAD` de `main`; não há commits, tags nem PRs abertos posteriores. |
| **DeskDive** | `lymvista/DeskDive` | [`4cff136`](https://github.com/lymvista/DeskDive/tree/4cff13664fd46baa64ab74f3576700c4dee70ab7) (histórica) e [`b1b87d6`](https://github.com/lymvista/DeskDive/tree/b1b87d6e89bda2c56e8cc65ac1897bc49fd29f28) / `v0.4.1` (`91ef847`) | **`b1b87d6`** (20/12/2026) | **Sem commits em `main` após `b1b87d6`.** Há PRs abertos relevantes: `#204` (não focar janela homônima se ativação por ID falhar), `#203` (`open_url` via `ShellExecuteExW`), `#200` (ponteiro laser full-duplex), `#199` (MCP host Antigravity — incompatível com Lumen), `#198` (`capture_exclusion` opt-in), `#189` (browser discovery/cópia direcionada/scroll no overlay Win32), `#188` (grounding na janela ativa), `#183` (takeover no Win32 por input injetado externo). |
| **Freefall** | `walidboulanouar/freefall` | [`67d3757`](https://github.com/walidboulanouar/freefall/tree/67d375713405aab12cea4bc5eadab121d822af71) / `v0.3.0` (`8fc22dd`) | **`67d3757`** (18/12/2026) | **Sem commits em `main` após `67d3757`.** Entre `v0.3.0` (`8fc22dd`) e `67d3757` entraram: `VkKeyScanExW` e checagem de ofuscação shell no Windows (`7b05b12`), gate em Rust (`6557f21`), parada após 3 recusas (`2a563a4`) e aviso de `open` em segundo plano (`67d3757`). Há PRs abertos relevantes: `#2502` (`freefall talk` no Windows com barra e desenho), `#2499` (speech runtime on-device no MSI Windows), `#2498` (`MCP --require-app`), `#2494` (gate contra texto na tela que simula ordem), `#2493` (`VkKeyScanExW` no Notepad), `#2505` (detecção de mudanças pequenas no gate de captura), `#2510` e `#2523`. |

---

## Critérios de classificação

Cada funcionalidade recebe uma das sete classificações oficiais:

- **`Já existente no Lumen`**: capacidade já implementada em `windows/` e verificada em código (eventual validação no Windows real é apontada à parte).
- **`Implementada parcialmente`**: existe base parcial em `windows/`, porém falta parte do comportamento, contrato, cadência ou opção de configuração exigida pela spec.
- **`Ausente`**: não existe ainda em `windows/`.
- **`Implementada nesta etapa`**: reservada a itens entregues dentro da etapa atual de execução (nesta matriz de planejamento inicial `AV0`–`AV10`, ainda não há fatias implementadas).
- **`Incompatível com o Windows`**: recurso exclusivo de macOS ou Linux que não se aplica ao alvo Windows.
- **`Incompatível com as regras do Lumen`**: viola regras de privacidade, segurança, aprovação humana, CPU 0 %, segredos no Credential Manager, idioma, controlador único ou proibição de MCP/shell.
- **`Dependente de validação real`**: o comportamento ou paridade só pode ser confirmado/fechado com medição no hardware/Windows real (ex.: aceleração GPU Vulkan, latência/WER reais, colagem e foco em apps instalados).

---

## 1. Arara-voice (`davimatosms/Arara-voice`, base `74555e2` / `v0.7.0`)

### Síntese técnica observada no código

- **Arquitetura:** Java 21+ modularizada em `core/` (lógica pura, motores e stores JSON/JSONL) e `app/` (Swing + FlatLaf 3.8 + `SystemTray`), empacotada com `jlink`/`jpackage` + Inno Setup no Windows. Atalho global via `JNativeHook` 2.2.2 e colagem via clipboard + `java.awt.Robot` (`Ctrl+V`).
- **Reconhecimento e segmentação (`DefaultDictationEngine.java`):** captura 16 kHz mono; corte em pausas (`PAUSE = 600 ms`, `MIN_PART = 4 s`), corte em respiro (`SOFT_PART = 8 s`, `MAX_SOFT = 16 s`, `NO_BREATH = 4 s`, `GAP = 150 ms`) para manter o trecho final curto; normalização opcional de volume (`Settings.normalizeVolume`, `#149`); `CpuFallback.java` com marcador em disco (`whisper-nativo-em-teste` / `whisper-generico`) e `IsProcessorFeaturePresent(40)` para CPUs Windows x64 sem AVX2 (`#146`).
- **Prévia progressiva (`WhisperTranscriber.Preview` / `ParakeetTranscriber.tryTranscribe`):** thread dedicada (`arara-previa`, `MIN_PRIORITY`) com `AtomicBoolean` (`previewBusy`, sem fila). Roda a cada `2,4 s` de fala nova (`PREVIEW_EVERY`), janela máxima de `12 s` (`PREVIEW_MAX`), sobreposição de `500 ms` (`PREVIEW_OVERLAP`), desliga após 3 pré-visualizações seguidas acima de `2,0 s` (`PREVIEW_SLOW`). Com Whisper usa um segundo contexto com o modelo `LEVE` (`2` threads); com `RAPIDO` reutiliza o próprio `ParakeetTranscriber`. Nunca entra no texto colado.
- **Silêncio (`Vad.java`):** detecção por dBFS com piso adaptativo (`floorDb`), mínimo `-50 dBFS` e margem `+12 dB`, exigindo `3` blocos consecutivos (`~100 ms`). Silêncio por `2,5 s` (`SILENCE_AFTER`) muda estado para `SILENCE` (exibe `?` na arara); `5 min` sem fala (`TIMEOUT_AFTER`) encerra e ainda transcreve/salva/cola o que foi falado.
- **Modelos (`WhisperTranscriber.java`, `ParakeetTranscriber.java`, `ModelRouter.java`):** `LEVE` (`ggml-base.bin` ~148 MB), `EQUILIBRADO` (`ggml-small.bin`), `PRECISO` (`ggml-large-v3-turbo-q8_0.bin` ~874 MB, com migração segura a partir de `q5_0`) e `RAPIDO` (`Parakeet TDT 0.6B v3 int8` ~670 MB em `sherpa-onnx`, 4 arquivos com SHA-256 em commit fixo). `ModelRouter` mantém apenas um motor carregado por vez porque o Parakeet consome ~2–3 GB de RAM. Download por `Range`, timeout 30 s sem bytes, watchdog atômico (`#151`) e 3 tentativas automáticas.
- **Vulkan / Parakeet (`DECISOES.md`, `Gpu.java`, `WhisperTranscriber.java`):** no `74555e2`, **Windows e Linux rodam apenas em CPU** (`whisper-jni 1.7.1` não traz Vulkan; `Settings.accel = VULKAN` foi ocultado no `#145` e é ignorado). Aceleração GPU (`Metal`) existe apenas no macOS (`Gpu.java`, excluindo Apple M1). O `Parakeet` roda estritamente em CPU (`setProvider("cpu")`).
- **Animações das 5 araras (`Arara.java`, `Mascot.java`, `arte/gerar_especies.py`, `arte/gerar_sprites.py`):** 5 espécies (`caninde`, `azul`, `vermelha`, `lear`, `maracana`) em grade `31×42` (voo `81×58`) ampliadas em escala inteira (`NEAREST_NEIGHBOR`), com estados `pousada`/`fala_0`, `fala_1`, `fala_2` (histerese no bico + notinhas coloridas), `piscar` (3–5 s), `voo_0..5` (100 ms/quadro, pulinho `hop` e deriva `DRIFT = 34 px` no modo `ARARA` "Só a arara"), marca `?` no silêncio e voo de 2 ciclos no `PASTED`.
- **Atualização (`UpdateChecker.java`):** consulta `https://arara-voice.vercel.app/versao.json` ao iniciar e a cada 24 h; valida versão, plataforma, URL em `github.com/davimatosms/Arara-voice/releases/download/` e SHA-256; pergunta ao usuário (`Sim` / `Não` / `Pular esta versão`); executa `Arara-Setup-<v>.exe` no Windows.

### Tabela de paridade — Arara-voice vs. Lumen

| Funcionalidade (Arara-voice) | Referência no Arara (`74555e2`) | Estado atual no Lumen (`windows/`) | Classificação | Fatia / Observação |
|---|---|---|---|---|
| Arquitetura Java + Swing + FlatLaf + `JNativeHook` + Inno Setup | `app/`, `core/`, `instalador/arara.iss` | Tauri 2 + Rust (`src-tauri/`) + TypeScript (`src/`) + gancho Rust próprio (`hook/`) | `Incompatível com as regras do Lumen` | Não portar JVM, Swing ou `JNativeHook` (LGPL-3.0); manter stack Tauri/Rust nativa. |
| Integração macOS Dock / `hideDock` e Linux `evdev`/Wayland/`Ctrl+Shift+V` | `MacApp.java`, `MacDock.java`, `LinuxEvdev.java`, `LinuxPaste.java` | App focado no Windows (`windows/`) | `Incompatível com o Windows` | Ignorado nas fatias Windows (`AV4`–`AV6`). |
| Atalho global segurar/alternar, clique único mãos-livres e tecla de cancelar configurável | `GlobalHotkey.java`, `Settings.holdToTalk`, `cancelKey` | `flow/logic.rs`, `flow/mod.rs` (`one_tap_hands_free`, `cancel_key`, `effective_cancel_key`) | `Já existente no Lumen` | Preservar máquina de teclas em `AV0`/`AV5`; validar Alt/teclas reais no Windows. |
| Segurar tecla longa isolada (500–3000 ms, ex.: `CapsLock`, `RCtrl`, `F13`) | `Settings.longPress`, `longPressKey`, `longPressMs` (`#133`) | `flow/logic.rs` tem `HOLD_THRESHOLD` fixo e atalhos padrão/customizados, sem seletor de `500..3000 ms` para tecla única | `Implementada parcialmente` | Previsto em `AV5.2`. |
| Reconhecimento Whisper local PT-BR sem login, offline | `WhisperTranscriber.java` (`language="pt"`, prompt PT-BR) | `speech/mod.rs` (`DictationProfile::AraraPtBr`, `WHISPER` Turbo int8 via `sherpa-onnx`, `language_override("pt")`) | `Já existente no Lumen` | Perfil atual usa ONNX int8; `AV1` dá escolha explícita e identidade aos pesos. |
| Catálogo multi-modelo Whisper (`base`, `small`, `large-v3-turbo q8_0`) via GGML | `Settings.Model` (`LEVE`, `EQUILIBRADO`, `PRECISO`), `WhisperTranscriber` | `speech/mod.rs` tem apenas `WHISPER` (`whisper-large-v3-turbo-int8` ONNX) + `DIARIZER` | `Ausente` | Planejado em `AV1.2` (`whisper.cpp` via Rust preservando Turbo ONNX em `AV1.3`). |
| Modelo `Rápido` (`Parakeet TDT 0.6B v3 int8`) + exclusão mútua de motor (`ModelRouter`) | `ParakeetTranscriber.java`, `ModelRouter.java` | `Engine::Whisper` é o único executor em `speech/mod.rs` | `Ausente` | Planejado em `AV2.2` (com atribuição NVIDIA / CC-BY-4.0). |
| Fallback de CPU sem AVX2 no Windows x64 (`whisper-generico`) | `CpuFallback.java`, `whisper-generico.yml` | Não há detecção/fallback de binário sem AVX2 em `speech/mod.rs` | `Ausente` | Relevante ao introduzir `whisper.cpp` nativo na `AV1`/`AV2`. |
| Aceleração GPU / Vulkan no Windows (Whisper) | No Arara `74555e2` foi ocultada (`#145`, Windows/Linux só CPU; GPU só Metal no Mac) | `speech/mod.rs` não expõe enumeração/teste isolado Vulkan no Windows | `Dependente de validação real` | Planejado em `AV2.1` com teste isolado e fallback CPU; sem GPU compatível fica `NOT_RUN`. |
| Prévia ao vivo progressiva (infraestrutura base e UI separada confirmado/provisório) | `DefaultDictationEngine.java`, `LiveText.java` | `flow/live_preview.rs`, `flow/pill.rs`, `pill/live-preview.ts` (spans `confirmed` / `provisional`) | `Implementada parcialmente` | Base existe com `live_preview=false` por padrão (`store.rs`) e defeito aberto na 0.7.42 (`AV0` reproduz; `AV3` corrige e alinha cadência/consolidação). |
| Prévia com motor leve separado (`2` threads), cadência `2,4 s` / `12 s` / overlap `500 ms` e corte em pausas (`600 ms`) / respiro | `DefaultDictationEngine.java`, `WhisperTranscriber.Preview` | `live_preview.rs` usa janela fixa `5 s`, `MIN_PCM 1,2 s`, `GROWTH 1,1 s`, `TAIL 0,55 s`, no mesmo motor | `Ausente` | `AV3` corrige no motor atual; `AV1.1` compara prévia em motor leve separado. |
| Tratamento de silêncio adaptativo (`Vad.java`), marca `?` e timeout `5 min` | `Vad.java` (`2,5 s` silêncio, `5 min` timeout) | `flow/live_preview.rs` (`has_rms_frame`, limiar `0.008`), `flow/mod.rs` (`MAX_TAKE_SAMPLES` 10 min) | `Implementada parcialmente` | `AV4.2` adiciona estado visual "Sem fala detectada" / `?` sem apagar a frase. |
| Normalização opcional de volume para gravações baixas | `Settings.normalizeVolume` (`#149`) | `store.rs` (`boost_quiet`), `speech::audio::boost_quiet_voice` em `flow/mod.rs` e `live_preview.rs` | `Já existente no Lumen` | Expor/completar controles e ensaio em `AV5`. |
| Download robusto (`Range`, SHA-256, retomada `.part`, diagnóstico copiável, cancelar) | `Downloads.java`, `ModelDownload.java` | `speech/fetch.rs` + `speech/mod.rs` (Range, ETag, SHA-256, promoção atômica, diagnóstico sem URL) | `Já existente no Lumen` | Estender para catálogo de múltiplos modelos/componentes em `AV1` e `AV7`. |
| Pílula expandida única ao falar (arara à esquerda, 2 linhas, onda, repouso → ouvindo → pausado → mãos livres → transcrevendo → fim/erro) | `RecordingPopup.java`, `Waves.java`, `Mascot.java` | `pill/main.ts` usa cápsula compacta + cartão `live-preview` separado; `mascot.ts` tem SVG estático só em `listening`/`locked` | `Implementada parcialmente` | Transformação in-place especificada em `AV4` (sem criar janela paralela). |
| Animações das 5 araras (`caninde`, `azul`, `vermelha`, `de_lear`, `maracana`: pouso, piscar, fala 1/2, voo 0..5, deriva e notinhas) | `Arara.java`, `Mascot.java`, `araras/<id>/*.png` | `pill/mascot.ts` já define os 5 IDs em SVG simples próprio (com asa móvel CSS), sem quadros PNG de voo/piscar/fala | `Implementada parcialmente` | `AV4.4` reutiliza os 5 IDs, mapeia `de_lear` → `lear` e adota quadros originais MIT do Arara sob demanda. |
| Entrega segura no destino, restauração condicional do clipboard, `keepClipboard` e recuperação em falha ("Não foi possível colar") | `ClipboardPaster.java`, `FocusProbe.java`, `NotPastedPopup.java`, `Settings.keepClipboard` | `flow/paste.rs` (ator serial, epoch, restauração condicional, `keep_dictated_copied`), `flow/mod.rs` (`retryLast`, `copyLast`, `deliver_again_system`) | `Implementada parcialmente` | Há relato de colagem irregular na 0.7.42 e divergência quando `keep_days=0`; tratados em `AV0` e `AV5a`. |
| Histórico local, dicionário, estilos por app, frases-atalho (`Inside` / `Exact`) e sugestão de termos novos | `JsonlHistoryStore`, `DictionaryStore`, `SnippetStore`, `NewTerms` | `flow/store.rs`, `flow/text.rs` (`SnippetMode::Inside`/`Exact`, `validate_snippets`), `flow/transfer.rs` | `Implementada parcialmente` | Histórico, dicionário, estilos e snippets já existem; sugestão de termos e ajustes de UI/precedência fecham em `AV6`. |
| Atualização automática do próprio app Lumen | `UpdateChecker.java` (`versao.json`, `Arara-Setup.exe`) | `update.rs` (canal `windows-v` do Lumen em `playertwo1/lumen`, intervalo 6 h, SHA-256 GitHub) | `Já existente no Lumen` | Manter `update.rs` exclusivo do Lumen; não apontar para `versao.json` do Arara. |
| Acompanhamento de releases externas do Arara (`versao.json` / tags) e catálogo assinado de pacotes compatíveis | `site/versao.json`, tags `vX.Y.Z` | Não há catálogo assinado de pacotes externos nem verificador de releases do Arara | `Ausente` | Planejado em `AV7` (revisão em ambiente isolado sem executar instalador Java/DLL externa). |
| Latência, qualidade PT-BR e colagem no Windows instalado | Logs `fim→colado N ms`, `E2E.java` | Suíte Node/DOM simulada e testes Rust unitários passam; microfone/foco/colagem reais pendentes | `Dependente de validação real` | Coberto por `AV0`, `AV2.3` e Aceite integrado. |

---

## 2. DeskDive (`lymvista/DeskDive`, bases `4cff136` e `b1b87d6` / `v0.4.1`)

### Síntese técnica observada no código

- **Arquitetura Rust (`Cargo.toml`, `docs/architecture.md`):** binário/crate único `deskdive` (`v0.4.1`, Rust edition 2024, MSRV 1.89) organizado em:
  1. Superfícies (`src/cli/`, `src/tui/`, `src/mcp.rs`, `src/connect/`, `src/overlay/`, `src/tray/`).
  2. Daemon residente + IPC (`src/daemon/`, `src/host/`, `DesktopClaim` em `src/control/claim.rs` via `runtime.lock`, Named Pipe com SID no Windows / socket `0700` no Unix, ACP local em `acp.rs`/`uplink.rs`).
  3. Controle single-writer (`src/control/`: `Owner`, `Authority`, `Gate`, `Motion`, `Calm` 300 ms, `ProgressGuard`, `RepeatGuard`, `owner/review.rs`).
  4. Roteador de 5 papéis (`src/models/`): `Speech` (transcrição/EOT/keyword), `Brain` (Anthropic, OpenAI, Gemini HTTP/Live, Ollama, DeepSeek, Qwen), `Decide` (`os_then_vlx`, local/OpenAI/Ollama), `Motor` (grounding/vision/Dexter), `Verify` (`Os` predicados locais + `Visual`).
  5. Quatro backends desktop (`src/desktop/`: Win32, macOS `ScreenCaptureKit`, Linux X11, Linux Wayland).
- **Evolução entre `4cff136` e `b1b87d6` (`v0.4.0` e `v0.4.1`):** introduziu recusa de ações sujeitas a confirmação sem HUD ativo (`5e6822a`), prazo aplicado em esperas (`8b20a6c`), threshold de fala menor para palavras curtas (`def787a`), matching rigoroso em camadas de `focus_window` com relato de janelas ambíguas e fim de substring por window-class (`1496a3c`, `bc80d71`), fallback `AppActivate` no Win32 (`a88b028`), timestamps em multi-click Win32 (`33fd4c5`), detecção de cursor piscante como flicker em ROI (`c5db6f5`) e `coordinate_space` no motor (`82895df`).
- **Invalidação de cena e intervenção humana (`gate.rs`, `owner/review.rs`, `owner.rs`):**
  - `ProgressGuard` pausa após `3` ações consecutivas sem progresso visual/OS (`FrameGate` 256×160 + ROI + `OsDelta` + monitores).
  - `RepeatGuard` bloqueia após `4` ações idênticas seguidas (tolerância de clique `0.008`).
  - `ReviewApproval` só pode ser criado internamente por `control` a partir de `ReviewOrigin::PhysicalHud` ou `PhysicalShortcut`; `owner/review.rs` vincula `review_id`, `presentation_id`, `original_bounds`, checa `on_display`, e exige `Rechecked` antes de executar.
  - `MonitorState::AwaitingPhysicalInput` pausa a execução e libera entradas quando há intervenção física humana.
- **Verificação (`src/models/verify/mod.rs`, `tests/control_suite.rs`, `tests/verify_suite.rs`):** `Os` avalia predicados determinísticos (`WindowTitleContains`, `FocusChanged`, etc.) devolvendo `Confirmed`, `Contradicted` ou `Uncertain`; `Visual` combina `os_then_vlx` quando configurado.
- **Licenças:** Dual **`MIT OR Apache-2.0`** (`Cargo.toml`, `LICENSE-MIT`, `LICENSE-APACHE`), mais `NOTICE` e `THIRD_PARTY_LICENSES/` (inclui `tiny-skia` BSD-3-Clause, `ratatui`/`freefall`/`open-skydive` MIT, `OFL-1.1`).
- **Incompatibilidades diretas com o Lumen:**
  1. **Segundo controlador:** daemon residente + `DesktopClaim` (`runtime.lock`) criam um segundo dono do desktop concorrente com `computer_use/acao.rs` e mantêm estado residente em disco.
  2. **Segundo microfone:** `src/audio/` (`wasapi.rs` / `cpal`) e `src/models/speech/` abrem captura própria de áudio concorrente com o microfone único do Lumen.
  3. **MCP, remoto e credenciais:** `src/mcp.rs` expõe servidor MCP para agir no desktop; `src/connect/` altera configs de hosts externos; `src/daemon/uplink.rs` acopla ACP externo; `src/config/credentials.rs` salva credenciais em arquivo `0600` fora do Credential Manager.
  4. **Binários sem Authenticode:** a release `v0.4.1` não possui assinatura Authenticode Windows (exige homologação e política de catálogo da `AV7`/`AV10`).

### Tabela de paridade — DeskDive vs. Lumen

| Funcionalidade (DeskDive) | Referência no DeskDive (`b1b87d6` / `4cff136`) | Estado atual no Lumen (`windows/`) | Classificação | Fatia / Observação |
|---|---|---|---|---|
| Separação contratual de papéis (`Speech`, `Brain`, `Decide`, `Motor`, `Verify`) | `src/models/`, `docs/architecture.md` | Módulos separados (`speech/`, `voice/`, `computer_use/`), mas sem trait unificado de adaptadores intercambiáveis | `Implementada parcialmente` | Contrato versionado de motores em Rust entra em `AV10.1` e `AV10.2`. |
| Controle por acessibilidade antes de visão/mouse e bloqueio de senhas/elevação | `src/desktop/win32/`, `src/control/block.rs` | `computer_use/acao.rs`, `leitura.rs`, `adaptador.rs`, `bloqueio.rs` (via `agent-desktop`, limite 8 passos) | `Já existente no Lumen` | Preservar `bloqueio.rs` (senhas, UAC, admin, cofre) e `Via::Acessibilidade` primeiro. |
| Aprovação local impossível por voz/automação/MCP (`ReviewOrigin` física) | `src/control/owner/review.rs` | `computer_use/autorizacao.rs` + cartão no chat + `voice_via_chat` não aprova por voz | `Já existente no Lumen` | Revalidar em `AV9.3` para garantir zero bypass por voz ou retorno tardio. |
| Janela ambígua: perguntar quando há duas janelas de mesmo título / matching estrito | `focus_window` tiered matching (`1496a3c`, `bc80d71`, PR `#204`) | `leitura.rs` lista janelas por `--app` e aceita `janela` opcional; seleção interativa quando há duas janelas homônimas não está padronizada na voz/ação | `Implementada parcialmente` | Exigido em `AV8.3`, `AV8.8` e `AV9.4` ("Qual janela você quis dizer?"). |
| Invalidação de cena antiga (`original_bounds`, `Rechecked`, mudança de foco/monitor) | `src/control/owner/review.rs`, `gate.rs` | `acao.rs` relê janela e controle antes de cada passo, mas não invalida plano aprovado por mudança de bounds/monitor/foco externo nem expira cena por turno | `Implementada parcialmente` | `AV9.1` e `AV9.4` vinculam plano a turno, `pid + start_time`, `hwnd`/ID e validade. |
| `ProgressGuard` / `RepeatGuard` (parar após ações sem efeito ou repetidas) | `src/control/gate.rs` | `acao.rs` para após 2 falhas seguidas na mesma via e tem `MAX_PASSOS = 8`, mas não detecta falta de progresso visual/OS global | `Implementada parcialmente` | Completar verificação independente e parada por ausência de efeito em `AV9.1` e `AV9.7`. |
| Intervenção humana física (movimento/tecla física pausa e solta entradas) | `MonitorState::AwaitingPhysicalInput` em `src/control/owner.rs` | `computer_use/esc.rs` vigia apenas `VK_ESCAPE` (`GetAsyncKeyState` a cada 30 ms); não detecta movimento físico do mouse ou digitação humana durante a ação | `Ausente` | Planejado em `AV9.2` e `AV9.8` (distinguir entrada sintética de física e soltar teclas/botões). |
| Parada centralizada (Esc único, botão na ilha, voz "para"/"espera", pausa geral) | `src/control/owner.rs` + stop no MCP | `esc.rs`, botão "Parar" na ilha e `voice/command.rs::parar_escuta` existem em fluxos separados | `Implementada parcialmente` | Unificação com revogação prévia de entrada e cancelamento por voz local em `AV8.9` e `AV9.8`. |
| Verificação pós-ação independente (`Verify::Os` / `Verify::Visual`) | `src/models/verify/mod.rs`, `tests/verify_suite.rs` | `computer_use/resultado.rs` exige `Desfecho::EfeitoConfirmado` via releitura em `acao.rs` | `Implementada parcialmente` | `AV9.7` exige distinguir `verificado`, `cancelado`, `falhou` e `inconclusivo` antes da ação; visão opcional só com consentimento. |
| Suíte de testes automatizados equivalente a `control_suite` e `verify_suite` | `tests/control_suite.rs`, `tests/verify_suite.rs` | Testes unitários em `acao.rs`, `esc.rs`, `bloqueio.rs` | `Implementada parcialmente` | Adaptar suíte com desktop falso em `AV9` (aceite integrado). |
| Execução opcional do DeskDive como motor externo homologado | `deskdive` CLI/host no Windows (`v0.4.1`) | Não integrado | `Ausente` | Depende do catálogo (`AV7`) e prova de isolamento em 1 passo por autorização (`AV10.3`). |
| Daemon residente (`DesktopClaim`), segundo microfone (`cpal`/`wasapi`), servidor `mcp.rs`, `connect/`, `uplink` e credenciais `0600` | `src/daemon/`, `src/audio/`, `src/mcp.rs`, `src/connect/`, `src/config/credentials.rs` | Lumen usa controlador único, microfone único, sem MCP de tela e segredos no Credential Manager | `Incompatível com as regras do Lumen` | Bloqueados expressamente em `motores.md`, `AV9.3` e `AV10.3`/`AV10.8`. |
| Backends Linux X11/Wayland (`kwin.rs`, `wayland.rs`) e macOS (`ScreenCaptureKit`, `AppKit`) | `src/desktop/x11/`, `wayland.rs`, `macos/` | Alvo exclusivo Windows | `Incompatível com o Windows` | Fora do escopo do Lumen Windows. |
| Comportamento real de controle Win32, latência, ROI/flicker e tomada física em desktop instalado | `tests/native_win32_suite.rs` | `computer_use` real pendente de validação do dono | `Dependente de validação real` | Coberto em `AV10.3`, `AV10.9` e `AV10.10`. |

---

## 3. Freefall (`walidboulanouar/freefall`, base `67d3757` / `v0.3.0`)

### Síntese técnica observada no código

- **Arquitetura geral:** cérebro em Python (`src/freefall/`, WebSocket loopback `ws://127.0.0.1:8765/v1/session`, roteamento para provedores e gate de segurança com porte parcial para Rust em `clients/brain/`) acoplado a clientes nativos por SO.
- **Cliente Windows (`clients/windows/`, `v0.3.0` / `67d3757`):** binário headless CLI (`freefall-windows`), per-monitor DPI aware v2, que inicia o cérebro empacotado localmente (`brain.rs`) e autentica via `owner_nonce` / `owner_proof` (HMAC-SHA256). Usa:
  - Captura: `Windows.Graphics.Capture` + D3D11 + WIC JPEG (`win/capture.rs`, `frame.rs`).
  - Acessibilidade: `IUIAutomation` em uma única requisição em cache (`win/ax.rs`, `uia.rs`); `IsPassword` é cacheado e campos de senha nunca têm valor lido nem recebem ações por elemento.
  - Entrada: `SendInput` (1 caractere a cada 15 ms para evitar corrupção no Notepad, com `EVENT_TAG` em `dwExtraInfo`) apenas em modo `drive`; porém **`--mode drive` é recusado no cliente Windows headless** em `clients/core/src/runner.rs` por falta de UI de consentimento.
  - Monitor de usuário (`hooks.rs`, `win/monitor.rs`): `WH_KEYBOARD_LL` e `WH_MOUSE_LL` em thread própria; falha de `GetMessageW` (`-1`) aciona parada fail-safe (`hooks_lost`).
  - Lista de janelas (`winlist.rs`): recusa `--private WindowsTerminal` (abas misturam programas) e `--private ApplicationFrameHost` (apps Store devem ser nomeados pelo executável próprio).
- **`background.rs` (execução sem mover ponteiro nem roubar foco):** exige `--private APP`. Ações em elementos usam UI Automation (`InvokePattern`, `TogglePattern`, `SelectionItemPattern`, `ExpandCollapsePattern`, `ValuePattern.SetValue`, `SetFocus`). Linhas brutas (`click X Y`, `type`, `press`) viram mensagens de janela Win32 (`WM_LBUTTONDOWN`/`UP`, `WM_RBUTTONDOWN`/`UP`, `WM_MBUTTONDOWN`/`UP`, `WM_MOUSEWHEEL`/`HWHEEL`, `WM_KEYDOWN`/`UP`, `WM_CHAR`) enviadas apenas a janelas cujo dono conferiu com o `TargetBinding` vinculado. **Atalhos com modificadores** (`ctrl`, `alt`, `shift`, `win`, `cmd`, `fn`) são recusados em `background.rs` e exigem modo `drive`.
- **Guia (`--mode guide` + `src/freefall/draw.py`):** modo somente-leitura (`posts_nothing() == true`) no qual o modelo emite primitivas de desenho (`box`, `circle`, `ellipse`, `line`, `arrow`, `stroke`, `step`, `label`, `card`, `text`, `pen`, `marker`, `answer`) ligadas inclusive a elementos `#N`. No `67d3757`, o protocolo e o runner aceitam `--mode guide`, porém o cliente Windows headless não tem camada gráfica de overlay implementada (no macOS o overlay nativo desenha).
- **Simulação (`--mode dry-run`):** padrão do `freefall-windows`; desativa qualquer mutação (`input_backend = "dry-run"`, `posts_nothing() == true`) e imprime ações planejadas em stdout.
- **Escopo por app (`--private APP`, `clients/core/src/privacy.rs`):** vincula a sessão por `TargetBinding { pid, start_time }` (`GetProcessTimes` no Windows, evitando reuso de PID). No modo `Private`, captura somente as janelas visíveis do processo vinculado compostas sobre preto, sem jamais cair para tela inteira (`Refusal::NoTargetWindow` se não houver janela).
- **Licença:** **`MIT`** (`LICENSE`, Copyright 2026 Freefall contributors). Usa crate `windows = "=0.62.2"` (`MIT OR Apache-2.0`).
- **Incompatibilidades diretas com o Lumen:**
  1. **Esc duplo (`src/freefall/safety/killswitch.py`, `hooks.rs`):** exige duas pressões de `Esc` dentro de `1,0 s`; o Lumen exige **Esc único imediato** (`AV9.2`/`AV9.8`).
  2. **Captura integral padrão (`CaptureScope::FullScreen`):** sem `--private APP`, o cliente Windows compartilha o monitor inteiro (display 1) por padrão; o Lumen proíbe captura integral implícita e exige escopo explícito mínimo + consentimento prévio (`AV9.4`, `motores.md`).
  3. **Saída zero em cancelamento (`clients/core/src/runner.rs::exit_code`):** retorna exit code `0` quando o usuário cancela por Esc duplo (e também em check sem `--text`), mascarando cancelamento como sucesso se não houver verificação independente (`AV9.7`).
  4. **Drive recusado e dependência de visão:** o binário Windows `67d3757` recusa `--mode drive`, e o fluxo normal do Freefall envia screenshots contínuos ao cérebro (no Lumen, visão é último recurso consentido, após API e acessibilidade).

### Tabela de paridade — Freefall vs. Lumen

| Funcionalidade (Freefall) | Referência no Freefall (`67d3757` / `v0.3.0`) | Estado atual no Lumen (`windows/`) | Classificação | Fatia / Observação |
|---|---|---|---|---|
| Cliente Windows em prévia recebendo texto sintético e protocolo estruturado | `clients/windows/`, `clients/core/` | Lumen já tem `flow/agente.rs` + `computer_use/acao.rs`, sem adaptador Freefall | `Ausente` | Homologação do cliente Windows em loopback (`--fake` primeiro) em `AV10.4`. |
| Execução em segundo plano via UIA patterns (`Invoke`, `Value`, `Toggle`, `Select`) sem mover ponteiro | `clients/windows/src/uia.rs`, `win/ax.rs` | `computer_use/adaptador.rs` + `acao.rs` já usam `click` e `set-value` do `agent-desktop` antes de `--headed` | `Já existente no Lumen` | Garantir em `AV9.5` que não roube foco nem caia para `--headed` sem pausa/aviso. |
| Mensagens de janela em segundo plano para linhas brutas (`PostMessage` para alvo vinculado, recusando modificadores) | `clients/windows/src/background.rs` | Lumen cai para `--headed` (mouse/teclado reais) quando UIA não atende; não envia `WM_*` em segundo plano e não pausa declarando necessidade de foco | `Ausente` | `AV9.5` define contrato de segundo plano e pausa quando o app exigir primeiro plano ou modificadores. |
| Modo Simular (`dry-run`: plano legível sem mutação) | `clients/core/src/runner.rs` (`Mode::DryRun`) | Não há modo "Simular" no Hub/pílula antes da execução (existe apenas cartão de aprovação de passo/plano) | `Ausente` | Planejado em `AV8.4` e `AV8.5` (exigindo nova observação e autorização antes de executar). |
| Modo Guia visual (`guide`: seta/contorno sem sintetizar entrada, com narração e texto equivalente) | `Mode::Guide`, `src/freefall/draw.py` (sem overlay implementado no Windows headless `67d3757`) | Não existe modo "Mostrar / Guia visual" com overlay sobre controle de outro app | `Ausente` | Planejado em `AV8.4` e `AV8.6` (seta/contorno fora da área clicável + Narrador + zero entrada sintética). |
| Escopo por aplicativo vinculado (`pid` + `start_time`) e recusa de container de abas/Store frame (`WindowsTerminal`, `ApplicationFrameHost`) | `clients/core/src/privacy.rs` (`TargetBinding`), `winlist.rs` | `computer_use/autorizacao.rs` e `leitura.rs` filtram por nome do app e janela; não vinculam `pid + start_time` nem bloqueiam `ApplicationFrameHost` | `Implementada parcialmente` | `AV9.4` vincula processo, início da instância e identificador da janela, separando observar e agir. |
| Proteção de campos de senha (`IsPassword`) e nunca ler/digitar neles | `uia.rs` (`reads_value`, `plan_act`) | `computer_use/leitura.rs::protegido` e `bloqueio.rs` | `Já existente no Lumen` | Manter invariante em todos os modos e motores. |
| Regra de negação contra ofuscação de shell no Windows | `clients/brain/gate/src/deny.rs` (`7b05b12`) | Lumen não gera comandos shell a partir da fala e usa ferramentas declaradas (`AGENTS.md`) | `Já existente no Lumen` | Nunca produzir shell a partir da fala (`motores.md`). |
| Esc duplo (`KillSwitch` 1 s) para parar execução | `src/freefall/safety/killswitch.py`, `clients/windows/src/hooks.rs` | Lumen usa **Esc único** (`computer_use/esc.rs`) | `Incompatível com as regras do Lumen` | `AV9.2`, `AV9.8` e `AV10.4` impõem Esc único central; rejeitar se o adaptador exigir Esc duplo sem mediação. |
| Captura de tela inteira como escopo padrão (`FullScreen`) | `CaptureScope::FullScreen` quando `--private` é omitido | Lumen usa UIA por app autorizado sem captura integral padrão | `Incompatível com as regras do Lumen` | `AV9.4` e `AV10.4` proíbem tela inteira implícita e exigem consentimento antes do primeiro quadro. |
| Código de saída `0` no cancelamento por Esc | `clients/core/src/runner.rs::exit_code` | Lumen distingue desfechos explícitos (`resultado.rs`, cancelamento) | `Incompatível com as regras do Lumen` | `AV9.7` e `AV10.4` proíbem tratar saída zero isolada como sucesso. |
| Cliente macOS Swift (`app/`) e cliente Linux (`clients/linux/`) | `app/Sources/`, `clients/linux/` | Alvo exclusivo Windows | `Incompatível com o Windows` | Fora do escopo do Lumen Windows. |
| Comportamento real de `freefall-windows`, `background.rs` (atalhos/foco) e `--mode drive` | `clients/windows/README.md` (ainda sem teste real de desktop no `67d3757`) | Não instalado/homologado no Windows | `Dependente de validação real` | Coberto em `AV10.4` (testar `dry-run`, `guide` e `background` separadamente) e `AV10.10`. |

---

## 4. Quadro consolidado de licenças e restrições de redistribuição

| Origem | Componente / Escopo | Licença verificada | Impacto no Lumen (Windows) |
|---|---|---|---|
| **Arara-voice** (`74555e2`) | Código Java (`core/`, `app/`), scripts de arte e capturas | **MIT** (`LICENSE`, Copyright 2026 davimatosms) | Referência livre para estudo e portabilidade; não executar instalador Java nem copiar JARs. |
| **Arara-voice** (`74555e2`) | Arte da arara-canindé e sprites gerados (`arte/`, `araras/`) | **MIT** (`THIRD_PARTY_NOTICES.md`) | Conferir cobertura de todas as 5 variantes (`caninde`, `azul`, `vermelha`, `lear`, `maracana`) e manter atribuição MIT ao empacotar (`AV4.4`). |
| **Arara-voice** (`74555e2`) | Pesos Whisper (`ggml-base`, `small`, `large-v3-turbo-q8_0`) | **MIT** (OpenAI / `ggerganov/whisper.cpp`) | Compatível para download sob demanda com verificação de SHA-256 em commit fixo (`AV1.2`). |
| **Arara-voice** (`74555e2`) | Pesos Parakeet TDT 0.6B v3 int8 ONNX | **CC-BY-4.0** (NVIDIA / `sherpa-onnx`) | Compatível; exige exibir atribuição NVIDIA + CC-BY-4.0 na UI/sobre (`AV2.2`). |
| **Arara-voice** (`74555e2`) | `JNativeHook` 2.2.2 (`LGPL-3.0`/`GPL-3.0`), `OpenJDK 21` (`GPL-2.0+CE`), `Inno Setup` (não OSI) | **LGPL / GPL+CE / própria** | **Não empacotar** no Lumen; o Lumen usa gancho Rust próprio, Tauri/Rust nativo e empacotamento próprio. |
| **DeskDive** (`b1b87d6`) | Código Rust (`deskdive` `v0.4.1`) e documentação | **MIT OR Apache-2.0** (`Cargo.toml`, `LICENSE-MIT`, `LICENSE-APACHE`) | Compatível; pacote Windows da release `v0.4.1` não tem assinatura Authenticode — não instalar direto da release externa sem catálogo assinado (`AV7`/`AV10.3`). |
| **Freefall** (`67d3757`) | Cérebro Python + `clients/core` + `clients/windows` (`v0.3.0`) | **MIT** (`LICENSE`), crate `windows 0.62.2` (`MIT OR Apache-2.0`) | Compatível; pacote Windows não tem assinatura Authenticode — exige homologação isolada e catálogo assinado (`AV7`/`AV10.4`). |

---

## 5. Resumo das lacunas abertas para o plano `AV0`–`AV10`

1. **`AV0` → `AV3` → `AV4` → `AV5a` (prioridade imediata no motor instalado):** reproduzir e eliminar prévia ausente/colagem irregular da `0.7.42`, alinhar consolidação trecho a trecho (`confirmed`/`provisional`), transformar a própria pílula in-place com os quadros das 5 araras e exigir evidência/mensagem honesta de entrega sem duplicar histórico quando `keep_days=0`.
2. **`AV1` → `AV2` → `AV5` → `AV6` (modelos, hardware e fluxo completo de ditado):** adicionar catálogo multi-modelo GGML (`base`/`small`/`turbo q8_0` preservando Turbo ONNX int8), estudar `CpuFallback` sem AVX2, testar Vulkan isolado + `Parakeet` (`Rápido`, CC-BY-4.0) com exclusão mútua de memória, completar assistente/atalho longo (`500–3000 ms`) e sugestão de termos no dicionário.
3. **`AV7` → `AV8` → `AV9` → `AV10` (catálogo, conversa, controle seguro e motores intercambiáveis):**
   - Aproveitar do **DeskDive**: separação de 5 papéis, invalidação estrita de cena (`bounds`/`pid`/`monitor`), pausa por intervenção física humana, recusa sem HUD e verificação independente por predicado OS antes de visão.
   - Aproveitar do **Freefall**: modos `Mostrar` (guia visual sem entrada sintética), `Simular` (`dry-run` sem mutação), vínculo `pid + start_time` no escopo privado e execução em segundo plano sem roubar foco nem mover cursor (pausando quando exigir primeiro plano ou modificadores).
   - **Rejeitar expressamente** em ambos: daemon residente como segundo controlador, segundo microfone, servidor MCP de tela, escrita de configs de agentes, segredos fora do Credential Manager, Esc duplo, captura integral padrão e código de saída `0` em cancelamento.
   - **Validação real obrigatória (`Dependente de validação real`):** Vulkan real, latência/WER comparados, colagem/foco no Windows instalado, tomada física pelo mouse, interrupção por voz e aceite final com o dono (`AV10.10`).
