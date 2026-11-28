# Google Agenda somente leitura no Lumen

## Escopo

Entrega parcial da F13-05 da Segunda Mente, sujeita à configuração do dono da F13. O painel atual `windows/src/views/calendar.ts` abre Cal.com: manter reservas, estado e fonte atuais intactos. Adicionar Google Agenda como fonte separada para próximos compromissos e painel de agenda. Começar só com leitura de eventos no calendário autorizado, sem criar, editar, convidar, enviar para a ESP32, sincronizar dados privados entre dispositivos nem autorizar Drive. Não precisa de gws/gwscli: usar API do Calendar diretamente no backend Rust.

### Configuração Google sem renovação semanal

D-055 prevê um projeto do proprietário e uso próprio. Se já existir um projeto OAuth Externo dedicado a Segunda Mente/Lumen, reutilizá-lo e o dono selecionar **Público-alvo → Publicar app → Em produção**, ativar a Google Calendar API e autorizar novamente com a conta correta para emitir uma nova autorização fora do modo Teste. A alteração de público/status é do projeto inteiro: não publicar projeto de terceiros ou compartilhado com outros apps sem revisão e autorização explícitas. Se já estiver Em produção, não alterar o público. Não converter Externo/Interno para Pessoal; modo Pessoal só é opção na configuração inicial elegível, com autorização da conta criadora. Se não houver projeto apropriado e a cota estiver cheia, aguardar a liberação ou solicitar aumento de cota, sem improvisar credenciais.

Usar clientes OAuth apropriados e separados por plataforma, mesmo se o projeto e a conta Google forem comuns. Não reutilizar segredo, token, cliente do Orbit nem login Gemini. Identificadores/configuração conforme D-055 ficam fora do Git. Só pedir Calendar; Drive/backup não entra nesta entrega. Google pode exibir aviso de app não verificado ou impor verificação/política; não contornar bloqueios. O prazo de 7 dias é do token de renovação de Externo em Teste para escopos de agenda, não do segredo do cliente; tokens ainda podem ser revogados por outros motivos.

Fontes: [Público-alvo](https://support.google.com/cloud/answer/15549945?hl=pt-BR), [expiração OAuth](https://developers.google.com/identity/protocols/oauth2#expiration), [escopos de Calendar](https://developers.google.com/workspace/calendar/api/auth) e [cota de projetos](https://docs.cloud.google.com/resource-manager/docs/creating-managing-projects#managing_project_quotas).

## Windows e comportamento

Cliente Desktop, navegador do sistema, código de autorização com PKCE e callback de loopback em porta dinâmica, acesso offline conforme [OAuth Desktop](https://developers.google.com/identity/protocols/oauth2/native-app). Trocar o código só depois de validar o retorno; manter tokens no cofre do Windows (access token em memória, renovação no cofre se aplicável), sem passá-los ao frontend. Usar o menor escopo que lê eventos; se a seleção de calendários exigir escopo extra, justificar antes ou começar pela agenda principal. Mostrar conta e calendário consultado. Manter “não conectado”, “reconectar”, “sem conexão” e “sem eventos” separados. Renovar acesso sem interação, tratar revogação com nova autorização explícita e desvincular com limpeza de cache e credenciais locais.
