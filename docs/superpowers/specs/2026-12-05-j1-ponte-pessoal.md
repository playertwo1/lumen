# J1 — Ponte pessoal e leitura do WhatsApp (spec e plano curtos)

Etapa J, fase J1. Índice: [J1](../../roadmap/ajudante/J1-ponte-pessoal-leitura.md). Decisões: D1, D2, D12, D23, D24 do [questionário de 2026-12-04](../../questionario/2026-12-04-lumen-ajudante.md). Esta spec cobre a **parte A** (J1.1, J1.2, J1.3, J1.4, J1.7); a parte B (J1.5, J1.6, J1.8) vem num PR seguinte, resumida no fim.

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
- Toast desligado (`WHATSAPP_TOAST_NOTIFICATIONS=false`), whisper desligado por ora (`WHATSAPP_WHISPER_BACKEND=off`; a J1.6 liga), sugestão do Claude desligada.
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
- Mídia sem texto entra como rótulo (`[imagem]`, `[áudio]`…). A transcrição de áudio é da J1.6.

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

## Parte B (resumo, para o próximo PR)

- **J1.5** Volta do PC desligado: na leitura, só as últimas 48 h e 50 mensagens por conversa; o resto vira "e mais N mensagens". Hoje a parte A lê até 50 por conversa, sem janela de tempo, e o cursor evita repetir.
- **J1.6** Áudios transcritos no PC com o modelo do ditado (`speech/`), sem rede; acima de 5 min entram em fila, um por vez; a ponte já baixa o áudio (`/api/media/*`, que é POST: pede abrir uma exceção controlada no `Http` só leitura ou ler o arquivo já baixado). Imagem, vídeo, documento e figurinha já aparecem como rótulo.
- **J1.8** Hotwords do dicionário do ditado no sherpa-onnx: conferir se o modelo e a decodificação aceitam (`modified_beam_search`); se não, N/A registrado.
