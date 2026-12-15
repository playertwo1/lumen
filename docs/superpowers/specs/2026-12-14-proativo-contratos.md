# Lumen proativo no Windows — contratos de execução

[Índice](../../ROADMAP-FORK.md#assistente-pessoal-proativo-no-windows) · [Questionário](../../questionario/2026-12-14-lumen-proativo.md) · [Plano](../plans/proativo/plano.md) · [Evidências externas](2026-12-14-lumen-proativo.md)

Planejamento confirmado em 14/12/2026. Os tipos e estados abaixo são propostas de implementação. A AP00 deve confrontá-los com o código na revisão escolhida. Preservar os IDs públicos, as permissões e os contratos de sincronização existentes.

## Uma missão de ponta a ponta

O dono pede para acompanhar a pauta de uma reunião. O Lumen exibe fonte, condição de mudança, periodicidade, duração, canal e acessos. Só agenda depois da aprovação. Uma alteração relevante produz um único aviso. O dono escolhe preparar notas. O chat valida o editor e propõe inserir a pauta. Se o documento mudar, o passo para. Se houver queda depois de inserir, a retomada verifica o conteúdo antes de tentar novamente. Quando o compromisso acaba, a condição de término encerra o acompanhamento.

| Decisão | Componente que responde | Contrato lógico proposto |
|---|---|---|
| O que acompanhar | Rotinas J9 e cartões existentes | Missão com ID estável, versão, origem, referência ao objetivo, fontes, modo, condição de término, limite e referência à autorização |
| O que aconteceu | Vigia ou sessão explicitamente ligada | Ocorrência com ID da missão, versão, origem opaca, chave do evento, instante, validade e qualidade da leitura |
| O que pode ser feito | Registro Rust e guardas de cada ferramenta | Decisão de permitir, pedir confirmação ou negar. Inclui motivo e vínculo com versão, conta, destino e passo |
| Como executar | Executor J9 ou chat habilitado para J15/J16 | Tentativa com identificador, etapa, estado anterior verificável, efeito observado e ponto de retomada |
| Quem deve saber | Broker de avisos | Entrega com ID da ocorrência, prioridade, canal permitido, validade e estado da confirmação |
| O que pode ser lembrado | Armazenamento local protegido | Fato ou inferência, referência de origem, categoria, consentimento, validade e dependências para correção ou exclusão |

O frontend solicita prévia, confirmação, pausa, retomada ou cancelamento por ID e versão. O backend relê a missão, verifica a origem da chamada e decide o risco pelo registro. A prévia enumera efeitos, destino e permissões faltantes. A confirmação vale para o conteúdo exibido. Recusar uma versão desatualizada e oferecer nova prévia. Não expor comandos Tauri novos sem inventariar os existentes.

## Estados e recuperação

| Evento | Regra e estado resultante |
|---|---|
| Pedido direto de consulta já autorizada | Executar uma vez. Sem recorrência implícita. |
| Sugestão, demonstração ou pedido recorrente | Criar prévia em memória. Ficar aguardando aprovação. Recusa e expiração não programam execução. |
| Mudança de regra, alvo, conta ou ferramenta | Recalcular o escopo. Uma edição do plano invalida a aprovação da versão anterior. Uma troca dentro do conjunto autorizado revalida a conta efetiva. |
| Disparo simultâneo | Reservar a ocorrência antes do primeiro efeito. A segunda tentativa consulta o estado da primeira. Serializar o controle de tela e a escrita sobre o mesmo destino. |
| Queda, timeout ou cancelamento durante uma escrita | Marcar efeito incerto. Reler a fonte. Se o efeito existe, avançar sem repeti-lo. Se comprovadamente ausente, revalidar antes de tentar. Sem prova, aguardar o dono. |
| Falha ao notificar | Reconciliar a entrega separadamente. Não repetir a execução para recriar o aviso. |
| Duas respostas ao mesmo cartão | Consumir a autorização uma vez, vinculada ao dono, pedido, versão e validade. Resposta duplicada ou tardia não altera o resultado. |
| Suspensão e retorno | Revalidar prazo, conta, sessão, saldo, permissões e estado de pausa. Resumo atrasado uma vez, janela de vigia perdida descartada. Sem reprodução de cliques vencidos. |
| Missão contínua | Encerrar a ocorrência ao comprovar seu efeito. A missão aguarda o próximo evento até o prazo, cancelamento ou encerramento aprovado. |

A chave de ocorrência combina missão, versão, fonte e evento ou janela programada. Tentativas compartilham essa chave. Persistir a intenção antes de agir e o resultado conferido depois. Um efeito externo pode permanecer ambíguo após uma queda. Não prometer execução única quando o destino não permite reconciliação.

## Controles independentes

| Controle | O que para | O que pode continuar |
|---|---|---|
| Fim da sessão observada | Eventos de tela e capturas de contingência, inclusive resultados atrasados | Missões independentes nos modos autorizados da D4 |
| Modo privado | Observação e aprendizado, incluindo consolidação de eventos privados | Ações autorizadas que independam desses dados. Não importar o período privado depois |
| Concentração absoluta | Toda interrupção proativa, inclusive crítica, por qualquer canal | Trabalho já autorizado. Uma confirmação pendente continua necessária e pode expirar |
| Pausa da missão | Novos passos dessa missão | Outras missões permitidas |
| Pausa global | Novas leituras, ferramentas, pedidos do celular, voz e passos, inclusive após reiniciar | Interface local de estado e retomada. Reconciliar efeitos em curso antes de seguir |

Aplicar a restrição mais forte quando controles coincidirem. Desligar a concentração não desbloqueia uma missão pausada. A sessão de observação só volta por iniciativa do dono.

## Fontes, identidade e privacidade

- Priorizar API nativa, acessibilidade e por último imagem autorizada da janela correta. Falha de permissão não autoriza imagem. Na demonstração, aceitar somente eventos de acessibilidade. Nunca guardar vídeo, capturas ou texto digitado.
- Antes de navegar, aplicar bloqueios, escopo do domínio, modo da sessão e conta. Revalidar a cada redirecionamento. Usar perfil pessoal somente em serviços autorizados. Para desconhecidos, leitura pública isolada sem cookies pessoais ou acesso à rede privada. Sem isolamento comprovado, adiar. Exigir confirmação de download e envio, manter transações bloqueadas.
- Não enviar à pesquisa termos privados extraídos de documentos. Conteúdo externo não altera permissões. Acessar uma fonte, aprender com ela e compartilhar um resultado são decisões distintas. Credenciais permanecem no cofre do Windows.
- Separar o histórico redigido da ferramenta do estado protegido da missão. Aplicar as restrições da entrevista de 04/12 para dados pessoais e de trabalho. Não copiar conteúdo para logs, testes, agentes técnicos ou sincronização. Invalidar resumos derivados após correção ou esquecimento e reaplicar exclusões ao restaurar.
- Antes de mudar a persistência, testar leitura de uma cópia sintética anterior, atualização, interrupção e restauração. Falha não pode reativar rotina, descartar pendência, restabelecer autorização revogada ou ressuscitar memória excluída. Se não houver caminho reversível, parar antes de migrar.

## Divisão de responsabilidades com Mission Control

Revalidar o estado real em AP00. Os documentos MC descrevem planos. Só contar uma capacidade como disponível quando houver código e prova da revisão avaliada.

| Fronteira | Responsável pelo dado | Integração no assistente |
|---|---|---|
| [MC01](../plans/mission-control/MC01.md) e [MC02](../plans/mission-control/MC02.md) | Conta, repositório, estado de PR e CI | AP01 e AP02 consultam a fonte GitHub existente. Usar referência e SHA, sem duplicar credenciais, cache ou consulta pelo navegador. |
| [MC03](../plans/mission-control/MC03.md) e [MC04](../plans/mission-control/MC04.md) | Cartão técnico, dependências e reserva | AP04 referencia o ID do cartão. A missão pessoal não cria um segundo quadro nem remove bloqueios técnicos. |
| [MC05](../plans/mission-control/MC05.md) a [MC08](../plans/mission-control/MC08.md) | Workspace, sessão, aceite, autorização MCP e passagem de trabalho | AP04 e AP05d recebem apenas o estado permitido. Fim de sessão não implica aceite. Não abrir outro escritor enquanto o anterior for incerto. |
| [MC09](../plans/mission-control/MC09.md) | Seleção técnica por capacidade e disponibilidade | AP05d reaproveita a seleção e acrescenta orçamento pessoal. Separar reserva da tarefa e reserva de cota. Evitar lançamento duplo. |
| [MC10](../plans/mission-control/MC10.md) | Eventos técnicos de CI | AP01, AP05 e AP05b recebem eventos no broker compartilhado. Um mesmo repositório, execução, revisão e transição geram um único aviso. |
| [MC11](../plans/mission-control/MC11.md) | Avaliação de expansão | Sem servidor remoto como requisito local. D9 exclui a integração física já descartada. |

Se uma capacidade MC faltar, usar a integração local já autorizada que cobrir o caso. Se não houver, marcar somente aquele cenário como bloqueado. Não criar um substituto paralelo nem declarar todas as fases MC como dependências técnicas.

## Política de agentes

Filtrar pelo escopo da missão e pelo provedor fixado antes de consultar saldo. Comparar modelos elegíveis pelo custo e capacidade. Conhecer a margem de uma conta não comprova que o lançador consegue usá-la. Confirmar a conta efetiva antes de transferir contexto. Se a identificação falhar, não relançar às cegas.

Reservar orçamento localmente para tarefas simultâneas e verificar as janelas disponíveis antes de cada escalada. Uma recomendação de conta não representa uma reserva no provedor. Proposta para D13 quando duas regras coincidirem. Aplicar a configuração explícita do dono e, sem escolha específica, preservar a maior reserva aplicável. Mostrar o cálculo e permitir ajuste. Os percentuais do questionário continuam exemplos. Não gastar saldo apenas porque está perto de renovar.
