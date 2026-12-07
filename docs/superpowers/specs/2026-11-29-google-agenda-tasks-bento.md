> Nota de 2026-12-07: o Bento (placa) foi descartado e o código dele saiu do Lumen. Vale só a parte do Google Agenda e do Google Tasks; o histórico de sessões do Bento não será feito.

# Google Agenda e Google Tasks com o Bento

Definição de integração e histórico de sessões encerrada em 29/11/2026. Implementação e aceite entre os três produtos pendentes. Extensão futura à [integração Google Agenda](2026-11-28-google-agenda-oauth.md).

## Contrato entre os três produtos

- O Google Agenda é a fonte de eventos. Cada produto consulta o Google Agenda para a conta autorizada. O Bento permite criar, editar e apagar eventos, inclusive recorrentes, e sincroniza com o PC desligado. A autorização inicial do Bento começa em Lumen → Ajustes → Placa.
- Uma lista única do Google Tasks é a fonte de identidade, título, descrição, data e conclusão das tarefas. Um serviço compartilhado guarda hora, fuso, lembrete e regra de recorrência, vinculados à identidade da tarefa. A API do Google Tasks descarta a hora e não expõe lembretes ou recorrência. [Referência da API](https://developers.google.com/workspace/tasks/reference/rest/v1/tasks#Task)
- Importar apenas tarefas locais pendentes dos três produtos. Unificar automaticamente apenas cópias da mesma tarefa com vínculo de sincronização comprovado: ID canônico compartilhado ou mapeamento persistente e confiável entre os IDs de origem e destino, no escopo da mesma conta e lista. Título, descrição e dia iguais servem só para sugerir revisão, nunca para decidir que dois registros são a mesma tarefa.
- Sem vínculo comprovado, manter as tarefas separadas. Se registros vinculados divergem em horário, fuso, lembrete, recorrência, ocorrência da série ou versão, preservar as duas versões e encaminhar para revisão no Segunda Mente ou no Lumen; não sobrescrever o agendamento em silêncio. Manter horário, fuso, lembrete e recorrência associados à identidade correta no serviço compartilhado, sem inferi-los da data do Google Tasks.
- Persistir o mapeamento por origem para que uma segunda execução ou retomada após interrupção reutilize os mesmos vínculos. Preservar os dados de origem e os lembretes existentes até verificar o resultado. Não remover automaticamente registros ambíguos.
- Os três produtos permitem criar, editar, concluir e apagar tarefas offline. Reenvios precisam ser idempotentes. Em conflito de versões, pedir revisão mesmo quando os campos alterados forem diferentes. A resolução ocorre no Segunda Mente ou no Lumen e é propagada aos três. O Bento mantém a última versão sincronizada e exibe “Revisar no Segunda Mente ou Lumen”.
- Cada ocorrência recorrente é concluída separadamente. Uma ocorrência atrasada fica em Atrasados enquanto a próxima é criada normalmente. Editar ou apagar oferece esta ocorrência, esta e as próximas ou toda a série, preservando o histórico de ocorrências concluídas.
- Aceite da migração com dados fictícios: duas cópias vinculadas do mesmo retorno, sem divergências, resultam em uma tarefa e um lembrete. Duas tarefas “Conferir lote” com mesma descrição e dia, uma às 09h com 20 min de antecedência e outra às 17h com 10 min, resultam em duas tarefas e dois lembretes (08h40 e 16h50 no fuso da tarefa). Executar duas vezes e retomar após uma interrupção: não criar uma terceira tarefa, não duplicar os alertas nem perder os horários. Cobrir também uma cópia comprovadamente vinculada cujo lembrete diverge: encaminhar para revisão sem perder nenhuma versão.
- Validar com os três produtos: migração repetida, edição offline, conflito e resolução, recorrência e exclusão. Validar também Bento sincronizando com o PC desligado. Definir na implementação como versionar alterações, proteger credenciais e impedir a criação duplicada de ocorrências.

## Lumen

Consultar eventos diretamente no Google Agenda. Usar a mesma conta e a mesma lista do Google Tasks que Bento e Segunda Mente. Exibir dados complementares de tarefas e permitir revisão de conflitos com as duas versões. Em Ajustes → Placa, iniciar no navegador a autorização para conectar Google Agenda e Google Tasks ao Bento. A placa deve continuar sincronizando após desligar o PC. Os alarmes criados no Bento ficam na placa.


## Histórico de agentes enviado ao Bento

Manter uma identidade estável por sessão do agente entre mensagens, respostas e reconexões. Fim de resposta, pausa e falha recuperável mantêm a conversa aberta. Só um sinal explícito de encerramento da sessão, ou uma ação de encerrar feita pelo usuário, publica um resultado final. Se um provedor só sinaliza o fim da resposta, manter a conversa aberta e prever uma forma explícita de encerrá-la. Classificar o resultado final como concluído, falhou ou cancelado. Usar um identificador durável no resultado para que reenvios e reinícios não criem outras entradas ou animações. Enviar apenas os dados resumidos necessários à tela do Bento.

Aceite: várias respostas na mesma conversa resultam em zero publicações finais enquanto ela estiver aberta e em uma única entrada de histórico após o encerramento, inclusive com reenvio.
