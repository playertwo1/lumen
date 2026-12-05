# J7 — Chat "Mensagem para você mesmo"

**Estado:** Não iniciada. **Checkpoint:** CP7. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** o chat do dono com ele mesmo no WhatsApp pessoal vira o painel do ajudante: recebe avisos sozinho, aceita pedidos e aprova ações respondendo com números, com PIN no risco alto.

**Pré-requisito:** J6 publicada.

## Subfases
- [ ] **J7.1** Na 2ª ponte, rota que só envia para o próprio número do dono; qualquer outro destino continua no `send_message` com aprovação (mudança no `whatsapp-pj-mcp`). (D3, D23)
- [ ] **J7.2** Avisos da J6 também vão para esse chat, com o marcador fixo "◆ Lumen" e a mesma dose. (D3, D25)
- [ ] **J7.3** Pedidos: "o que espera por mim?", "resume a conversa com X" respondidos no chat; o Lumen ignora os ids das mensagens que ele mesmo enviou e só lê o que a conta do dono escreveu nesse chat. (D4, D23)
- [ ] **J7.4** Aprovação por número ("1" permitir, "2" negar) para risco baixo e médio. (D4)
- [ ] **J7.5** Risco alto pede "1" mais PIN de 4 dígitos; PIN criado e trocado só no PC, guardado como hash no Credential Manager; 3 erros seguidos bloqueiam o risco alto pelo WhatsApp até desbloquear no PC. (D4)
- [ ] **J7.6** Texto recebido de outras pessoas nunca vira pedido; só o chat do próprio dono é lido como comando.
- [ ] **J7.7** Pausa para perguntar sem perder o plano: ferramenta interna `perguntar_ao_dono(pergunta, opções?)` encerra o turno como "aguardando"; a resposta do dono (no chat do Lumen ou por número no chat próprio) retoma a mesma tarefa com o que já foi obtido, sem repetir passos. Pergunta sem resposta em 24 h expira sem agir. (L-LE4 do [parqueado](../parqueado.md), D35)

## Aceite (CP7)
- Testes: mensagem do Lumen não é relida como pedido; mensagem de outra conversa nunca vira comando; PIN errado 3 vezes bloqueia; "1" sem PIN não aprova risco alto; resposta a cartão expirado não faz nada.
- Teste com modelo falso que pergunta no passo 2 e termina no passo 3 depois da resposta, sem repetir o passo 1; resposta depois de expirar não retoma nada.
- A rota nova da ponte recusa qualquer destino que não seja o número do dono (teste no `whatsapp-pj-mcp`).
- Real: o dono pede um resumo e aprova uma ação pelo chat. Fica aberto até o relato.
