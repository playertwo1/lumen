# Spec — Claude, Codex e ações ociosas

## Escopo
Somente `windows/`. Atualizar os renderers Canvas já associados a `claude`, `claude-desktop`, `codex` e `antigravity`, sem mudar IDs, mapa, cores de outros agentes ou telas existentes. Integrar o `CompassEngine` à ilha e às pílulas/grade mini. Adicionar ações ociosas no `CompassEngine`, ativas apenas em `idle` e `finished`, dirigidas por `update(dt)`.

## Comportamento
- Claude: criatura-documento clara, canto dobrado e marcador em forma de broto que balança; linhas e caret de escrita durante `working`, assinatura de conclusão; rosto bebê com blush. Claude Desktop mantém terracota.
- Codex: mascote teal com corpo robótico, antenas assimétricas, pés/braços pequenos e visor terminal `>_`; digita em `working`, ergue os braços em `finished`; rosto bebê com blush.
- Antigravity: criatura-cometa flutuante magenta/coral/azul, silhueta orgânica sem formar o logo, com pedras orbitais que mudam ritmo em idle, thinking, working e finished.
- `idle`, `working` e `finished` têm squash & stretch específico, preservando os onze estados existentes e sem alterar o desenho dos outros agentes.
- Mini: apenas silhueta e rosto; detalhes internos omitidos.
- Idle: escolha aleatória ponderada entre ações expressivas sem repetição consecutiva; favoritos Claude (leitura) e Codex (compilação). Ações expõem disparo manual para a página dev.
- Movimento reduzido: expressão e piscada sem deslocamento, partículas ou squash.
- Sem timers externos. Ocultação pausa `update` como hoje; sem atividade ociosa contínua que impeça repouso da ilha.

## Implementação e aceite
1. Ajustar layout facial e desenho Claude; validar Canvas normal/mini e capturar antes/depois.
2. Ajustar desenho Codex, mantendo a identidade teal; validar e capturar.
3. Acrescentar agenda/action envelopes idle, demos manuais e testes determinísticos; validar estados não elegíveis e movimento reduzido.
4. Página temporária Windows com Claude, Claude Desktop, Codex e Antigravity em 96 e 22 px, botões por estado e ação.
5. `npm run build` e `npm test` em `windows/`; confirmar a integração no renderer da ilha e dos mini bots; commits separados; PR para `origin`.

## Riscos e rollback
Risco: acúmulo visual ou atividade no modo mini. Controlado por escala, limites de partículas, ações raras e execução apenas dentro do loop atual. Reverter separadamente os três commits.
