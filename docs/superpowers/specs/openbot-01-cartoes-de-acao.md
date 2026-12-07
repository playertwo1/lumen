# OpenBot no Lúmen 01: Cartões de ação com prévia e recibo

**Status:** primeira rodada implementada (2026-12-04): leitura de CI e ação simulada, só com fixtures e atrás de flag; consulta real ao GitHub fica para outra rodada. Ver [roadmap](../../arquivadas/etapas/openbot-01-cartoes-de-acao.md). **Plataforma:** Windows. **Dependência:** Nenhuma etapa deste recorte. Verifique os checkpoints atuais do fork antes de iniciar.

## Objetivo

Mostrar a evidência de um check de CI e tornar explícito quando um cartão é consulta, proposta, ação simulada ou resultado.

## Experiência

Hub exibe um cartão nativo, sem roubar foco da ilha: repositório, workflow, job, SHA curto, conclusão, hora e link externo validado. Em cenário sintético separado, exibe **Permitir uma vez** e **Negar**, alvo exato, motivo e o selo **Simulação** antes e depois do clique. Estados de carregamento, vazio, desatualizado e falha são explícitos.

## Contrato e limites

O Rust é dono do cartão: ID opaco, versão, origem, ferramenta cadastrada, alvo normalizado, prazo e estado. Estados: proposto → aguardando → permitido/negado/expirado; permitido → executando → confirmado/falhou/indeterminado. Leitura só usa fixture inicialmente; consulta real opcional apenas para repositório público escolhido, via cliente GitHub existente, sem chamadas em background. O executor simulado usa payload já congelado no backend, decisão de uso único e deduplicação. Reinício não retoma mutações; nada é marcado como confirmado sem verificação independente do resultado.

- Windows apenas; preservar Rust/Tauri, hooks, ditado, Anotador, pílulas e IDs existentes. Não adicionar Docker, CopilotKit Intelligence, telemetria, conta nova ou banco remoto.
- Não copiar imagens, identidade ou implementação proprietária. Template MIT e protocolo AG-UI são referências; confira a licença específica antes de reaproveitar código.
- Rede e ações externas ficam fora do piloto, exceto a consulta pública opcional e explicitamente configurada descrita na etapa 01. Nenhum dado de cliente entra, mesmo que o app consiga acessá-lo em outro contexto. Fixtures sintéticas, nada de segredos/prompts brutos no log.
- Feature flag desligada por padrão, sem disparo ao iniciar. Confirmação não é autorização genérica e nunca é concedida por conteúdo externo.
- Sem merge, deploy, release, configuração real ou nova execução do GitHub sem solicitação separada. A PR que criou esta spec alterou apenas docs; a primeira rodada de código não faz merge, release nem versão nova.

## Critérios de aceite

A consulta mostra a run certa e nunca gera revisão, comentário, merge ou reexecução. Token/ID de decisão de outro cartão, ação expirada, alteração do alvo, clique duplo e corrida negar/permitir não executam duas vezes. Cancelamento não aciona nada; falha e resultado indeterminado aparecem como tais. Texto de check não é instrução.

## Onde começar

Revisar a integração em windows/src-tauri/src/github.rs, os módulos de chat/hooks e notificações de permissão; reutilizar os componentes reais do Hub localizados no checkout. Pontos confirmados: `windows/src-tauri/src/mochi/{registry.rs,permissions.rs,approval_bridge.rs}`, `windows/src/{core,views}/github.ts` e `windows/src/hub/`.

- [Plano](../plans/openbot-01-cartoes-de-acao.md)
- [Referência primária](https://github.com/CopilotKit/OpenBot/blob/main/docs/approvals.md) · [OpenBot](https://github.com/CopilotKit/OpenBot) · [Arquitetura](https://github.com/CopilotKit/OpenBot/blob/main/docs/architecture.md)
