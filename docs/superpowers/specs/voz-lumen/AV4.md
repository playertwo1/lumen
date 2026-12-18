# AV4 · Transformar a própria pílula durante a fala

[Roadmap](../../../ROADMAP-FORK.md#voz-arara-e-deskdive) · [Referências](README.md) · Depende de [AV3](AV3.md) · Planejada

**Ao falar, a pílula atual se expande no lugar e assume o visual do Arara.** A arara, o texto e as ondas formam uma única superfície. Ao terminar, ela se recolhe na mesma posição. Esta especificação prevalece sobre as pranchas anteriores quanto ao encaixe. [Estudo da transição](pilula.html) · [Quadros originais](imagens/movimento.png) · [Temas](imagens/temas.png).

## AV4.1 · Partir da versão 0.9.0

Em [main.ts](../../../../windows/src/pill/main.ts), a cápsula permanece no DOM, mas a decoração é removida e recriada. O mascote atual só aparece em listening e locked. [pill.css](../../../../windows/src/pill/pill.css) reserva 32 px ao desenho e até 340 px ao texto. [mascot.ts](../../../../windows/src/pill/mascot.ts) já oferece cinco aves em SVG próprio. [store.rs](../../../../windows/src-tauri/src/flow/store.rs) inicia sem mascote e com prévia desligada. A ausência pode ser intencional. AV0 deve distinguir esse caso de uma regressão.

Manter a janela Tauri pill, sua âncora, IDs, atalhos, arraste, área clicável e foco. Em vez de anexar mais um balão, transformar a cápsula por estado. Manter nós estáveis enquanto chegam níveis e palavras. Não recriar botões entre pressionar e soltar, reiniciar sprites nem repetir anúncios. Preservar a ilha grande, o painel aberto, a aba, a rolagem e o personagem global.

## AV4.2 · Sequência visual

| Momento | O que a pessoa vê e pode fazer |
|---|---|
| Repouso | Pílula compacta original. Nenhuma ave ou animação permanente. |
| Atalho acionado | Abrir para dentro da área útil em 160 ms propostos, mantendo fixa a borda externa. Se o microfone ainda estiver iniciando, mostrar “Preparando”. O ponto vermelho acompanha a captura real. |
| Ouvindo | Arara à esquerda, destino e estado no topo, tecla de cancelar configurada à direita, duas linhas de texto e uma única onda abaixo. Exibir o nível desde a primeira amostra, antes da primeira palavra. |
| Pausa | Bico fecha. Consolidar em branco só o trecho estabilizado, manter o restante cinza. Em silêncio prolongado indicar “Sem fala detectada”. Não apagar a frase. |
| Mãos livres (locked) | Manter o mesmo conteúdo e exibir Finalizar e Cancelar acessíveis, sem exigir segurar a tecla. |
| Transcrevendo (thinking) | Fechar o indicador de captura quando o microfone parar. Manter a última frase, trocar a onda por progresso e a ave por voo. Mostrar estimativa apenas se disponível. |
| Fim | “Colado” só após confirmação. Para nota, edição, PC ou web mostrar o resultado específico do destino. Após breve confirmação recolher ao estado anterior. Esc cancela sem colar e invalida eventos atrasados. |
| Falha | Manter “Não foi possível colar”, Copiar, Tentar novamente e Fechar. Nunca recolher antes de permitir recuperação. Se a prévia falhar, manter a captura com aviso e preservar a transcrição final. |

## AV4.3 · Dimensões e aparência

Prototipar 420 × 132 px lógicos, margem interna de 16 px, ave de 62 × 84 px em escala inteira e intervalo de 12 px. Usar a fonte, tokens de foco, contraste, movimento e alvos do Lumen. Fundo escuro da cápsula ou superfície clara do tema, cor da espécie restrita a onda, realces e estado. No claro usar grafite para confirmado e cinza legível para provisório. Conferir contraste de 4,5:1. Não depender só de cor.

[flow/pill.rs](../../../../windows/src-tauri/src/flow/pill.rs) usa janelas de 520 × 220 e 480 × 480. Verificar limites incluindo sombra, ações, escala de texto e cantos. Topo cresce para baixo, base para cima, laterais para o centro com texto horizontal. Em largura insuficiente reduzir a ave antes do texto e redistribuir botões. Recalcular área interativa sem bloquear cliques no fundo transparente. Não mover a âncora salva por causa de ajuste temporário.

## AV4.4 · Animação original

Reutilizar os IDs caninde, azul, vermelha, de_lear e maracana, mapeando de_lear para a pasta lear. Conferir licença por conjunto antes de empacotar e manter atribuição MIT. Pouso, piscar ocasional, fala_1 e fala_2 por energia real com limiar para evitar tremor, interrogação no silêncio e voo_0 a voo_5 durante processamento. Pousar na confirmação. Pré-carregar somente a ave escolhida. Se faltar quadro usar o desenho atual. Com movimento reduzido, usar pose estática e progresso textual. Encerrar timers e desenho ao ocultar.

## AV4.5 · Encaixe no Hub

Em [flowsettings.ts](../../../../windows/src/hub/pages/flowsettings.ts), agrupar os controles atuais em “Pílula durante a fala”, na página de ditado. Ordem proposta — demonstração sem microfone, estilo (Completa, Só arara, Compacta atual), Texto ao vivo na pílula, Mascote da pílula, tema (Sistema, Claro, Escuro), sons e opção de ícone da janela e bandeja. Mostrar a tecla efetiva. “Testar com minha voz” abre o ensaio local da AV5 sem colar. Manter modelos e Vulkan na seção de reconhecimento. Não duplicar ajustes de Controle do PC.

Novas instalações usam Completa, Canindé e texto ao vivo no perfil Arara. Na atualização, aplicar a nova composição a quem já usa texto ou ave, mantendo cada escolha independente. Sem mascote continua sem ave. Texto desligado não dispara inferência de prévia. Para ambos desligados oferecer “Experimentar a nova pílula” com prévia e reversão. Só arara informa que oculta o texto visual. Pílula escondida continua escondida. Para ocultar em repouso, reutilizar hide_idle com borda visível, explicando que avisos também aparecem. Edge::Hidden impede a exibição no Rust. Nenhuma janela paralela.

## AV4.6 · Convivência com os outros modos

- Ditado comum escreve no cursor. Com seleção e Modo Comando automático ativo, indicar “Editar seleção” antes da fala e manter o fluxo de edição da 0.9.0. Se desligado, ditar literalmente. Nunca confundir edição com controle do PC.
- Anotador mostra “Ditar ideia”. Agente mostra “Pedir ao Lumen” e web “Navegar”. Na AV4 preservar as rotas atuais. Na AV8 reutilizar a composição na captura, com entrega única ao destino original. Ao entrar em revisão, ceder espaço ao cartão real da AV9, sem simular sucesso nem aprovar por voz.
- Preservar a exclusão entre capturas. Não cobrir uma confirmação de segurança. Adiar avisos comuns de rotinas e vigias enquanto se fala e reapresentar só os ainda válidos. Não descartar pedidos de permissão nem prolongar sua validade. Evitar sobreposição do balão de voz e da prévia.
- Anunciar apenas mudanças de fase e acréscimos confirmados. Manter teclado, leitor de tela, foco visível e ordem dos controles. Não enviar fala para histórico de chat por ser exibida na pílula.

## Critério de aceite

Criar testes de estado e capturas sintéticas para repouso → fala → pausa → mãos livres → processamento → resultado → retorno, além de erro, Esc, foco trocado, avisos concorrentes e troca de modo. Verificar uma só cápsula, ausência de salto e cliques preservados durante atualização contínua. Cobrir as cinco aves nos dois temas e as quatro combinações de texto e mascote.

No Windows instalado conferir quatro bordas, cantos, dois monitores, 100/125/150/200%, texto ampliado, movimento reduzido, Narrador, CPU ociosa e ausência de roubo de foco. Comparar perfil novo, migrado e oculto. Reverter à Compacta sem perder configuração. Registrar resultados sintéticos e reais separadamente no roadmap.

## Referências de interface

[Ditado](telas/inicio.png) · [Pílula durante a fala](telas/aparencia.png) · [Da fala ao texto](telas/fala.png) · [Uma pílula, quatro contextos](telas/variantes.png) · [A pílula no dia a dia](telas/compacta.png)
