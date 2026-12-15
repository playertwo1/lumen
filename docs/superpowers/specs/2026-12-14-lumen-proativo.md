# Assistente pessoal proativo no Windows — estudo de 14/12/2026

[Índice](../../ROADMAP-FORK.md#assistente-pessoal-proativo-no-windows) · [Entrevista](../../questionario/2026-12-14-lumen-proativo.md) · [Plano técnico](../plans/proativo/plano.md)

Este estudo registra as alternativas avaliadas. Para a execução, seguir as [decisões confirmadas e os contratos consolidados](2026-12-14-proativo-contratos.md).

## O que muda para quem usa

O piloto deve responder a quatro perguntas no mesmo dia. O que merece atenção agora? O que pode esperar? Qual é o próximo passo seguro? Como sei que funcionou? Um compromisso às 14h, por exemplo, pode ter uma resposta pendente e uma pauta atualizada. O Lumen correlaciona os sinais autorizados, mostra a mudança relevante, oferece abrir o material e interrompe a preparação se a página ou a janela mudou. Se a resposta chegar antes da reunião, o aviso perde a validade.

A unidade de trabalho proposta é um acompanhamento com objetivo, fontes permitidas, condição de término e forma de avisar. O usuário pode dizer “acompanhe a publicação da versão e me lembre de conferir as mudanças”. A prévia traduz a frase em critérios editáveis, mostra quais dados serão lidos e permite testar sem executar. Reutilizar o formulário de rotinas da J9 e a proposta O6.

## Comparação por mecanismo

Leitura estática dos seis repositórios por objetos Git. Os links fixam a revisão examinada. Os testes citados descrevem casos encontrados no código. Execução de terceiros, reprodução no Windows e equivalência de comportamento ficaram NOT_RUN. Licenças indicadas pelo arquivo da raiz, sem auditoria das dependências ou autorização para incorporar código.

### 1. OpenBot — deixar o dono ensaiar regras

A [prévia de orientação](https://github.com/CopilotKit/OpenBot/blob/4ae0d4d689934f138bdc0fba4709f0427ae88365/app/src/components/approvals/guidance-backtest.tsx#L21-L45) separa concordâncias, divergências e casos decididos pela proteção interna. O [formulário](https://github.com/CopilotKit/OpenBot/blob/4ae0d4d689934f138bdc0fba4709f0427ae88365/app/src/components/approvals/guidance-backtest.tsx#L108-L168) identifica quando o texto mudou depois do ensaio. Isso resolve um problema de O5. Se o usuário trocar “amanhã” por “hoje”, a simulação anterior deve perder validade, inclusive com o botão de confirmar ainda visível.

Aplicar aos eventos locais disponíveis e a exemplos sintéticos quando o histórico for insuficiente. Nunca guardar conteúdo privado para facilitar o ensaio. Exibir casos que seriam silenciados, casos sem dados e casos que sempre exigem clique. A [atividade do desktop](https://github.com/CopilotKit/OpenBot/blob/4ae0d4d689934f138bdc0fba4709f0427ae88365/desktop/src/heartbeat.ts#L23-L55) tem cadência própria que não serve como relógio dos vigias D10. [Licença MIT](https://github.com/CopilotKit/OpenBot/blob/4ae0d4d689934f138bdc0fba4709f0427ae88365/LICENSE). Complementa o [estudo anterior](2026-12-11-estudo-openbot-assistente.md).

### 2. nanobot — separar disparo, tentativa e destino

O [serviço de agenda](https://github.com/HKUDS/nanobot/blob/406e0dc69336ed0b43bd9f1aaf017de772e4e5a4/nanobot/cron/service.py#L189-L249) trata o vínculo entre tarefa e agente. A [fila local](https://github.com/HKUDS/nanobot/blob/406e0dc69336ed0b43bd9f1aaf017de772e4e5a4/nanobot/triggers/local_runner.py#L57-L128) distingue erro definitivo, tentativa posterior e entrega desativada. Há cenários de [persistência e reversão](https://github.com/HKUDS/nanobot/blob/406e0dc69336ed0b43bd9f1aaf017de772e4e5a4/tests/triggers/test_local_triggers.py#L48-L163) e [fuso e execução](https://github.com/HKUDS/nanobot/blob/406e0dc69336ed0b43bd9f1aaf017de772e4e5a4/tests/cron/test_cron_service.py#L171-L238).

No Lumen, uma leitura que falhou pode ser repetida com limite. Um clique seguido por perda de conexão fica com resultado incerto até reler o destino. Jamais repetir o clique por causa de falha ao notificar. Se mudar a conta ativa, bloquear a entrega antiga. Evitar copiar o conteúdo das mensagens para o histórico de tentativas. [Licença MIT](https://github.com/HKUDS/nanobot/blob/406e0dc69336ed0b43bd9f1aaf017de772e4e5a4/LICENSE).

### 3. OpenMausBot — conferir autorização no momento de usar

O [coordenador proativo](https://github.com/milind-soni/OpenMausBot/blob/b121c5e30a29f98bec79e92dbc3ac0c7020ed96c/server/host/proactive.ts#L146-L171) separa verificação de leitura e execução. Os [testes de seleção](https://github.com/milind-soni/OpenMausBot/blob/b121c5e30a29f98bec79e92dbc3ac0c7020ed96c/server/host/proactive-fence.test.ts#L43-L54) consideram o modelo efetivo de uma rotina. A [revogação no navegador](https://github.com/milind-soni/OpenMausBot/blob/b121c5e30a29f98bec79e92dbc3ac0c7020ed96c/companion/test/browser-revocation.test.ts#L15-L70) cobre tanto a autorização quanto o dispositivo.

Aplicar ao alvo efetivo de cada passo. Trocar de aba, domínio, conta, provedor ou processo invalida uma autorização que dependia daquele contexto. Simular revogação depois da prévia e antes do clique. Reaproveitar a pausa do Lumen. Deixar VM, dispositivo remoto e sessões permanentes fora do piloto. [Licença Apache 2.0](https://github.com/milind-soni/OpenMausBot/blob/b121c5e30a29f98bec79e92dbc3ac0c7020ed96c/LICENSE).

### 4. duskbot — preferências compreensíveis e silêncio persistente

O [formato de preferências](https://github.com/DuskBotAI/duskbot/blob/65991cadd3d2e743da91a736d700cb431bf0095a/server/host/proactive-prefs.ts#L11-L50) separa o que avisar, o que nunca avisar e a janela de silêncio. O [coordenador](https://github.com/DuskBotAI/duskbot/blob/65991cadd3d2e743da91a736d700cb431bf0095a/server/host/proactive.ts#L140-L183) consulta o horário do resumo. Os [testes de reinício](https://github.com/DuskBotAI/duskbot/blob/65991cadd3d2e743da91a736d700cb431bf0095a/server/host/proactive.test.ts#L62-L111) distinguem pausa, recusa anterior e cartão sem resposta. O último caso é um exemplo a rejeitar no Lumen. Ausência de resposta nunca liga observação.

Adotar controles “avisar se mudar”, “só no resumo” e “parar de acompanhar”. Uma regra textual nunca concede acesso. Os dois projetos anteriores de bots com rotinas compartilham padrões visíveis em seus coordenadores, por isso a semelhança não conta como duas validações independentes. [PolyForm Noncommercial 1.0.0 e aviso comercial](https://github.com/DuskBotAI/duskbot/blob/65991cadd3d2e743da91a736d700cb431bf0095a/LICENSE). Usar somente como referência conceitual.

### 5. tucano — explicar atrasos sem inundar o chat

O [agendador](https://github.com/eduwxyz/tucano/blob/ead887a9649c27e63e98cf225961e01d418eb74e/src/core/routines.ts#L173-L202) considera a ocorrência mais recente dentro de uma tolerância. Os [testes](https://github.com/eduwxyz/tucano/blob/ead887a9649c27e63e98cf225961e01d418eb74e/test/routines.test.ts#L119-L180) cobrem suspensão, atraso, desligamento e exclusão mútua. A [apresentação de execuções](https://github.com/eduwxyz/tucano/blob/ead887a9649c27e63e98cf225961e01d418eb74e/test/routine-runs.test.ts#L29-L65) agrupa verificações sem mudança e mantém a falha final visível. O [navegador](https://github.com/eduwxyz/tucano/blob/ead887a9649c27e63e98cf225961e01d418eb74e/src/core/browser.ts#L164-L180) distingue teclas com efeito de envio.

No Lumen, preservar a regra específica de cada fonte. Resumo atrasado uma vez, janela de vigia perdida descartada e ação externa vencida sem repetição. Mostrar “6 verificações sem mudança” no histórico, sem seis alertas. Testar Enter em formulário como possível envio. [Licença Apache 2.0](https://github.com/eduwxyz/tucano/blob/ead887a9649c27e63e98cf225961e01d418eb74e/LICENSE).

### 6. suparagent — economizar consultas e tornar falhas explícitas

O [modelo de execução](https://github.com/Anil-matcha/suparagent/blob/5b617ea53d53960178c808d10f32d14938a4552b/backend/app/db/models/routine.py#L13-L91) diferencia espera por entrada, interrupção, falha e omissão. Há políticas de sobreposição, limites, concessões por aplicativo e relatórios silenciosos. A [pré-checagem](https://github.com/Anil-matcha/suparagent/blob/5b617ea53d53960178c808d10f32d14938a4552b/backend/app/services/routine_precheck.py#L51-L82) procura evitar trabalho de modelo sem alteração. A [coordenação do agendador](https://github.com/Anil-matcha/suparagent/blob/5b617ea53d53960178c808d10f32d14938a4552b/backend/app/core/scheduler_lock.py#L37-L108) trata posse e perda de conexão.

Usar comparação determinística sobre o trecho relevante. Não tratar resposta de login, erro ou seletor ausente como “nada mudou”. Aproveitar armazenamento local, uma execução por acompanhamento e limites de abas. Evitar serviço de banco externo ou processo persistente por agente. [Licença Apache 2.0](https://github.com/Anil-matcha/suparagent/blob/5b617ea53d53960178c808d10f32d14938a4552b/LICENSE).

Os [testes de disparo do OpenBot](https://github.com/CopilotKit/OpenBot/blob/4ae0d4d689934f138bdc0fba4709f0427ae88365/shared/routine-firing.test.ts#L7-L24) separam executar uma ocorrência de editar a rotina. No Lumen, impor isso no registro de ferramentas. A pré-checagem do suparagent retorna o mesmo par de valores para falta de configuração e falha de consulta. Separar esses motivos na interface. Seus [testes de silêncio](https://github.com/Anil-matcha/suparagent/blob/5b617ea53d53960178c808d10f32d14938a4552b/backend/tests/services/test_routine_quiet.py) também verificam que uma conclusão parcial não é ocultada.

## O que aproveitar dos assistentes de referência

- [Grok Bot](https://grok.com/news/introducing-grok-bot) inspira trabalho delegado que pode continuar enquanto o dono se ocupa. O PC real é compartilhado com o usuário. Quando faltar isolamento, parar antes de disputar teclado ou mouse.
- [Muse](https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/) inspira acompanhamento por objetivo e escolha das conexões. Separar ler, preparar e enviar.
- [Dot](https://help.openai.com/en/articles/20001530-getting-started-with-your-dot) inspira continuidade entre conversas. Guardar o objetivo aprovado e a última posição verificável. Excluir memória implícita da tela do piloto.
- [Claude Duet](https://claude.com/resources/articles/claude-duet) inspira voltar ao dono quando há decisão ou resultado. Interrupções devem mostrar o motivo e a próxima ação.

Esses são posicionamentos de produto. Não testamos esses serviços. Nenhuma promessa de operação com o PC desligado. A continuidade inicial é local, com recuperação após suspensão.

## Escolha de arquitetura

1. **Recomendada para o piloto.** Usar a J9 para detectar mudanças e o chat para conduzir ações de J15/J16. É possível aproveitar a aprovação, a pausa e os verificadores existentes. Há uma passagem pelo chat quando o PC precisa ser controlado.
2. **Evolução sob decisão.** Execução supervisionada durante a sessão de observação, com escopo, duração e cancelamento próprios. Reduz intervenções em fluxos repetidos, exige rever os contratos de origem e provar que o dono consegue retomar o controle.
3. **Adiar.** Desktop remoto dedicado. Poderia continuar trabalho com o PC desligado, mas exigiria outra fronteira de dados, login, manutenção e custo. Não faz parte das quatro experiências mínimas.

D2 aprova observação contínua em apps autorizados durante sessão iniciada pelo dono, com indicador e pausa. Imagem só se a acessibilidade falhar. D3 combina risco por ferramenta com permissões específicas por missão, preservando as confirmações obrigatórias. São controles independentes.
