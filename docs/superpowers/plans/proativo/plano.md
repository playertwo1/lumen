# Plano de execução — Lumen proativo no PC

[Índice](../../../ROADMAP-FORK.md#assistente-pessoal-proativo-no-windows) · [Estudo e fontes](../../specs/2026-12-14-lumen-proativo.md) · [Decisões](../../../questionario/2026-12-14-lumen-proativo.md)

Planejamento confirmado pelo dono. A implementação depende da ordem do índice. D1 e D2 definem as quatro frentes e a observação contínua dos apps autorizados em sessão iniciada pelo dono, com indicador visível e pausa imediata. Usar imagem somente se a acessibilidade falhar. D3 combina risco no cotidiano e objetivos por missão. Revalidar risco, origem, permissões e escopo a cada passo e na retomada. Bloquear ações fora do escopo e manter confirmações obrigatórias. Não ativar permissões com base neste plano.

## Como executar

Usar o [índice](../../../ROADMAP-FORK.md#assistente-pessoal-proativo-no-windows) e a ficha da vez. Conferir o [contrato compartilhado](../../specs/2026-12-14-proativo-contratos.md) antes de mudar interfaces. Os IDs D1–D17 das fichas remetem a 14/12. As decisões da J9 e as restrições de dados anteriores remetem a [04/12](../../../questionario/2026-12-04-lumen-ajudante.md).

Seguir a ordem numérica do índice, inclusive AP05a a AP05d antes da AP06. Uma fatia por vez, com o resultado registrado na ficha. A entrada de cada ficha lista dependências técnicas. Usar a [matriz de validação](validacao.md) para distinguir o que já se pode provar do que depende de módulos posteriores. AP02 entrega primeiro leitura e comparação. AP05a e AP05d fecham personalização e orçamento. AP06 verifica a cadeia inteira. A ausência de um provedor ou canal não autoriza substituição silenciosa.

## Contratos observados na base 576edd3d

| Componente | O que preservar | Onde ampliar |
|---|---|---|
| [Motor J9](../../../../windows/src-tauri/src/vigia/motor.rs) | Relógio injetável, resumo atrasado uma vez, janelas perdidas descartadas e desligamento após dez falhas | Validade por evento e estado explícito de fonte indisponível |
| [Broker](../../../../windows/src-tauri/src/proativo/broker.rs) e [política](../../../../windows/src-tauri/src/proativo/politica.rs) | Dose única entre canais, alvos opacos, sem texto no histórico | Associar avisos do mesmo objetivo e retirar fatos resolvidos antes da entrega |
| [Modelo de rotina](../../../../windows/src-tauri/src/rotinas/modelo.rs) e [executor](../../../../windows/src-tauri/src/rotinas/executor.rs) | Aprovação ligada ao conteúdo, até 20 passos e 20 rotinas, parada na falha | Incluir fontes e destino na versão aprovada. Diferenciar tentativa, efeito e entrega |
| [Agent Desktop](../../../../windows/src-tauri/src/computer_use/acao.rs) | Chat, até oito passos, acessibilidade primeiro, releitura a cada passo, uma sequência por vez | Preparar pedido para o chat. Se depender de entrada física, aguardar o usuário |
| [Agent Browser](../../../../windows/src-tauri/src/web/adaptador.rs), [domínios](../../../../windows/src-tauri/src/web/autorizacao.rs) e [ações](../../../../windows/src-tauri/src/web/acao.rs) | Chrome ou Edge já aberto, aba própria, lista autorizada, chat para agir, até seis passos e envio separado | Verificar domínio e conta ao retomar. Não abrir porta, reiniciar o navegador ou tomar uma aba pessoal |

## Caminho de uma ocorrência

1. **Configurar.** O dono escolhe objetivo, fontes, condição, término e forma de aviso. Mostrar exemplos de disparo e de silêncio. Alterar alvo, regra ou ação invalida a aprovação. Nunca inferir permissão de uma preferência.
2. **Observar.** Evento local autorizado ou leitura no relógio existente. Sem novo laço de captura, modelo em vigia ou intervalo inferior a um minuto. Preferir API nativa, depois acessibilidade e só por último visão autorizada. Sem sessão válida, indicar indisponibilidade.
3. **Comparar.** Estados distintos para referência inicial, sem mudança, mudança, leitura parcial, acesso negado e falha. Não sobrescrever a referência boa com erro. Deduplicar por objetivo, fonte opaca, versão da regra e ocorrência. Descartar sinal vencido.
4. **Decidir.** Primeiro pausa e autorização. Depois validade, relevância, silêncio e dose. Resolver pelo ID da fonte. Uma heurística de semelhança pode propor ligação, nunca unir compromissos sozinha. Emitir uma única vez pela superfície permitida.
5. **Apresentar.** Exemplo na ilha — “A pauta mudou desde ontem. A reunião começa em 25 minutos.” Ações “Ver mudança”, “Preparar notas”, “Depois” e “Parar de acompanhar”. No painel, mostrar fonte, idade e motivo. Sem conteúdo privado em aviso externo.
6. **Agir.** Oferecer todas as ferramentas habilitadas que a origem puder usar. Validar schema, risco fixo, simulação, permissão e alvo antes de cada passo. O agendador nunca se apresenta como chat. Para ações exclusivas do chat, o usuário abre a proposta no chat e confirma a execução. Leituras pontuais solicitadas e já autorizadas seguem D17. Revisar contratos antes de ampliar origens.
7. **Conferir.** Reler o alvo. Só avançar com efeito confirmado. Separar concluído, aguardando o dono, vencido, cancelado, falha e efeito incerto. Se a gravação pode ter ocorrido, reconciliar antes de qualquer nova tentativa. Nova entrega de aviso nunca repete a ação.
8. **Encerrar.** Ao atingir o objetivo ou expirar o prazo, parar o acompanhamento. Permitir encerrar e revogar acesso independentemente. A pausa global interrompe novas leituras, pedidos e passos, inclusive após reinício.

## Continuidade por missão (D4)

Incluir o modo na configuração aprovada. Conferir ambiente, autorização e pausa antes de iniciar ou retomar cada passo.

| Modo | Ao encerrar a observação |
|---|---|
| Somente na sessão | Aguardar o dono iniciar outra sessão. |
| Segundo plano local | Continuar consultas permitidas sem observar a tela nem disputar o foco. |
| Navegador pessoal | Usar o perfil pessoal já conectado em aba própria nos domínios autorizados. Se o acesso exigir foco ou login, aguardar o dono. |
| Navegador isolado | Obrigatório para ler sites públicos desconhecidos conforme D15. Também pode ser escolhido para outras missões. Sem isolamento disponível, adiar a leitura e preservar o perfil pessoal. |
| PC disponível e autorizado | Permitir operações locais autorizadas que dispensem observação. Aguardar para interagir com a tela pelo chat conforme J15/J16. |
| Servidor futuro | Exigir projeto e autorização próprios antes de qualquer execução ou transferência. Fora do piloto local. |

Se faltar o ambiente escolhido, mostrar o motivo e aguardar. Pausa individual afeta somente a missão selecionada. Pausa global interrompe todas. Ao retomar, reconciliar o último efeito confirmado.

## Dados e limites

A [memória pessoal da D5](AP05a.md) tem controles próprios de origem, retenção e exclusão. Separar o aprendizado autorizado dos registros operacionais. A memória não concede permissões nem substitui confirmação de tarefas ou datas ambíguas.

- Estender o estado existente após inventário AP00. Campos propostos para o acompanhamento — ID, versão, fonte autorizada, critério, validade e política de aviso. Para a ocorrência — ID opaco, tentativa, etapa verificada, resultado e hora. Não criar segunda lista de tarefas nem segundo agendador.
- Separar estado operacional de histórico. Registro apenas local e redigido. Sem corpo de página, texto de janela, parâmetros privados de URL, prompts, tokens ou dados de clientes. Dados privados somente nos limites de D2/D24/D31, segredos no Credential Manager. Sem sincronizar contexto do PC.
- Página, e-mail, documento e controle de tela são dados. Um pedido embutido não muda o plano. Sem shell livre, transações, credenciais, elevação ou aprovação implícita. Risco alto mantém confirmação por ocorrência. Envio a terceiros exige clique específico.
- O piloto não pressupõe extensões de permissões de Mission Control. Um evento de CI pode usar o mesmo broker, com identidade e escopo do projeto. O agente de código não recebe contexto pessoal.
- Mudanças persistentes exigem leitura retrocompatível ou migração versionada, cópia de segurança e restauração ensaiada. Desativar a funcionalidade mantém rotinas antigas e não apaga dados do dono.

## Validação e entrega

Antes do código, conferir a spec e o plano da fatia, detalhar arquivos, interfaces, testes e reversão. Abrir a PR correspondente após implementar e verificar a fatia, quando autorizado. Seguir os comandos do [AGENTS.md](../../../../AGENTS.md) aplicáveis à mudança. Testar com relógio falso, fontes e janelas sintéticas e provedor simulado. Validar pt-BR, CPU, acessibilidade, suspensão e revogação. Registrar versão e evidência sanitizada de cada cenário.

Ao fechar cada etapa, repetir o [protocolo Impeccable](../mission-control/fechamento.md) para a superfície afetada, nas rodadas critique, polish, layout, typeset e animate. Registrar limites de aplicabilidade. Manter separados teste sintético, publicação e aceite no Windows real. Neste plano todas as implementações e execuções ainda estão NOT_RUN.
