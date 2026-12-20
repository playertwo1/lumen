# Diagnóstico Técnico AV0 · Prévia Ausente e Colagem Irregular

[Spec AV0](../../specs/voz-lumen/AV0.md) · [Auditoria](../../specs/voz-lumen/auditoria.md) · [AV3](../../specs/voz-lumen/AV3.md) · [AV4](../../specs/voz-lumen/AV4.md) · [AV5a](../../specs/voz-lumen/AV5a.md)

Base auditada: `windows/src-tauri/src/flow/*`, `windows/src-tauri/src/speech/mod.rs`, `windows/src/pill/*`, `windows/src/hub/pages/flowsettings.ts`, `windows/src/hub/shell.ts` (versão de código `0.9.0`, sem alteração de código de produção nesta fatia).

---

## 1. Preferências padrão em perfil novo e persistência

### 1.1 Estado inicial em perfil novo (`Prefs::default()`)

Em [windows/src-tauri/src/flow/store.rs](../../../../windows/src-tauri/src/flow/store.rs#L169-L197) e [windows/src/hub/shell.ts](../../../../windows/src/hub/shell.ts#L408-L441):

| Preferência | Rust (`Prefs::default()`) | Hub (`DEFAULT_STATUS.prefs`) | Classificação |
|---|---|---|---|
| `live_preview` / `livePreview` | `false` (`store.rs:190`) | `false` (`shell.ts:430`) | **Intencional** |
| `pill_mascot` / `pillMascot` | `PillMascot::None` (`store.rs:192`) | omitido (`knownPillMascot` → `"none"`, `flowsettings.ts:722`) | **Intencional** |
| `edge` | `Edge::Bottom` (`store.rs:173`) | `"bottom"` (`shell.ts:412`) | **Intencional** |
| `keep_days` / `keepDays` | `30` (`store.rs:177`) | `30` (`shell.ts:416`) | **Intencional** |
| `enabled` | `false` (`store.rs:171`) | `false` (`shell.ts:409`) | **Intencional** |
| `key` | `FlowKey::RightCtrl` (`logic.rs:174`, `store.rs:172`) | `"right_ctrl"` (`shell.ts:410`) | **Intencional** |
| `hide_pill` / `hidePill` | `false` (`store.rs:175`) | `false` (`shell.ts:414`) | **Intencional** |
| `speech_model` / `speechModel` | `"whisper"` (`store.rs:189`) | `"whisper"` (`shell.ts:428`) | **Intencional** |
| `boost_quiet` / `boostQuiet` | `false` (`store.rs:191`) | omitido (`?? false` em `flowsettings.ts:701`) | **Intencional** |
| `command_mode` / `commandMode` | `true` (`store.rs:195`) | `true` (`shell.ts:433`) | **Intencional** |
| `keep_dictated_copied` | `false` (`store.rs:194`) | `false` (`shell.ts:432`) | **Intencional** |
| `cancel_key` | `"Escape"` (`store.rs:193`) | `"Escape"` (`shell.ts:431`) | **Intencional** |

### 1.2 Migração de perfil antigo e fluxo até o backend

- **Migração (`Store::load_from`, `store.rs:344-367`)**: usa `#[serde(default)]` em `Prefs` (`store.rs:107`). Perfis salvos antes de `livePreview`, `pillMascot`, `boostQuiet`, `keepDictatedCopied` ou `commandMode` assumem os valores de `Prefs::default()` (`live_preview=false`, `pill_mascot=None`, `keep_days=30`). Valores desconhecidos de `pill_mascot` caem em `PillMascot::None` via `#[serde(other)]` (`store.rs:101`). Modelos de voz legados removidos caem em `"whisper"` via `DictationProfile::from_pref` (`store.rs:348-350`, `speech/mod.rs:124-129`).
- **Propagação Hub → Backend (`flowsettings.ts` → `shell.ts` → `mod.rs`)**:
  - Em `flowsettings.ts:721-739`, ligar `livePreview` e escolher `pillMascot` chama `ctx.setPrefs(...)` (`shell.ts:637-643`), que invoca `FlowBridge.setPrefs` → comando Tauri `flow_set_prefs` (`mod.rs:2182-2228`).
  - `flow_set_prefs` salva `prefs.json` de forma atômica (`store.save_prefs()`, `store.rs:395-397`), atualiza `PillState` via `pill::update` (`s.edge`, `s.offset`, `s.mascot`, `s.hide_idle`, `s.key`, `mod.rs:2197-2203`) e emite `"flow-prefs"`.
  - **Observação:** Em `flow_set_prefs` (`mod.rs:2182-2228`), alterar `live_preview` ou `enabled` não dispara `preload_profile`; o preload só roda ao segurar a tecla por `0,30 s` (`HOLD_THRESHOLD`, `mod.rs:954-957`) ou ao trocar `speech_model` com `enabled = true` (`mod.rs:2206-2211`).

---

## 2. Caminho completo da prévia ao vivo (tecla/captura → pílula)

```
Tecla (os_windows.rs::shared_hook -> on_key_with)
  │  reconcile + is_foreign_modifier_held + mask_menu (VK_MASK se Alt/Win)
  ▼
KeyEvent::{Down,Up,Repeat,Other,Escape} -> flow/mod.rs::run() + KeyLogic
  │  Action::Start / KeyEvent::HandsFree
  ▼
begin() -> begin_com_foco() -> CaptureArbiter::try_acquire(Dictation)
  │  Checa profile_ready -> abre audio::Capture -> instancia Preview se:
  │  cfg!(windows) && prefs.live_preview && prefs.edge != Edge::Hidden
  ▼
Loop run() (poll 33 ms)
  │  if pending.load(Relaxed) == 0 -> preview.copy_window(&take.samples)
  ▼
Preview::copy_window() (live_preview.rs:265)
  │  Bloqueia se BUSY || is_final_pending() || is_loading() || probe < 220 ms || len < 1,2 s
  ▼
Preview::tick() -> prepare_tick() -> select() (live_preview.rs:124, 291)
  │  MIN_PCM = 1,2 s | MAX_PCM = 5,0 s | TAIL = 0,55 s | GROWTH = 1,1 s
  │  Silêncio (RMS < 0,008 ou 0,003 c/ boost): Slice::Skip -> avança cursor
  ▼
Worker "lumen-dictation-preview" (live_preview.rs:338)
  │  apply_preview_boost() -> speech::transcribe_profile_preview() [DecodeGate::Preview]
  ▼
finish_slice() -> should_disable() (live_preview.rs:81, 183)
  │  Yielded -> Ignored | Unavailable -> Disable | >4s x 2 (após 1ª) -> Disable
  │  boundary=true (pausa >= 0,55 s ou 5,0 s) -> consolida em stable (tail 360 chars)
  ▼
pill::update() -> normalize_state() -> emit("pill-state") (pill.rs:393, 405)
  │  Limpa live_preview fora de listening|locked|thinking ou se edge=="hidden"
  ▼
pill/main.ts::render() -> livePreviewCard() (pill/main.ts:1066, live-preview.ts:7)
  │  Atualiza .live-decoration > .live-preview (.confirmed / .provisional)
  │  Anuncia delta de confirmed via live-region (throttle 600 ms)
```

### Detalhamento por etapa e pontos de queda da prévia

1. **Hook de teclado (`windows/src-tauri/src/flow/os_windows.rs:270-377`, `logic.rs:407-458`)**:
   - `on_key_with` reconcilia estado preso (`Combo::reconcile`), bloqueia `Down` se `is_foreign_modifier_held` for verdadeiro (`w.suppressed = true`), e só injeta `VK_MASK` (`0xE8`) se `menu_vk_for_shortcut` retornar tecla de menu (`VK_LMENU`, `VK_LWIN`, `VK_RWIN`, ou `VK_RMENU` quando **não** é AltGr).
   - Em teclados ABNT2/AltGr, `VK_LCONTROL` pareado com `VK_RMENU` é explicitamente isento de `is_foreign_modifier_held` (`logic.rs:418-433`), `should_cancel_on_other_key` (`logic.rs:443-448`) e `menu_vk_for_shortcut` (`os_windows.rs:241-247`).
   - **Risco real (hipótese):** Se outro modificador espúrio estiver marcado em `GetAsyncKeyState` ou se o usuário trocar de aplicativo durante o pressionamento antes de `HOLD_THRESHOLD` (`0,30 s`), `KeyLogic::other_key()` cancela o ditado antes de qualquer prévia.
2. **`CaptureArbiter` (`windows/src-tauri/src/flow/mod.rs:106-218`, `1066-1166`)**:
   - `Dictation` só é recusado se já existir sessão ativa no `CaptureArbiter` (`Dictation` ou `Agent`). Diferente de `Agent`, `Dictation` **não** é bloqueado por `pill_focused` nem por `pending > 0` (`mod.rs:157-177`).
   - `begin_com_foco` libera o foco da pílula (`pill::release_focus`), captura `(app_front, window_front)` antes de abrir o microfone (`mod.rs:1084-1091`), checa `speech::profile_ready` (`ModelNotLoaded`) e abre `audio::Capture`.
   - `l.preview` só é criado se `cfg!(windows) && store.prefs.live_preview && store.prefs.edge != store::Edge::Hidden` (`mod.rs:1124-1129`, `1144`).
3. **`Preview::copy_window()` (`live_preview.rs:265-289`) e loop `run()` (`mod.rs:970-990`)**:
   - Em `mod.rs:980`, o loop só chama `preview.copy_window(&take.samples)` quando `pending.load(Ordering::Relaxed) == 0`.
   - Dentro de `copy_window`: aborta se `BUSY` (`AtomicBool`), `speech::is_final_pending()`, `speech::is_loading()` (verdadeiro enquanto `load_lock()` carrega o Whisper ONNX), `probe < 220 ms`, ou janela `< MIN_PCM` (`1,2 s` = `19.200` amostras).
   - Copia no máximo `MAX_PCM` (`5,0 s` = `80.000` amostras) a partir de `session.cursor`.
4. **`select()` (`live_preview.rs:124-149`)**:
   - Varre frames de `20 ms` (`SECOND / 50 = 320` amostras) contra `min_rms = 0.008` (ou `0.003` com `boost_quiet`).
   - Sem voz no trecho: `Slice::Skip(end)` avança `session.cursor` (`live_preview.rs:306-309`).
   - Com voz: `boundary = (part.len() == MAX_PCM) || (part.len() - last_voice >= TAIL)` (`TAIL = 0,55 s`).
   - Se `!boundary` e crescimento `< GROWTH` (`1,1 s`): `Slice::Wait`.
5. **Worker e `finish_slice()` / `should_disable()` (`live_preview.rs:81-93`, `183-233`, `338-415`)**:
   - `speech::transcribe_profile_preview` (`speech/mod.rs:782-811`) checa `decode_gate().has_final_pending()` → `Yielded`, `profile_ready` → `Unavailable`.
   - `finish_slice`:
     - `DecodeOutcome::Yielded` → `SliceAction::Ignored` (não desabilita, não marca `warmed`).
     - `DecodeOutcome::Unavailable` → `ok = false` → `should_disable` retorna `true` **imediatamente** → `session.disabled = true`, `SliceAction::Disable` e `pill::update(|s| s.live_preview = None)`.
     - `DecodeOutcome::Transcript`: marca `first = !mem::replace(&mut session.warmed, true)`. A 1ª fatia é isenta de timeout (`if first { return false; }`). A partir da 2ª fatia, `elapsed > 4000 ms` (`SLOW`) incrementa `slow_streak`; **2 lentas seguidas** (`SLOW_LIMIT = 2`) desligam a prévia pela gravação inteira e apagam `s.live_preview = None`. Uma fatia `<= 4000 ms` zera `slow_streak`.
     - Quando `boundary == true`: concatena `provisional` em `session.stable` (truncado no início para `360` chars via `tail(&session.stable, 360)`), limpa `provisional` e avança `session.cursor = end`.
6. **`pill.rs` (`normalize_state`, `update`, `place`, `show`) (`pill.rs:393-550`)**:
   - `normalize_state` (`pill.rs:393-402`) zera `s.live_preview = None` se `phase` não for `"listening" | "locked" | "thinking"` ou se `s.edge == "hidden"`.
   - `update` (`pill.rs:405-436`) emite `"pill-state"` para a janela `"pill"` e calcula `visible`. Se `visible != was`, chama `show()`, que no Windows (`DesktopMode::Poll`) tira a janela de `PARKED = (-32000, -32000)` e emite `"pill-visible"`.
7. **`pill/main.ts` e `pill/live-preview.ts` (`main.ts:1066-1255`, `live-preview.ts:7-61`)**:
   - `shows(s)` (`main.ts:1600-1607`) exige `s.edge !== "hidden"` e alguma atividade/habilitação.
   - `render()` reconstrói `.live-decoration` (`bird` + `livePreviewCard(state)`) antes de `.capsule`, preservando `.capsule` no DOM.
   - Se `state.announcement` estiver presente, o banner `.bubble.announce` fica montado acima/ao lado; o balão de voz (`hasVoiceBubble`) é suprimido quando há `preview` ou `bird` (`main.ts:1126`).
   - `livePreviewCard` (`live-preview.ts:7-61`) retorna `null` e limpa `lastAnnouncedConfirmed = ""` fora de `listening | locked | thinking`, quando `edge === "hidden"`, ou quando `confirmed` e `provisional` estão vazios. Caso contrário renderiza `.live-preview` (`role="region"`, `aria-label="Prévia do ditado"`) com `<span class="confirmed">` e `<span class="provisional">` e anuncia incrementos de `confirmed` via `announce(delta, { politeness: "polite", throttleMs: 600 })`.

---

## 3. Colagem (`paste.rs`), entrega e divergência com `keep_days = 0`

### 3.1 Pipeline da entrega (`mod.rs:1798-1864` → `paste.rs`)

1. **Serialização (`DeliveryActor`, `paste.rs:344-599`)**: todas as operações de área de transferência (`deliver_ex`, `deliver_again`, `paste`, `copy`, `probe_selection`) passam pela thread única `"lumen-delivery-actor"` com instância persistente de `arboard::Clipboard` (`ActorSystemEnv`).
2. **Settle pós-colagem (`POST_PASTE_SETTLE_MS = 150 ms`)**: se houve `Delivery::Sent` há menos de 150 ms, `wait_for_paste_settle` aguarda (polling de cancelamento a cada 10 ms) antes de tocar no clipboard.
3. **Ordem de `deliver_ex` (`paste.rs:974-1061`)**:
   - Checa `env.cancelled()` antes de tudo → `(Delivery::Cancelled, Restore::NotApplicable)`.
   - Entra em `SuppressScope` (`clipboard::suppress_watch()`).
   - `save_clipboard()` (`paste.rs:235-244`, `1138-1143`, `1264-1276`): se houver `OriginalClipboardSession` ativa e o clipboard ainda tiver nosso texto (`is_clipboard_still_ours`), preserva o `saved` original; senão lê `c.get_text()` com retry em `ClipboardOccupied` (`[10, 15, 25, 50]` ms = máx 100 ms) e classifica em `Saved::Empty`, `Saved::Text(String)` ou `Saved::Other`.
   - `set_text(text)` (com `exclude_from_history()` + `exclude_from_cloud()`, retry máx 100 ms). Falha → `(Delivery::ClipboardFailed, Restore::NotApplicable)`.
   - `sleep(40 ms)` (`ANNOUNCE_DELAY_MS`).
   - `wait_released()` (`os_windows.rs:582-601`): espera até `1000 ms` todas as 8 teclas modificadoras + atalho soltarem. Timeout → `(Delivery::ModifierHeld, Restore::NotApplicable)` (texto fica no clipboard).
   - Re-checa `front_target()` contra `(target, window)`: se mudou, ou se ambos forem `None` com `requires_target() == true` → `(Delivery::WindowChanged, Restore::NotApplicable)` (texto fica no clipboard).
   - Re-checa `env.cancelled()`: se cancelou, restaura `saved` (`put_back`) e retorna `(Delivery::Cancelled, Restore::NotApplicable)`.
   - Checa `target_elevated()` → `(Delivery::ElevatedTarget, Restore::NotApplicable)` (texto fica no clipboard).
   - Checa `in_menu_mode()` (Win32 `GUITHREADINFO` + UIA 50 ms) → `(Delivery::MenuActive, Restore::NotApplicable)` (texto fica no clipboard).
   - `send_paste(shift)` (`os_windows.rs:631-650`): `SendInput` de `Ctrl` down, 12 ms, `V` down/up, 12 ms, `Ctrl` up. Falha → `(Delivery::KeystrokeFailed, Restore::NotApplicable)`.
4. **Restauração (`Restore`, `paste.rs:1032-1060`)**:
   - `keep_dictated == true`: retorna `Restore::KeptDictated` (ou `Restore::Unsupported` se `saved == Saved::Other`).
   - `saved == Saved::Other`: retorna `(Delivery::Sent, Restore::Unsupported)` → `delivery_feedback` (`mod.rs:2049-2058`) emite aviso amarelo de que imagem/arquivos não puderam ser restaurados.
   - `Saved::Text` ou `Saved::Empty`: agenda `OriginalClipboardSession` com prazo de `RESTORE_DELAY_MS = 1100 ms`. Ao expirar, `execute_restore` (`paste.rs:943-956`) usa `GetClipboardSequenceNumber` (`seq_after_write == now`) para não sobrescrever cópia nova do usuário (`Restore::UserCopyKept`) e re-verifica a sequência durante retries (`restore_guarded_op`, `paste.rs:1203-1231`).
5. **Garantia de entrega:** `Delivery::Sent` prova apenas que `SendInput` não retornou erro de API; **não** comprova que o aplicativo de destino inseriu o texto no campo.

### 3.2 Divergência quando `keep_days = 0`

Em [windows/src-tauri/src/flow/store.rs](../../../../windows/src-tauri/src/flow/store.rs#L445-L449):
```rust
if self.prefs.keep_days == 0 {
    self.last_unkept = Some(text.to_string());
    return None;
}
```
Quando `keep_days == 0`, `store.record(...)` grava estatísticas (`stats.json`), guarda o último texto apenas na RAM (`last_unkept`) para `paste_again`/`copy_last`, e **não** grava em `history.json` (e `prune_quiet` limpa `self.history`).

Porém, em [windows/src-tauri/src/flow/mod.rs](../../../../windows/src-tauri/src/flow/mod.rs#L1837-L1846) (`process()`) e [windows/src-tauri/src/flow/mod.rs](../../../../windows/src-tauri/src/flow/mod.rs#L1994-L2003) (`copy_last()`):
```rust
paste::Delivery::ClipboardFailed => {
    crate::log::line("flow: clipboard refused the text");
    pill::announce_fixo_with_actions(
        app,
        "error",
        "#FF6B6B",
        "Não foi possível copiar para a área de transferência. O texto foi salvo no histórico.".into(),
        Some(("Copiar de novo".into(), "copyLast")),
        Some(("Ver histórico".into(), "openHistory")),
    );
}
```
- **Divergência confirmada:** Mesmo quando `keep_days == 0`, o app afirma `"O texto foi salvo no histórico."` e exibe o botão `"Ver histórico"` (`openHistory`). Nos demais ramos de falha (`mod.rs:1849-1859`), também exibe o botão `"Ver histórico"` mesmo quando o histórico está desligado.

---

## 4. Classificação dos achados

### 4.1 Comportamentos intencionais (preservar)

1. Perfil novo inicia com `live_preview = false`, `pill_mascot = None`, `edge = Bottom`, `keep_days = 30` (`store.rs:170-196`).
2. `edge == Hidden` desabilita pílula e prévia em `mod.rs`, `pill.rs` e `pill/main.ts`.
3. `MIN_PCM = 1,2 s` (`live_preview.rs:15`) impede prévia em falas curtas; transcrição final cuida de frases curtas.
4. `DecodeGate` (`speech/mod.rs:483-539`) prioriza `Final > Background > Preview`; `DecodeOutcome::Yielded` nunca desliga prévia (`live_preview.rs:195`).
5. `Saved::Other` nunca tenta restaurar imagem/arquivos e alerta via `Restore::Unsupported` (`mod.rs:2051-2058`).
6. Cancelamento via `CancelEpoch` (`logic.rs:372-400`, `mod.rs:1615-1635`) impede colagem tardia após `Esc`/`Cancel`.

### 4.2 Bugs confirmados no código atual

| ID | Local exato | Descrição do defeito | Impacto |
|---|---|---|---|
| **B1** | `flow/mod.rs:1837-1846`, `1994-2003` | `ClipboardFailed` em `process()` e `copy_last()` afirma `"O texto foi salvo no histórico."` e mostra `"Ver histórico"` mesmo com `keep_days == 0` (texto só em `last_unkept` na RAM). O mesmo botão `"Ver histórico"` aparece no fallback `mod.rs:1849-1859`. | Falsa promessa de persistência e navegação para histórico vazio (AV5a). |
| **B2** | `pill/live-preview.ts:26-29` + `flow/live_preview.rs:219` | `finish_slice` trunca `session.stable` do início ao passar de `360` chars (`tail(&session.stable, 360)`). Em `live-preview.ts:27`, `confirmed.startsWith(lastAnnouncedConfirmed)` vira `false` e `announce()` relê os 360 chars inteiros no leitor de tela a cada nova pausa. | Regressão de acessibilidade em ditados longos (> 360 chars) (AV3/AV4). |
| **B3** | `flow/live_preview.rs:133, 212-224, 384-386` | (a) Fala contínua > `5,0 s` (`MAX_PCM`) força `boundary = true` sem sobreposição (`cursor = end`), podendo cortar palavras na fronteira; (b) em `Unavailable` ou 2 fatias `> 4 s`, `SliceAction::Disable` faz `s.live_preview = None`, apagando todo texto já confirmado sem aviso. | Perda abrupta da prévia visível e corte de palavra em fala longa (AV0/AV3). |
| **B4** | `flow/live_preview.rs:314, 365-372` | `prepare_tick` grava `session.requested = end` antes da thread rodar `apply_preview_boost`. Se `boost = true` e `prepare_preview_pcm` descartar ruído curto (`None`) com `boundary == false`, `cursor` não avança mas `requested` fica em `end`, atrasando a próxima tentativa por `+1,1 s`. | Prévia atrasada ou muda após ruído baixo curto (AV0/AV3). |
| **B5** | `flow/mod.rs:970-978` + `flow/pill.rs:425-432` | (a) Ligar `live_preview` durante um ditado ativo não instancia `l.preview` (`mod.rs:970-978` só desliga); (b) em `pill.rs:425`, com `hide_idle = false` (`was == true`), iniciar ditado em outro monitor não chama `place(..., state.phase == "listening")`. | Prévia não liga no mesmo turno; pílula fica presa no monitor antigo (AV0/AV4). |
| **B6** | `flow/paste.rs:1141` | `classify()` trata `Err(ClipboardOccupied)` após os 100 ms de retry como `Saved::Other`. Se `set_text` passar em seguida, o clipboard anterior de texto é descartado e o app exibe aviso falso de `"imagem ou arquivos"`. | Perda do clipboard prévio e alerta enganoso (AV5a). |

### 4.3 Hipóteses pendentes de validação real (Windows instalado)

Sem execução no aplicativo instalado com microfone, GPU/CPU e janelas reais, seguem abertas:
- **H1 (AV0.1 — Perfil migrado / tecla Alt):** Conferir na máquina real se `prefs.json` migrado da `0.7.42` mantinha `livePreview: false` ou se `RightAlt`/`AltLeft` dispara `is_foreign_modifier_held` / perda de foco de janela em algum app específico.
- **H2 (AV0.2 / AV0.3 — Partida fria):** Em CPU sem GPU, `preload_profile` aos `0,30 s` segura `load_lock()` (`is_loading() == true`), bloqueando `copy_window()` durante toda a carga (~2–5 s) e podendo causar 2 fatias consecutivas `> 4 s` (`SLOW_LIMIT = 2`), desligando a prévia no 1º ditado.
- **H3 (AV0.2 — 2º ditado consecutivo rápido):** Se o 1º ditado ainda estiver em `thinking` (`pending > 0`), `mod.rs:980` impede `copy_window()` durante todo o período até o 1º concluir.
- **H4 (AV0.2 / AV5a — Colagem irregular):** (a) `SendInput` retorna sucesso (`Delivery::Sent`) sem efeito real no campo (foco interno perdido, janela que bloqueia `SendInput`, ritmo de `12 ms` ou `ANNOUNCE_DELAY_MS = 40 ms` insuficiente); (b) app lento demora `> 1100 ms` (`RESTORE_DELAY_MS`) para ler `CF_UNICODETEXT` antes da restauração automática; (c) foco inicial sobre shell/UWP/Lumen resulta em `MissingTarget` só após transcrever tudo.
- **H5 (AV4 — Altura da janela na borda inferior):** Em `BOTTOM = (520, 220)`, `announceBubble` + `mascot` + `livePreviewCard` + `capsule` podem exceder `220 px` e sofrer corte vertical.

### 4.4 Lacunas de telemetria em memória

Atualmente `telemetry.rs` registra apenas etapas pós-soltar (`AttemptEvent`: `audio_duration_ms`, `capture_stop_ms`, `transcription_ms`, `cleanup_ms`, `paste_delivery_ms`, `total_post_release_ms`, `outcome`, `reason`). **Faltam contadores e latências em memória (p50/p95 separados por perfil, sem áudio/texto/título/caminho) para:**
1. **Prévia (`live_preview.rs` + `pill/main.ts`):**
   - `time_to_first_preview_ms` (início da captura até emissão da 1ª fatia e até pintura no DOM).
   - `time_pause_to_confirm_ms` (`boundary=true` até consolidação em `confirmed`).
   - Motivos de não-exibição da prévia na sessão: `pref_off`, `edge_hidden`, `below_min_pcm` (`< 1,2 s`), `skipped_loading`, `skipped_pending_final` / `yielded`, `skipped_silence`, `skipped_boost_floor`, `disabled_unavailable`, `disabled_slow_streak`.
2. **Colagem (`paste.rs`):**
   - `wait_released_ms`, contagem de retries `ClipboardOccupied` por fase (`save`, `set_text`, `restore`), distinção entre `Sent` com efeito confirmado vs. `Sent` não verificável (AV5a), e resultado da restauração deferida (`Restored`, `UserCopyKept`, `Unsupported`, `NotApplicable`).

---

## 5. Plano exato de correção (AV0, AV3, AV4 e AV5a)

> Regra da auditoria: na **AV0**, manter o motor de voz constante e não misturar troca de pesos/UI durante a reprodução. Corrigir após fechar os números de base (20 rodadas por perfil, p50/p95 separados).

### Fase AV0 (fechamento de diagnóstico e telemetria sem mudar o motor)
1. **`windows/src-tauri/src/flow/telemetry.rs` + `live_preview.rs` + `paste.rs`:**
   - Adicionar campos numéricos opcionais (retrocompatíveis via `#[serde(default)]`) para métricas de prévia em memória por sessão (`preview_first_emit_ms`, `preview_pause_confirm_ms`, `preview_suppressed_reason`, `preview_slices_ok`, `preview_slices_slow`, `wait_released_ms`, `clipboard_retries`) — **sempre** apenas inteiros e enums, zero texto/áudio/título/caminho.
   - Expor resumo numérico de prévia no `format_diagnostic_text` para coleta das 20 rodadas por perfil no Windows instalado.
2. **`windows/src/pill/main.ts`:**
   - Medição em memória (sem persistir texto) de recebimento vs. pintura de `pill-state` com `livePreview`.

### Fase AV3 (prévia ao vivo contínua, sem perda e com recuperação)
1. **`windows/src-tauri/src/flow/live_preview.rs`:**
   - Introduzir `session_id` e `seq` monotônico no `LivePreview` e descartar retornos de sessão encerrada/cancelada.
   - Substituir o corte seco em `MAX_PCM` (`5 s`) por janela deslizante com sobreposição configurada (ex.: `500 ms`) e deduplicação de prefixo/sufixo entre janelas, evitando partir palavras na fronteira.
   - Corrigir **B4**: só avançar `session.requested` se `apply_preview_boost` não descartar o trecho (ou resetar `requested = cursor` ao descartar ruído curto).
   - Corrigir **B3**: em `should_disable` (`Unavailable` ou `SLOW_LIMIT`), preservar o último texto confirmado visível com estado/aviso `"Prévia atrasada"` / `"Prévia indisponível"` em vez de zerar `s.live_preview = None`, mantendo a transcrição final intacta.
2. **`windows/src-tauri/src/flow/mod.rs`:**
   - Corrigir **B5a**: permitir que ligar `live_preview` em `flow_set_prefs` durante um ditado ativo instancie `l.preview` no próximo tick de `run()` (simétrico ao desligamento).
3. **`windows/src/pill/live-preview.ts` + `windows/src/core/flow.ts`:**
   - Corrigir **B2**: enviar `confirmedOffset` / `seq` ou comparar delta por sufixo/cursor no `LivePreview`, impedindo re-anúncio integral quando `session.stable` é podado em `360` chars.
   - Renderizar indicador `"Prévia atrasada"` sem apagar o texto confirmado e manter contraste claro/escuro conforme AV3.3.

### Fase AV4 (pílula integrada em superfície única)
1. **`windows/src-tauri/src/flow/pill.rs`:**
   - Corrigir **B5b**: em `pill::update`, quando `s.phase == "listening"` e `visible == true`, reposicionar para o monitor do cursor mesmo quando `was == true` (pílula visível em repouso em outro monitor).
   - Revisar `BOTTOM` (`520 x 220`) / `SIDE` (`480 x 480`) para garantir que pílula expandida (`420 x 132`) + aviso não sofram corte em 100%–200% de DPI.
2. **`windows/src/pill/main.ts` + `windows/src/pill/pill.css` + `windows/src/hub/pages/flowsettings.ts`:**
   - Consolidar arara, texto em 2 linhas, onda e botões numa única superfície estável sem destruir/recriar `.live-decoration` a cada `pill-state` nem reiniciar animações/botões.
   - Agrupar controles em `"Pílula durante a fala"` no `flowsettings.ts` preservando `edge`, `hide_idle`, IDs publicados e atalhos.

### Fase AV5a (entrega verificável, recuperação e `keep_days = 0`)
1. **`windows/src-tauri/src/flow/mod.rs`:**
   - Corrigir **B1**: em `process()` (`mod.rs:1837-1859`) e `copy_last()` (`mod.rs:1994-2003`), ramificar por `keep_days == 0`:
     - Com `keep_days == 0`: anunciar `"Não foi possível copiar para a área de transferência. O último ditado ficou só na memória até o próximo ditado ou até fechar o Lumen."`, oferecer apenas `("Copiar de novo", "copyLast")` e **omitir** `"Ver histórico"` (`openHistory`).
     - Com `keep_days != 0`: manter `"O texto foi salvo no histórico."` com `"Copiar de novo"` + `"Ver histórico"`.
2. **`windows/src-tauri/src/flow/paste.rs`:**
   - Corrigir **B6**: distinguir erro transitório `arboard::Error::ClipboardOccupied` em `save_clipboard()` de `Saved::Other` (não afirmar que havia imagem/arquivos quando foi contenção de lock).
   - Separar `Delivery::Sent` (tecla emitida) de confirmação observável no campo alvo autorizado (UIA/seleção quando acessível, sem leitura global), exibindo `"Colagem enviada, confira o campo"` quando não houver evidência suficiente de efeito.
