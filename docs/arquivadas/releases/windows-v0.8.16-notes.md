# Lumen para Windows 0.8.16

Esta versão leva as mudanças integradas na `main` depois da tag `windows-v0.8.15`. O assistente proativo segue em teste.

Baixe `Lumen-Windows-0.8.16.msi` ou `Lumen-Windows-0.8.16-setup.exe` e execute. O instalador não tem assinatura digital; o Windows SmartScreen pode exibir um aviso. Nesse caso, clique em **Mais informações** e depois em **Executar assim mesmo**.

## Agente por voz
- **#588** — botão na pílula para falar com o agente do PC e com a navegação web, sem precisar de tecla. O ✓ termina e envia o pedido; o ✕ cancela. Funciona também com o atalho desligado.
- **#538** — fila de injeção entre passos no loop do chat.

## Navegação web e apps
- **#578** — a trava de risco alto passa a valer também para controles clicáveis que não são botões; Pagar e Enviar são exemplos de ações de risco alto.
- **#541** — mensagens de erro em pt-BR, com um normalizador compartilhado no frontend.

## Esperando você e avisos
- **#586** — modelo único de ação preparada e a fila "Esperando você", que mostra o que espera a sua decisão, na seção dos Avisos.
- **#590** — a seção "Esperando você" entra na busca dos Avisos.
- **#577** — horário de silêncio do assistente proativo consolidado e editor único das propostas de rotina.
- **#583** — o assistente proativo conecta observação, missões, broker, executor e política de delegação.

## Rotinas e delegação
- **#556** — composição por frase, com pré-preenchimento e Desfazer na mesma linha.
- **#537** — modo "Só planejar" na delegação e no lançador: o agente monta o plano e não executa.
- **#580** — o filtro do chat passa a ser uma lista explícita, com as capacidades de cada rotina.

## E-mail
- **#555** — regras de e-mail escritas em português viram regras, com caminho alternativo se a conversão falhar e inspetor de revisão.

## Notas
- **#540** — vínculos manuais entre notas e painel Conexões, com as notas que apontam para cada uma.

## Vigia e pauta
- **#529** — simulação somente leitura de 7 dias antes de salvar um vigia.
- **#582** — cobrança de e-mails pessoais e de WhatsApp unificada na pauta do dia e no resumo.
- **#520** — o ciclo e o resumo do dia do vigia rodam com concorrência limitada.
- **#517** e **#510** — ajustes de layout da Pauta de hoje no Meu dia.

## Ilha e Meu dia
- **#554** — status de execução do Lumen na Ilha Flutuante.
- **#528** — Meu dia clicável, com estados de tarefa explícitos.
- **#512** e **#515** — overlays da ilha com coordenação única de posição, fixação e foco; o botão de parar a observação entra na área de clique.

## Memória
- **#585** — captura explícita de memória, recall com cache e edição no Hub.

## Hub: acessibilidade, contraste e desempenho
- **#477** e **#525** — contraste do Hub, da ilha e do painel ajustado por tokens, com testes de contraste.
- **#531**, **#526**, **#479** e **#513** — foco e semântica de editores inline, avisos de campo e menus estreitos da barra lateral.
- **#584**, **#483**, **#481** e **#527** — contadores da barra lateral do Hub mais leves, idioma separado por janela, persistência do histórico da área de transferência em segundo plano e cache de cotas.
- **#573**, **#568** e **#570** — gravador de atalhos com ciclo de vida e acessibilidade corrigidos.

## Validação
Testes sintéticos locais e CI. Teste real: **NOT_RUN**.
