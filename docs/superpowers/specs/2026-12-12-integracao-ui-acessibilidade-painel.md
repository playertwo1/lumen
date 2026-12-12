# Integração de acessibilidade, painel e navegação

## Escopo

Consolidar as mudanças de acessibilidade e UI das PRs #170–#186 (exceto as PRs de outros domínios), #197, #201, #202, #204, #207, #210 e #215. A entrega inclui foco visível, tokens de tema, regiões vivas, semântica e nomes acessíveis, diálogo e tablist nativos, alvos de interação, carregamento tardio de views, atualização de idioma/título, estados do Hub, busca e tratamento de erros de conversas e e-mail.

## Contratos

- Preservar dimensões, cores, hierarquia e IDs publicados dos controles e pílulas existentes; a cascata de tokens não deve redesenhar controles.
- Teclado deve alcançar controles e regiões roláveis; foco deve permanecer visível e retornar ao disparador quando um diálogo fechar.
- Estados assíncronos relevantes devem ser anunciados sem duplicar anúncios em atualizações sem mudança.
- Views carregadas sob demanda devem manter a ordem de navegação e não aplicar resultados de carregamentos obsoletos.
- Conteúdo removido de atalhos duplicados deve continuar acessível pelas rotas já existentes. Aprovações de agentes continuam exigindo ação explícita do usuário.
- Estados de erro, vazio e onboarding não iniciam ações externas nem gravam dados sem confirmação.

## Aceite

- TypeScript, testes Windows, build e build sintético passam após a combinação das PRs.
- Testes cobrem foco/ARIA, live regions, carregamento tardio, busca e estados de erro/recuperação.
- Conferência manual com teclado e leitor de tela permanece registrada como `NOT_RUN` até execução na aplicação Windows real.

## Risco e rollback

O risco principal é a interação entre seletores CSS, shells semânticos e carregamento assíncrono. Reverter o commit de integração do grupo remove o conjunto UI sem alterar dados persistidos ou IDs publicados.
