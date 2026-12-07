# J1 — Ponte pessoal e leitura do WhatsApp (spec e plano curtos)

Etapa J, fase J1. Índice: [J1](../../arquivadas/etapas/ajudante/J1-ponte-pessoal-leitura.md). Decisões: D1, D2, D12, D23, D24 do [questionário de 2026-12-04](../../questionario/2026-12-04-lumen-ajudante.md). Esta spec cobre a **parte A** (J1.1, J1.2, J1.3, J1.4, J1.7) e, na seção "Parte B" no fim, a **parte B** (J1.5, J1.6, J1.8).

## J1.1 — Como rodar a 2ª instância da ponte (decisão)

**Decisão: segunda instância do mesmo binário, sem cópia separada e sem mudança no `whatsapp-pj-mcp`.** Lido no código da ponte (`whatsapp-bridge/config.go`, `main.go`, `bridge.go`, `keychain_windows.go`, `env_file.go`), que ficou só leitura. O próprio repositório da ponte já tem o roteiro de uma segunda instância (`local/run-test-bridge.ps1`, portas 8090/8091, usado para o número de teste), então o caminho está provado ali.

Tudo que identifica uma instância vem de variáveis de ambiente (`LoadConfig`); não há flag de porta nem de pasta:

| O que precisa ser próprio | Variável | Valor do Lumen |
|---|---|---|
| Porta da API de leitura | `WHATSAPP_BRIDGE_PORT` | `8092` (o Orbit usa 8080, o roteiro de teste 8090) |
| Porta do Approval Gate | `WHATSAPP_APPROVAL_PORT` | `8093` (Orbit 8081; tem de ser diferente da porta da API) |
| Banco de mensagens **e sessão do aparelho vinculado** | `WHATSAPP_DB_PATH` | `<pasta da instância>\store\messages.db`. A sessão do whatsmeow é `session.db` na mesma pasta do banco (`bridge.go`: `filepath.Dir(cfg.DBPath)`), então a pasta própria já separa o aparelho vinculado |
| Mídia, backups, auditoria, log | `WHATSAPP_MEDIA_PATH`, `WHATSAPP_BACKUP_PATH`, `WHATSAPP_AUDIT_LOG_PATH`, `WHATSAPP_BRIDGE_LOG` | dentro da pasta da instância |
| Segredo do Approval Gate | `WHATSAPP_APPROVAL_SECRET_PATH` | `<pasta>\approval.secret` (o padrão `%APPDATA%\whatsapp-pj-mcp\approval.secret` é o do Orbit: **tem de ser trocado**) |
| Chave do SQLCipher | `WHATSAPP_KEYCHAIN_ACCOUNT` (e `_SERVICE`) | conta `lumen-pessoal`: o alvo no Credential Manager é `serviço:conta`, então outra conta é outra chave |
| Token | nenhum | a API de leitura não tem token; a proteção é o bind em loopback (`Validate` recusa outro host) e o guarda de origem |

Pasta da instância: `%LOCALAPPDATA%\Coucou\Ponte` (`local_dir()/Ponte`; o nome do app em disco continua o do upstream, ver a spec da J0).

Armadilhas que o Lumen fecha ao subir o processo (`pessoal::bridge_env` e `sync_bridge`):

- **`.env` da outra instância.** A ponte procura um `.env` no diretório atual, na pasta do executável e na pasta acima, e aplica o que não está no ambiente (`os.LookupEnv`, então até um valor vazio vence o arquivo). O Lumen sobe a ponte com o diretório atual na pasta da instância, define explicitamente todas as variáveis acima e põe **vazias** as que o `.env` do Orbit costuma ter (`WHATSAPP_WEBHOOK_URL`, `WHATSAPP_DB_KEY`, `WHATSAPP_DEVICE_SECRET_PATH`, `WHATSAPP_ORBIT_URL`, `ORBIT_URL`, `WHATSAPP_ALLOWED_ORIGINS` e as de origem do Approval Gate). Também remove do ambiente herdado qualquer `WHATSAPP_*` (um Lumen aberto por um terminal do Orbit).
- Toast desligado (`WHATSAPP_TOAST_NOTIFICATIONS=false`), whisper da ponte desligado (`WHATSAPP_WHISPER_BACKEND=off`; na J1.6 quem transcreve é o Lumen, com o modelo do ditado), retenção da mídia que a ponte baixa em 1 dia (`WHATSAPP_MEDIA_RETENTION_DAYS=1`, parte B), sugestão do Claude desligada.
- Parar: o Lumen só para o processo que **ele** iniciou. Uma ponte que o dono subiu à mão, ou a do Orbit, nunca é tocada.

**O `whatsapp-pj-mcp` precisa de mudança para a parte A? Não.** O que a ponte não tem, e que fica para o PR dela quando chegar a hora (não é bloqueio da J1): a rota de envio só para o próprio número (D23, é da J3), e um modo "somente leitura" que desligasse `POST /api/sends` na instância pessoal (defesa extra; o Lumen já recusa tudo que não é GET no lado dele). A Suposição "a rota de envio só para o próprio número pode ser feita sem afetar a do Orbit" continua não verificada: é da J3.

O que **não pôde ser verificado sem aparelho** e fica para o teste real: o pareamento (QR no terminal da ponte ou `--pair-phone`; o QR dentro do Lumen não entra na parte A), e que o Windows entrega variável de ambiente vazia ao processo filho como a ponte espera.

## J1.2 — `Kind::Pessoal`

- `gateway.rs`: `Kind::Pessoal` (nome `"pessoal"`, URL padrão `http://127.0.0.1:8092`), sem webhook.
- `provider.rs`: `Provider::Pessoal { http }`, com as mesmas rotas de leitura do Orbit (`/api/status`, `/api/chats`, `/api/messages`), mas com um `Http::read_only`: qualquer método que não seja GET é recusado **antes da rede**. `send` é recusado, `mark_read` e `register_webhook` não fazem nada. Dois métodos novos, `bridge_chats` e `bridge_messages`, para listar conversas e ler uma delas desde um cursor.
- **Controlador à parte**: `whatsapp/pessoal.rs`, com estado, ticker e comandos próprios. Não passa pelo `Ctl` do Orbit, que não muda (`prefs.gateway == "orbit"` continua igual; os testes do Orbit passam sem alteração). Os dois rodam juntos.
- Preferências em `whatsapp-pessoal.json` (arquivo novo, ao lado do `whatsapp.json`): ligado, portas, "iniciar a ponte", caminho do programa, grupos ligados e conversas "não ler" (só ids).
- Início da ponte pelo Lumen (`sync_bridge`), no estilo do `process.rs` do GOWA: filho do Lumen, sem saída, parado quando o Lumen fecha. Não reaproveita o `process::sync` porque aquele é feito para um processo só, com credencial por ambiente; reaproveita `process::is_runnable`.
- Estado real da ponte no `PessoalLink`: `connected` (`authenticated` e `connected`), `connecting`, `noDevice` (`authenticated=false`, sem aparelho vinculado), `down` (nada responde), `failed` (erro da ponte), `off`, `badUrl`. "Testar conexão" mostra o mesmo estado, sem mudar nada.
- Ajustes: nova seção "WhatsApp pessoal (somente leitura)" logo abaixo da do WhatsApp existente, no mesmo estilo; a seção do Orbit não muda de aparência.

## J1.3 — Quem é lido

`pessoal::decide(jid, prefs)`, função pura:

1. Não é conversa (status, lista de transmissão, canal, chamada, servidor desconhecido): pula.
2. Está em "não ler": pula (vale para individual e para grupo ligado).
3. Grupo (`@g.us`): lido só se está em `groups_on`.
4. Individual (`@s.whatsapp.net`, `@lid`, `@c.us`): lido.

A lista dos Ajustes mostra cada conversa que a ponte tem, com o motivo e botões "Ler este grupo / Parar de ler", "Não ler esta conversa / Voltar a ler". Marcar "não ler" ou desligar um grupo apaga a cópia cifrada dele na hora. A ponte só é consultada (`/api/messages`) para as conversas que a regra deixa ler, e só as que mexeram desde o cursor; no máximo 40 por ciclo, as mais recentes primeiro.

## J1.4 — Armazenamento cifrado

**O que o `whatsapp/archive.rs` já faz:** nada disso. É um leitor mínimo de zip para tirar o binário do GOWA do arquivo que ele publica (diretório central, entradas armazenadas ou deflate). Não guarda conversa nem cifra nada. As mensagens do Orbit/GOWA continuam só em memória (`Inbox`). **O que muda:** o `store.rs` é novo; o `archive.rs` não é tocado.

- **Arquivo:** `%LOCALAPPDATA%\Coucou\pessoal.lumen`. Cabeçalho `LUMENPS1` + nonce de 12 bytes + texto cifrado com etiqueta. O JSON por dentro tem as conversas (nome, cursor, mensagens com id, remetente, texto, hora) e os itens extraídos (preenchidos a partir da J2).
- **Cifra:** AES-256-GCM da crate `ring`, que o projeto já usa (HMAC do webhook, TLS do celular). Nonce aleatório novo a cada gravação do arquivo inteiro (96 bits aleatórios, o arquivo é regravado poucas vezes por hora, longe do limite), cabeçalho como dado autenticado. Gravação por temporário e troca. Nenhuma crate nova.
- **Chave:** 32 bytes aleatórios em hexadecimal, no Credential Manager pela `secrets.rs` (`pessoal-store-key`, lista própria `PESSOAL_INTERNAL_KEYS`, a webview nunca lê). Só é criada quando o cofre diz com certeza que não existe uma; cofre trancado ou com erro não cria nada por cima (a lição que o próprio código da ponte registra: gerar outra chave deixa o arquivo ilegível para sempre). Sem chave: nada é lido nem guardado, e a tela avisa.
- **Arquivo que não abre** (chave outra, arquivo cortado): é posto de lado como `pessoal.lumen.ilegivel`, nunca apagado, e a cópia recomeça; a ponte ainda tem as mensagens.
- Limites: 500 mensagens por conversa (as mais novas), 2 000 itens.
- Apagar: por conversa (`delete_chat`, que leva os itens dela), por regra (`retain_chats`) e "Apagar todas as cópias".
- Mídia sem texto entra como rótulo (`[imagem]`, `[áudio]`…). A transcrição de áudio é da J1.6 (parte B, no fim).

## J1.7 — Log e registro

- O único ponto de escrita no `coucou.log` do módulo é `pessoal::audit(o_que, conversa?, n)`: uma palavra fixa, uma etiqueta opaca da conversa (4 bytes do SHA-256 do id, `store::tag`) e uma contagem. Nunca texto, nome de contato nem número (o id da conversa tem o número, por isso a etiqueta).
- Um teste lê o código-fonte do `pessoal.rs` e do `store.rs` e falha se aparecer outra chamada de log, `println!` ou semelhante.
- Os erros da ponte aparecem na tela (o texto de erro dela, que nunca é de mensagem), não no log.
- O registro de ferramentas e de eventos é da M1/J2; esta parte não cria nenhum. Quando existir, a mesma regra: id, hora, resultado.

## Nenhum envio

O `Provider::Pessoal` só faz GET (testado: POST, PUT, PATCH e DELETE voltam recusados sem abrir conexão), `send` é recusado, e o teste de aceite confere que a ponte falsa só viu GET nas três rotas de leitura. Rascunhos pelo Approval Gate são da J3.

## Testes (aceite do CP1, parte A)

- `pessoal.rs`: ponte falsa em loopback com dados sintéticos cobrindo individual lida, grupo não ligado ignorado, grupo ligado lido, conversa "não ler" ignorada, status ignorado; reiniciar mantém as conversas; segunda leitura não pede o que já veio (cursor); o arquivo em disco não tem a frase sintética, nome de contato nem número; só GET.
- `store.rs`: ida e volta, chave errada e arquivo adulterado não abrem, nonce novo a cada gravação, apagar conversa apaga a cópia e os itens, limites, etiqueta de log.
- `provider.rs`: o `Http` da ponte pessoal só deixa passar GET; o do Orbit continua igual.
- `secrets.rs`: a chave nova é interna e invisível à webview.
- `windows/tests/whatsapp-pessoal.test.mjs` e `i18n.test.mjs`: frases, ordem da tela, frases novas só em pt-BR.
- Ao vivo, com número pessoal pareado: aguarda o teste real do dono.

## Rollback

Desligar "Ler meu WhatsApp pessoal" para a leitura e para a ponte que o Lumen iniciou. Apagar `pessoal.lumen` e a entrada `pessoal-store-key` do Credential Manager remove tudo que o Lumen guardou; a pasta `Ponte` guarda a sessão do aparelho vinculado (desvincular pelo celular). Sem migração: o arquivo de preferências é novo e o Orbit não foi tocado.

## Parte B (J1.5, J1.6, J1.8)

Branch `feat/j1b-audio-janela`. A decisão de cada item está aqui e o teste que a prova está citado.

### J1.5 — Janela de leitura (D19, D23)

- **Regra:** na primeira leitura de uma conversa e na volta de uma pausa (PC desligado), entram só as mensagens das **últimas 48 h** e, delas, as **50 mais novas**. `pessoal::window(mensagens, now_ms, cursor_ms, ask)` é uma função pura; o relógio (`now_ms`) é parâmetro de `fetch`, então os testes o injetam. Não há "modo pausa" separado: a janela vale em toda leitura, e como o cursor anda a cada ciclo, uma leitura normal de poucos minutos nunca chega perto dos limites.
- **Contar o que ficou de fora:** a ponte **não** informa o total de mensagens de uma conversa (`GET /api/messages` devolve só a página, até 500, sem total). Por isso o Lumen pede `ASK = 200` mensagens por conversa (desde o cursor), aplica a janela localmente e conta: `omitidas = novas (depois do cursor) − mantidas`. Se o pedido volta **cheio** (200), a ponte pode ter mais do que veio e o marcador perde o número: **"e mais mensagens"** sem N. É o que a ponte permite; contar de verdade exigiria mudar a ponte (o `whatsapp-pj-mcp` continua só leitura nesta tarefa). Pede-se 200 e não 500 para a resposta ficar bem abaixo do teto de 2 MiB do `Http`.
- **Onde o marcador mora:** em `ChatCopy.more` (`store::More { count, unknown }`), dentro da cópia cifrada da conversa, só contagem. As contagens somam entre leituras e o marcador some com a cópia (apagar conversa, "não ler"). Os Ajustes mostram "e mais N mensagens" ao lado da conversa (`ChatRow.more`).
- **Cursor:** passa a andar até a mensagem mais nova que a ponte devolveu (`Fetched.newest_ms`), mesmo quando a janela deixa tudo de fora; sem isso, uma conversa só de mensagens velhas seria pedida de novo a cada ciclo.
- **Testes:** `the_window_keeps_the_last_48_hours_and_50_messages_and_counts_the_rest`, `the_window_clock_is_injected_and_a_return_after_a_pause_reads_only_the_last_48_hours`, `what_the_window_left_out_is_a_marker_that_survives_a_restart_and_goes_with_the_chat`.

### J1.6 — Áudios transcritos no PC (D14, D23)

- **Modelo:** o do ditado. `voz::dictation_transcriber` usa o perfil escolhido em `flow` (`prefs.speech_model`) e, se ele não estiver instalado, o Whisper, a mesma regra do Anotador (`notes::idea_profile`) e a mesma chamada (`speech::transcribe_profile_exact`). Sem nenhum modelo: **nada é baixado**, o áudio fica `[áudio]` e o log recebe só o código `audio-sem-modelo`.
- **Fila:** áudio de até 300 s (duração que a ponte informa em `attachment.duration_seconds`) entra na frente; acima disso, ou sem duração informada, entra atrás. Um trabalhador em segundo plano pega um por vez (há também um `Mutex` global de "um por vez"), depois que a leitura já gravou a cópia com `[áudio]`: a leitura nunca espera a transcrição. Acima de 1 800 s (30 min) o áudio nem é baixado (`audio-longo-demais`). A transcrição troca o texto da mensagem na cópia por `[áudio] <texto>` (`Store::set_text`); se o dono mandou "não ler" no meio, nada é gravado. Uma nova leitura da mesma mensagem não desfaz a transcrição. Imagem, vídeo, documento e figurinha seguem como rótulo (`voz::jobs_from` só pega áudio e recado de voz sem texto).
- **Baixar a mídia (a exceção ao "só GET"):** a ponte só entrega mídia por POST. Lido o código dela (`whatsapp-bridge/media_download.go` e `server.go`): existem `POST /api/media/download` (devolve o **caminho** do arquivo no disco) e `POST /api/media/content` (devolve os **bytes**, sem caminho, com teto `max_bytes` de até 25 MiB, e confere que a mensagem pertence à conversa). O Lumen liberou **só `POST /api/media/content`** no `Http` somente leitura (`provider::MEDIA_CONTENT_PATH`; `Http::allows`: GET em qualquer rota, ou POST nessa rota exata e sem query). O handler (`handleMediaContent`) só consulta o banco da própria ponte, baixa o anexo **do WhatsApp** (`whatsmeow.Client.Download`, que é leitura) e devolve os bytes: não cria rascunho, não passa pelo Approval Gate, não envia nada a ninguém. O corpo que o Lumen manda é só `{chat_jid, message_id, max_bytes}`. Testes: `the_personal_bridge_only_ever_gets_a_get` (qualquer outra rota de POST, variante do caminho, query, e PUT/PATCH/DELETE na rota de mídia continuam recusados antes da rede) e `voice_notes_become_text_in_the_copy_one_at_a_time_and_nothing_is_sent` (a ponte falsa só viu GET e POST nessa rota).
- **Efeito colateral na ponte e o que o Lumen faz:** ao entregar os bytes, a ponte também grava o anexo, **em claro**, na pasta de mídia dela (`Ponte\media`; não há modo "sem gravar"). Isso fica fora do armazenamento cifrado da D24. O Lumen põe `WHATSAPP_MEDIA_RETENTION_DAYS=1` no ambiente da ponte que ele mesmo inicia (a ponte apaga a mídia baixada com mais de 1 dia, em varredura de hora em hora); o Lumen não apaga arquivos da pasta da ponte. Numa ponte iniciada à mão pelo dono, a retenção é a configuração dele.
- **Decodificar:** WAV (PCM 16 bits) o Lumen decodifica sozinho, em memória, sem tocar o disco. Todo o resto, em particular os **recados de voz do WhatsApp, que são Ogg/Opus**, ele não decodifica sozinho (não há decodificador Opus na árvore e nenhuma dependência nova foi acrescentada): usa o **`ffmpeg` do PC, se estiver no PATH**, com `-protocol_whitelist file` (só abre arquivo local, nunca rede), `-nostdin` e `-t 1800`. É o mesmo programa que a ponte usa para o whisper dela. Sem `ffmpeg`, o recado fica `[áudio]` com o código `audio-sem-decodificador`. **Decisão para o dono:** manter assim, acrescentar uma crate de Opus em Rust puro, ou embutir o `ffmpeg`.
- **Temporário:** só o caminho do `ffmpeg` grava arquivo (`voz-tmp` na pasta local do Lumen, nome só com processo e contador, sem id de conversa), e o guarda `TempAudio` o apaga ao sair, com sucesso, erro ou pânico; a pasta toda é limpa na abertura do Lumen (sobra de um fechamento no meio de um áudio). Testes: `the_temporary_file_is_deleted_after_success_failure_and_without_ffmpeg`, `an_ogg_opus_voice_note_is_decoded_by_ffmpeg_and_leaves_no_file`.
- **Sem rede:** a transcrição é o sherpa-onnx em processo e o `ffmpeg` só com o protocolo `file`; a única rede é a ponte em loopback. `voz.rs` não tem `reqwest`, soquete nem URL (teste `this_file_has_no_network_and_no_log`).
- **Log (J1.7):** `voz.rs` não escreve em log. Cada falha é um código fixo (`voz::Code::audit_word`) que o `pessoal::audit` registra com a etiqueta opaca da conversa. O teste `only_audit_writes_to_the_log` cobre também `voz.rs`.
- **Teste do aceite (30 s):** `voz::tests::real_dictation_model_turns_30_seconds_of_synthetic_speech_into_text`, **ignorado por padrão** (precisa do modelo de ditado instalado e de uma voz pt-BR do Windows). Gera a fala com o SAPI do Windows em tempo de teste (texto genérico, sem dado real), transcreve com o modelo do ditado e confere pelo menos 70 % das palavras. Para rodar: `cargo test --lib real_dictation_model -- --ignored --nocapture` em `windows/src-tauri`. Desligar a rede de verdade durante o teste continua sendo do teste real do dono.

### J1.8 — Hotwords (L-SP2, D35): **N/A (adiado, com o motivo)**

Conferido no código do sherpa-onnx da versão que o Lumen usa (1.13.8: `offline-recognizer-transducer-nemo-impl.h` e `utils.cc`) e no wrapper Rust (`offline_asr.rs`):

- O Parakeet TDT que o ditado usa (`model_type = "nemo_transducer"`) **aceita** hotwords, mas só com `decoding_method = "modified_beam_search"`; hoje o Lumen usa a busca gulosa (o padrão), que **não** usa hotwords. Mudar o modo vale para o ditado inteiro (mais lento, resultado diferente) e não pôde ser medido: o Parakeet não está instalado nesta máquina (só o Whisper).
- Com um modelo SentencePiece como o Parakeet, as palavras precisam ser quebradas em pedaços com `modeling_unit = "bpe"` e **`bpe_vocab`**, um arquivo (`bpe.vocab`) que o download fixado do modelo (`encoder`, `decoder`, `joiner`, `tokens.txt`, com SHA-256) **não traz**; o repositório do modelo no Hugging Face também não o publica. Sem ele o `EncodeHotwords` usaria um codificador nulo. Exigiria um novo download com verificação, ou gerar o vocabulário a partir do `tokens.txt` (não verificável aqui).
- O perfil **Whisper** (e o Arara pt-BR, que é Whisper) **não tem** hotwords na API do sherpa-onnx (`OfflineWhisperModelConfig` não tem o campo).

Conclusão: não cabe sem trocar o modo de decodificação do ditado inteiro e acrescentar um arquivo de modelo, sem como validar aqui. Nada foi trocado. As palavras do dicionário continuam ajustando só a grafia **depois** do reconhecimento (`text::prepare`), e as substituições ficam como estão. **Se o dono quiser**, é um item à parte: baixar o `bpe.vocab` do Parakeet v3 (fixando revisão e SHA-256), ligar `modified_beam_search` com `hotwords_file` só para o Parakeet, e medir 10 frases sintéticas com nomes do dicionário antes e depois (acerto e tempo), como o aceite pede.

### Arquivos

`whatsapp/pessoal.rs` (janela, fila, trabalhador, ambiente da ponte), `whatsapp/voz.rs` (novo), `whatsapp/store.rs` (`More`, `set_text`, `advance_cursor`), `whatsapp/provider.rs` (`MEDIA_CONTENT_PATH`, `bridge_media`), `whatsapp/gateway.rs` (duração do áudio), `whatsapp/mod.rs`, `src/core/whatsapp-pessoal.ts`, `src/settings/whatsapp-pessoal.ts`, `src/i18n/extra.json`, `src-tauri/src/i18n.rs`, `tests/i18n.test.mjs`, `tests/whatsapp-pessoal.test.mjs`.

### Rollback

Sem migração: o campo novo da cópia (`more`) tem padrão vazio e arquivos da parte A abrem como estavam. Desligar "Ler meu WhatsApp pessoal" para a leitura e a fila. Não revertendo o PR, apagar `pessoal.lumen` continua removendo tudo que o Lumen guardou.
