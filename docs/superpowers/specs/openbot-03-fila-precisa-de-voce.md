# OpenBot no Lúmen 03: Fila «Precisa de você»

**Status:** proposta, sem implementação. **Plataforma:** Windows. **Dependência:** Etapa 02 (Aprendizado automático local) validada antes de código. A etapa 03 também reutiliza o contrato da 01.

## Objetivo

Unificar a visualização do que está esperando uma decisão sem inventar outra fila ou alterar as permissões atuais.

## Experiência

Contador compacto na ilha, sem expansão automática. No Hub: **Pendentes** e **Resolvidos**, filtro por projeto/agente e origem, hora, descrição curta e destino da revisão. Exemplo: distinguir pergunta de Claude no Lúmen e pedido do Codex no Command. O atalho de origem mostra a sessão certa quando ela existe.

## Contrato e limites

Projeção única dos estados de aprovação e pergunta existentes e dos cartões da etapa 01; chave combina origem, sessão e request ID. O controlador original continua sendo o único executor. Desconexão pode marcar "aguardando reconexão"; pedido expirado ou resolvido em outra superfície some dos pendentes. Clique obsoleto não responde a outro pedido. Preferir histórico redigido e limitado; nunca restaurar como pendência um item cuja origem não o confirme.

- Windows apenas; preservar Rust/Tauri, hooks, ditado, Anotador, pílulas e IDs existentes. Não adicionar Docker, CopilotKit Intelligence, telemetria, conta nova ou banco remoto.
- Não copiar imagens, identidade ou implementação proprietária. Template MIT e protocolo AG-UI são referências; confira a licença específica antes de reaproveitar código.
- Rede e ações externas ficam fora do piloto, exceto a consulta pública opcional e explicitamente configurada descrita na etapa 01. Nenhum dado de cliente entra, mesmo que o app consiga acessá-lo em outro contexto. Fixtures sintéticas, nada de segredos/prompts brutos no log.
- Feature flag desligada por padrão, sem disparo ao iniciar. Confirmação não é autorização genérica e nunca é concedida por conteúdo externo.
- Sem merge, deploy, release, configuração real ou nova execução do GitHub sem solicitação separada. Esta PR altera apenas docs.

## Critérios de aceite

Eventos duplicados ou fora de ordem não inflam a contagem. Dois agentes e duas sessões do mesmo agente ficam distintos. Resposta por terminal, placa ou outra superfície atualiza a projeção quando a origem confirma. Nada bloqueia as ações e os atalhos existentes do Claude, Codex e Antigravity; modo desligado restaura a UI anterior. Teclado e nomes acessíveis; sem vazamento de corpo de mensagens em toast ou painel.

## Onde começar

Mapear janelas e pílulas em windows/src/core/pills.ts; checar windows/src-tauri/src/{agent_hooks.rs,agy_approvals.rs,permission_notifications.rs,session_window.rs,esp32_bridge/} no checkout e reaproveitar os eventos já existentes. Para Bento, começar por `windows/src-tauri/src/esp32_bridge/interactions.rs`, sem alterar protocolo.

- [Plano](../plans/openbot-03-fila-precisa-de-voce.md)
- [Referência primária](https://github.com/CopilotKit/OpenBot/blob/main/api/asyncapi.yaml) · [OpenBot](https://github.com/CopilotKit/OpenBot) · [Arquitetura](https://github.com/CopilotKit/OpenBot/blob/main/docs/architecture.md)
