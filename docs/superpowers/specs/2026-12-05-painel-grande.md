# Painel grande (clicar no personagem)

> **Contêiner substituído em 2026-12-05** pela [ilha grande](2026-12-05-ilha-grande.md): em vez de uma janela separada, a própria ilha cresce. O que esta spec diz sobre as três áreas, os dados e a segurança continua valendo; o que diz sobre a janela, o tamanho de 70 % × 70 % e os comandos `painel_toggle/close/shown` e `painel_agentes*` não vale mais.

**Pedido do dono (2026-12-05):** "Quando clico no notch ele abre maior para eu ver mais informação, mas preciso que eu possa clicar no personagem e abra mais informação, pegue uns 70% da tela do PC para eu poder ver melhor as mensagens do WhatsApp, e-mail, até mesmo o que os agentes estão fazendo."

## O que abre

- Clicar no personagem (o Mochi/bússola desenhado na ilha **aberta**) abre uma janela nova, o **painel**, com 70 % da largura e 70 % da altura da área de trabalho do monitor onde a ilha está, centralizada nessa área (a barra de tarefas fica de fora).
- Se o painel já está aberto: o clique no personagem **fecha**; se estiver atrás de outra janela (sem foco), **traz para a frente**. `Esc` e o X da janela fecham (a janela só se esconde, como a do Hub).
- O que o clique no personagem fazia antes, na ilha aberta: só a reação visual do personagem (`engine.slap()`); arrastar mais de 3 px ainda leva o personagem para a área de trabalho. Agora, um clique sem arrasto também abre/fecha o painel; a reação visual continua. Na ilha fechada ou compacta o clique continua abrindo a ilha, igual a hoje. O clique no resto da ilha não muda.
- A janela é criada escondida na partida, antes da ilha (o WebView2 deste app deixa em branco a janela criada depois, ver `create_settings_window` em `lib.rs`). Tamanho e posição são calculados a cada abertura, na hora, pelo monitor atual da ilha (`painel::size_for`, `painel::origin_for`, funções puras testadas).

## Três áreas (abas)

1. **WhatsApp**: lista à esquerda com as conversas do quadro da J2 (colunas Precisa de você, A fazer e Esperando alguém); a escolhida mostra à direita as mensagens recentes dela (as últimas 50 da cópia cifrada local da J1, mais o marcador "e mais N mensagens"), o resumo (com as citações `[1]` da J2.7), o rascunho editável e o botão **Aprovar** da J2.4: o Rust cria o rascunho na ponte e abre o Approval Gate; nada é enviado daqui. Nenhum caminho novo de envio. Desligado: "O WhatsApp pessoal está desligado. Ligue em Ajustes > WhatsApp pessoal."
2. **E-mail**: os cartões da J3 (conta pessoal, categorias da triagem do MailCraft); o escolhido mostra remetente, assunto, resumo da triagem e o **corpo** (o mesmo `message_detail` do MailCraft, ou o Outlook clássico, que a pílula de e-mail já usa), com **Responder** (abre o rascunho do MailCraft, nunca envia) e **Abrir**. Sem MailCraft, sem conta pessoal escolhida ou sem triagem: uma frase curta diz o que falta e onde ligar.
3. **Agentes**: as sessões que a ilha já conhece (Claude Code, Codex, Gemini, Cursor etc.; integrações como GitHub ficam de fora): nome, estado, o que está fazendo agora (o último passo que a ilha já guarda), a última mensagem do agente quando terminou, e "espera aprovação/resposta". **Abrir** usa o `open_session` que já existe (terminal ou janela); "Ver cartão" pede à ilha que abra o cartão de aprovação. **Aprovar continua exigindo o clique no cartão da ilha**: o painel nunca aprova.

## De onde vem cada dado

| Área | Dado | Fonte |
|---|---|---|
| WhatsApp | cartões, resumo, rascunho, token | `whatsapp::kanban::board()` (o mesmo do Hub), filtrado para `conversa` |
| WhatsApp | mensagens | `pessoal::with_store` (cópia cifrada da J1), só leitura, últimas 50 |
| E-mail | cartões | o mesmo `board()` (`mail::quadro::kanban_cards`), filtrado para `email` |
| E-mail | corpo | `mailcraft::message_detail` (ou Outlook) pelo id do cartão, só quando o dono escolhe o e-mail |
| E-mail | motivo de estar vazio | `mail::painel::painel_mail_state` (mesma regra da limpeza: sem MailCraft, sem conta, sem triagem) |
| Agentes | linhas | a ilha (`State.tasks`, passo atual, aprovação pendente) manda um retrato enxuto ao Rust (`painel_agentes_publicar`), que o repassa ao painel |

## Atualização e desempenho

- Fechado ou escondido: nenhum timer, nenhum evento processado. O painel recebe `painel-visible` do Rust; ao ficar visível lê tudo uma vez e liga **um** timer de 20 s (só WhatsApp e e-mail, que não têm evento); ao esconder, desliga o timer.
- Agentes são por evento: a ilha só envia retratos (com 250 ms de espera para juntar mudanças) enquanto o painel está visível; ao esconder, o Rust esquece o retrato.
- Memória: a janela escondida usa `webview_memory::set_low`, como a do Hub.

## Privacidade e segurança

- Texto de mensagem e de e-mail só vai da memória do Rust para a janela do painel; **nunca** em log nem em arquivo novo. O retrato dos agentes fica só em memória e é descartado ao esconder.
- Todo comando novo confere o rótulo da janela (`painel` para os do painel, `island` para o que a ilha publica; os do e-mail em `mail/painel.rs` usam a mesma conferência). Outra janela recebe "not from this window". Um teste varre os arquivos e falha se um comando novo não tiver a conferência.
- A janela nova entra na lista de janelas da capability `default` (mesmo padrão das outras); nenhuma permissão de plugin nova.
- Sem dependência nova. Nada de envio novo: WhatsApp só chama `aprovar::click` (o mesmo do Hub), e-mail só `mail_open` (rascunho/abrir).

## O que não faz (por enquanto)

- Não move cartões entre colunas (isso continua no Hub); não limpa a caixa; não mostra áudio como som, só a transcrição que a J1 guardou.
- Não substitui a ilha: aprovar permissão de agente continua só no cartão da ilha.
- Clique no personagem solto na área de trabalho (fora da ilha) não abre o painel.

## Testes

- Rust: tamanho de 70 % e posição centrada a partir de uma área de trabalho (várias, inclusive com origem negativa); alternar abrir/fechar/focar; recusa de outra janela (rótulos e varredura dos arquivos); formato das mensagens com um store sintético; limite e corte do retrato dos agentes.
- TS (`tests/painel.test.mjs`): projeção das sessões da ilha em linhas (o que está fazendo, espera aprovação, integrações fora), montagem das três áreas com dados sintéticos e as frases de "desligado", Esc fecha.
