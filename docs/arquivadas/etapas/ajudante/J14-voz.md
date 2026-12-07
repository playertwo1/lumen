> **Arquivado em 2026-12-07.** Registro do que foi feito nesta etapa (roteiros e evidências). O que ainda falta dela está no [roadmap](../../../ROADMAP-FORK.md), o único lugar com pendências.

# J14 — Voz nas ferramentas

**Estado:** Publicada na 0.7.51 (J14.1 a J14.3, PR #66; [plano](../../../superpowers/plans/2026-12-06-j14-voz.md)). J14.4 só tem a spec (o teste falado é do dono, `NOT_RUN`); J14.5 condicional, não feita. CP14 aguarda o teste real do dono. Começou antes do CP8 por decisão do dono em 2026-12-06. **Checkpoint:** CP14. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** falar com o Lumen e ele usar as mesmas ferramentas do chat (Windows, tarefas, kanban, delegar código), reaproveitando a voz que já existe (`windows/src-tauri/src/voice/`, ditado e palavra de ativação). Nenhum motor de voz novo. Era a fase M4 (D23).

**Pré-requisito:** nenhum bloqueio; começou antes do CP8 por decisão do dono (2026-12-06). As subfases abaixo vêm da M4; onde citam "Mochi" e M2/M3, leia "Lumen" e as ferramentas que existirem quando a fase começar (a M3 saiu dos planos, D6).

### M4.1 — Pedido falado chega às ferramentas

- [x] O texto reconhecido por "OK Coucou" e pelo ditado do chat segue o mesmo caminho do pedido digitado (M1.6). *Feito (2026-12-06, teste real pendente): `voice/via_chat.rs` entrega o texto a `chat_voice_turn`, que chama o mesmo `chat_send_with_mochi` do chat digitado. O ditado só escreve na caixa do chat, e quem envia é o chat digitado. Para a palavra de ativação é a preferência `voiceViaChat` (aba Voz), desligada por padrão: desligada, o cérebro de voz antigo (`brain.rs`) segue valendo. Com ela ligada, a tecla de comando também manda ao chat a frase que as regras de `command.rs` não entendem.*
- [x] Testar: "volume 20%" falado executa a ferramenta de volume. *Teste sintético em `chat_bridge.rs`: o pedido digitado e o falado chegam à ferramenta `audio` com os mesmos argumentos e os mesmos estados do laço, sem cartão (risco baixo).*
- Checkpoint M4.1: não existe caminho separado para voz; as permissões são as mesmas do chat.

### M4.2 — Confirmação continua sendo clique

- [x] Ação de risco médio ou alto pedida por voz mostra o cartão; dizer "sim" não aprova. *Feito: o cartão é o do chat (`TauriApprovalRequester`); com um cartão aberto, `via_chat::decidir` devolve `AguardarClique` para qualquer frase, que não começa turno, não aprova e não cancela. Testes sintéticos em `via_chat.rs` e `chat_bridge.rs`.*
- [x] O Lumen avisa que está aguardando o clique. *Feito: "Aguardando o seu clique no cartão.", uma vez por cartão, na pílula e por voz quando a saída de voz está ligada (sistema ou ElevenLabs). Com "Só texto" o aviso é só texto na pílula, que é a única saída de voz de hoje; o áudio do aviso não foi ouvido de verdade (teste do dono).*
- Checkpoint M4.2: nenhuma aprovação acontece por voz.

### M4.3 — Interromper

- [x] Um botão e um atalho param a fala e cancelam a ferramenta em execução. *Feito: botão "Parar" no balão da voz da pílula e a tecla de comando (`Ctrl+Alt+V`) apertada de novo com a voz em ação; ambos chamam `voice::parar` (cancelamento do chat, fala cortada, escuta encerrada). Não criei tecla nova: as teclas têm testes de layout AltGr e a de comando já existe.*
- [x] A ilha mostra sempre que o microfone está ativo. *Feito na pílula (onde a voz aparece): ponto vermelho estático enquanto o microfone da voz processa, mesmo com a pílula escondida em repouso; some durante ditado, reunião ou pausa rápida, quando o microfone do assistente é ignorado.*
- [x] Nenhum áudio é guardado depois da transcrição. *Teste sintético que varre o código de produção de `voice/` atrás de gravação de arquivo ou WAV; as amostras só existem em memória até a transcrição.*
- Checkpoint M4.3: interromper funciona durante a fala e durante uma ação; não sobra arquivo de áudio.

### M4.4 — Teste em pt-BR

- [x] Montar 20 frases fixas de comando (volume, brilho, apps, janelas, notas). *Proposta, aguarda o dono:*
  1. "volume em vinte por cento"
  2. "aumenta o volume"
  3. "tira o som"
  4. "volta o som"
  5. "brilho a trinta por cento"
  6. "brilho em cem"
  7. "abre o bloco de notas"
  8. "abre o navegador"
  9. "abre a calculadora"
  10. "abre o explorador de arquivos"
  11. "organiza as janelas lado a lado"
  12. "minimiza todas as janelas"
  13. "lista as janelas abertas"
  14. "fecha a janela do bloco de notas"
  15. "anota comprar café"
  16. "cria uma tarefa pagar a conta sexta"
  17. "o que tenho para hoje"
  18. "anota uma ideia sobre o painel"
  19. "me lembra de ligar para o contador"
  20. "quais são as minhas tarefas abertas"
- [ ] Falar cada uma 2 vezes; registrar quantas foram entendidas e executadas corretamente. *`NOT_RUN`: o teste falado é do dono.*
- [ ] Testar com ruído de fundo e com microfone desconectado.
- [x] Fixar na spec, antes do teste, a taxa mínima aceitável. *Proposta, aguarda o dono: 90 % das 40 falas (18 de 20 frases em ao menos uma das duas tentativas e 36 de 40 no total) entendidas e executadas corretamente; abaixo disso, a J14.5 passa a valer.*
- Checkpoint M4.4: taxa medida e registrada, sem guardar áudio.

### M4.5 — Comparar com whisper.cpp / Piper (condicional)

- [ ] Só executar se a M4.4 ficar abaixo da taxa mínima ou a voz de resposta for rejeitada pelo proprietário.
- [ ] Rever as licenças (Piper é GPL) antes de qualquer teste de integração.
- [ ] Repetir as 20 frases com o candidato; trocar só se o ganho for claro.
- Se a M4.4 passar, marcar N/A com o resultado medido.
- Checkpoint M4.5: troca decidida com números, ou N/A registrado.

Checkpoint M4: comandos em pt-BR funcionam por voz, a interrupção é confiável e não há gravação permanente.
