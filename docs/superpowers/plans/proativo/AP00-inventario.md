# AP00 · Inventário de base e limites

[Ficha AP00](AP00.md) · [Plano](plano.md) · [Contratos](../../specs/2026-12-14-proativo-contratos.md) · [Matriz de testes](validacao.md)

Leitura estática da revisão `d16f23d0` (`main`, 14/12/2026), conferida linha a linha numa árvore limpa, mais as provas sintéticas do módulo de teste [`mochi/conferencia_ap00.rs`](../../../../windows/src-tauri/src/mochi/conferencia_ap00.rs). Nenhum serviço real foi aberto, nenhuma configuração, hook ou dado do dono foi alterado. Caminhos de código partem de `windows/src-tauri/src/`.

Legenda: **PASS** com a prova citada; **NOT_RUN** sem execução; **NOT_VERIFIED** afirmação sem prova. Sintético e real ficam em colunas separadas. Nenhuma linha abaixo tem teste real com o dono.

## 1. Revisão, release e app instalado (AP00.3)

| Item | Valor | Leitura |
|---|---|---|
| Revisão avaliada | `d16f23d0` | Base desta ficha. |
| Última release | `windows-v0.8.10` (`9a214577`) | `tauri.conf.json` da `main` também diz 0.8.10. |
| Distância | 67 commits da release até a `main` | O que está na `main` sem release não está no PC do dono. |
| App em execução no PC | 0.8.9 | **Divergência:** o PC não roda a última release. Todo teste real da frente precisa registrar a versão instalada e usar a mesma em todas as jornadas. |
| Ambiente | Windows 11 Pro | Plano de energia e condições de repouso: registrar na medição real (seção 6). |

## 2. Matriz das ferramentas (AP00.1)

As 28 ferramentas de `ToolRegistry::with_default_tools()` (`mochi/registry.rs:250-292`). O risco é fixo no registro. O teste `ap00_inventario_tem_as_28_ferramentas_com_o_risco_fixo` falha se um id, risco ou capacidade mudar sem atualizar esta tabela.

**Permissão** segue o risco fixo (AGENTS.md): Baixo executa direto; Médio pede clique na primeira vez, com "sempre permitir"; Alto pede clique toda vez e nunca é lembrado. **Cancelamento no meio**: *entre passos* para no próximo passo; *descartado* quer dizer que o laço do Lumen abandona a ferramenta e nada mais acontece depois; *incerto* quer dizer que a chamada ao Windows já saiu e pode terminar mesmo cancelada (seção 3, com prova); *externo* quer dizer que a ferramenta depende de outro processo ou serviço (Agent Desktop, Agent Browser, ponte do WhatsApp, Orbit) e que não há prova de que ele para junto: NOT_VERIFIED, tratar como incerto. **Origem hoje** diz quem pode chamar. **Para o proativo** separa *disponível* (o agendador ou um cartão já podem chamar dentro do risco), *só pelo chat* (exige a capacidade do chat do Lumen; o agendador nunca se apresenta como chat, então a missão prepara o pedido e o dono confirma no chat, J15/J16) e *só pelo clique* (exige o clique do cartão).

| id | Risco | Capacidade (sem ela: negada) | Prévia | Alvo | Cancelamento no meio | Verificação depois | Origem hoje | Para o proativo | Prova sintética |
|---|---|---|---|---|---|---|---|---|---|
| `ping` | Baixo | nenhuma | texto fixo | nenhum | descartado | saída esperada | qualquer | disponível | `default_registry_exposes_only_ping` |
| `janelas` | Baixo | `display` | descreve a ação | janelas do Windows | incerto | retângulo a até 2 px | chat, MCP, botão | disponível | `disponibilidade_depende_da_capacidade_display` |
| `audio` | Baixo | `audio_endpoint` | descreve a ação | saída de áudio | incerto | volume ±1, mudo exato | chat, MCP, botão | disponível | `availability_depends_only_on_the_context_capability` |
| `brilho` | Baixo | `internal_display` ou `ddc_display` | valor pedido | telas | incerto | tolerância 2 | chat, MCP, botão | disponível | `availability_needs_a_screen_capability` |
| `apps` | Baixo | `start_menu` | listar ou abrir | atalhos do Menu Iniciar | incerto | aberto e observado | chat, MCP | disponível | `uninstallers_are_never_listed_nor_opened` |
| `midia` | Baixo | `media_session` | comando | player ativo | incerto | faixa ou estado mudou | chat, MCP, botão | disponível | `availability_needs_a_media_session` |
| `bloquear_tela` | Médio | só Windows | texto fixo | estação | incerto | **só "pedido aceito"** | chat, MCP, botão | disponível; a verificação não prova o efeito | `ids_and_risks_are_fixed_per_tool` |
| `suspender` | Alto | `sleep_supported` | avisa trabalho não salvo | energia | incerto | só "pedido aceito" | chat, MCP | clique toda vez | `energia_so_age_com_clique_e_conta_uma_vez_quando_aceita` |
| `reiniciar` | Alto | `shutdown_privilege` | avisa que apps podem recusar | energia, sem forçar | incerto | só "pedido aceito" | chat, MCP | clique toda vez | o mesmo de `suspender` |
| `desligar` | Alto | `shutdown_privilege` | avisa que apps podem recusar | energia, sem forçar | incerto | só "pedido aceito" | chat, MCP | clique toda vez | o mesmo de `suspender` |
| `whatsapp_aprovar_resposta` | Alto | `whatsapp_card_click` | não envia | rascunho na ponte e Approval Gate | externo | `draftId` presente | clique em Aprovar | só pelo clique | `through_the_registry_a_click_runs_the_tool_and_without_a_click_nothing_runs` |
| `whatsapp_preparar_rascunho` | Baixo | `whatsapp_store` | texto fixo, não valida a referência | rascunho local no quadro | descartado | relê a loja | rotinas | disponível com a cópia cifrada aberta | `tool_is_registered_low_risk_and_strict_schema` |
| `orbit_criar_pendencia` | Médio | `orbit_card_click` | texto fixo | Orbit (e a agenda dele) | externo | releitura do Orbit | clique no cartão | só pelo clique | `both_tools_are_medium_risk_fixed_in_the_registry_and_need_the_card_click` |
| `orbit_concluir_pendencia` | Médio | `orbit_card_click` | texto fixo | Orbit, com a versão lida | externo | releitura do Orbit | clique no cartão | só pelo clique | o mesmo de `orbit_criar_pendencia` |
| `orbit_remarcar_pendencia` | Médio | `orbit_card_click` | texto fixo | Orbit (prazo e agenda dele) | externo | releitura do Orbit | clique no cartão | só pelo clique | `both_tools_are_medium_risk_fixed_in_the_registry_and_need_the_card_click` |
| `perguntar_ao_dono` | Baixo | `perguntar` | texto fixo | nenhum (o laço do chat intercepta) | não executa | trivial | chat | só pelo chat | `the_ask_tool_is_not_offered_outside_the_lumen_chat_and_never_runs_on_its_own` |
| `propor_rotina` | Baixo | `perguntar` | texto fixo | proposta só em memória | descartado | `ok` | chat | só pelo chat | `the_proposal_tool_is_hidden_outside_the_lumen_chat_and_never_saves` |
| `tarefas_buscar` | Baixo | `perguntar` | texto fixo | lê a lista de tarefas | descartado | `ok` | chat | só pelo chat | `as_tres_ferramentas_estao_no_registro_com_o_risco_certo_e_so_no_chat_do_lumen` |
| `tarefas_propor` | Baixo | `perguntar` | nada é gravado | proposta | descartado | `ok` | chat | só pelo chat | `propor_nao_tem_como_gravar` |
| `tarefas_concluir` | Médio | `perguntar` | NOT_VERIFIED | conclui tarefa | NOT_VERIFIED | `ok` e `feita` | chat | só pelo chat | o mesmo de `tarefas_buscar` (só risco e visibilidade) |
| `delegar_codigo` | Médio | `delegar_codigo` | planeja e guarda o cartão mostrado | abre sessão de agente num projeto da lista | antes e durante a abertura | `ok` e agente | chat, com cartão | só pelo chat; sem contexto pessoal | `a_ferramenta_e_de_risco_medio_e_so_existe_no_chat_do_lumen` (`delegar.rs`) |
| `ler_tela` | Baixo | `computer_use` | o que será lido | árvore de acessibilidade de app autorizado | externo | `ok` e conteúdo | chat | só pelo chat | `le_os_elementos_e_nunca_o_campo_de_senha` |
| `agir_na_tela` | Médio | `computer_use_acao` | cartão com todos os passos | UI de app autorizado, até 8 passos | entre passos | `ok` e passos | chat, com cartão | só pelo chat | `o_cancelamento_vale_entre_os_passos_tambem_sem_cartao` |
| `ler_pagina` | Baixo | `web_leitura` | host da página | navegador do dono, domínio da lista | externo; uma leitura por vez | `ok`, fonte e texto | chat | só pelo chat | `o_texto_da_pagina_maliciosa_nunca_vira_chamada_de_ferramenta` |
| `agir_na_pagina` | Médio | `web_acao` | cartão da ação | aba própria, até 6 passos, sem clicar em enviar | entre passos | `ok` e passos | chat, com cartão | só pelo chat | `cancelar_interrompe_entre_os_passos` |
| `enviar_formulario` | Alto | `web_acao` | cartão com domínio e campos | envia formulário | entre passos | `enviado` | chat, clique toda vez | só pelo chat; envio a terceiros | `senha_e_cartao_sao_recusados_pelo_snapshot_pelos_atributos_e_pelo_texto` |
| `baixar_arquivo` | Alto | `web_acao` | nome, origem e tamanho | `Downloads\Lumen`, nunca abre | externo | arquivo com tamanho | chat, clique toda vez | só pelo chat | `so_o_chat_enxerga_a_ferramenta_e_o_modulo_nunca_abre_nem_executa_o_arquivo` |
| `ler_mais` | Baixo | `previa` | página pedida | resultado guardado em memória | descartado | `ok` e texto | chat | só pelo chat | `so_o_chat_do_lumen_enxerga_ler_mais_e_ela_e_de_risco_baixo` |

Fontes por linha: definição e testes de cada ferramenta nos arquivos `mochi/tools/*.rs`, `whatsapp/aprovar.rs`, `whatsapp/rascunho_tool.rs`, `orbit/mod.rs`, `mochi/chat_bridge.rs`, `rotinas/mod.rs`, `tasks/ferramentas.rs`, `delegar.rs`, `computer_use/{leitura,acao}.rs`, `web/{leitura,acao,download}.rs` e `mochi/previa.rs`.

**Indisponível, proibido e não verificado.** *Indisponível*: sem a capacidade, o registro nega antes da prévia e da aprovação (`mochi/mod.rs:386`, `mochi/registry.rs:377-385`). *Proibido*: shell ou PowerShell montado do pedido não existe como ferramenta (`UnknownTool("powershell")`); fora da lista habilitada nada executa (`DisabledTool`). *Não verificado*: a prévia e o cancelamento interno de `tarefas_concluir`.

## 3. Pausa, cancelamento e negação

| Cenário | Onde | Prova sintética | Estado |
|---|---|---|---|
| Ferramenta ausente, desligada ou sem capacidade é negada | `mochi/registry.rs:377-385`; `mochi/mod.rs:386` | `ap00_sem_capacidade_toda_ferramenta_e_negada`; `runtime_rejects_unknown_disabled_and_unavailable_tools` (`mochi/mod.rs`) | ver seção 7 |
| Pausa antes da ação: nada executa | `mochi/mod.rs:363`, `:607`; `mochi/permissions.rs:232-338` | `ap00_pausa_antes_da_acao_nada_executa` | ver seção 7 |
| Pausa durante a ação | `mochi::set_paused` (`mochi/mod.rs:729-735`) chama `cancel_execution`, que corta o `select` do pipeline (`mochi/mod.rs:616-626`) | `ap00_pausa_durante_a_acao_cancela_e_a_seguinte_e_recusada` | ver seção 7 |
| Pedido de aprovação expirado ou sem resposta nunca executa | `mochi/permissions.rs` | `denied_declined_timeout_and_no_response_never_execute_tool` (`mochi/mod.rs`); `j17_ferramenta_de_risco_alto_sem_clique_ou_em_timeout_nunca_executa` (`mochi/conferencia_j17.rs`) | sintético existente |
| Pausa entre passos do laço do chat | `mochi/chat_bridge.rs:558` | `the_quick_pause_stops_the_loop_in_the_middle` | sintético existente |

**Lacuna — efeito incerto.** As ferramentas da M2 executam em `spawn_blocking` e só consultam o cancelamento antes de começar (`mochi/tools/mod.rs:63-82`). Pausar ou cancelar descarta o futuro, mas a chamada ao Windows pode terminar mesmo assim. O teste `ap00_efeito_de_ferramenta_bloqueante_cancelada_fica_incerto` registra esse comportamento. Nas ferramentas marcadas *externo* (`ler_tela`, `ler_pagina`, `baixar_arquivo`, WhatsApp e Orbit) o processo ou serviço chamado pode seguir depois do cancelamento; não há prova própria (NOT_VERIFIED). Para o proativo: um passo cancelado no meio vira **efeito incerto**, relido antes de qualquer nova tentativa (contrato "Queda, timeout ou cancelamento durante uma escrita"). Tratar em AP04/AP05, sem mudar o produto nesta fatia.

## 4. Mecanismos J6, J9, J15, J16 e O2–O6

Nenhum tem teste real do dono com PASS: todos NOT_RUN no real.

| Mecanismo | Publicado em | Classificação | Contratos a reaproveitar | Lacuna para o proativo |
|---|---|---|---|---|
| J6, proativo | 0.7.47; família "Lumen proativo" na 0.8.5 | reutilizável | relógio `Clock`/`FakeClock` (`proativo/dose.rs:19`, `:129`); um só `Doser` no `BrokerState` (`proativo/broker.rs:134`, `:581`, teste `:1154`) | validade por evento; retirar fato resolvido antes da entrega (AP01) |
| J9, vigias | 0.7.48 | reutilizável | `Env.now_ms` (`vigia/motor.rs:54`); `tick` com dosador e fontes injetados (`vigia/motor.rs:180`); intervalo mínimo de 1 min (`vigia/estado.rs:10`); leitura sem modelo (`vigia_check_now`) | estado explícito de fonte indisponível; histórico para "Testar" (O5) |
| J9, rotinas | 0.7.48 | reutilizável | aprovação ligada ao conteúdo (`rotinas/modelo.rs:105-110`, `:364-379`); o modelo só propõe (`rotinas/mod.rs:85`) | fontes e destino na versão aprovada; tentativa, efeito e entrega separados (AP04) |
| J15, Agent Desktop | 0.7.52; agent-desktop 1.4.1 na 0.8.3 | mudança mínima | até 8 passos (`computer_use/acao.rs:47`, recusa em `:232-234`); Esc entre passos (`computer_use/esc.rs:25`); lista de apps desligada por padrão (`computer_use/autorizacao.rs:113`) | preparar o pedido para o chat; não agir sem cartão (AP03, AP04) |
| J16, Agent Browser | 0.7.53 | reutilizável | lista de domínios (`web/autorizacao.rs:19-21`, `:256`); análise de URL e rede local recusada (`:119`, `:175`); até 6 passos (`web/acao.rs:43`) | **sem navegador isolado:** site desconhecido fica adiado (D15); conta e domínio ao retomar (AP02) |
| O2, "Útil" e "Não foi útil" | NOT_VERIFIED | reutilizável | `proativo/estado.rs:74-78`; `proativo/politica.rs:21`; botão em `hub/pages/avisos.ts:166` | só o aceite real (uma semana, uma regra criada) |
| O3, "Avisar agora" | NOT_VERIFIED | reutilizável | `proativo_release_held` (`proativo/mod.rs:760`); teste em `proativo/motor.rs` | o aceite do roadmap aponta `dose.rs`, mas o teste está em `motor.rs` |
| O4, pausa após 5 dias | NOT_VERIFIED | reutilizável | `AUTO_PAUSE_DAYS` (`proativo/politica.rs:25-26`); teste com relógio falso (`politica.rs:771`) | só o aceite real |
| O5, "Testar" um vigia | sem código | lacuna | `vigia_check_now`; `vigia/ci.rs:161` | leitura de histórico sem gravar |
| O6, rotina por frase | sem código | lacuna com mudança mínima | `propor_tool`; aprovação por conteúdo | a caixa, as quatro respostas e o Desfazer (AP05c) |

Os itens 1 a 4 do "Lumen proativo" de 12/12 (bom dia, cutucadas, fechar o dia, falas em voz alta) têm código na `main` (`windows/src/core/bom-dia.ts`, `windows/src/core/falas.ts`). O item 5 (L-LB3) não foi localizado em `rotinas/`: NOT_VERIFIED.

## 5. Integrações com Mission Control (MC01–MC11)

Todas as caixas MC estão abertas no roadmap. "Reutilizável" e "mudança mínima" dizem só que o código atual cobre parte do que o proativo usaria. Sem prova da MC, o cenário dependente fica bloqueado. Não se cria substituto paralelo.

| MC | Código existente | Classificação | Fatia AP | Se faltar |
|---|---|---|---|---|
| MC01, conta e PRs | pulse do GitHub (`github.rs:418`, até 20 PRs abertas); token de leitura (`github_conta.rs:254`) | reutilizável com limite | AP01, AP02 | usar o pulse; mais de 20 PRs fica bloqueado |
| MC02, triagem | `ajudantes/descoberta.rs:137`; `GitHubPr` com `headSha` (`github.rs:57`) | mudança mínima | AP01, AP02 | só abertas; fechada ou integrada bloqueado |
| MC03, cartão técnico | quadro de sessões (`delegar_quadro.rs:80`), sem cartão técnico | lacuna | AP04 | não criar segundo quadro; cenário bloqueado |
| MC04, dependências e reserva | nenhum | lacuna | AP04 | cenário bloqueado |
| MC05, delegação isolada | prévia e abertura (`delegar.rs:596`, `:442`) | lacuna | AP04, AP05d | o dono abre a sessão; lançamento automático bloqueado |
| MC06, aceite técnico | nenhum | lacuna | AP04, AP05d | fim de sessão nunca conclui tarefa |
| MC07, MCP local | servidor local só em loopback (`mochi/mcp_server.rs:190`) | lacuna | AP04, AP05d | escrita concorrente bloqueada |
| MC08, transferência | nenhum | lacuna | AP04, AP05d | sem troca de agente sem checkpoint |
| MC09, cotas | sugestão do OpenUsage (`delegar_contas.rs:197`); escolha (`delegar.rs:267`) | mudança mínima | AP05d | sem candidato, não lançar; cota ausente é desconhecida, nunca 0 % |
| MC10, CI no broker | vigia de CI (`vigia/ci.rs:161`, aviso uma vez por `run_key` em `vigia/motor.rs:137`); `plan_vigia` (`proativo/broker.rs:423`) | mudança mínima | AP01, AP05, AP05b | só o vigia de CI até provar que não duplica com o pulse (`github.rs:279`) |
| MC11, expansão | nenhum | bloqueado | nenhuma | fora do piloto local |

## 6. Linha de base (AP00.2)

| Medida | Prova sintética | Real com o dono |
|---|---|---|
| CPU com a ilha escondida, sem vigias e sem observação | `windows/tests/lumen-idle-loop.test.mjs` (escondida e em repouso não pedem quadro) | **NOT_RUN.** Método: mesma versão instalada, ilha escondida, vigias desligados, 10 min de repouso, CPU média do processo pelo Gerenciador de Tarefas ou `Get-Process`, com o plano de energia anotado. Falha acima de 0 % atribuível ao Lumen. |
| Chamadas de modelo | vigias e rotinas rodam sem modelo (`vigia/motor.rs`, `rotinas/executor.rs`) | **NOT_RUN.** Contar pelo registro local num dia de uso. |
| Foco | ações na tela só pelo chat e com cartão (seção 2) | **NOT_RUN.** Conferir que um aviso não rouba o foco do app em uso. |
| Avisos duplicados | dose única entre proativo e vigia (`proativo/broker.rs:1154`) | **NOT_RUN.** Contar avisos por ocorrência num dia. |
| Tempo para preparar o dia | nenhuma | **NOT_RUN.** Estimativa do dono, separada de tempo medido. |

## 7. Resultados por cenário

Comandos em 15/12/2026, revisão `d16f23d0` mais esta ficha, Windows 11, target do cargo compartilhado:

| Comando | Resultado |
|---|---|
| `cargo test --lib conferencia_ap00` (em `windows/src-tauri`) | 5 aprovados, 0 falhas |
| Mutação: risco de `ping` trocado na tabela esperada | o teste do inventário falhou como devia; revertido |
| `cargo test --lib` | 2558 aprovados, 2 falhas, 15 ignorados. As falhas são `whatsapp::pessoal::…fetch_reads_40_chats_concurrently…` e `whatsapp::provider::…recent_messages_fetches_8_chats_concurrently…`, que medem tempo (menos de 550 ms) e passaram isoladas duas vezes (cerca de 0,35 s). Instabilidade preexistente sob carga, fora do escopo da AP00 |
| `cargo fmt --all -- --check` (em `windows`) | aprovado |
| `cargo clippy --workspace --all-targets --locked -- -D warnings` (em `windows`) | aprovado, sem avisos |

| Fatia e cenário | Revisão e ambiente | Resultado | Estado | Evidência e pendência |
|---|---|---|---|---|
| AP00.1 matriz das 28 ferramentas | `d16f23d0`, teste local | ids e riscos conferem com o código | PASS sintético | `ap00_inventario_tem_as_28_ferramentas_com_o_risco_fixo` |
| AP00.1 capacidade ausente negada | idem | 26 negadas por pré-requisito; `ping` e `bloquear_tela` livres; `powershell` desconhecida | PASS sintético | `ap00_sem_capacidade_toda_ferramenta_e_negada` |
| AP00.1 pausa antes da ação | idem | `Paused`, nada executou | PASS sintético | `ap00_pausa_antes_da_acao_nada_executa` |
| AP00.1 pausa durante a ação | idem | `Cancelled`, efeito ausente depois do prazo; a chamada seguinte, pausada, deu `Paused` | PASS sintético | `ap00_pausa_durante_a_acao_cancela_e_a_seguinte_e_recusada` |
| AP00.1 efeito incerto ao cancelar | idem | `Cancelled`, mas a thread bloqueante terminou o efeito | PASS da caracterização; **lacuna aberta** para AP04/AP05 | `ap00_efeito_de_ferramenta_bloqueante_cancelada_fica_incerto` |
| AP00.1 pedido expirado | idem | coberto pelos testes da M1 e da J17 | PASS sintético (suíte completa) | seção 3 |
| AP00.2 linha de base | — | seção 6 | NOT_RUN no real | medir com o dono |
| AP00.3 versões e MC | `d16f23d0`; app 0.8.9 | divergência registrada; MC01–MC11 classificadas | PASS da leitura | seções 1 e 5 |
| AP00 no Windows real | — | — | NOT_RUN | primeiro passo: com a mesma versão instalada, ilha escondida e vigias desligados, medir 10 min de CPU do processo `lumen`; depois pedir uma ação lenta no chat (por exemplo, organizar janelas) e acionar a Pausa durante ela. Esperado: 0 % em repouso, a ação para e o pedido seguinte é recusado até religar |

## 8. Rodadas Impeccable (fechamento da parte sintética)

Superfície avaliada: este relatório. A AP00 não muda telas.

| Rodada | Achado | Correção | Estado |
|---|---|---|---|
| critique | seção 7 sem resultados; matriz sem permissão nem prova por ferramenta; "idem" e "só pelo pipeline" opacos; tabela larga | as três primeiras corrigidas; largura mantida, porque as dez colunas são as pedidas pelo plano | PASS |
| polish | rótulo "descartado" aplicado a ferramentas que chamam processos externos | novo rótulo *externo*, NOT_VERIFIED, com a seção 3 alinhada | PASS |
| layout | hierarquia de seções 1 a 8 na ordem das fatias; tabelas com cabeçalho; links relativos para ficha, plano e contratos | nenhuma | PASS |
| typeset | ids e caminhos em código, estados em maiúsculas, números com unidade, pt-BR | nenhuma | PASS |
| animate | sem movimento: documento estático, nenhuma tela alterada | — | N/A |

As rodadas sobre telas ficam para as fatias que mudarem a interface (AP01 em diante).
