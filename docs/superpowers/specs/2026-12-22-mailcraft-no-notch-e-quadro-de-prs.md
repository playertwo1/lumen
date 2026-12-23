# MailCraft no notch e quadro de PRs

## MailCraft no notch

- Com o MailCraft fechado, o cartão de e-mail mostra um texto simples e o botão "Abrir MailCraft". O clique abre com `--control 7991`, minimiza a janela quando o canal responde e lê a caixa em seguida. Nada de instrução de linha de comando na tela.
- Se ele já estiver aberto sem o canal, o botão vira "Reiniciar MailCraft". O próprio MailCraft pergunta antes de fechar com rascunho aberto.
- Resumir, Triagem, Rascunho e Menos disso ficam sempre visíveis. A triagem agrupa por categoria; apagar em lote continua só no Hub.
- O Lumen não altera nenhuma configuração do MailCraft. Ficar só na bandeja depende da opção "fechar para a bandeja" do próprio MailCraft.

## Quadro de PRs (Hub, Ajudantes de repositório)

- Lista as PRs abertas dos repositórios do dono e as que ele abriu em outros, até 300, separadas em prontas, com falha, com conflito, em andamento e rascunho. Filtro por situação e por repositório, link para cada PR.
- "Pedir a um agente" oferece corrigir o CI, resolver o conflito, revisar ou um pedido livre. Só o clique em "Abrir agente" inicia a sessão, dentro da política de cota já existente.
- Título e texto da PR são conteúdo externo e nunca entram no pedido. O pedido proíbe merge e push na main e exige uma worktree separada.

## Aceite

Testes em `windows/tests/prs.test.mjs`, `windows/tests/mail-notch-mailcraft.test.mjs` e no módulo `github_prs`. Sem migração: desfazer é reverter o commit.

## Controle do PC liberado e correções de uso

- Controle ligado, lista vazia e "Só os da lista": a página avisa que nada está liberado e o botão "Liberar todos os aplicativos" abre a confirmação que já existia. Com a Aprovação em "Nunca", a confirmação diz que o Lumen vai agir sem perguntar. Senhas, credenciais, elevação, janelas de administrador e o cofre continuam bloqueados.
- Campo opcional que o modelo manda vazio (`""` ou `null`) vale como não informado; o obrigatório vazio continua recusado.
- A regra geral de botões dos Ajustes não vence mais as chaves, os botões principais e os de perigo.
- As tarefas ficam prontas antes de a ilha carregar. O painel oferece "Abrir MailCraft" quando ele está fechado.
