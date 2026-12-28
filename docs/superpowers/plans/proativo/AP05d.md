# AP05d · Seleção de agentes e gestão de cotas

[Índice](../../../roadmap/R19-assistente-pessoal.md) · [D11](../../../questionario/2026-12-14-lumen-proativo.md) · [Plano](plano.md)

**Pontos de integração** — [delegar.rs](../../../../windows/src-tauri/src/delegar.rs), [delegar_contas.rs](../../../../windows/src-tauri/src/delegar_contas.rs), [uso_agentes/cota.rs](../../../../windows/src-tauri/src/uso_agentes/cota.rs).

**Estado** — Parcial em 26/12/2026: núcleo puro da escolha de agente (conta fixada, cota desconhecida nunca vira saldo, reconciliação antes de repetir) com sintético PASS ([spec](../../specs/2026-12-15-ap05d-escolha.md)). Leitura real de cota feita no adaptador `proativo/cotas_escolha.rs` (OpenUsage para a entrada do núcleo, com sintético PASS; teste real NOT_RUN). Conta fixada por agente persistida (`proativo/fixadas.rs`), comandos `proativo_escolha` e `proativo_escolha_fixar` (`proativo/escolha_hub.rs`) e a seção "Contas dos agentes" na página Agentes do Hub, com sintético PASS ([spec](../../specs/2026-12-15-ap05d-escolha.md#conta-fixada-e-painel-fatia-parcial)). Configuração do dono por conta (parcial, fatia de 16/12/2026): "Usar no pró-ativo" (padrão desligado), capacidades conhecidas (hoje só `texto`) e "Pode ver conteúdo privado" (padrão não), gravados junto da conta fixada em `escolha.json` com a mesma escrita atômica; ausente ou corrompido não autoriza nada; conta que sumiu fica marcada, não apagada. Comando `proativo_escolha_configurar` (guarda do Hub) e os controles na seção "Contas dos agentes", com sintético PASS. Custo: o OpenUsage não informa custo, então a tela diz "Custo desconhecido" e o núcleo trata como o mais caro.

**O que decide de fato hoje vs. o que é só prévia** — Em produção, a escolha **automática** de `delegar.rs` (`Preferencia::Auto` → `avaliar_provedor`) usa a configuração completa da reserva (`proativo/reserva.rs`, base + ajuste manual) e a reserva dinâmica D13 por janela (`escolher_conta_com_reserva`, com `direto = false`), respeitando conta fixada sem troca silenciosa e recusando cota desconhecida/velha. Pedido com agente explícito do dono continua valendo como antes. Já os comandos `proativo_escolha` e `proativo_conta_sugerida` (e a seção "Contas dos agentes" no Hub) continuam sendo **apenas prévia**: mostram recomendações, reservas efetivas e fatores D13 sem disparar nem reservar orçamento.

**Limites conhecidos e código removido** — A data de renovação da janela de 5 h (e a semanal quando o OpenUsage não informa `weeklyResetsAt`) é **estimada** (`leitura + 5 h` / `leitura + 7 dias`, marcada com `renova_estimada: true`); estimativas **nunca** contam como "renovação próxima" na D13. As funções sem chamador de produção (`decidir_e_reservar`, `Ledger::{tem_pedido, liberar}`, `reservar`, `escolha_hub::{visao, sugestao}`, `reserva::{carregar_de, salvar_em, base_no_app, definir_no_app}`) foram removidas junto com os testes que só as exercitavam; o que a prévia usa permanece. A caixa do índice continua aberta (teste real no Windows NOT_RUN). A fatia não marca nenhuma das caixas AP05d.1 a AP05d.7. **Decisões** — [D11–D14](../../../questionario/2026-12-14-lumen-proativo.md).

**Resultado** — Escolher agente elegível, explicar custo e preservar progresso e reserva.

**Entrada** — AP04 e AP00. Conferir MC08/MC09 e J11.8 na revisão efetiva. Validar por provedor antes de habilitar troca automática.

## Fatias

- [ ] **AP05d.1** Conferir a cobertura de [J11.8](../../../../windows/src-tauri/src/delegar_contas.rs), [cotas locais](../../../../windows/src-tauri/src/uso_agentes/cota.rs) e [MC09](../mission-control/MC09.md). Separar recomendação, capacidade de selecionar a conta e confirmação da conta efetiva. O lançamento interativo atual do agy usa a conta logada. Não anunciar troca sem confirmação.
- [ ] **AP05d.2** Resolver casos determinísticos localmente e manter vigias sem modelo. Reusar resultados somente com escopo, permissão e validade compatíveis. Filtrar candidatos por capacidade, privacidade, preferências, disponibilidade e reserva. Comparar custo e esforço separadamente da cota disponível. Indicar por que a escolha foi feita.
- [ ] **AP05d.3** Distribuir apenas trabalhos independentes, com o mínimo de contexto. Reservar orçamento antes de cada disparo para impedir que agentes paralelos consumam a mesma margem. Escalar após falha de qualidade verificável e solicitar revisão independente conforme o risco. Nenhum especialista amplia o acesso da missão.
- [ ] **AP05d.4** Aplicar D12. Comparar margem nas janelas disponíveis, renovação, consumo estimado e prioridade. Preservar a reserva para pedidos diretos. Se faltar margem, trocar automaticamente para uma conta ou provedor elegível, respeitando restrições da missão e do serviço. Adiar trabalho de baixa prioridade. Sem alternativa autorizada, manter funções locais e mostrar o que aguarda IA.
- [ ] **AP05d.5** Transferir somente objetivo, estado confirmado e pendências permitidas. Reconciliar disparos incertos antes de repetir. Mostrar no painel conta e modelo efetivos, consumo observado, estimativas identificadas, renovação, reserva e motivo da troca ou espera.
- [ ] **AP05d.6** Aplicar a reserva dinâmica da D13 em cada janela disponível. Mostrar a reserva efetiva e os fatores que a alteraram. Permitir ajuste manual. Diferenciar pedido direto de execução automática, inclusive quando a missão foi criada pelo dono.
- [ ] **AP05d.7** Reexecutar a AP02 com limites efetivos e a AP04 com troca supervisionada. Se a identidade do executor não puder ser confirmada, manter seleção manual e registrar a lacuna.

## Aceite AP05d

Dois trabalhos disputam o último saldo disponível. No máximo um recebe a reserva. Uma conta fixada não muda silenciosamente. Com cota desconhecida, nenhuma estimativa vira saldo confirmado.

Com relógio falso, combinar uso intenso e renovação próxima. Verificar que a política configurada resolve o conflito de forma previsível e explica o resultado no painel. Testar uma automação que consumiria a reserva e um pedido direto de mesmo custo. Só o pedido direto pode usar a parcela protegida. Confirmar que o modo privado impede o aprendizado de hábitos.

Simular margem suficiente em cinco horas e insuficiente na semana. Testar uma troca autorizada, uma missão com conta fixa e outra cujo contexto não pode mudar de provedor. Validar que a fila aguarda quando só houver alternativa com cobrança adicional não autorizada. Reavaliar após a renovação sem criar trabalho artificial para consumir saldo.

Simular cota desatualizada, roteador indisponível, conta efetiva divergente, preferência fixa, reserva atingida durante execução paralela e falha após uma ação. Confirmar que não há gasto duplicado, troca indevida, perda de progresso ou exposição de contexto pessoal ao agente de código. Verificar seleção e retomada reais por provedor no Windows. Sintético e real NOT_RUN.

**Reversão** — Voltar à seleção manual sem alterar logins. Aplicar critique, polish, layout, typeset e animate à interface conforme o [plano](plano.md).

**Evidência** — Usar a linha AP05d da [matriz de testes](validacao.md) e registrar versão, prova, resultado e pendências antes de atualizar o índice.
