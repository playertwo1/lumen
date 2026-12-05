# J1 — Ponte pessoal e leitura do WhatsApp

**Estado:** parte A em PR; parte B (J1.5, J1.6, J1.8) a fazer. O real (pareamento do número pessoal) aguarda teste real. **Checkpoint:** CP1. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** o Lumen lê o WhatsApp pessoal por uma segunda instância da ponte `whatsapp-pj-mcp`, transcreve os áudios no PC e guarda as conversas lidas num armazenamento local cifrado.

**Pré-requisito:** nenhum de outra fase (pode começar com a J0 aberta).

## Subfases
- [x] **J1.1** Decidir na spec, lendo o `whatsapp-pj-mcp`, como rodar a 2ª instância (porta, pasta de dados e sessão do aparelho vinculado próprias) sem tocar na do Orbit; se não der, registrar e usar uma cópia separada (Suposição do questionário). (D1) Evidência: [spec](../../superpowers/specs/2026-12-05-j1-ponte-pessoal.md). Segunda instância do mesmo binário por variáveis de ambiente (portas 8092/8093, pasta `Ponte` com `messages.db` e `session.db`, segredo do Approval Gate e conta do Credential Manager próprios); o `whatsapp-pj-mcp` não precisa de mudança na parte A (o roteiro `local/run-test-bridge.ps1` dele já faz o mesmo). Teste `the_second_instance_gets_its_own_everything`.
- [x] **J1.2** No Lumen, provedor `Kind::Pessoal` ao lado do `Kind::Orbit` em `windows/src-tauri/src/whatsapp/` (reaproveitando `gateway.rs`, `provider.rs`, `prefs.rs`), com "Testar conexão" e estado real da ponte. (D1) Evidência: `Kind::Pessoal`, `Provider::Pessoal` (só GET) e `whatsapp/pessoal.rs` (controlador à parte; Orbit intocado, testes dele sem alteração); estados conectada, conectando, sem aparelho vinculado, fora do ar e erro; "Testar conexão" nos Ajustes. Testes `the_state_of_the_bridge_is_the_real_one` e `the_personal_bridge_only_ever_gets_a_get`.
- [x] **J1.3** Leitura das conversas individuais e só dos grupos que o dono ligar; "não ler esta conversa" por conversa. (D12) Evidência: `pessoal::decide` e a lista dos Ajustes (ler grupo, não ler conversa). Testes `the_rule_reads_individuals_and_only_the_groups_the_owner_turned_on` e `the_fake_bridge_is_read_by_the_rule_kept_encrypted_and_never_written_to`.
- [x] **J1.4** Armazenamento cifrado das mensagens, transcrições e itens extraídos, chave no Credential Manager; apagar uma conversa da lista apaga a cópia dela. Conferir antes o que `whatsapp/archive.rs` já faz. (D24) Evidência: `whatsapp/store.rs`, AES-256-GCM (`ring`), chave de 32 bytes no Credential Manager (`pessoal-store-key`); `archive.rs` é só leitor de zip do GOWA e não foi tocado. Testes em `store::tests` e `an_unreadable_file_is_set_aside_not_deleted`.
- [ ] **J1.5** Volta do PC desligado: lê no máximo as últimas 48 h e 50 mensagens por conversa; o resto vira "e mais N mensagens". (D19, D23)
- [ ] **J1.6** Áudios transcritos no PC com o modelo do ditado; acima de 5 min entram em fila, um por vez; imagem, vídeo, documento e figurinha aparecem como "[imagem]" etc. (D14, D23)
- [x] **J1.7** Logs e registro de ferramentas guardam só ids, horários e resultado; nenhum texto de conversa. (D2, D24) Evidência: um único ponto de log (`pessoal::audit`: palavra fixa, etiqueta opaca da conversa, contagem); testes `the_log_line_has_an_opaque_tag_and_a_count_only` e `only_audit_writes_to_the_log`. O registro de ferramentas é da M1/J2.
- [ ] **J1.8** Palavras do dicionário do ditado (`flow/store.rs`) como hotwords no reconhecimento, para acertar nomes de contatos e clientes nos áudios da J1.6 e no ditado: conferir antes se o modelo e a decodificação usados no sherpa-onnx aceitam hotwords (`modified_beam_search`); se aceitar, peso fixo e as substituições continuam como estão; se não, registrar N/A sem trocar de motor. (L-SP2 do [parqueado](../parqueado.md), D35)

## Aceite (CP1)
- Teste com ponte falsa em loopback (dados sintéticos): conversa individual lida, grupo não ligado ignorado, grupo ligado lido, conversa marcada "não ler" ignorada.
- Reiniciar o Lumen mantém as conversas; o arquivo em disco não tem texto legível (teste procura uma frase sintética conhecida e não acha).
- Áudio sintético de 30 s vira texto sem rede (desligar a rede no teste real).
- Hotwords: 10 frases sintéticas com nomes do dicionário, acertos antes e depois registrados e tempo de reconhecimento sem piora perceptível; ou N/A registrado com o motivo.
- Nenhuma chamada de envio à ponte; a instância do Orbit continua respondendo igual.
- Parte A (branch `feat/j1a-ponte-pessoal`): o teste com ponte falsa, o reinício com arquivo sem texto legível e a ausência de envio (Orbit intocado) estão cobertos por teste em loopback; o áudio sintético e as hotwords ficam para a parte B.
- Real: com o número pessoal pareado, as conversas do dia aparecem no Lumen. Fica aberto até o relato do dono.
