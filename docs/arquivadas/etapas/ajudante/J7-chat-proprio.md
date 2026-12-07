> **Arquivado em 2026-12-07.** Registro do que foi feito nesta etapa (roteiros e evidências). O que ainda falta dela está no [roadmap](../../../ROADMAP-FORK.md), o único lugar com pendências.

# J7 — Chat "Mensagem para você mesmo"

**Estado:** Publicada na 0.7.47; CP7 aguarda o teste real do dono (usa a ponte `playertwo1/whatsapp-pj-mcp#11`, já mergeada; é preciso recompilar a cópia da ponte). Spec: [2026-12-05-j7-chat-proprio](../../../superpowers/specs/2026-12-05-j7-chat-proprio.md). **Checkpoint:** CP7. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** o chat do dono com ele mesmo no WhatsApp pessoal vira o painel do ajudante: recebe avisos sozinho, aceita pedidos e aprova ações respondendo com números, com PIN no risco alto.

**Pré-requisito:** J6 publicada.

## Subfases
- [x] **J7.1** Na 2ª ponte, rota que só envia para o próprio número do dono; qualquer outro destino continua no `send_message` com aprovação (mudança no `whatsapp-pj-mcp`). (D3, D23) *Evidência: Código e teste Go na ponte (`self_send_test.go`, PR #11); no Lumen, `Http` só leitura libera só `POST /api/self-send` exato e `WHATSAPP_SELF_SEND` sobe só na ponte pessoal (testes em `provider.rs` e `pessoal.rs`). Subir a ponte nova no uso real fica aberto.*
- [x] **J7.2** Avisos da J6 também vão para esse chat, com o marcador fixo "◆ Lumen" e a mesma dose. (D3, D25) *Evidência: Aviso da J6 vai ao chat pelo mesmo `deliver`, com o marcador e o teto de 20 por hora (testes em `chat_proprio`). Ver no celular fica aberto.*
- [x] **J7.3** Pedidos: "o que espera por mim?", "resume a conversa com X" respondidos no chat; o Lumen ignora os ids das mensagens que ele mesmo enviou e só lê o que a conta do dono escreveu nesse chat. (D4, D23) *Evidência: Filtros do dono, gramática fechada e consultas testados (`nucleo.rs`, `comando.rs`, `mod.rs`). Pendência: a ponte não expõe "encaminhada"; mitigação por gramática fechada (ver spec).*
- [x] **J7.4** Aprovação por número ("1" permitir, "2" negar) para risco baixo e médio. (D4) *Evidência: Tickets por pedido, "1"/"2", letra com mais de um, expirado e fechado não fazem nada (`pedido.rs`, `nucleo.rs`).*
- [x] **J7.5** Risco alto pede "1" mais PIN de 4 dígitos; PIN criado e trocado só no PC, guardado como hash no Credential Manager; 3 erros seguidos bloqueiam o risco alto pelo WhatsApp até desbloquear no PC. (D4) *Evidência: PBKDF2 (`ring`), sal, bloqueio em 3 erros persistido no Credential Manager (`pin.rs`, `nucleo.rs`).*
- [x] **J7.6** Texto recebido de outras pessoas nunca vira pedido; só o chat do próprio dono é lido como comando. *Evidência: Só `from_me` no chat próprio, fora os ids e o marcador do Lumen; outras conversas nem são lidas para isso.*
- [x] **J7.7** Pausa para perguntar sem perder o plano: ferramenta interna `perguntar_ao_dono(pergunta, opções?)` encerra o turno como "aguardando"; a resposta do dono (no chat do Lumen ou por número no chat próprio) retoma a mesma tarefa com o que já foi obtido, sem repetir passos. Pergunta sem resposta em 24 h expira sem agir. (L-LE4 do [parqueado](../../decisoes/parqueado.md), D35) *Evidência: Laço retomável e teste com modelo falso (`chat_bridge.rs`); retomada pelo chat do Lumen e pelo chat próprio.*

## Aceite (CP7)
- Testes: mensagem do Lumen não é relida como pedido; mensagem de outra conversa nunca vira comando; PIN errado 3 vezes bloqueia; "1" sem PIN não aprova risco alto; resposta a cartão expirado não faz nada.
- Teste com modelo falso que pergunta no passo 2 e termina no passo 3 depois da resposta, sem repetir o passo 1; resposta depois de expirar não retoma nada.
- A rota nova da ponte recusa qualquer destino que não seja o número do dono (teste no `whatsapp-pj-mcp`).
- Real: o dono pede um resumo e aprova uma ação pelo chat. Fica aberto até o relato.

## Fora do código (aberto até o relato do dono)
- [ ] **CP7 real:** subir a ponte pessoal nova (com o PR #11), pedir um resumo e aprovar uma ação pelo chat. O dono relata.
