# AV9 · Parar, revisar e verificar como no DeskDive

[Roadmap](../../../ROADMAP-FORK.md#voz-arara-e-deskdive) · [Referências e critérios comuns](README.md) · Depende de [AV8](AV8.md) · Planejada

Pontos de entrada em `windows/src-tauri/src` (Rust) e `windows/src` (TypeScript) — computer_use/acao.rs, leitura.rs, bloqueio.rs, esc.rs, resultado.rs e adaptador.rs.

## AV9.1

Inspirar-se em control/gate.rs e owner/review.rs. Vincular plano ao turno, alvo, observação e validade. Reler antes e depois de cada ação. Máximo atual de oito passos por aprovação. Interromper em falha, repetição, foco novo ou cena vencida. Nunca clicar às cegas.

## AV9.2

Estado visível Ouvindo → Planejando → Revisar → Executando → Verificado ou Pausado. Movimento físico acima do limiar ou tecla física pausa e solta entradas. Esc e Parar interrompem imediatamente, mantendo o Esc único do Lumen. Retomar só após reler e revalidar.

## AV9.3

Cobrir caminhos com cartão e com dispensa de acao.rs sem ampliar permissões. Preservar risco fixo, bloqueios e cliques existentes. Confirmação local não pode vir de voz, automação ou MCP. Sem shell. Senhas, cofre, elevação e transações bloqueados. Visão opcional só com consentimento e recorte autorizado, ocultar o painel, sem persistir telas. Não habilitar servidor MCP ou provedor novo.

## Ampliação de 20/12/2026

[Arquitetura, restrições e testes comuns](motores.md) · Executar na ordem abaixo. Cada passo depende do aceite anterior da fase, salvo as duas provas independentes de AV10. Registrar progresso no roadmap. Cenários reais pendentes.

## AV9.4

**Escopo de captura e controle · G** · [Abrir na galeria](galeria.html#av9-4)

1. Separar permissão de observar e agir. Oferecer só Lumen, janela, aplicativo, aba autorizada e tela inteira com consentimento explícito. Bloqueios prevalecem.
2. Vincular janela ao processo, início da instância e identificador da janela. Recortar antes de compartilhar, ocultar painel e mostrar destinatário antes do primeiro quadro.

**Aceite AV9.4.** Trocar processo mantendo título, sobrepor janela privada e negar captura. Recusar escopo ambíguo, sem ampliar para tela inteira nem guardar imagens.

![O que o Lumen pode ver? — Aplicativo inteiro · Outras janelas continuam privadas · Desligado](telas/av9-4.png)

## AV9.5

**Execução em segundo plano · G** · [Abrir na galeria](galeria.html#av9-5)

1. Preferir API ou padrão UI Automation dirigido ao controle vinculado. Declarar suporte por ação e confirmar que o foco externo permanece intacto.
2. Se o aplicativo exigir primeiro plano, interromper antes da entrada. Oferecer mudança de modo com clique, sem enviar tecla global nem mover o ponteiro.

**Aceite AV9.5.** Digitar em A enquanto o agente atualiza B. Verificar foco, cursor, conteúdo de A e efeito em B. Atalho incompatível deve pausar.

![O aplicativo precisa de foco — Destino · Navegador autorizado · Em espera](telas/av9-5.png)

## AV9.6

**Indicador do próximo alvo · M** · [Abrir na galeria](galeria.html#av9-6)

1. Mostrar alvo, verbo e posição no plano antes do efeito. Alinhar contorno ao elemento real, mantendo controles e cursor livres.
2. Recalcular ao rolar ou trocar monitor. Remover indicador em pausa, perda do alvo ou fim. Fornecer texto equivalente e opção sem animação.

**Aceite AV9.6.** Mover o botão durante a indicação. Exigir nova leitura sem clicar na posição antiga. Confirmar que o indicador não aparece no quadro enviado.

![Próxima ação na janela — Abrir detalhes · Botão identificado na página · 2 de 3](telas/av9-6.png)

## AV9.7

**Verificação independente · G** · [Abrir na galeria](galeria.html#av9-7)

1. Definir antes da ação qual evidência comprova sucesso, como valor lido, item criado ou destino aberto. Observar de novo pelo Lumen.
2. Distinguir verificado, cancelado, falhou e inconclusivo. Ausência de erro, resposta do modelo e código zero isolado nunca bastam.

**Aceite AV9.7.** Simular botão sem efeito, saída zero após cancelamento e retorno atrasado. Anunciar sucesso só quando a pós-condição for observada no alvo correto.

![Não consegui confirmar — Leitura final · O valor permaneceu igual · Sem efeito](telas/av9-7.png)

## AV9.8

**Parada centralizada · G** · [Abrir na galeria](galeria.html#av9-8)

1. Unificar Esc único, botão, intervenção física e parada por voz em um cancelamento por sessão. A pausa geral também corta ferramentas e pedidos remotos.
2. Revogar autorização de entrada antes de cancelar filas, captura e adaptador. Soltar teclas e botões. Isolar processo próprio sem resposta e ignorar eventos tardios.

**Aceite AV9.8.** Cancelar durante inferência, clique e espera. Medir da entrada física ao último efeito, exigir zero novas ações após revogação e distinguir entrada sintética.

![Você assumiu o controle — Entradas pendentes · Teclas e botões liberados · Conferido](telas/av9-8.png)

## AV9.9

**Recuperação sem duplicação · G** · [Abrir na galeria](galeria.html#av9-9)

1. Associar operação, tentativa e evidência mínima em memória. Diferenciar falha antes do efeito de perda da resposta após o efeito.
2. Reconciliar pelo estado atual. Repetir somente leitura segura ou efeito comprovadamente ausente com autorização válida. Se incerto, mostrar revisão manual.

**Aceite AV9.9.** Cortar conexão após criar uma tarefa. Reabrir o destino e localizar uma única tarefa. Se a leitura falhar, não criar outra nem anunciar conclusão.

![A tarefa já existe — Leitura do destino · Uma tarefa encontrada · Verificada](telas/av9-9.png)

## Critério de aceite

Adaptar control_suite e verify_suite com desktop falso. Testar movimento físico versus sintético, aprovação expirada, alvo trocado, captura negada, botão sem efeito e cancelamento durante espera. No Windows provar leitura final do valor e nenhuma ação após interrupção.

Registrar separadamente o teste automatizado e o resultado no aplicativo instalado. Atualizar a caixa somente no roadmap.

## Referências de interface

[Controle do PC](telas/pc.png) · [Navegação web](telas/web.png) · [Autorizar um aplicativo](telas/permissao.png) · [Pedir ao Lumen](telas/revisao.png) · [Controle pausado](telas/pausa.png) · [Controle pela ilha](telas/intervencao.png)
