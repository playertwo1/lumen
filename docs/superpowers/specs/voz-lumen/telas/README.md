# Voz no Lumen · Referências de interface

[Galeria](../galeria.html) · [Especificações](../README.md) · [Roadmap](../../../../ROADMAP-FORK.md#voz-arara-e-deskdive)

Estudos estáticos em 1280 × 820. O ícone é do Lumen. Aves do Arara, Copyright (c) 2026 davimatosms, [MIT](../imagens/ARARA-LICENSE.txt). Dados de teste, atalhos e resultados ilustrativos. A pílula é ampliada nas pranchas para facilitar a comparação.

## Como avaliar

- Mostrar uma ação principal por decisão. Manter voltar, cancelar e recuperar à vista. Não substituir o atalho salvo quando a nova combinação conflitar.
- Em janelas estreitas, recolher a navegação, quebrar opções em linhas e empilhar ações sem ocultar Cancelar. Com texto a 200%, permitir rolagem e preservar o foco. A prévia da arara não deve abrir o microfone.
- Anunciar mudança de fase e erros pelo leitor de tela. Preservar o teclado e os indicadores de foco. Diferenciar estados por texto além da cor. Com movimento reduzido, usar uma pose estática.
- A referência de confirmação vale para aprovações exigidas. Permissão temporária é uma proposta condicionada à política existente. Não ativar acesso por voz. Verificar tamanho real da pílula, DPI, contraste e operação assistiva na implementação.

## Telas por fluxo


### Entrada e reconhecimento

1. [Ditado](inicio.png) · AV5 AV4 — Escreva com a voz no aplicativo que estiver usando.
2. [Escolha o modelo de voz](modelo.png) · AV1 AV5 — O áudio é processado neste computador. Você pode trocar de modelo depois.
3. [Gerenciar modelos](download.png) · AV1 — O modelo atual continua funcionando durante o download.
4. [Teste seu microfone](microfone.png) · AV5 AV0 — Fale no volume que costuma usar. As barras devem acompanhar sua voz.
5. [Seu primeiro ditado](ensaio.png) · AV5 AV3 — Solte a tecla para concluir. O resultado fica neste campo de teste.
6. [Aceleração do ditado](gpu.png) · AV2 — Escolha como o modelo Whisper processa sua voz.

### Aparência e captura

7. [Pílula durante a fala](aparencia.png) · AV4 AV3 — A prévia abaixo usa uma frase de exemplo. Seu microfone está desligado.
8. [Atalhos e sons](atalhos.png) · AV5 AV8 — Escolha como iniciar, terminar e cancelar uma gravação.
9. [Da fala ao texto](fala.png) · AV3 AV4 — A mesma pílula permanece na borda. Somente o conteúdo muda.
10. [Uma pílula, quatro contextos](variantes.png) · AV4 AV8 — O destino fica explícito antes que a fala produza qualquer efeito.
11. [A pílula no dia a dia](compacta.png) · AV4 AV8 — A escolha do usuário determina quanto aparece sobre o aplicativo.
12. [Quando algo interrompe o ditado](falhas.png) · AV5a AV3 AV0 — Cada aviso explica o que aconteceu e oferece uma saída segura.
13. [Diagnóstico do ditado](diagnostico.png) · AV0 AV3 — Teste a captura e descubra por que o texto não apareceu.

### Histórico e vocabulário

14. [Histórico de ditados](historico.png) · AV6 AV5a — Salvo neste computador por 30 dias.
15. [Histórico desligado](privacidade.png) · AV6 AV5a — Novos ditados não são adicionados à lista.
16. [Dicionário](dicionario.png) · AV6 — Melhore o reconhecimento de nomes, siglas e termos técnicos.
17. [Editar trecho](trechos.png) · AV6 — Use uma frase curta para inserir um texto frequente.

### Atualizações

18. [Atualizações do ditado](atualizacoes.png) · AV7 — Gerencie os recursos do Arara integrados ao Lumen.
19. [Atualização bloqueada](integridade.png) · AV7 AV1 — O pacote baixado não passou pela verificação de integridade.

### Notas e controle por voz

20. [Ditar ideia](notas.png) · AV8 AV3 — Esta gravação cria um rascunho no Anotador.
21. [Controle do PC](pc.png) · AV8 AV9 — Use a voz para pedir ações em aplicativos autorizados.
22. [Navegação web](web.png) · AV8 AV9 — Escolha onde o Lumen pode atender aos pedidos de navegação.
23. [Autorizar um aplicativo](permissao.png) · AV8 AV9 — O pedido está pausado. Nenhuma ação foi executada.
24. [Pedir ao Lumen](revisao.png) · AV8 AV9 — Controle do PC　 /　 Bloco de Notas
25. [Controle pausado](pausa.png) · AV9 — Você moveu o mouse. O Lumen parou antes de escrever.
26. [Controle pela ilha](intervencao.png) · AV9 AV8 — O pedido continua visível mesmo com o Hub fechado.

## Revisão Impeccable · 18/12/2026

- **Critique** — avaliação visual inicial de 7/10. Faltavam contexto após a inserção, distinção entre teste e captura real e navegação por fluxo. A avaliação técnica apontou ausência de nome no link da imagem e controles de reprodução.
- **Polish** — 26 telas revistas, com [ícones Lucide](LUCIDE-LICENSE.txt), ações de recuperação e confirmação da inserção antes de recolher. O seletor da galeria agrupa os fluxos e aceita links diretos por fragmento.
- **Typeset** — Segoe UI, títulos de 36 px nas telas de 1280 px, texto de 16–18 px e contraste explícito para os estados claro e escuro. A galeria mantém acesso ao PNG no tamanho original.
- **Animate** — [simulação interativa](../pilula.html) com seis estados, expansão de 160 ms, reprodução manual, pausa e tema claro ou escuro. A cadência de 1,9 s por etapa é ilustrativa. Com movimento reduzido, a ave fica estática e as transições são instantâneas. Os quadros da canindé em quadros/ vêm da mesma revisão do Arara indicada na [especificação](../README.md).

Validação em Chrome local com 375 e 1280 px, carregamento das 26 imagens, seis estados, tema e pausa. O detector estático não substitui a validação do aplicativo instalado. Permanecem avisos de escala visual no Impeccable, entre eles tamanhos e raios específicos da pílula.
