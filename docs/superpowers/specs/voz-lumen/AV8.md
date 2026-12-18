# AV8 · Usar a voz dentro do Lumen e em outros apps

[Roadmap](../../../ROADMAP-FORK.md#voz-arara-e-deskdive) · [Referências e critérios comuns](README.md) · Depende de [AV7](AV7.md) · Planejada

Pontos de entrada em `windows/src-tauri/src` (Rust) e `windows/src` (TypeScript) — flow/agente.rs, voice/command.rs, voice/via_chat.rs, computer_use/autorizacao.rs.

## AV8.1

Revalidar CP-A/B/C sem duplicar atalhos. Mostrar Ditar, Pedir ao Lumen e Navegar como destinos explícitos. Uma captura por vez. Texto provisório nunca dispara ferramenta. Preservar comando curto por regras e rotear pedido composto pelo chat PC.

## AV8.2

Começar com “abra o Anotador”, “procure a nota Pauta” e “mostre minhas tarefas de hoje”. Usar API interna declarada. Para “crie uma tarefa amanhã”, mostrar interpretação e esclarecer horário ou alvo ambíguo antes de gravar.

## AV8.3

Para app externo autorizado, resolver app e janela, ler controles por acessibilidade e apresentar plano curto. Exemplo “abra o Bloco de Notas e escreva a pauta”. Exibir destino, passo, cancelar e resultado. Se houver duas janelas, perguntar qual.

## Critério de aceite

Mesmo enunciado em Ditar escreve literalmente e em Pedir chama a ferramenta certa. Testar sem microfone, pausa geral, permissão negada, app fechado, fala interrompida, pedido ambíguo e texto de tela que tenta virar instrução.

Registrar separadamente o teste automatizado e o resultado no aplicativo instalado. Atualizar a caixa somente no roadmap.

Preservar o Modo Comando automático da 0.9.0 para seleção e os destinos da [AV4](AV4.md). Testar a mesma frase com seleção, sem seleção, no agente e na web.

## Referências de interface

[Atalhos e sons](telas/atalhos.png) · [Uma pílula, quatro contextos](telas/variantes.png) · [A pílula no dia a dia](telas/compacta.png) · [Ditar ideia](telas/notas.png) · [Controle do PC](telas/pc.png) · [Navegação web](telas/web.png) · [Autorizar um aplicativo](telas/permissao.png) · [Pedir ao Lumen](telas/revisao.png) · [Controle pela ilha](telas/intervencao.png)
