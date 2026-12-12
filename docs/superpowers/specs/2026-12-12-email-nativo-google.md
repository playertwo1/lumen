# E-mail nativo (Outlook e Gmail) e a família Google num login só

**Data:** 2026-12-12 · **Pedido do dono:** "o email hoje está pelo MailCraft mas acho que não está bom; temos que pensar em uma forma melhor para conectar meu email do Outlook e do Gmail" e "colocar toda a família da Google no projeto, como o Google Drive, Gmail etc." · **Escolha do dono (2026-12-12):** Outlook e Gmail nativos, em PRs separados; o MailCraft vira opção.

## Problema

Hoje o Lumen não fala com a conta de e-mail: ele controla outro programa.

- **MailCraft** (`mail/mailcraft.rs`): precisa do app aberto com `--control 7991` (ou do `mailcraft-cli mcp`) e da chave do canal. Se o MailCraft não estiver aberto, travar ou mudar o protocolo, o e-mail some do Lumen.
- **Outlook clássico** (`mail/outlook.rs`): COM pelo PowerShell, só com o `OUTLOOK.EXE` aberto. O Outlook novo do Windows não tem COM.

Os dois dependem de um app de terceiros rodando e cada clique abre uma sessão nova.

## Decisão

Uma terceira fonte de e-mail, **"Contas conectadas"** (`backend: "nativo"`), que fala direto com os provedores, ao lado do MailCraft e do Outlook clássico (que continuam como estão):

| Conta | API | Login | Permissões pedidas |
|---|---|---|---|
| Outlook.com / Hotmail / Live (conta pessoal Microsoft) | Microsoft Graph v1.0 | OAuth 2.0 + PKCE, cliente público, retorno em `http://localhost:<porta>` | `offline_access User.Read Mail.ReadWrite` |
| Gmail | Gmail API v1 | o login Google que já existe (`google.rs`, L7.1), com escopo somado | `https://www.googleapis.com/auth/gmail.modify` |

O resto do Lumen (triagem, resumo, limpeza com Desfazer, kanban, painel, vigia) não muda: a fonte nova entrega os mesmos tipos (`Message`, `DetailData`, `InboxListing`, `DraftResult`) que o MailCraft já entrega.

### Regras que continuam valendo

- **Nada enviado.** No Outlook, o Lumen não pede `Mail.Send`: a própria conta recusa o envio. No Gmail não existe escopo que leia e mova sem permitir envio (`gmail.modify` inclui enviar), então a trava é no código, como no MailCraft: uma lista de chamadas permitidas, e `messages.send`, `drafts.send` e `messages.delete` (apagar de vez) nunca são montadas. Teste cobre a lista.
- **Excluir é mover.** "Excluir" vai para a Lixeira/Itens Excluídos (Gmail `messages.trash`, Graph `move` para `deleteditems`), "Spam" para Spam/Lixo Eletrônico, e o Desfazer devolve para a Entrada. Uma mensagem por clique.
- **Rascunho fica na conta.** Gmail `drafts.create` (com `threadId` na resposta), Graph `createReply` ou `POST /me/messages` (cria em Rascunhos). O dono revisa e envia pelo app de e-mail dele.
- **Segredos só no Credential Manager:** tokens de acesso e de atualização por conta (`mail-ms-<id>-refresh`, etc.). Em disco só a lista de contas (provedor, e-mail, id), sem token.
- **Rede só para o provedor configurado:** `login.microsoftonline.com`, `graph.microsoft.com`, `gmail.googleapis.com`.
- **Conteúdo do e-mail é dado:** continua passando por `frame_untrusted_xml` antes de ir à IA.
- **CPU:** a leitura segue o intervalo do `poll` de hoje; nada roda com a pílula de e-mail desligada.

## A família Google num login só

O Lumen já tem um login Google próprio (PKCE com o Client ID do projeto do dono, D-055) com `drive.file` (backup) e `calendar.events` (agenda). Em vez de um login por serviço, o mesmo login passa a pedir **só o que o dono ligou**, com escopo incremental (`include_granted_scopes=true`, que já está no código): ligar o Gmail abre a tela do Google pedindo só o Gmail.

| Serviço | Escopo | Classe no Google | O que soma ao assistente | Quando |
|---|---|---|---|---|
| Agenda | `calendar.events` | sensível | já existe | — |
| Drive (backup) | `drive.file` | não sensível | já existe: só os arquivos que o Lumen criou | — |
| Gmail | `gmail.modify` | **restrito** | caixa, triagem, limpeza, rascunhos | PR 2 |
| Tarefas | `tasks` | sensível | as tarefas do Lumen aparecem no Google Tasks e no celular | depois |
| Contatos | `contacts.readonly` | sensível | nome certo de quem escreveu, sugerir destinatário no rascunho | depois |
| Drive (ler tudo) | `drive.readonly` | **restrito** | "acha o PDF do contrato": busca e resumo de arquivos | depois, só se pedido |
| Docs/Planilhas | `documents`, `spreadsheets` | sensível | ler e escrever um doc que o Lumen criou já cabe no `drive.file`; editar docs do dono pede estes | depois |

O que vem "depois" entra no ROADMAP-FORK como itens próprios; este trabalho só deixa o login preparado para somar escopos por serviço.

### Verificação e o "vence em 7 dias"

- O app é pessoal (o Client ID é do próprio dono). Para uso pessoal o Google não exige verificação; a tela mostra "o Google não verificou este app" e o dono clica em Avançado → Continuar.
- **Modo Teste:** se o projeto no Google Cloud estiver com status "Teste", todo login com escopo além de nome e e-mail vence em 7 dias. Isso já vale hoje para a Agenda. Para não ter que entrar de novo toda semana, o projeto precisa estar "Em produção" (sem verificação, com o aviso acima). Em 2026 há relatos de o botão "Publicar app" ficar travado para apps pessoais; se for o caso, o Lumen avisa com clareza quando o login vencer ("Entrar de novo") em vez de só falhar.
- Escopos restritos (`gmail.modify`, `drive.readonly`) num app não verificado aceitam até 100 usuários: suficiente para uso pessoal.

## O que o dono registra (uma vez)

**Google** (no projeto que já usa para a Agenda):
1. APIs e serviços → Biblioteca → ativar **Gmail API**.
2. Google Auth Platform → Acesso a dados → adicionar o escopo `.../auth/gmail.modify`.
3. Público-alvo: conferir o status. Se "Teste", o e-mail do dono precisa estar em Usuários de teste (e o login vence em 7 dias); de preferência, "Publicar app".
4. No Lumen: E-mail → Contas conectadas → Gmail → Conectar.

**Microsoft:**
1. Desde 2024 todo app novo precisa de um diretório. Criar uma conta Azure gratuita com a conta Microsoft pessoal (pede cartão só para verificar; registrar app não cobra) ou entrar no programa de desenvolvedor do Microsoft 365.
2. Microsoft Entra → Registros de aplicativo → Novo registro: nome "Lumen"; tipos de conta: **"Somente contas pessoais da Microsoft"**; URI de redirecionamento: plataforma **"Cliente público/nativo (móvel e área de trabalho)"**, `http://localhost`.
3. Autenticação → **Permitir fluxos de clientes públicos: Sim**. Sem segredo de cliente.
4. Permissões de API → Microsoft Graph → Delegadas: `User.Read`, `Mail.ReadWrite`, `offline_access`. (Contas pessoais consentem no próprio login; não há administrador.)
5. Copiar o **ID do aplicativo (cliente)** e colar no Lumen em E-mail → Contas conectadas → Outlook → Conectar.

## Arquivos e interfaces

- `windows/src-tauri/src/mail/nativo/mod.rs`: contas (`Conta { id, provedor, email }`, salvas em `config_dir()/mail/contas.json`), ids de mensagem `"<provedor>:<conta>:<id>"`, e as funções com a mesma assinatura das do MailCraft (`list_inbox_with_meta`, `search_inbox`, `message_detail(s)`, `apply_action`, `clear_flag`, `discard`, `restore`, `restore_archived`, `archive`, `reveal`, `prepare_draft`, `status`).
- `mail/nativo/oauth.rs`: PKCE e retorno local reaproveitados do `google.rs` (funções puras movidas ou copiadas com teste).
- `mail/nativo/graph.rs` (PR 1) e `mail/nativo/gmail.rs` (PR 2): montagem pura das chamadas (testada) e o cliente HTTP.
- `mail/mailcraft.rs`: `BackendConfig.backend` aceita `"nativo"`; `is_rich()` (MailCraft ou nativo) substitui `is_mailcraft()` onde o código pergunta "tem triagem/resumo"; as funções públicas desviam para `nativo` quando `backend == "nativo"`.
- `google.rs`: escopos por serviço (`google_enable_service("gmail")` faz o login incremental) e `pub async fn access_token_for(scope)`.
- Hub, página E-mail: opção "Contas conectadas" no seletor de provedor, lista de contas com Conectar/Desconectar e o passo a passo acima. Visual dos componentes que já existem no Hub (sem redesenhar a página).
- "Abrir" uma mensagem: abre no navegador (`https://outlook.live.com/mail/0/inbox/id/<id>` ou `https://mail.google.com/mail/u/<email>/#all/<id>`).

## Testes

- Rust: montagem das URLs e corpos (Graph e Gmail), conversão das respostas em `Message`/`DetailData` com JSON sintético, a lista de chamadas permitidas (envio e apagar de vez recusados), ids compostos, escopos incrementais.
- TS: `npx tsc --noEmit`, `npm test`, `npm run build`.
- Real (dono): conectar uma conta de cada; a caixa aparece no painel; resumo e triagem; Excluir e Desfazer; rascunho aparece na pasta Rascunhos e nada é enviado; desconectar apaga os tokens.

## Aceite

Com o MailCraft fechado, o Lumen lista, resume, tria e limpa o Outlook pessoal e o Gmail, e salva rascunho nas duas contas, sem enviar nada.

## Rollback

A fonte nova é uma opção no seletor. Voltar para MailCraft ou Outlook clássico no Hub desliga tudo; "Desconectar" revoga e apaga os tokens da conta.
