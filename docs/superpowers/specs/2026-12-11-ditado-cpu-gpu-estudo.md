# Estudo: requisitos de CPU e GPU do ditado do Lumen (Fase 5 da Arara 0.7.0)

**Estado:** estudo em documento, sem mudança de código, binário, dependência ou comportamento. Cumpre a seção 7 de [2026-12-10-arara-070-ditado-pt-br.md](2026-12-10-arara-070-ditado-pt-br.md). Base: commit `5262f6c2` da main. Referências só de contexto: [Arara #145](https://github.com/davimatosms/Arara-voice/pull/145) e [#146](https://github.com/davimatosms/Arara-voice/pull/146) (o texto dos PRs não foi lido para este estudo; as notas do Arara não provam falha equivalente no Lumen).

Legenda: **[C]** confirmado no código, com `arquivo:linha`. **[NOT RUN]** sem teste em hardware ou sem fonte no repositório. Caminhos relativos a `windows/`.

## 1. Como o Lumen roda o ditado (vale para todas as engines)

- **[C]** Um único runtime: `sherpa-onnx` 1.13.8, `default-features = false`, feature `static`, "onnxruntime included" (`src-tauri/Cargo.toml:53`; versão fixada em `Cargo.lock:4505-4506`). Não há feature de GPU, nem crate `ort`, `whisper-rs`, `candle` ou similar no `Cargo.toml`.
- **[C]** O `Cargo.toml` não declara nenhuma feature, flag ou provider de AVX2, Vulkan, DirectML, CUDA ou CoreML. `build.rs` só chama `tauri_build::build()` (`src-tauri/build.rs:1-3`). Não existe `.cargo/config.toml` (nem `target-cpu`/`rustflags`) no repositório. Nenhum arquivo `.rs`, `.toml`, `.yml` ou `.json` do projeto cita AVX, Vulkan ou DirectML (busca em 2026-12-11; só esta spec e a da Fase 0.7.0 citam).
- **[C]** A biblioteca nativa não é compilada pelo Lumen: o `build.rs` do crate `sherpa-onnx-sys` baixa um tarball pré-compilado do GitHub release do sherpa-onnx (`sherpa-onnx-v1.13.8-win-x64-static-MT-Release-lib.tar.bz2`, `linux-x64-static-lib`, `win-arm64`, `osx-*`) (fonte do crate em `~/.cargo/registry`, `sherpa-onnx-sys-1.13.8/build.rs:366-408`). Logo, as instruções de CPU usadas (AVX2 etc.) e os kernels do onnxruntime são os do binário upstream. **[NOT RUN]** O conteúdo desse binário (se exige AVX2 em tempo de execução, se tem dispatch para CPU sem AVX2) não está no repositório do Lumen e não foi inspecionado nem executado aqui.
- **[C]** Provider: o Lumen não define `provider` em nenhuma config (`src-tauri/src/speech/mod.rs:420-430`, `476-485`, `727-735`; `grep provider` em `speech/` só acha comentário). `OfflineModelConfig.provider` é `Option<String>` (`sherpa-onnx-1.13.8/src/offline_asr.rs:475`), então fica `None`. **[NOT RUN]** O valor efetivo do provider quando nulo é decidido na camada C do sherpa-onnx (esperado: `cpu`), não confirmado no código do Lumen nem em execução. Em outros módulos do crate o default explícito é `Some("cpu")` (ex.: `offline_speaker_diarization.rs:55`), o que sugere CPU, sem provar para o reconhecedor.
- **[C]** Threads: `threads()` = `available_parallelism().clamp(1, 4)`, ou 2 se indisponível (`speech/mod.rs:405-407`), usado em Parakeet, Whisper e diarização (`mod.rs:430, 485, 730, 732`). Ou seja, no máximo 4 threads de CPU, sem seleção de GPU.
- **[C]** Modelos são sempre `int8` ONNX (`mod.rs:60-135`), baixados sob clique do usuário, verificados por SHA-256 em revisão fixa do Hugging Face.
- **[C]** Falha de carga: `OfflineRecognizer::create` retorna `Option`; em falha o Lumen só registra "could not be loaded" e guarda `None` (`mod.rs:431-436`, `487-492`). **Não há fallback de provider** (GPU para CPU) porque só existe CPU. O que existe é fallback de engine, descrito abaixo.
- **[C]** O WebView do Windows usa `--disable-gpu` (`src-tauri/tauri.conf.json:38`, `tauri.windows.conf.json:27`). Isso é só a interface (WebView2), não o ASR.
- **[NOT RUN]** Nenhuma medição de tempo de carga, latência, uso de CPU/RAM ou compatibilidade de CPU em hardware real foi feita para este estudo. Pelo código, só existem os logs "Parakeet loaded in …" e "Whisper loaded in …" (`mod.rs:433, 489`), que o dono pode coletar.

## 2. Por engine e plataforma

### 2.1 Parakeet (padrão)

Modelo Parakeet TDT 0.6B v3 int8, ~670 MB (`mod.rs:60-90`), via sherpa-onnx `OfflineTransducerModelConfig`, `model_type = "nemo_transducer"` (`mod.rs:420-429`).

| Plataforma | Requisito de CPU/GPU no código | Fallback | Evidência |
|---|---|---|---|
| Windows x64 | CPU, até 4 threads; sem GPU; libs estáticas win-x64 upstream | Nenhum de provider. Perfil Parakeet não troca de engine | [C] `Cargo.toml:53`, `mod.rs:405-436`. AVX2: [NOT RUN] |
| Windows ARM64 | Mesmo código; upstream tem archive `win-arm64` | Nenhum | [C] `sherpa-onnx-sys build.rs:388`. Build/execução ARM64: [NOT RUN] (o CI usa `windows-latest`, `.github/workflows/windows.yml:25`) |
| Linux x64 | CPU, até 4 threads; archive `linux-x64-static-lib` | Nenhum | [C] `build.rs:373`; CI de Linux em `.github/workflows/linux.yml`. Execução em hardware: [NOT RUN]. O dono não precisa de Linux (memória do projeto): sem trabalho novo |
| macOS | O app em `windows/` não é o app do Mac. O Mac usa Parakeet via FluidAudio (`speech/mod.rs:3-4`, código Swift em `NotchBuddy/`) | n/d | [C] só o comentário. Requisitos CoreML/ANE do Mac: fora do escopo do Lumen, [NOT RUN] |

### 2.2 Whisper (opcional, `speech_model = "whisper"`)

Whisper Large v3 Turbo int8, ~1 GB (674.716.297 + 361.080.764 + 816.730 bytes; `mod.rs:116-135`, teste em `mod.rs:796`), via `OfflineWhisperModelConfig`, `task = "transcribe"` (`mod.rs:476-484`). Carrega no primeiro uso, e o comentário do fluxo registra ~1 GB de memória (`flow/mod.rs:187`).

| Plataforma | Requisito | Fallback | Evidência |
|---|---|---|---|
| Windows x64/ARM64 | Mesmo runtime CPU, até 4 threads; sem GPU | Se o Whisper não carrega, `transcribe_profile` cai para Parakeet (perfil Whisper não exige Whisper) | [C] `mod.rs:602-609`. Latência real em CPU sem AVX2: [NOT RUN] |
| Linux x64 | Idem; o perfil `"whisper"` não tem `cfg(windows)` | Idem | [C] `mod.rs:155-158` |
| macOS | Fora do escopo do `windows/` | n/d | [NOT RUN] |

Observação: o ditado ao vivo (prévia) usa `transcribe_profile_exact`, que **nunca troca de engine** e devolve `None` se o modelo faltar ou falhar ao carregar (`mod.rs:611-620`).

### 2.3 Perfil Arara PT-BR (`arara_pt_br`)

Não é um motor próprio. É o Whisper Large v3 Turbo do item 2.2 com idioma forçado em `pt` e limpeza de texto desligada (`mod.rs:149-185`, testes em `mod.rs:753-770`). Portanto herda todos os requisitos do Whisper e não traz nenhum modelo, binário ou runtime do Arara.

| Plataforma | Requisito | Fallback | Evidência |
|---|---|---|---|
| Windows | = Whisper (CPU, até 4 threads) | **Proibido por desenho:** `requires_whisper()` impede cair para Parakeet; se o Whisper falha, devolve `None` | [C] `mod.rs:163-165`, `608`, `617` |
| Linux / macOS | O perfil só existe no Windows: `from_pref` devolve Parakeet fora dele | Parakeet | [C] `mod.rs:158`, teste `mod.rs:756-757` |

## 3. O que não se aplica ao Lumen (e por quê)

- **Fallback AVX2 e opção Vulkan do Arara** (assunto dos PRs #145 e #146): no Lumen não há build próprio do onnxruntime nem de `whisper.cpp`; o Lumen só liga uma lib estática pré-compilada do sherpa-onnx. Logo não há "seletor de backend", "opção Vulkan" nem flag de CPU para esconder ou manter. **[C]** pelo `Cargo.toml` e `build.rs`. Se o binário upstream trava em CPU sem AVX2: **[NOT RUN]** (sem máquina compatível).
- **GPU:** o Lumen não oferece aceleração por GPU no ditado; portanto não há aceleração funcional a preservar nem a desativar. **[C]** `Cargo.toml:53` + ausência de `provider`.

## 4. Lacunas abertas (todas NOT RUN)

1. Rodar o ditado (Parakeet, Whisper, Arara PT-BR) numa CPU sem AVX2, ou confirmar com o binário upstream, e ver se o app abre e se há crash na carga. Sem reprodução, nada muda.
2. Medir tempo de carga e de transcrição nos três perfis no Galaxy Book (Intel Arc), lendo os logs `Parakeet loaded in` / `Whisper loaded in`.
3. Confirmar o provider efetivo quando `provider = None` (log verboso do sherpa-onnx ou leitura do fonte C da versão 1.13.8).
4. Windows ARM64 e Linux: execução real não verificada.

Qualquer mudança (provider explícito, nova feature do sherpa-onnx, GPU) só entra em PR separado, depois que um ambiente compatível reproduza crash ou uma opção se prove inócua (seção 7 da spec).

## 5. Resultado do estudo

- **PASS** (critério da seção 7: separado por engine/plataforma, com evidência ou NOT RUN, comportamento existente preservado): as seções 1 e 2 separam Parakeet, Whisper e Arara PT-BR por Windows, Linux e macOS, cada afirmação marcada [C] com arquivo:linha ou NOT RUN. Nenhum código, binário, dependência ou opção foi alterado.
- **FAIL:** nenhum item. Não foi proposto binário novo, suporte prometido, GPU forçada nem remoção de opção.
- **NOT RUN:** os quatro itens da seção 4 (testes em hardware). A conclusão sobre o provider efetivo e sobre AVX2 do binário upstream continua inferida, não medida.
