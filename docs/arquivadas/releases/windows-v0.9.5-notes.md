# Lumen Windows `0.9.5`

**Data:** 2026-12-23

Baixe `Lumen-Windows-0.9.5-setup.exe` ou `Lumen-Windows-0.9.5.msi` e execute. O instalador não tem assinatura digital; se o SmartScreen avisar, clique em **Mais informações** e em **Executar assim mesmo**.

Entra o que foi para a `main` depois da tag `windows-v0.9.4`, até a PR #750. A PR #752, mesclada depois, fica para a próxima versão.

## Novidades

- **Esperando você com rascunhos mais seguros:**
  - Rascunho não enviado volta ao editor em vez de ser executado em silêncio; cancelar descarta o texto guardado.
  - A fila não apaga o texto que você está digitando quando é atualizada.
  - "Analisar no chat" do radar envia o contexto como dado não confiável e acrescenta ao texto já digitado.
  - Falha ao corrigir uma memória não redesenha a fila e mantém o texto do dono.
- **Rotinas:** avisos de rotina recebidos em silêncio são guardados e entregues depois, em lote quando forem muitos. Passos confirmados não se repetem ao reabrir, e uma rotina em execução não é tratada como perdida. A pausa global agora interrompe rotinas e ações em curso.
- **Controle do PC:** com a lista de apps vazia, a página leva à confirmação de "Todos os aplicativos" (com aviso quando a aprovação está em "Nunca") em vez de recusar pedidos sem aviso. Campo opcional vazio deixa de bloquear o pedido.
- **Pró-ativo e vigia:** promessas e cobranças de WhatsApp e e-mail pessoal unificadas; acompanhamentos pós-reunião preparados em "Esperando você" depois que a nota fica pronta; sugestões de temas e cartões acionáveis no radar; confirmações de memória no Hub.
- **Quadro e Meu dia:** arrastar, triagem, filtro e edição inline de tarefas unificados no Quadro; a fala com proposta de tarefa abre Meu dia, onde fica o cartão de confirmação.
- **MailCraft e ajudantes de repositório:** MailCraft no notch com Resumir, Triagem, Rascunho e Menos disso; o rascunho do notch não se perde ao fechar. Lista de PRs por situação, com "Pedir a um agente" que só abre a sessão no clique.
- **Voz e pílula:** esclarecimento de ambiguidade com estado e turnos de voz canceláveis; indicador vertical e anel próprio do Modo Comando, com contraste nos temas claro e escuro; tema do sistema aplicado à pílula.
- **Personagens e painel:** preferências dos personagens sincronizadas entre as janelas e reações ao mouse com opção própria; abas do painel redesenhadas quando o estado do WhatsApp muda.
- **Hub:** revisão tela a tela com menos ruído e textos mais simples (banner mais baixo, sem faixas vazias em Avisos e Rotinas, vermelho só para erro); Ditado e Voz com foco preservado e erros acessíveis; Integrações e editores do Flow com erros ligados aos campos; Configurações mostra erros inline ao carregar ou apagar regras aprendidas e pede confirmação ao apagar cópias.
- **Atalhos e foco:** Esc passa pelas camadas do painel, da ilha e do Quadro sem fechar duas vezes; foco preservado nos redesenhos do Quadro.

## Interno

- Pausa global unificada em um controlador do Rust.
- Remoção de código e CSS sem uso; helpers compartilhados de processos, subprocessos e janelas.
- Testes deixam de gravar no log real do app.
- Ajustes de CI, pré-commit e proveniência; workflow de auto-merge da Stitch.
- Especificações novas: revisão do Hub (2026-12-22) e piloto de OAuth com PKCE no Android (só documento).
- Biblioteca AG-UI removida: nunca esteve ligada às telas.
- Roadmap refeita em fatias, com checklist e checkpoint em cada uma.

## Validação

- Bateria local completa (TypeScript, lint, formato, build, testes JS, Rust e sintético): PASS.
- O resultado do teste no app instalado fica no [registro de releases](https://github.com/playertwo1/lumen/blob/main/docs/arquivadas/releases/releases-windows.md).
- Voz, celular e uso por vários dias seguem pendentes com o dono (`PENDING_OWNER`), nas fatias da [roadmap](https://github.com/playertwo1/lumen/blob/main/docs/ROADMAP.md).
