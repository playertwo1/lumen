# AV9 · Parar, revisar e verificar como no DeskDive

[Roadmap](../../../ROADMAP-FORK.md#voz-arara-e-deskdive) · [Referências e critérios comuns](README.md) · Depende de [AV8](AV8.md) · Planejada

Pontos de entrada em `windows/src-tauri/src` (Rust) e `windows/src` (TypeScript) — computer_use/acao.rs, leitura.rs, bloqueio.rs, esc.rs, resultado.rs e adaptador.rs.

## AV9.1

Inspirar-se em control/gate.rs e owner/review.rs. Vincular plano ao turno, alvo, observação e validade. Reler antes e depois de cada ação. Máximo atual de oito passos por aprovação. Interromper em falha, repetição, foco novo ou cena vencida. Nunca clicar às cegas.

## AV9.2

Estado visível Ouvindo → Planejando → Revisar → Executando → Verificado ou Pausado. Movimento físico acima do limiar ou tecla física pausa e solta entradas. Esc e Parar interrompem imediatamente, mantendo o Esc único do Lumen. Retomar só após reler e revalidar.

## AV9.3

Cobrir caminhos com cartão e com dispensa de acao.rs sem ampliar permissões. Preservar risco fixo, bloqueios e cliques existentes. Confirmação local não pode vir de voz, automação ou MCP. Sem shell. Senhas, cofre, elevação e transações bloqueados. Visão opcional só com consentimento e recorte autorizado, ocultar o painel, sem persistir telas. Não habilitar servidor MCP ou provedor novo.

## Critério de aceite

Adaptar control_suite e verify_suite com desktop falso. Testar movimento físico versus sintético, aprovação expirada, alvo trocado, captura negada, botão sem efeito e cancelamento durante espera. No Windows provar leitura final do valor e nenhuma ação após interrupção.

Registrar separadamente o teste automatizado e o resultado no aplicativo instalado. Atualizar a caixa somente no roadmap.

## Referências de interface

[Controle do PC](telas/pc.png) · [Navegação web](telas/web.png) · [Autorizar um aplicativo](telas/permissao.png) · [Pedir ao Lumen](telas/revisao.png) · [Controle pausado](telas/pausa.png) · [Controle pela ilha](telas/intervencao.png)
