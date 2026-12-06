# J15 — Computer use

**Estado:** começou antes do CP8 por decisão do dono em 2026-12-06. J15.0 e M5.1 a M5.3 feitas na branch `feat/j15-computer-use` (PR aberto), só leitura, código e testes sintéticos, sem release; M5.4 a M5.8 na próxima PR. CP15 aguarda o teste real do dono. [Plano](../../superpowers/plans/2026-12-06-j15-computer-use.md). **Checkpoint:** CP15. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** o Lumen opera a interface de aplicativos pela acessibilidade (Agent Desktop) quando não houver API nativa, só em apps autorizados. Era a fase M5 (D23).

**Pré-requisito:** CP8 com decisão "seguir". As subfases abaixo vêm da M5 (onde dizem "Mochi", leia "Lumen"). Acréscimos do estudo do OpenMausBot (2026-12-04):
- [x] **J15.0a** (só o contrato do resultado com a via usada, `resultado.rs`; a ação vem na M5.4) Agir sem tomar o mouse: tentar primeiro a ação pela acessibilidade (Invoke/Value do UI Automation); só usar mouse e teclado reais se não der, e dizer isso no resultado.
- [x] **J15.0b** Chave geral "pode controlar este PC", desligada por padrão e pedida uma vez, acima da lista de apps autorizados da M5.3.
- [x] **J15.0c** Registrar o `cua-driver` (trycua) como candidato reserva ao lado do `agent-desktop` e do helper do QwenPaw, conferindo a licença antes de qualquer teste. Feito no plano: MIT na página oficial (Bench é FSL-1.1-MIT e `cua-perception` não é MIT); nada testado.

Regras desta fase (da M5):
- O Agent Desktop roda em processo separado; o app o chama com argumentos, nunca com texto concatenado em shell.
- Só age em aplicativos da lista autorizada pelo proprietário.
- Os testes usam aplicativos de teste (Bloco de Notas, Calculadora), não dados reais.

### M5.1 — Adaptador e diagnóstico

- [x] Localizar o Agent Desktop instalado, ler a versão e relatar "ausente" sem travar.
- [x] Testar: executável ausente, versão incompatível, saída inválida, código de saída diferente de zero.
- Checkpoint M5.1: Settings mostra instalado/ausente; nenhuma ação é tentada quando ausente. Código e testes feitos; conferir na tela real (CP15).

### M5.2 — Ler janelas e elementos (risco baixo)

- [x] Listar janelas e os elementos acessíveis de uma janela.
- [x] Não incluir no registro o texto lido da tela.
- Checkpoint M5.2: o Mochi descreve os controles do Bloco de Notas. Código e testes feitos; o teste real com o Bloco de Notas é do dono (CP15).

### M5.3 — Lista de aplicativos autorizados

- [x] Settings: o proprietário escolhe em quais aplicativos o Mochi pode clicar e digitar.
- [x] Aplicativo fora da lista: recusa com explicação.
- Checkpoint M5.3: lista vazia por padrão; nada é clicado fora dela. Lista vazia e recusa testadas; a página é "Controle do PC" nos Ajustes.

### M5.4 — Clicar e digitar (risco médio)

- [ ] Clique e digitação em elemento identificado, somente em aplicativo autorizado.
- [ ] Ler a tela de novo depois da ação e confirmar o efeito.
- [ ] (Understudy) O resultado distingue "ação enviada", "efeito confirmado", "elemento não encontrado" e "timeout"; só "efeito confirmado" conta como sucesso.
- Checkpoint M5.4: digitar um texto no Bloco de Notas e confirmar que ele está lá.

### M5.5 — Robustez

- [ ] Reler a janela antes de cada ação; identificador que mudou não é reutilizado.
- [ ] Tratar perda de foco, janela minimizada, interface lenta e timeout.
- [ ] (Understudy) Esperar por uma condição na tela exige duas leituras seguidas iguais antes de declarar "apareceu" ou "não apareceu".
- [ ] (Understudy) Duas falhas seguidas na mesma via (acessibilidade ou web): parar de repetir a mesma chamada e avisar o cérebro para trocar de via ou relatar a falha. Um sucesso zera a contagem.
- [ ] Controle sem acessibilidade: responder "não consigo ver este controle", sem adivinhar posição.
- Checkpoint M5.5: cada um desses casos termina em sucesso verificado ou em erro claro.

### M5.6 — Tarefas de várias etapas

- [ ] Executar uma sequência de passos, observando o estado depois de cada um.
- [ ] Botão de parar interrompe entre passos; a ilha mostra o passo atual.
- [ ] Um passo que falha encerra a sequência.
- [ ] (Understudy) Só uma sequência por vez controla mouse e teclado; um segundo pedido (chat, voz ou celular) é recusado com explicação enquanto a primeira roda.
- Checkpoint M5.6: sequência de 4 passos concluída, e outra interrompida no meio sem passo extra.

### M5.7 — Bloqueios de segurança

- [ ] Recusar: campo de senha, diálogo de credenciais, janela de elevação (UAC) e janela de administrador.
- [ ] Recusar digitar conteúdo do cofre de segredos em qualquer campo.
- Checkpoint M5.7: teste por caso; a recusa aparece com o motivo.

### M5.8 — Fechamento

- [ ] Rodar 5 cenários em aplicativos de teste, com registro, interrupção e autorização.
- [ ] Atualizar `windows/README.md` e o Estado no índice.
- Checkpoint M5: 5 cenários repetíveis; nenhum clique fora da lista autorizada.
