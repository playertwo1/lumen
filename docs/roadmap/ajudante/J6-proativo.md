# J6 — Pró-ativo: conversa esperando, promessas e sugestões

**Estado:** Não iniciada. **Checkpoint:** CP6. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** o Lumen procura o dono sem ser chamado: avisa conversa esperando, cobra promessas tiradas das conversas e sugere o que o dono nem pensaria, na ilha e no Windows Toast, na dose combinada.

**Pré-requisito:** J5 publicada.

## Subfases
- [ ] **J6.1** Conversa esperando: sem resposta há mais de 4 h (ajustável por conversa) → aviso com o rascunho pronto. (D22, D27, D23)
- [ ] **J6.2** Promessas: "te mando sexta", "vejo isso amanhã" ditas pelo dono viram cartão com data; no dia, lembrete com o contexto. Na J6 a promessa só gera lembrete; virar tarefa é na J10. (D22, D27)
- [ ] **J6.3** Sugestões por conta própria, limitadas a WhatsApp, e-mail e agenda ("isso virou compromisso, crio?", "você responde isso toda semana"); sugestão nunca grava nada, vira cartão. (D22, D28)
- [ ] **J6.4** Dose: nada entre 22h e 7h (ajustável); não urgentes agrupados a cada 2 h; só conversa esperando passa na hora. (D25)
- [ ] **J6.5** Cota abaixo de 10 % nas duas assinaturas: as análises param e o Lumen avisa uma vez. (D23)
- [ ] **J6.6** Avisos na ilha e no Windows Toast; o chat próprio entra na J7. (D27)
- [ ] **J6.7** Os toasts da J6.6 usam o backend das notificações com Permitir/Negar da [Fase 2.1](../fase-2-melhorias-windows.md) (publicado em avaliação na 0.6.5). Fechar aqui a prova que ficou pendente: o clique chega ao Lumen pela Shell; Permitir abre o cartão certo para revisão; Negar decide só aquele pedido; fechar ou expirar não decide nada. (Fase 2.1, D35)

## Aceite (CP6)
- Testes com relógio falso: aviso às 4 h, nenhum aviso no silêncio, agrupamento a cada 2 h, promessa lembrada no dia certo.
- Testes de extração de promessas com 15 frases sintéticas (promessa, não promessa, data ambígua); data ambígua fica para o dono preencher.
- 0 % de CPU com a ilha escondida e nenhum vigia ligado (regra revista, D10).
- Real 2.1: toast visível, Permitir abre o cartão certo, Negar nega só o pedido certo, fechar/expirar não decide, dois pedidos ao mesmo tempo não se misturam, e continua funcionando depois de atualizar pelo instalador.
- Real: numa semana, o dono recebe avisos e diz quantos foram úteis e quantos foram ruído. Fica aberto até o relato.
