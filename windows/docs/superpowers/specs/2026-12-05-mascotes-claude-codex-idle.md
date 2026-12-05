# Spec — Claude, Codex e ações ociosas

## Escopo
Somente `windows/`. Atualizar os renderers Canvas já associados a `claude`, `claude-desktop` e `codex`, sem mudar IDs, mapa, cores de outros agentes ou telas existentes. Adicionar ações ociosas no `CompassEngine`, ativas apenas em `idle` e `finished`, dirigidas por `update(dt)`.

## Comportamento
- Claude: folha/documento claro rechonchudo, canto/fitinha móvel, rosto bebê com blush; Claude Desktop mantém terracota.
- Codex: mascote teal arredondado, base larga, pequenos pés/braços, detalhe terminal `>_` com cursor; rosto bebê com blush.
- Mini: apenas silhueta e rosto; detalhes internos omitidos.
- Idle: escolha aleatória ponderada entre ações expressivas sem repetição consecutiva; favoritos Claude (leitura) e Codex (compilação). Ações expõem disparo manual para a página dev.
- Movimento reduzido: expressão e piscada sem deslocamento, partículas ou squash.
- Sem timers externos. Ocultação pausa `update` como hoje; sem atividade ociosa contínua que impeça repouso da ilha.

## Implementação e aceite
1. Ajustar layout facial e desenho Claude; validar Canvas normal/mini e capturar antes/depois.
2. Ajustar desenho Codex, mantendo a identidade teal; validar e capturar.
3. Acrescentar agenda/action envelopes idle, demos manuais e testes determinísticos; validar estados não elegíveis e movimento reduzido.
4. Página temporária Windows com Claude, Claude Desktop e Codex em 96 e 22 px e botões por ação.
5. `npm run build` e `npm test` em `windows/`; commits separados; PR para `origin`.

## Riscos e rollback
Risco: acúmulo visual ou atividade no modo mini. Controlado por escala, limites de partículas, ações raras e execução apenas dentro do loop atual. Reverter separadamente os três commits.
