# Avisos de terceiros

O Lumen é distribuído sob a licença MIT (`LICENSE`, Copyright (c) 2026 Louis Raillé). Este arquivo lista o código portado de outros projetos, os binários e os recursos de terceiros que o instalador traz, e o que mudou em cada um.

## 1. Código portado (derivado)

Texto completo da Apache-2.0: `licenses/agent-desktop-LICENSE.txt` no instalador (o mesmo texto da licença Apache-2.0 usada aqui).

| Arquivo do Lumen | Origem (como está escrito no arquivo) | Licença | O que mudou |
|---|---|---|---|
| `windows/src-tauri/src/clipboard/history.rs` | BrimDeck, `src/BrimDeck/Native/ClipboardWatch.cs` (regra `skip`) | Apache-2.0 | Reescrito em Rust |
| `windows/src-tauri/src/clipboard/image.rs` | BrimDeck, `ClipboardWatch.cs` (cabeçalho PNG; bitmap com alfa zero) | Apache-2.0 | Reescrito em Rust |
| `windows/src-tauri/src/clipboard/watch.rs` | BrimDeck, `ClipboardWatch.cs` (janela de mensagens, atraso, nova tentativa, formatos de privacidade) | Apache-2.0 | Reescrito em Rust |
| `windows/src-tauri/src/transcript.rs` | BrimDeck, `src/BrimDeck.Protocol/AgentTranscripts.cs` (leitura de registros e cauda do arquivo) | Apache-2.0 | Portado para Rust |
| `windows/src/core/codigo-verificacao.ts` e `windows/tests/codigo-verificacao.test.mjs` | BrimDeck, `VerificationCode.cs` e `NoticeCodes.cs` (`src/BrimDeck.Core/Notices/`), que toma a pontuação de `otp.rs` | Apache-2.0 | Portado para TypeScript, com palavras-chave em português e valores em R$ |
| (pontuação usada acima) `otp.rs` do xiaotang-daozai, que vem do pulse-mail | xiaotang-daozai / pulse-mail, via BrimDeck | MIT | Não copiado diretamente; a pontuação chega pelo BrimDeck |

**BrimDeck:** https://github.com/MoFeng2223/BrimDeck, Apache-2.0. Conferido em 23/12/2026 no commit `5b2deaef`: os arquivos citados existem lá, o `LICENSE` não preenche titular nem ano e não há arquivo `NOTICE`.

**`otp.rs` (xiaotang-daozai):** https://github.com/Renly1994/xiaotang-daozai, MIT. O `ThirdPartyNotices.txt` do BrimDeck diz que a pontuação veio do pulse-mail (MIT). Aviso reproduzido de lá:

```text
MIT License

Copyright (c) 2026 小唐的Token and Daozai contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Crate alterado: sherpa-onnx-sys 1.13.8

Crate `sherpa-onnx-sys` 1.13.8, Apache-2.0 (texto em `windows/vendor/sherpa-onnx-sys/LICENSE`), copiado do crates.io para `windows/vendor/sherpa-onnx-sys/` e ligado ao app por `[patch.crates-io]` em `windows/Cargo.toml`. O crate foi alterado, e o que mudou está descrito no topo de `build.rs`: no Windows x64 com ligação estática, ele baixa o pacote oficial da mesma versão sem TTS (`sherpa-onnx-v1.13.8-win-x64-static-MT-Release-no-tts-lib.tar.bz2`), confere o SHA-256 antes de descompactar e não liga `piper_phonemize`, `espeak-ng` nem `ucd`. Os outros alvos seguem como no crate original.

O app usa essa versão sem TTS, porque só faz reconhecimento de fala e separação de falantes. As versões publicadas até a 0.9.5 traziam o `espeak-ng` (GPL-3.0), que o pacote com TTS inclui; esta mudança tira esse código do build do Windows.

## 2. Ideias de outros projetos (sem código copiado)

Estes arquivos só tomam a ideia de outro programa. O cabeçalho de cada um credita a origem. Não há trecho copiado nessa lista.

| Arquivo do Lumen | Origem da ideia | Licença da origem |
|---|---|---|
| `windows/src-tauri/src/avisos_windows/sys.rs` | BrimDeck, `WindowsNoticeSource.cs` e `WindowsNoticeDatabase.cs` | Apache-2.0 |
| `windows/src-tauri/src/backup.rs` | BrimDeck, `ConfigBackup.cs` | Apache-2.0 |
| `windows/src-tauri/src/click_hold.rs` | BrimDeck, "clique através" | Apache-2.0 |
| `windows/src-tauri/src/app_profiles.rs` | BrimDeck, regras por app | Apache-2.0 |
| `windows/src-tauri/src/clima.rs` | BrimDeck (temperatura, ícone e aviso de chuva); o código é próprio | Apache-2.0 |
| `windows/src-tauri/src/update.rs` | BrimDeck, `DownloadRoutes.cs` | Apache-2.0 |
| `windows/src/core/atencao.ts` | BrimDeck, `NoticeQuiet.cs` e `AttentionCoordinator.cs` | Apache-2.0 |
| `windows/src-tauri/src/music.rs` | fly-island, `docs/lyrics-sources.md` (só a ideia) | GPL-3.0 |

## 3. Binários e recursos embarcados

| Item | Origem | Licença | Onde fica no instalador |
|---|---|---|---|
| `agent-desktop.exe` 1.4.1, sem alterações | vercel-labs/agent-desktop (baixado por `windows/scripts/fetch-agent-desktop.ps1`, com SHA-256 fixado) | Apache-2.0 | `agent-desktop.exe` e `licenses/agent-desktop-LICENSE.txt` |
| Quadros da Arara (`windows/public/araras/`, usados por `windows/src/pill/mascot.ts`) | Arara-voice, Copyright (c) 2026 davimatosms | MIT | `windows/public/araras/ARARA-LICENSE.txt` vai no pacote web do app |
| Dados de clima | Open-Meteo.com | CC BY 4.0 (dados, não código) | Atribuição exibida em `windows/src/hub/pages/clima.ts` |

## 4. Fora do instalador

- Modelos de voz (Whisper, sherpa-onnx): baixados da origem indicada no catálogo (`windows/src-tauri/src/speech/catalog.rs`), com licença "Apache-2.0 / MIT". Não são empacotados.

## 5. Outros autores no mesmo repositório

- `windows/src-tauri/src/phone_link/mod.rs` e a pasta `android/`: código de Rhytam Biswas, Copyright (c) 2026, sob MIT (`android/LICENSE`). Não é código portado de outro projeto.
- Traduções de `windows/src/i18n/strings.json`: vêm do catálogo do Coucou para Mac, do mesmo projeto.

## Pendência

As dependências Rust e npm que vão no instalador estão em `licenses/THIRD-PARTY-LICENSES.txt`, gerado por `windows/scripts/licencas.mjs` (`npm run licencas`) e conferido por `windows/tests/licencas.test.mjs` ([R09](docs/roadmap/R09-instalacao-desempenho.md)). Pacote sem arquivo de licença na própria pasta entra com a licença declarada e a frase "texto não incluído pelo pacote".

As bibliotecas nativas que o `sherpa-onnx-sys` liga de forma estática no Windows x64 (8 bibliotecas de 8 projetos: onnxruntime, OpenFst e outras) estão no próprio arquivo, com versão e texto de cada uma. Origem e versão de cada uma estão em `windows/scripts/licencas-extra/indice.json`, com um texto por projeto na mesma pasta. O teste confere que a versão do `sherpa-onnx-sys` continua a do índice.

Falta:

- **`selectors` 0.38.0 (MPL-2.0):** o repositório indicado no crate (`servo/stylo`, commit `572ecba2`) não traz arquivo de licença na pasta `selectors/`. O texto não foi suposto e fica em aberto.

Cinco pacotes usam a MPL-2.0 (`cssparser`, `cssparser-macros`, `dtoa-short`, `option-ext` e `selectors`), sem alterações. O código-fonte de cada um está em crates.io, na versão listada.
