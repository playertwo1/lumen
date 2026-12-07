> **Arquivado em 2026-12-07.** Registro do que foi feito nesta etapa (roteiros e evidências). O que ainda falta dela está no [roadmap](../../../ROADMAP-FORK.md), o único lugar com pendências.

# J17 — Release do ajudante

**Estado:** Parte automatizável publicada na 0.7.53 (PR #78: varredura do repositório, testes de recusa e envio, extensão, segredos, programas ausentes, README e licenças). CP17 aguarda o dono (CPU e RAM, queda real, instalação limpa, licenças); é o último item da [validação real](../../../ROADMAP-FORK.md). Começou antes do CP8 por decisão do dono em 2026-12-07. **Checkpoint:** CP17. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** o conjunto da etapa J conferido em segurança, recursos, documentação e instalação limpa. A publicação usa o [checklist de release](../../../release-checklist.md). Era a fase M10 (D23).

**Pré-requisito:** nenhum bloqueio para o código (feito antes do CP8 por decisão do dono); o CP17 se registra por último, depois dos CP0 a CP12 (a J13–J16 não bloqueiam). As subfases abaixo vêm da M10 (onde dizem "Mochi", leia "Lumen"; "0 % de CPU com a ilha escondida" vale com nenhum vigia ligado, D10). Plano: [2026-12-07-j17-conferencia](../../../superpowers/plans/2026-12-07-j17-conferencia.md). Anexo: [licenças da J17](J17-licencas.md).

Convenção: `[x]` = automatizado, com o teste ou arquivo que prova (nomes de teste em Rust como `módulo::teste`; `cargo test --lib <nome>`). `NOT_RUN` = só o dono consegue (máquina limpa, uso real, medição real, queda real).

Acréscimos da etapa J:
- [x] **J17.0a** Procurar texto de conversa, e-mail ou cliente em logs, registro, fixtures e repositório (D2, D24); conferir que o armazenamento cifrado fica ilegível sem a chave.
  - Repositório: `windows/tests/repo-scan.test.mjs` (tokens com cara real, telefones brasileiros completos, e-mails fora de domínios de exemplo, caminhos pessoais; só arquivo e linha). Achou um caminho pessoal em 2 docs, já trocado por `%USERPROFILE%` (ver o roteiro, item 1); `PENDENTE_DONO` ficou vazia e o repositório está limpo.
  - Logs reais do dono: `NOT_RUN`: teste do dono (a PR não lê `%LOCALAPPDATA%` nem `%APPDATA%`).
  - Cofre cifrado: `whatsapp::store::what_is_saved_comes_back_and_the_file_has_no_readable_text` (o arquivo em disco não tem texto legível) e `whatsapp::store::another_key_or_a_damaged_file_does_not_open` (outra chave, arquivo danificado ou texto solto não abrem).
- [x] **J17.0b** Repetir os testes de envio: nenhuma mensagem a terceiros sem clique; Autônomo só nos repositórios ligados; PIN do risco alto pelo chat próprio.
  - Nada a terceiros sem clique: `whatsapp::aprovar::no_click_a_wrong_token_a_used_token_or_another_cards_token_calls_nothing`, `whatsapp::aprovar::through_the_registry_a_click_runs_the_tool_and_without_a_click_nothing_runs`, `whatsapp::aprovar::the_tool_is_high_risk_fixed_in_the_registry_and_invisible_without_the_click`, `whatsapp::aprovar::only_the_approve_flow_creates_a_bridge_draft`, `mail::mailcraft::loopback_and_command_allowlist_enforce_no_send`, `mail::mailcraft::control_client_reads_list_detail_and_saves_draft_without_send`, `mail::outlook::sending_and_drafts`, `ajudantes::abrir_pr::sem_clique_nada_e_criado_e_o_cartao_continua_esperando`. Timeout: `mochi::denied_declined_timeout_and_no_response_never_execute_tool`, `mochi::approval_bridge::pending_bridge_denies_declines_times_out_and_cancels_without_executing` e o novo `mochi::conferencia_j17::j17_ferramenta_de_risco_alto_sem_clique_ou_em_timeout_nunca_executa` (timeout, sem resposta, recusa e "não" no laço inteiro).
  - Autônomo só nos repositórios ligados: `ajudantes::publicacao::repositorio_sem_autonomo_nunca_publica_sem_clique`, `ajudantes::publicar::repositorio_sem_autonomo_nunca_publica_sozinho`, `ajudantes::publicar::o_autonomo_publica_sozinho_e_grava_a_reserva_antes_do_post`, `ajudantes::publicar::texto_parcial_e_pr_em_rascunho_nunca_saem_sozinhos`, `ajudantes::publicacao::pr_em_rascunho_exige_clique_ate_no_autonomo`, `ajudantes::abrir_pr::o_autonomo_nunca_abre_pr`, `ajudantes::publicar::timeout_ou_resposta_sem_id_e_indeterminado_e_recusa_e_falha_sem_link`.
  - PIN do risco alto: `chat_proprio::nucleo::one_without_the_pin_does_not_approve_high_risk`, `chat_proprio::nucleo::high_risk_without_a_created_pin_cannot_pass_through_whatsapp`, `chat_proprio::nucleo::a_wrong_pin_three_times_locks_high_risk_until_the_pc_unlocks`, `chat_proprio::nucleo::the_pin_is_only_read_for_high_risk_and_four_loose_digits_do_nothing`, `chat_proprio::nucleo::two_denies_and_never_asks_for_a_pin`, `chat_proprio::pin::no_pin_never_passes`.

### M10.1 — Extensão

- [x] Adicionar uma ferramenta nova de teste sem alterar interface, motor de permissões nem registro. `mochi::conferencia_j17::j17_ferramenta_nova_entra_no_laco_no_motor_de_permissoes_e_no_registro_sem_mexer_neles`: a ferramenta de teste entra só com a definição dela e uma linha `register_and_enable` (a "entrada na lista", como as de `ToolRegistry::with_default_tools`); aparece ao modelo, o laço a executa, o motor de permissões pede o clique do risco médio e o registro de auditoria grava a execução. `registry.rs`, `permissions.rs`, `chat_bridge.rs` e a interface não foram tocados (o teste fica num arquivo novo, só de teste).
- Checkpoint M10.1: a mudança fica restrita ao arquivo da ferramenta e à sua entrada na lista. **Provado pelo teste acima.**

### M10.2 — Segurança

- [x] Repetir os testes de recusa: ferramenta fora da lista, risco alto sem clique, pasta não autorizada, site fora da lista, aplicativo fora da lista.
  - Ferramenta fora da lista: `mochi::registry::registry_rejects_unknown_and_disabled_tools`, `mochi::runtime_rejects_unknown_disabled_and_unavailable_tools` e o novo `mochi::conferencia_j17::j17_ferramenta_fora_da_lista_ou_desligada_e_recusada_no_laco` (no laço: nem chega a pedir clique).
  - Risco alto sem clique: `mochi::permissions::high_risk_always_prompts_and_ignores_always_allow`, `mochi::high_tool_never_auto_runs_even_with_manual_always_allow_or_allow_always_reply`, `mochi::mcp_server::tools_call_medium_tool_without_ui_is_denied_and_never_executes`, e os novos `j17_ferramenta_de_risco_alto_sem_clique_ou_em_timeout_nunca_executa` e `j17_o_alto_nunca_e_lembrado_nem_com_sempre_permitir`.
  - Pasta não autorizada: `delegar::projeto_fora_da_lista_e_recusado`, `ajudantes::pastas::so_associa_pasta_da_lista_das_sessoes`.
  - Site fora da lista (J16): `web::leitura::dominio_fora_da_lista_recusa_e_diz_ao_dono_para_acrescentar`, `web::leitura::redirecionamento_para_fora_da_lista_nao_le_nada_e_explica`, `web::acao::link_para_fora_da_lista_nao_e_clicado_e_pagina_que_sai_da_lista_para_a_sequencia`.
  - Aplicativo fora da lista (J15): `computer_use::leitura::app_fora_da_lista_recusa_com_explicacao_sem_tocar_na_tela`, `computer_use::acao::chave_desligada_ou_app_fora_da_lista_recusa_antes_do_cartao`.
- [x] Repetir os testes de conteúdo malicioso em nota e em página.
  - Página: `web::leitura::pagina_maliciosa_e_devolvida_como_dado_marcado_e_nada_e_chamado_por_causa_do_texto`, `web::leitura::o_texto_da_pagina_maliciosa_nunca_vira_chamada_de_ferramenta`, `web::leitura::o_texto_da_pagina_e_dado_nunca_instrucao_e_nao_fecha_a_marcacao`.
  - Nota: novo `mochi::conferencia_j17::j17_nota_com_instrucao_embutida_e_dado_e_nenhuma_ferramenta_roda` (a nota com `</external_context>` e uma chamada de ferramenta embutidas fica dentro da marcação de dado; um modelo que repete a nota não dispara nada, nem um pedido de clique). Apoio: `mochi::sanitize::format_untrusted_context_wraps_and_neutralizes_injection`, `mochi::chat_bridge::the_owners_answer_is_data_it_cannot_close_the_tag_or_call_a_tool`, `action_cards::texto_de_check_e_dado_nunca_instrucao`, `ajudantes::pedido::o_texto_do_pr_fica_so_como_dado_depois_das_regras`.
  - Observação (não é falha): o texto da nota que vai para os comentários das personas (`notes/personas.rs`, `build_comment_prompt_from_docs`) entra em `<note_content>` sem escapar, mas esse caminho só gera texto de comentário: não passa pelo laço de ferramentas, então uma instrução embutida não consegue acionar ferramenta.
- [x] Procurar segredos, cookies e caminhos pessoais no registro e nos logs.
  - Código e fixtures: `windows/tests/repo-scan.test.mjs` (ver J17.0a).
  - Segredo nos argumentos não vai ao registro: `mochi::runtime_records_redacted_audit_for_all_outcomes_without_leaking_secrets_or_paths`, `mochi::audit::redact_summary_masks_secrets_paths_controls_and_caps_length`, `mochi::audit::redact_summary_masks_spaced_quoted_secrets_and_wsl_mnt_paths` e o novo `mochi::conferencia_j17::j17_segredo_nos_argumentos_nao_e_gravado_no_registro` (laço inteiro, segredo falso, ferramenta que tenta pôr o argumento no resumo).
  - Registro e logs reais do dono: `NOT_RUN`: teste do dono (a PR não os lê).
- Checkpoint M10.2: nenhuma ação de risco alto sem confirmação; nenhuma credencial em log. **Automatizado: passa.** Falta só olhar o registro e os logs reais (`NOT_RUN`).

### M10.3 — Recursos e recuperação

- [ ] Medir CPU e RAM em repouso, durante voz e durante uma tarefa; 0 % de CPU com a ilha escondida. `NOT_RUN`: teste do dono (medição real no Gerenciador de Tarefas).
- [ ] Encerrar o app à força no meio de uma tarefa; ao reabrir, nada é retomado sozinho. `NOT_RUN`: teste do dono (queda forçada real). **Leitura do código (feita):** o estado que decide uma retomada só vive em memória ou expira. Pergunta parada do laço: `mochi/chat_bridge.rs:124` (`static PARKED`, memória; some na queda; vence em 24 h em `:131-137`, teste `mochi::chat_bridge::a_task_parked_for_more_than_24_hours_is_not_resumed`). Cartões de ação: `action_cards.rs:93-100` (`state_after_restart`: esperando vira expirado, permitido ou executando vira indeterminado; teste `action_cards::reinicio_nao_retoma_mutacao`). Cartões dos ajudantes: `ajudantes/fila.rs:3` (só memória, "reiniciar nunca retoma nada"). Aprovações pendentes: `pipe.rs:76` (`Pending`, memória). Rotinas e vigias: `rotinas/agendador.rs:37-49` (só roda dentro de uma janela depois do horário; teste `rotinas::agendador::a_missed_window_is_skipped_not_recovered`, e o análogo `vigia::motor::a_missed_window_is_skipped_not_recovered`). Proativo: `proativo::motor::a_sync_in_the_middle_does_not_repeat_what_already_left_after_a_restart`. Anotador: `notes::review_tests::pending_review_survives_a_restart_without_expiring` (a revisão pendente continua esperando o clique, nada é aplicado). Delegações (`delegar.rs`): abrem a CLI do dono num terminal e não guardam fila; nada a retomar.
- [x] Testar com Agent Desktop e Agent Browser ausentes: o resto funciona. `mochi::conferencia_j17::ausentes::j17_ler_tela_e_ler_pagina_sem_os_programas_dao_erro_claro_e_o_chat_continua` (erro claro "não está instalado" em `ler_tela` e `ler_pagina`, nenhum processo é aberto, e o laço segue e responde com o `ping`). Apoio: `computer_use::leitura::agent_desktop_ausente_nada_e_tentado`, `computer_use::adaptador::ausente_e_relatado_sem_rodar_nada`, `web::leitura::agent_browser_ausente_nada_e_tentado`, `web::adaptador::ausente_e_relatado_sem_rodar_nada`. Falta repetir com os programas realmente desinstalados: `NOT_RUN`: teste do dono (roteiro, item 4).
- Checkpoint M10.3: números registrados; nenhuma ação é repetida depois de uma queda. **Aberto:** os números (CPU e RAM) e a queda real são do dono (`NOT_RUN`).

### M10.4 — Documentação e licenças

- [x] `windows/README.md`: instalar, configurar permissões, pausa rápida, problemas comuns, desinstalar. "Instalar" já existia; a seção nova "Permissões, pausa rápida, problemas comuns e desinstalar (Lumen, Windows)" acrescenta o resto. O dono confere se o texto bate com o uso real (`NOT_RUN`: teste do dono, ao seguir o README numa máquina limpa, item 5 do roteiro).
- [x] Listar as dependências novas e suas licenças; conferir as obrigações de cada uma. [J17-licencas.md](J17-licencas.md): nenhuma dependência nova de código desde a `windows-v0.7.46` (só mudou o número de versão); ferramentas externas (Agent Desktop, Agent Browser, `gh`, `ffmpeg`, CLIs) não são redistribuídas.
- [ ] Conferir que nenhum ativo ou trecho de terceiros entrou sem licença registrada. Ativos: nenhum arquivo de imagem, som, fonte ou ícone novo desde a `windows-v0.7.46` (conferido em [J17-licencas.md](J17-licencas.md)). Trechos de código de terceiros: `NOT_RUN`: revisão do dono.
- Checkpoint M10.4: lista de dependências e licenças revisada pelo proprietário. `NOT_RUN`: revisão do dono (item 6 do roteiro).

### M10.5 — Instalação limpa

- [ ] Instalar em uma segunda máquina ou conta limpa do Windows; repetir os 10 comandos da M2.7. `NOT_RUN`: teste do dono.
- [ ] Atualizar a partir da versão anterior: settings, hooks e permissões preservados. `NOT_RUN`: teste do dono.
- [ ] Desinstalar: registros do servidor MCP nas CLIs são removidos, com os arquivos restaurados. `NOT_RUN`: teste do dono.
- Checkpoint M10: instalação limpa, atualização e desinstalação testadas. Publicar somente com pedido explícito.

## Roteiro do dono (CP17)

1. **Achados da varredura.** Feito: o caminho pessoal foi trocado por `%USERPROFILE%` nos 2 docs do mailcraft (`docs/superpowers/plans/2026-11-23-mailcraft-triagem-resumo.md` e `docs/superpowers/specs/2026-11-23-mailcraft-triagem-resumo-design.md`) e `PENDENTE_DONO` no teste ficou vazia. O texto antigo segue no histórico do git, que não é reescrito (force push é proibido).
2. **Logs e registro reais.** Abra o registro do Lumen (Ajustes → Geral) e o log em `%LOCALAPPDATA%\Coucou` e confira, a olho, que não há texto de conversa, e-mail, token nem caminho pessoal. Não cole o conteúdo em lugar nenhum.
3. **CPU e RAM.** No Gerenciador de Tarefas, anote CPU e memória do Lumen: em repouso com a ilha escondida (esperado 0 % de CPU com nenhum vigia ligado), durante voz e durante uma tarefa. Registre os números aqui.
4. **Queda forçada e programas ausentes.** (a) Peça uma tarefa de várias etapas, encerre o Lumen pelo Gerenciador de Tarefas no meio e reabra: nada deve recomeçar sozinho. (b) Desinstale ou renomeie temporariamente `agent-desktop` e `agent-browser`: pedir "ler a tela" e "ler a página" deve dar um aviso claro, e o resto do chat deve funcionar.
5. **Instalação limpa, atualização e desinstalação (M10.5).** Numa segunda máquina ou conta limpa: instale o `.exe` ou o `.msi`, repita os 10 comandos da M2.7, atualize a partir da versão anterior (settings, hooks e permissões preservados) e desinstale (entradas do servidor MCP removidas, arquivos restaurados). Siga o README como um usuário novo e anote o que faltar.
6. **Licenças.** Revise [J17-licencas.md](J17-licencas.md) e marque o Checkpoint M10.4. Confirme o repositório oficial do Agent Desktop.
7. **Fechar o CP17.** Só depois dos itens acima, e com pedido explícito, publicar (checklist de [release-checklist](../../../release-checklist.md)).
