# AV8 · Usar a voz dentro do Lumen e em outros apps

[Roadmap](../../../ROADMAP-FORK.md#voz-arara-e-deskdive) · [Referências e critérios comuns](README.md) · Depende de [AV7](AV7.md) · Planejada

Pontos de entrada em `windows/src-tauri/src` (Rust) e `windows/src` (TypeScript) — flow/agente.rs, voice/command.rs, voice/via_chat.rs, computer_use/autorizacao.rs.

## AV8.1

Revalidar CP-A/B/C sem duplicar atalhos. Mostrar Ditar, Pedir ao Lumen e Navegar como destinos explícitos. Uma captura por vez. Texto provisório nunca dispara ferramenta. Preservar comando curto por regras e rotear pedido composto pelo chat PC.

## AV8.2

Começar com “abra o Anotador”, “procure a nota Pauta” e “mostre minhas tarefas de hoje”. Usar API interna declarada. Para “crie uma tarefa amanhã”, mostrar interpretação e esclarecer horário ou alvo ambíguo antes de gravar.

## AV8.3

Para app externo autorizado, resolver app e janela, ler controles por acessibilidade e apresentar plano curto. Exemplo “abra o Bloco de Notas e escreva a pauta”. Exibir destino, passo, cancelar e resultado. Se houver duas janelas, perguntar qual.

## Ampliação de 20/12/2026

[Arquitetura, restrições e testes comuns](motores.md) · Executar na ordem abaixo. Cada passo depende do aceite anterior da fase, salvo as duas provas independentes de AV10. Registrar progresso no roadmap. Cenários reais pendentes.

## AV8.4

**Modo de assistência · M** · [Abrir na galeria](galeria.html#av8-4)

1. Depois de escolher Pedir ou Navegar, separar finalidade do pedido e modo de assistência. Oferecer Automático, Mostrar, Simular, Executar e Segundo plano.
2. Explicar efeitos antes de gravar preferência. Automático prioriza API interna, navegador autorizado, acessibilidade e visão consentida. Ditar continua literal.

**Aceite AV8.4.** Dizer “abra o Anotador” em Ditar e em Pedir. Mudar de Mostrar para Executar exige novo plano e nova avaliação de risco.

![Como posso ajudar? — Mostrar ou simular · Ensinar onde clicar ou apresentar o plano · Sem alterações](telas/av8-4.png)

## AV8.5

**Simulação de tarefas · M** · [Abrir na galeria](galeria.html#av8-5)

1. Converter o pedido final em plano legível com alvos, quantidades, riscos e efeitos previstos. Usar dados fictícios no primeiro uso e só leituras autorizadas na prévia real.
2. Desabilitar a via de escrita durante toda a simulação. Ao pedir execução, obter nova observação e autorizações, sem reaproveitar a prévia como aprovação.

**Aceite AV8.5.** Simular organização de arquivos com conflito de nomes. Conferir zero gravações, cliques, envios ou mudanças de foco e recusar plano vencido.

![Simulação de organização — Imagens · 12 arquivos seriam movidos · 12 itens](telas/av8-5.png)

## AV8.6

**Guia visual · G** · [Abrir na galeria](galeria.html#av8-6)

1. Resolver o controle por acessibilidade e projetar uma seta e um contorno fora da área clicável. Narrar a instrução pelo Narrador.
2. Avançar após observar a ação humana. Reposicionar ao mudar DPI, ocultar se a janela sair de vista e oferecer passos em texto se o alvo desaparecer.

**Aceite AV8.6.** Guiar a troca de preferência em dois monitores. Conferir zero eventos de entrada sintetizados, inclusive ao pressionar Enter no guia.

![Escolha o aplicativo padrão — Aplicativos padrão · Selecione a opção indicada · Agora](telas/av8-6.png)

## AV8.7

**Conversa durante a tarefa · G** · [Abrir na galeria](galeria.html#av8-7)

1. Associar o pedido final a um turno e manter contexto efêmero por sessão. Exibir transcrição parcial separada do passo ativo.
2. Ao detectar nova fala dirigida ao agente, suspender o próximo efeito. Planejar provisoriamente sem acionar ferramentas. Resolver silêncio ou falha do microfone em pausa.

**Aceite AV8.7.** Intercalar “procure telas AMOLED” com “só quadradas” durante uma consulta lenta. Descartar resposta tardia do plano anterior e não repetir a consulta original.

![Ouvindo uma continuação — Nova fala · Só as que tenham tela quadrada… · Provisória](telas/av8-7.png)

## AV8.8

**Correção de intenção · M** · [Abrir na galeria](galeria.html#av8-8)

1. Classificar continuação, substituição, redução de escopo e troca de alvo. Mostrar o que já ocorreu e o que mudará.
2. Invalidar passos pendentes e aprovações anteriores. Perguntar quando “volta” puder significar navegar ou desfazer uma alteração. Nunca desfazer implicitamente.

**Aceite AV8.8.** Injetar “não é essa janela” e “só a primeira parte”. Confirmar que nenhum passo removido ocorre e que a nova janela precisa ser escolhida.

![Qual janela você quis dizer? — Pauta de hoje · Janela de exemplo 1 · Escolher](telas/av8-8.png)

## AV8.9

**Interrupção por voz · M** · [Abrir na galeria](galeria.html#av8-9)

1. Reconhecer “para”, “espera” e “deixa que eu termino” durante a sessão ativa. Reservar a via local de parada e manter Esc e botão sempre acessíveis.
2. Interromper efeitos e soltar entradas imediatamente. Um sinal parcial pode frear por segurança, nunca executar ou aprovar. Ignorar voz sintetizada e texto da tela.

**Aceite AV8.9.** Testar ruído, reprodução da própria resposta, microfone negado e “para” em ditado literal. Medir até cessarem os efeitos, sem esperar o provedor.

![Parei ao ouvir “para” — Teclado e mouse · Controle devolvido a você · Livres](telas/av8-9.png)

## AV8.10

**Retomada contextual · M** · [Abrir na galeria](galeria.html#av8-10)

1. Guardar em memória o último resultado comprovado e o próximo objetivo, com prazo e identidade da janela.
2. Ao ouvir “continua”, reler alvo, expiração e permissões. Apresentar diferenças e pedir novo clique quando exigido. Esquecer estado ao encerrar.

**Aceite AV8.10.** Pausar depois de criar uma nota, trocar de janela e retomar. Não recriar a nota. Após reinício ou perda de evidência, exigir reconciliação.

![Continuar de onde paramos? — Nota · A janela mudou durante a pausa · Revisar alvo](telas/av8-10.png)

## Critério de aceite

Mesmo enunciado em Ditar escreve literalmente e em Pedir chama a ferramenta certa. Testar sem microfone, pausa geral, permissão negada, app fechado, fala interrompida, pedido ambíguo e texto de tela que tenta virar instrução.

Registrar separadamente o teste automatizado e o resultado no aplicativo instalado. Atualizar a caixa somente no roadmap.

Preservar o Modo Comando automático da 0.9.0 para seleção e os destinos da [AV4](AV4.md). Testar a mesma frase com seleção, sem seleção, no agente e na web.

## Referências de interface

[Atalhos e sons](telas/atalhos.png) · [Uma pílula, quatro contextos](telas/variantes.png) · [A pílula no dia a dia](telas/compacta.png) · [Ditar ideia](telas/notas.png) · [Controle do PC](telas/pc.png) · [Navegação web](telas/web.png) · [Autorizar um aplicativo](telas/permissao.png) · [Pedir ao Lumen](telas/revisao.png) · [Controle pela ilha](telas/intervencao.png)
