# Ilha grande: ajustes aos mockups aprovados

**Pedido do dono (2026-12-11):** implementar o modo grande da ilha do Lumen no Windows seguindo `design/captures/17_ilha_grande*.png` e o GIF de movimento. Complementa a [spec da ilha grande](2026-12-05-ilha-grande.md), que continua valendo em tudo o que não está aqui.

## O que já existe e fica como está

A comparação da prévia (`windows/dev/painel-preview.html`, sete cenários em 1920 × 1080) com as capturas mostrou que a ilha grande da `main` já cobre o pedido: o mesmo corpo preto cresce do topo, cantos de cima retos e de baixo com raio 40, o Lumen à esquerda e os quatro personagens em duas linhas à direita, as abas Conversas (padrão), E-mails e Agentes, Resposta sugerida com Aprovar (`aprovar::click`, Approval Gate), Excluir em dois cliques com Desfazer, Resumir caixa e Fazer triagem trocando o painel direito, triagem só recomendando, permissão com Negar/Aprovar pelo mesmo `decide` da ilha, Esc e clique no personagem fechando até o notch compacto. O movimento medido na prévia bate com o GIF: abre em cerca de 0,4 s sem passar do alvo, fecha em cerca de 0,3 s, e com movimento reduzido troca de tamanho sem animação. O modo compacto não muda.

## O que muda

1. **Tamanho pela área de trabalho.** A ilha grande passa a ter 70 % da largura e 63 % da altura da **área de trabalho** do monitor (o monitor sem a barra de tarefas), não do monitor inteiro. Em 1920 × 1080 com a barra de 48 px: 1344 × 650 (antes 1344 × 680, 66 % da área de trabalho, acima da faixa de 55–65 % pedida). A 125 % (área lógica 1536 × 826): 1075 × 520. Mínimo de 640 × 360 e nunca além da área. A janela continua colada ao topo do monitor (`corner_origin` "top"); só a conta do tamanho usa a área de trabalho. `island::big_size` recebe a área de trabalho em vez do tamanho do monitor; os dois chamadores (`big_size_for` e `apply_geometry`) passam `m.work_area().size`.
2. **Horário na atividade das sessões.** A ilha passa a guardar a hora em que **ela** recebeu cada passo (`AgentTask.stepTimes`, paralelo a `steps`, com o mesmo limite de 20) e a hora em que viu o turno terminar (`SessionTrack.turnEndAt`, no `Stop`). A atividade mostra a hora (HH:MM) à esquerda de cada passo, e o cartão Sessão concluída mostra "Concluída às HH:MM". É a hora observada pela ilha, não a do agente: nenhum contrato do hook muda. Passos gravados por outro caminho (`t.steps = [...]` em avisos, integrações, Coucoudoro) deixam as listas com tamanhos diferentes; nesse caso a hora simplesmente não aparece. Reabrir a sessão (`clearSession`, `removeTask`) zera as duas.
3. **Linha da sessão mais limpa.** Na lista de Agentes cada linha mostra nome, título (ou pasta) e a etiqueta escrita do estado (Trabalhando, Aguardando, Terminou, Erro, Parado), como nas capturas. A linha extra do humor ("Precisa de você", "Trabalhando", "Terminou") repetia a etiqueta e sai da lista e do detalhe; ela só continua quando acrescenta algo: "Perguntou algo" (o turno terminou com uma pergunta, e a etiqueta diria só "Terminou").

4. **Abre sempre em Conversas.** A ilha grande lembrava a última aba usada; agora, ao fechar, a aba volta para Conversas, a padrão pedida.
5. **O detalhe de Agentes rola.** Permissão, resultado e atividade passavam da altura da ilha em 125 % e 150 % de escala (e por 7 px em 100 %), e o painel cortava o **Abrir** e os últimos passos sem como alcançá-los. O detalhe dessa aba passa a rolar (`.pn-detail-scroll`); o foco do teclado leva o botão à vista. As listas já rolavam.

## Dependências registradas (sem simular)

- **"Responder" separado de "Responder em rascunho":** o Lumen tem um único fluxo de resposta (`mail_open` com `reply`, que prepara o rascunho no MailCraft e nunca envia). A ilha mantém **Abrir** e **Responder em rascunho**; um "Responder" que escreve e envia exigiria um caminho de envio novo, fora das regras do fork (nada enviado sem clique explícito no próprio cliente) e depende da conferência da J8.
- **"Ver mensagem" no resumo da caixa:** o texto do `mail_summarize_inbox` não diz de qual mensagem veio cada prioridade; ligar um item à mensagem exige o MailCraft devolver esse vínculo. Fica sem o link.
- **Horários do próprio agente:** os horários mostrados são os de chegada à ilha. Passos anteriores à abertura do Lumen não existem para a ilha e não aparecem.
- Os nomes, horários e textos das capturas são fictícios; nenhum dado de exemplo entra no app (a prévia usa dados inventados só no navegador).

## Testes e aceite

- Rust: `big_size` pela área de trabalho (1080p com barra de 48 px, 125 %, 4K a 150 %, área pequena, escala inválida) e ancoragem no topo.
- TS: `appendStep` grava a hora e respeita o limite; `agentRows` leva as horas alinhadas e não leva quando os tamanhos divergem; `turnEndAt` no `Stop` e zerado ao reabrir; a linha da sessão sem o humor repetido e com "Perguntou algo".
- Prévia no navegador: os sete cenários em 1920 × 1080 e com escala de 125 % e 150 %, Tab/Shift+Tab/setas/Esc, clique no personagem, retorno ao compacto e movimento reduzido.
- Só o app real confirma: o tamanho e o encaixe em cada monitor, escala e posição da barra de tarefas, o clique atravessando fora da forma, o foco real do teclado e os dados reais (WhatsApp, MailCraft, hooks).

## Rollback

Reverter o PR. Não há migração: `stepTimes` e `turnEndAt` vivem só na memória da ilha.
