# Validação do assistente proativo

[Índice](../../../ROADMAP-FORK.md#assistente-pessoal-proativo-no-windows) · [Plano](plano.md) · [Contratos](../../specs/2026-12-14-proativo-contratos.md)

Todos os cenários de produto estão **NOT_RUN** na consolidação documental. As colunas descrevem o que demonstrar no futuro. Conservar no índice uma única caixa por etapa. A ficha registra cada fatia e a evidência correspondente.

## Matriz por etapa

| Etapa | Ensaio repetível com dados sintéticos | Aceite real e condição de falha |
|---|---|---|
| [AP00](AP00.md) | Inventariar ferramentas por origem. Simular ferramenta ausente, pedido expirado e pausa durante um passo. | Registrar SHA, build, Windows, plano de energia e repouso nas mesmas condições. Falha se houver captura desligada ou atividade atribuível ao Lumen fora da regra de CPU. |
| [AP01](AP01.md) | Relógio falso antes e depois do resumo. Injetar resposta já recebida e dois eventos da mesma origem. | Verificar a pauta por três dias conforme CP9 e a utilidade de avisos conforme CP6. Falha se uma pendência resolvida voltar ou uma fonte ausente aparecer como vazia. |
| [AP02](AP02.md) | Simular mudança em banner, alteração real, erro, redirecionamento, domínio desconhecido e pedido embutido de envio. | Conferir página pública e perfil autorizado em abas separadas, sem serviço pessoal em ambiente desconhecido. Bloquear se não houver prova de isolamento. |
| [AP03](AP03.md) | Trocar de janela entre leitura e resposta, bloquear o Windows e revogar permissão. Contar leituras e imagens. | No editor de teste, verificar indicador, pausa e preservação do foco. Imagem com acessibilidade funcional ou captura de outra janela reprova. |
| [AP04](AP04.md) | Testar pedido direto, sugestão, recorrência e queda depois de digitar. Substituir a versão da missão antes de confirmar. | Preparar um rascunho em editor descartável. Uma inserção, nenhum envio. Se o efeito for incerto, exigir reconciliação. |
| [AP05](AP05.md) | Exercitar cinco prioridades, silêncio, relógio avançado, suspensão e pausa global combinada com concentração absoluta. | Conferir comportamento durante trabalho e apresentação. Fim da concentração não libera notificações vencidas nem remove a pausa. |
| [AP05a](AP05a.md) | Reindexar após exclusão, contradizer uma inferência e consolidar duas vezes o mesmo dia. | Corrigir e esquecer uma preferência sintética no painel. Falha se memória excluída voltar ou se o modo privado gerar aprendizado posterior. |
| [AP05b](AP05b.md) | Entregar duas respostas simultâneas e outra vencida. Simular perda do recibo e retirada dos fones. | Validar por canal autorizado a retomada de uma missão. Segunda Mente ou WhatsApp sem prova real continuam NOT_RUN. Sem transcrição privada na evidência. |
| [AP05c](AP05c.md) | Comparar frase, padrão e demonstração. Alterar alvo e restaurar versão após revogar permissão. | Ensinar rotina com dados fictícios. Nenhuma execução antes de aprovação, nenhum valor digitado gravado e nenhum clique aproximado. |
| [AP05d](AP05d.md) | Simular saldo semanal insuficiente, reserva concorrente, modelo fixo, conta divergente e troca de provedor. | Verificar conta e modelo efetivos por provedor habilitado. Cota recomendada sem prova de lançamento não fecha o cenário. |
| [AP06](AP06.md) | Reexecutar as quatro jornadas abaixo com falhas injetadas e validar o retorno à configuração anterior. | Mesma versão no PC do dono, uma jornada por vez. Registrar o que foi útil, o que atrapalhou e a decisão por frente. |

## Roteiro integrado AP06

1. **Dia e pendências.** Preparar compromisso fictício com resposta pendente. Receber resposta antes da entrega. Esperar um resumo, sem o item resolvido. Se a fonte cair, indicar indisponibilidade.
2. **Radar.** Alterar somente o rodapé da fonte de teste e depois a versão publicada. Esperar uma descoberta relevante com fonte, sem missão criada. Repetir com cota protegida. O vigia continua sem modelo e a pesquisa aguarda.
3. **Contexto.** Ligar observação no editor permitido, mudar para aplicativo excluído e voltar em modo privado. Verificar indicador, interrupção das leituras e ausência de aprendizado. Encerrar e conferir que não há reativação automática.
4. **Missão entre web e PC.** Aprovar a prévia e trocar o documento de destino. Aguardar correção. Depois simular queda após a inserção e retomar por canal autorizado. Verificar um único rascunho e nenhuma ação externa. Cancelar e conferir que o editor pessoal permaneceu intacto.

## Execução e evidência

- Começar em perfil descartável, com conta simulada, relógio controlado, armazenamento temporário e destino sem dados do dono. O ensaio de revogação usa fontes sintéticas. Para o piloto real, selecionar com o dono somente canais e alvos autorizados.
- Confirmar os comandos em [AGENTS.md](../../../../AGENTS.md). Para mudanças TS em Windows, executar em windows/ os comandos `npx tsc --noEmit`, `npm test`, `npm run lint` e `npm run format:check`. Para UI, acrescentar `npm run build` e `npm run synthetic:build`. Referências existentes para regressão — [vigias](../../../../windows/tests/vigia.test.mjs), [broker](../../../../windows/tests/proativo-broker.test.mjs), [rotinas](../../../../windows/tests/rotinas.test.mjs) e [web](../../../../windows/tests/navegacaoweb.test.mjs).
- Para Rust, em windows/src-tauri/ executar `cargo test --lib`. Em windows/ executar `cargo fmt --all -- --check` e `cargo clippy --workspace --all-targets --locked -- -D warnings`. Se houver mudança no hook, testar também em windows/hook/ com `cargo test`. Conferir pré-requisitos e privacidade conforme o guia antes de publicar.
- Usar o mesmo período e condições da AP00 para comparar CPU, chamadas e avisos por ocorrência. Guardar somente contagens locais, método, versão e resultados redigidos. Separar tempo medido de estimativa do dono. Medir utilidade pelos avisos avaliados e declarar quantos ficaram sem resposta.
- Em cada fechamento, executar [critique, polish, layout, typeset e animate](../mission-control/fechamento.md), nessa ordem. Registrar telas ou documentos avaliados, correções e repetição dos cenários afetados. Usar N/A justificado somente quando a dimensão não se aplicar. Ferramenta indisponível fica NOT_RUN.
- Copiar para a ficha uma linha por cenário ou rodada. PASS exige a evidência descrita. FAIL bloqueia a dependência afetada. NOT_RUN sinaliza execução ausente. NOT_VERIFIED indica afirmação ainda sem evidência. Código, publicação e aceite real têm resultados separados.

| Fatia e cenário | SHA ou versão e ambiente | Resultado esperado e observado | Estado | Evidência sanitizada e pendência |
|---|---|---|---|---|
| Modelo para preencher | — | — | NOT_RUN | — |
| AP00.1 inventário, negação e pausa | `d16f23d0`, `cargo test --lib conferencia_ap00`, Windows 11 | 5 provas sintéticas aprovadas | PASS sintético | [inventário, seção 7](AP00-inventario.md#7-resultados-por-cenário) |
| AP00.2 linha de base | — | CPU, chamadas, foco, duplicados e tempo do dia | NOT_RUN | medir com o dono no app instalado ([seção 6](AP00-inventario.md#6-linha-de-base-ap002)) |
| AP00.3 versões e MC | `d16f23d0`; app 0.8.9 | divergência registrada; MC classificadas | PASS da leitura | [seções 1 e 5](AP00-inventario.md) |
| AP00 no Windows real | — | 0 % em repouso, pausa no app instalado | NOT_RUN | primeiro passo na ficha AP00 |
| AP02 acesso D15, referência, relatório único e reserva | `cargo test --lib radar`, 24 aprovados | desconhecido sem isolamento adia e nunca usa o perfil pessoal; banner e data não alertam; erro preserva a referência; duas notícias e uma divergente viram um relatório | PASS sintético | `web/radar.rs` |
| AP02 ligação ao vigia: relevância, repetição, silêncio, fonte não autorizada e interesse sugerido | `cargo test --lib vigia::radar` | mudança relevante vira um aviso; repetida não duplica; durante silêncio fica retida e sai depois; pausa descarta; fonte não autorizada é ignorada; interesse sugerido não ativa sem aceite | PASS sintético | `vigia/radar.rs`; teste real NOT_RUN |
| AP02 isolamento real, leitura por navegador, modelo e cota | — | não existe ambiente isolado | NOT_RUN (bloqueado) | AP02.4 e AP02.8 abertas |
| AP01 pauta: quatro itens, resolver um e duplicar outro | `cargo test --lib pauta`, 12 aprovados | restam três itens distintos | PASS sintético | `quatro_itens_resolve_um_e_duplica_outro_restam_tres_distintos` |
| AP01 fonte indisponível aparece como tal | idem | linha "Sem leitura" só para fonte caída | PASS sintético | `fonte_indisponivel_aparece_como_tal_e_nao_como_vazia` |
| AP01 conversas (devo responder / aguardo) | — | não integradas | NOT_RUN | AP01.3 aberta |
| AP01 resposta antes da entrega e segunda abertura do dia | `cargo test --lib vigia`, `cargo test --lib proativo` | mesmo item não repete no dia; resolvido entre coleta e releitura não avisa; reinício não repete; dia seguinte avisa de novo; arquivo corrompido não suprime item novo | PASS sintético (testes em `pauta.rs` e `pauta_avisada.rs`) | ligado ao resumo (AP01.2); teste real NOT_RUN |
| AP01 no Windows real | — | — | NOT_RUN | CP6 e CP9 do dono |
| AP04 persistência: ida e volta, ausente, corrompido, impressão divergente, reserva após reinício, incerto, cancelada, permissão revogada após carga | `cargo test --lib proativo::missao`, 42 aprovados (9 de persistência) | aprovação com impressão divergente volta a aguardar; reserva e efeito incerto sobrevivem; cancelada não volta; permissão volta não vigente | PASS sintético | `proativo/missao.rs` (`salvar_em`, `carregar_de`) |
| AP04 poda de reservas: versão substituída sai; atual, incerto e missão cancelada há 30 dias respeitam a regra; gravação poda antes de gravar | `cargo test --lib proativo::missao` (7 testes de poda) | só a versão anterior sai; incerto e versão atual sobrevivem mesmo em cancelada há muito tempo | PASS sintético | `proativo/missao.rs` (`podar_reservas`, `salvar_com_relogio`) |
| AP04 ligação ao ciclo: carga na partida (válido, ausente, corrompido); cada mudança grava e sobrevive a nova carga; recusa não grava; falha de gravação sem pânico; gravador na ordem | `cargo test --lib proativo::missao` (5 testes de ligação) | cada mudança reaparece após nova carga; falha vira falso sem pânico | PASS sintético | `proativo/missao.rs` (`Missoes`, `carregar_na_partida`) |
| AP04 persistência no Windows real e ligação ao app | — | ligação sintética feita; falta prova no app real (arquivo, partida, gravação) | NOT_RUN | AP04.7 demais partes |
| AP04 três cenários (direto, sugestão, recorrente), edição de escopo, permissão vencida | `cargo test --lib proativo::missao`, 30 aprovados | pedido direto autorizado começa; sugestão e recorrente aguardam aprovação; editar invalida | PASS sintético | `proativo/missao.rs` |
| AP04 só leitura, revogação na pausa, terceiros, chat x agendador | idem | `decidir_passo` para antes de escrever; envio a terceiros sempre pede clique | PASS sintético | `proativo/missao.rs` |
| AP04 queda após digitar, documento trocado, sem duplicar | idem | confirmado nunca repete; incerto revalida e sem prova pede o dono | PASS sintético | `proativo/missao.rs` |
| AP04 execução real entre navegador e editor | — | não há execução real | NOT_RUN | teste com o dono |
| AP03 sessão: troca de janela, pausa, bloqueio, revogação, modo privado | `cargo test --lib observacao`, 15 aprovados | resultado atrasado descartado; desbloquear e fim de apresentação não reativam; só o dono liga | PASS sintético | `proativo/observacao.rs` |
| AP03 zero capturas com acessibilidade; imagem só da janela autorizada | idem | `escolher_fonte` | PASS sintético | `acessibilidade_ok_usa_zero_capturas` |
| AP03 leitura real, indicador na ilha, foco | — | não há leitura real | NOT_RUN | teste com o dono |
| AP05a esquecer sobrevive a reinício e reindexação; sem consentimento não aprende | `cargo test --lib proativo::memoria`, 13 aprovados | resumo antigo não restaura dado esquecido; correção explícita prevalece | PASS sintético | `proativo/memoria.rs` |
| AP05a cifra real, painel, fila, invalidação de caches | — | não existe | NOT_RUN | teste com o dono |
| AP05b dois dispositivos, uma execução, entrega incerta, tela compartilhada | `cargo test --lib proativo::canais`, 15 aprovados | só a primeira resposta vale; resposta tardia não revela dados | PASS sintético | `proativo/canais.rs` |
| AP05b ligação ao broker: um canal por aviso, segunda resposta ignorada, entrega incerta não duplica, troca de canal uma vez | `cargo test --lib proativo::broker`, 22 aprovados; `cargo test --lib proativo`, 225 aprovados | ordem de superfícies igual à de antes nas 16 disponibilidades; respostas seguintes não executam; silêncio encerra sem fallback | PASS sintético | `proativo/broker.rs`; ordem pendente na [spec](../../specs/2026-12-15-ap05b-canais.md#decisão-de-produto-pendente) |
| AP05b resposta ligada ao recebimento real de cada canal | — | `resposta_no_broker` sem caller de produção | NOT_RUN | ligar com o canal de aprovação |
| AP05b envio real por canal (Ilha, Windows, voz, WhatsApp próprio, Segunda Mente) | — | sem envio real | NOT_RUN | teste com o dono |
| AP05c três entradas, mesmo validador, sem literais, sem clique por aproximação | `cargo test --lib proativo::proposta`, 12 aprovados | restaurar versão não devolve permissão revogada | PASS sintético | `proativo/proposta.rs` |
| AP05c captura de acessibilidade real e editor | — | não existe | NOT_RUN | teste com o dono |
| AP05d reserva, conta fixada, cota desconhecida, disparo incerto | `cargo test --lib proativo::escolha`, 17 aprovados | no máximo um recebe a reserva; automação não consome a parcela protegida | PASS sintético | `proativo/escolha.rs` |
| AP05d cota real do OpenUsage vira entrada da escolha (leitor e adaptador juntos, relógio falso) | `cargo test --lib proativo::cotas_escolha`, 11 aprovados | ok completo vira saldo com o menor restante; só semanal, ausente, indisponível, fora de 0–100 e leitura desatualizada não viram saldo | PASS sintético | `proativo/cotas_escolha.rs` |
| AP05d leitura real do OpenUsage no Windows e seleção real de conta por provedor | — | sem leitura real nem seleção real | NOT_RUN | teste com o dono |
| AP05 D16 concentração absoluta, aprovação nunca por silêncio, agrupar ao expirar | `cargo test --lib silencio`, 18 aprovados | silêncio em todos os canais inclusive crítica; descarta resolvidos e vencidos | PASS sintético | `proativo/silencio.rs` |
| AP05 D7 reunião, exceções críticas, regra do app sobre inferida, frequência | idem | uma entrega por assunto; ignorar sugestões não silencia crítica | PASS sintético | `proativo/silencio.rs` |
| AP05 ensaio igual à execução, sem efeitos, invalidado ao editar | idem | `ensaiar` usa `decidir` | PASS sintético | `proativo/silencio.rs` |
| AP05 persistência do silêncio: ida e volta, arquivo ausente ou corrompido, vencido no reinício, pausa global | `cargo test --lib proativo::silencio`, 23 aprovados | concentração, privado e pausa sobrevivem; vencidos e resolvidos saem na carga; arquivo ruim vira padrão | PASS sintético | `proativo/silencio.rs` |
| AP05 silêncio ligado ao ciclo: carga na partida com arquivo válido, ausente ou corrompido; gravação após cada mudança de modo; mudança sem efeito não grava; falha de gravação sem pânico; ordem do gravador | `cargo test --lib proativo::silencio` (29 aprovados); `cargo test --lib proativo` (208 aprovados); `cargo test --lib vigia` (71 aprovados) | a última mudança fica no disco; arquivo ruim vira padrão; falha só registra log | PASS sintético | `proativo/silencio.rs`, `lib.rs` (setup) |
| AP05 id do assunto estável no silêncio salvo: três ciclos salvar/carregar, aviso novo com o mesmo assunto agrupa com retido recarregado, arquivo sem o texto | `cargo test --lib silencio` (33 aprovados no filtro) | o id em disco não muda entre gravações; o agrupamento compara pelo id opaco | PASS sintético | `proativo/silencio.rs` (`id_do_assunto_fica_estavel_em_tres_ciclos_salvar_carregar`, `aviso_novo_com_mesmo_assunto_agrupa_com_retido_recarregado`) |
| AP05 chamador real dos modos (comando ou sinal do app), UI da prévia, retorno do Windows real, reinício do app instalado | — | nenhum chamador ainda; não existe UI | NOT_RUN | teste com o dono |
