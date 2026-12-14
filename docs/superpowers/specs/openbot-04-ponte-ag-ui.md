# OpenBot no Lúmen 04: Ponte AG-UI opcional

**Status:** proposta, sem implementação. **Plataforma:** Windows. **Dependência:** Etapa 03 (Fila «Precisa de você») validada antes de código. A etapa 03 também reutiliza o contrato da 01.

## Objetivo

Representar no Hub o progresso e o resultado de um agente externo opcional, sem substituir hooks, protocolo de ferramentas ou roteamento por cota.

## Experiência

Integração de laboratório desligada por padrão. Um agente simulado local aparece identificado como externo, com progresso, resultado e estado indisponível; sua pergunta é informativa no MVP. Sem botão que conceda permissão ou execute chamadas do agente remoto.

## Contrato e limites

Adaptador Rust seleciona somente eventos oficiais necessários (início/fim/erro do run e texto incremental, após verificar o schema e versão na fonte). Mapeamento interno com origem, run e sessão, limites de tamanho/tempo, ordem e dedupe. No MVP, use um único endpoint de teste loopback fixado na configuração confiável, sem redirects ou resolução remota, e não envie contexto real, lista de ferramentas, tokens ou dados do Hub. Sem listener público, UI/HTML arbitrário, execução de ferramentas, encaminhamento de permissões ou escolha de contas. Não logue payload bruto.

- Windows apenas; preservar Rust/Tauri, hooks, ditado, Anotador, pílulas e IDs existentes. Não adicionar Docker, CopilotKit Intelligence, telemetria, conta nova ou banco remoto.
- Não copiar imagens, identidade ou implementação proprietária. Template MIT e protocolo AG-UI são referências; confira a licença específica antes de reaproveitar código.
- Rede e ações externas ficam fora do piloto, exceto a consulta pública opcional e explicitamente configurada descrita na etapa 01. Nenhum dado de cliente entra, mesmo que o app consiga acessá-lo em outro contexto. Fixtures sintéticas, nada de segredos/prompts brutos no log.
- Feature flag desligada por padrão, sem disparo ao iniciar. Confirmação não é autorização genérica e nunca é concedida por conteúdo externo.
- Sem merge, deploy, release, configuração real ou nova execução do GitHub sem solicitação separada. Esta PR altera apenas docs.

## Critérios de aceite

Com flag desligada não abre conexão. Fixture de fluxo normal, duplicado, truncado, fora de ordem e versão desconhecida não bloqueia chat nem hooks. Reconexão não reexecuta uma rodada ou duplica resultado; evento de ferramenta ou ação desconhecida não vira execução. Um adaptador quebrado não derruba a ilha. Cotas de 5h/semanal e T3/OpenUsage permanecem intocados.

## Onde começar

Consultar o contrato oficial AG-UI e o registro externo em https://github.com/CopilotKit/OpenBot/blob/main/docs/coworkers.md#register-an-external-ag-ui-agent. O Hub consome uma projeção interna, não o contrato de rede bruto. Usar o Hub Windows em `windows/src/hub/`.

- [Plano](../plans/openbot-04-ponte-ag-ui.md)
- [Referência primária](https://docs.ag-ui.com/) · [OpenBot](https://github.com/CopilotKit/OpenBot) · [Arquitetura](https://github.com/CopilotKit/OpenBot/blob/main/docs/architecture.md)
