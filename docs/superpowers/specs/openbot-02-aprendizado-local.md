# OpenBot no Lúmen 02: Aprendizado automático local

**Status:** proposta, sem implementação. **Plataforma:** Windows. **Dependência:** Etapa 01 (Cartões de ação com prévia e recibo) validada antes de código. A etapa 03 também reutiliza o contrato da 01.

## Objetivo

O Lúmen detecta padrões de trabalho automaticamente em sessões autorizadas, mas o usuário decide o que vira uma habilidade aplicada.

## Experiência

No Hub, aba **Aprendizados** com **Sugestões**, **Ativos** e **Arquivados**. Por padrão desligado. Escolha explícita **Aprender nesta sessão** e escopo de projeto. Proposta: título, procedimento, evidências resumidas, versão e escopo. Ações: **Ativar para este projeto**, **Editar**, **Descartar**, **Desativar**, **Restaurar versão** e **Apagar**. Exemplo: após dois relatórios de CI corrigidos, sugerir incluir link, classificar falha de runner e comparar com a execução mais recente.

## Contrato e limites

MVP determinístico e offline: detecte repetição em duas sessões distintas com correção explícita do usuário e resultado confirmado. Use tipos estruturados conhecidos, nunca cole conversa inteira no repositório ou num novo prompt. Um worker local limitado fora da thread de UI gera proposta versionada e deduplicada por escopo, padrão e evidências. Reutilize storage local com escrita atômica e última versão íntegra. Retenha evidência mínima redigida (IDs locais, rótulo, correção aprovada e resultado) por até 30 dias; não sincronize. Preferência desativada impede coleta e aplicação; apagar limpa evidência, sugestões, versões e caches do escopo, respeitando o que a UI informa. Habilidade publicada é orientação de procedimento, não permissão, identidade, acesso a ferramentas, instrução de sistema ou autoedição do código.

- Windows apenas; preservar Rust/Tauri, hooks, ditado, Anotador, pílulas e IDs existentes. Não adicionar Docker, CopilotKit Intelligence, telemetria, conta nova ou banco remoto.
- Não copiar imagens, identidade ou implementação proprietária. Template MIT e protocolo AG-UI são referências; confira a licença específica antes de reaproveitar código.
- Rede e ações externas ficam fora do piloto, exceto a consulta pública opcional e explicitamente configurada descrita na etapa 01. Nenhum dado de cliente entra, mesmo que o app consiga acessá-lo em outro contexto. Fixtures sintéticas, nada de segredos/prompts brutos no log.
- Feature flag desligada por padrão, sem disparo ao iniciar. Confirmação não é autorização genérica e nunca é concedida por conteúdo externo.
- Sem merge, deploy, release, configuração real ou nova execução do GitHub sem solicitação separada. Esta PR altera apenas docs.

## Critérios de aceite

Desligado não coleta; opt-in não é retroativo; sessões fora do projeto e padrões com evidência incompleta não entram. Conversas de cliente, e-mail/WhatsApp, ditado, tela, áudio, caminhos pessoais, segredos e argumentos brutos ficam fora da fonte. Sem upload ou chamadas de modelo no MVP; qualquer extensão de resumo por provedor fica fora desta PR. Excluir, desfazer e restaurar funcionam após reinício; uma habilidade desativada não entra em nova rodada; usuário consegue ver a origem e editar antes de ativar.

## Onde começar

Inspecionar windows/src-tauri/src/{chat.rs,recap.rs,settings.rs,lib.rs}, as convenções de persistência local e a navegação do Hub; não anexar coleta aos hooks do sistema por padrão. Navegação confirmada em `windows/src/hub/pages.ts` e `windows/src/hub/pages/`.

- [Plano](../plans/openbot-02-aprendizado-local.md)
- [Referência primária](https://github.com/CopilotKit/OpenBot/blob/main/docs/automatic-learning.md) · [OpenBot](https://github.com/CopilotKit/OpenBot) · [Arquitetura](https://github.com/CopilotKit/OpenBot/blob/main/docs/architecture.md)
