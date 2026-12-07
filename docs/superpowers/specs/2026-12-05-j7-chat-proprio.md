# J7 — Chat "Mensagem para você mesmo" (spec e plano curtos)

**Fase:** J7 da etapa J ([índice](../../arquivadas/etapas/ajudante.md), [fase](../../arquivadas/etapas/ajudante/J7-chat-proprio.md)). **Decisões:** D3, D4, D23, D25, D35 do [questionário](../../questionario/2026-12-04-lumen-ajudante.md). **Par na ponte:** PR `playertwo1/whatsapp-pj-mcp#11`.

## Objetivo
O chat do dono consigo mesmo no WhatsApp pessoal vira o painel do ajudante: recebe os avisos da J6, responde pedidos curtos e aprova ações respondendo com números (PIN no risco alto). **É a única exceção em que o Lumen envia sozinho, e só para o número do próprio dono.** Para qualquer outra pessoa nada muda: rascunho com clique no Approval Gate.

## Desenho

### J7.1 — Rota da ponte (`whatsapp-pj-mcp`)
`POST /api/self-send {recipient_jid, text}`. A ponte compara o destino com o JID da própria conta vinculada (sem o sufixo de dispositivo); qualquer outro destino, ou nenhum, é recusado antes de enviar (403/400). Campos extras são rejeitados (sem citação, sem arquivo). Só existe com `WHATSAPP_SELF_SEND=1`, que o Lumen define ao subir a ponte pessoal (`pessoal.rs`, `bridge_env`); a instância do Orbit não a tem (a rota nem é registrada). No Lumen, o `Http` só leitura libera **só** `POST /api/self-send` exato, sem query. O envio fica gravado na ponte como `is_from_me` e a resposta devolve o `message_id`.

### Quem é o dono (J7.3, J7.6): três filtros em sequência
O Lumen só lê **um** chat: o do próprio número (`me`). Mensagens de outras conversas nem são buscadas para este fim. Dentro dele, uma mensagem só vira entrada se:
1. `from_me` é verdadeiro (a conta do dono escreveu; ninguém mais escreve no chat consigo mesmo);
2. o id **não** está no registro de ids que o Lumen mesmo enviou (todo envio devolve o id e ele é guardado antes de qualquer leitura);
3. o texto não começa com o marcador fixo "◆ Lumen" (cinto e suspensório para o instante entre enviar e guardar o id) e é mais nova que o início do Lumen (nada do passado é reexecutado).
Texto de outras pessoas nunca passa por aqui: o chat próprio fica **fora** da cópia cifrada, do quadro e dos avisos (a ponte pessoal trata `me` como "não é conversa").
**Encaminhadas:** a ponte hoje não expõe o campo "encaminhada" (nem o guarda), então o Lumen não consegue marcá-la. Mitigação: gramática fechada. Só viram comando "1", "2", "1a", "1 1234", 4 dígitos, "qN", "cancelar", "ajuda" e duas frases de pedido ("o que espera por mim", "resume a conversa com NOME"); linha única. Texto livre só é lido como resposta quando há uma pergunta pendente do Lumen (J7.7) e nunca executa nada por si. Pendência: expor `is_forwarded` na ponte e descartar encaminhadas (registrado no relatório).

### J7.2 — Avisos no chat
O `deliver` da J6 também envia (se ligado) uma frase genérica com o marcador: "◆ Lumen: …", a mesma de `toast_text`, só contagens, sem nome nem texto de conversa. A dose é a mesma (os avisos já saem filtrados por silêncio 22h–7h e agrupamento). Teto de segurança: no máximo 20 envios por hora; passou disso, o Lumen para de enviar até a hora virar.

### J7.3 — Pedidos
- "o que espera por mim?": lista os cartões "precisa de você" do quadro (nome e hora). Resposta enviada ao próprio dono.
- "resume a conversa com X": acha a conversa pelo nome (comparação sem acento e sem caixa), usa o resumo que o quadro já tem; sem resumo pronto, diz isso. Nome ambíguo: pede para escolher (até 5).
- Qualquer outra coisa: "ajuda" com as frases possíveis. Nada é enviado a terceiros.

### J7.4 — Aprovação por número
Cada pedido de permissão de ferramenta do Mochi (`start_mochi_request`) abre um **ticket** ligado ao `request_id`, com letra (a, b…), risco fixo do registro e prazo igual ao do pedido na ilha (~109 s). O cartão no chat diz o resumo (já saneado pelo registro), o risco e "1 permite, 2 nega". "1"/"2" só valem para **um** ticket aberto; com mais de um, exige "1a"/"2b". O ticket fecha quando o pedido fecha (clique na ilha, prazo, cancelamento). "1" sem ticket, ou depois do prazo, não faz nada (o Lumen só avisa "nenhum pedido esperando"). Risco baixo e médio: "1" é o clique. "Sempre permitir" nunca é oferecido por aqui.

### J7.5 — Risco alto: "1" + PIN
"1" num ticket alto não aprova: pede o PIN de 4 dígitos (também vale "1 1234" numa mensagem). O PIN é criado e trocado **só no PC** (Ajustes). Guarda: PBKDF2-HMAC-SHA256 do `ring` (já está na árvore; nenhuma crate nova), 310 000 iterações, sal aleatório de 16 bytes, comparação em tempo constante (`pbkdf2::verify`), registro `v1:iter:sal:hash` no Credential Manager (`chat-proprio-pin`, fora da webview). 4 dígitos têm só 10 000 combinações: a função lenta é defesa em profundidade, **a proteção real é o bloqueio**: 3 erros seguidos (contados só com um ticket alto esperando PIN) gravam o bloqueio no Credential Manager (`chat-proprio-lock`) e o risco alto pelo WhatsApp deixa de funcionar até o dono desbloquear nos Ajustes do PC; reiniciar o Lumen não desbloqueia. Sem PIN criado, o risco alto não passa pelo WhatsApp. "2" (negar) nunca pede PIN. O PIN nunca vai para log, nunca é repetido no chat, e o texto do chat próprio não é guardado pelo Lumen. (A mensagem com o PIN continua no histórico do WhatsApp do próprio dono, no celular dele; o PIN só vale enquanto há um ticket alto esperando.)

### J7.7 — `perguntar_ao_dono(pergunta, opcoes?)`
Ferramenta interna (risco baixo; só disponível no laço do chat do Lumen, capacidade `perguntar`). O laço a intercepta: encerra o turno como "aguardando" devolvendo `Suspended { exchange, chamada, pergunta }` (o histórico de ferramentas até ali, a chamada e a pergunta). A pergunta aparece no chat do Lumen e, com o chat próprio ligado, no WhatsApp ("q1, q2… para as opções"). A próxima mensagem do dono no chat do Lumen, ou a resposta no chat próprio (número da opção `qN`, "1"/"2" quando não há ticket, ou texto livre), **retoma o mesmo laço** com o histórico anterior mais o resultado da pergunta, sem refazer passos. A resposta entra como dado (`<` escapado), nunca como instrução. "cancelar" descarta. Pergunta sem resposta em 24 h expira sem agir; resposta depois disso não retoma nada (vira conversa nova no Lumen; no WhatsApp o Lumen diz que expirou).

### Ajustes (Hub → Integrações → WhatsApp pessoal)
Bloco "Chat 'Mensagem para você mesmo'": liga/desliga, estado do PIN (criado/não), criar ou trocar PIN, remover PIN, "Desbloquear risco alto" quando bloqueado. Estilo existente (`row`, `hint`, `toggle`); sem barra lateral colorida. Frases novas só em pt-BR (`extra.json`, `PT_BR_ONLY`, `tests/i18n.test.mjs`).

## Arquivos
- Novo `src-tauri/src/chat_proprio/`: `comando.rs` (gramática), `pin.rs` (hash, bloqueio, cofre), `pedido.rs` (tickets), `nucleo.rs` (decisão pura), `mod.rs` (estado, envio, leitura, comandos Tauri).
- `whatsapp/provider.rs` (rota nova no `Http`, `send_to_self`), `whatsapp/pessoal.rs` (`WHATSAPP_SELF_SEND`, chat próprio fora da cópia, gancho no ciclo), `proativo/mod.rs` (aviso no chat), `pipe.rs` (abrir/fechar ticket), `mochi/chat_bridge.rs` (laço retomável) e `mochi/registry.rs` (ferramenta), `secrets.rs`, `lib.rs`.
- TypeScript: `core/chat-proprio.ts`, `settings/chat-proprio.ts`, `core/bridge.ts`.

## Testes (sem ponte real, sem dados reais)
- Rust: gramática; filtros do dono (id do Lumen, marcador, outro chat, `from_me` falso, mensagem antiga); tickets (único, ambíguo, expirado, fechado); PIN (certo, errado 3×, bloqueio persiste, "1" sem PIN não aprova alto, sem PIN criado); `Http` só libera a rota exata; ponte falsa em loopback recebe o envio só com o destino do dono; laço com modelo falso (pergunta no passo 2, termina no 3, passo 1 não repete; resposta depois de 24 h não retoma); log sem texto.
- Go (PR da ponte): destino diferente recusado, jid do dono aceito, sem destino recusado, desligada por padrão.
- Real (aberto até o relato do dono): pedir um resumo e aprovar uma ação pelo chat, com a ponte pessoal subida pelo Lumen com o PR da ponte.

## Rollback
Desligar o chat próprio nos Ajustes (nada é enviado nem lido) ou não subir a ponte com `WHATSAPP_SELF_SEND`. Sem migração de dados; o PIN e o bloqueio saem do Credential Manager ao remover o PIN.
