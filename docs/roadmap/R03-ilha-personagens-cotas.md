# R03 — Ilha, personagens e cotas

**Estado:** Em andamento. **Checkpoint:** CP-R03. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** a ilha grande, os personagens, as cotas e a pílula funcionam como nos mockups e no uso real.
**Pré-requisito:** o app instalado nas versões indicadas em cada item (0.7.25 a 0.8.17; a ilha grande desde a 0.7.48).

## Checklist

### Ilha e pílula

- [ ] **Barra lateral por função (0.7.62):** os itens estão em Meu dia, E-mail, Voz e ditado, Automação, Agentes e conexões e Ilha; conferir no uso se cada coisa está onde você procura. [Spec](../superpowers/specs/2026-12-09-barra-lateral.md) `teste do dono`
- [ ] **Status do Lumen na ilha (0.8.16)** `teste do dono`
- [ ] **Esperando você (0.8.16)** `teste do dono`
- [ ] **Esperando você com recuperação (0.8.17)** `teste do dono`
- [ ] **Ilha grande (0.7.48):** a própria ilha cresce; reabrir em menos de 600 ms não a deixa pequena; abas Conversas, E-mails e Agentes; personagens novos e ações ociosas; limite do GitHub no atualizador e QR no Hub. [Roteiro](../arquivadas/etapas/ajudante/J9-resumo-vigias.md) `teste do dono`
- [ ] **Ilha grande nos mockups (na `main` depois do PR `feat/ilha-grande-mockups`, PR #136):** em 1920 × 1080 e com 125 % e 150 % de escala do Windows, a ilha grande ocupa cerca de 70 % × 63 % da área de trabalho, colada ao topo; abre sempre em Conversas; Agentes mostra só a etiqueta escrita do estado (e "Perguntou algo" quando cabe), a hora de cada passo e "Concluída às HH:MM" para sessões que terminaram com o Lumen aberto; o detalhe de Agentes rola e o **Abrir** fica alcançável. Conferir também com a barra de tarefas no topo ou na lateral e com dois monitores. [Spec](../superpowers/specs/2026-12-11-ilha-grande-mockups.md) `teste do dono`
- [ ] **Topo compacto da ilha grande (código na `main`, PR #153):** os contadores viraram números nas abas, o compromisso e o clima ficam numa linha e o personagem encolheu; o topo caiu de 146 px para 96 px. Conferir no Windows em 1280 × 720 e 1920 × 1080 que as cinco abas cabem sem encostar nas pílulas. O chat dentro do painel e a aba Quadro estão na `main` (PR #156): conferir no Windows o chat por cima do corpo (Esc fecha o chat e depois o painel) e o "Mover para…" da aba Quadro com o quadro real. `teste do dono`
- [ ] **Avisos progressivos de cota (0.7.25):** avisos de 50, 40, 30, 20 e 10 % restantes (5h e semana) para Claude, Codex e Antigravity; o clique no Toast abre o card certo; o toggle em Configurações → Uso do plano. `teste do dono`

### Personagens e cotas

- [ ] **Personagens trabalhando (0.7.26):** com a principal em Claude Desktop, rodar o Claude Code no Orca e ver o personagem trabalhando; com várias sessões, uma terminar não para o personagem; com a pílula do Orca ativa, a sessão do Orca aparece nela. `teste do dono`
- [ ] **Cotas do Codex e do Antigravity (0.7.28):** as pílulas mostram 5h e semana preenchidos. `teste do dono`
- [ ] **Alertas de cota depois de um aviso comum (0.7.29):** com dois alertas na fila, salvar uma nota no meio do primeiro; o segundo aparece quando "Nota salva" some. `teste do dono`
- [ ] **Cotas do Antigravity por grupo (0.7.38):** percentuais e horários de renovação do cartão, com uma leitura recente de `agy /usage`. `teste do dono`

### Música

- [ ] **Player de música de qualquer app e perfis por app** (código na `main`, PR #116 `feat/musica-perfis`; sem validação real). Teste real no Windows: (1) ligar a pílula "Player de música" e ver capa, título, tocar/pausar/próxima/anterior e progresso com YouTube no navegador, Apple Music e VLC; (2) ligar "Mostrar letra" e ver a linha acompanhar a música (a rede só é usada com ele ligado, só para a LRCLIB); (3) em Configurações → Geral → Perfis por app, escolher um app aberto, ver "Esconder a ilha" sumir com a ilha enquanto ele está na frente e "Só avisos importantes" segurar o que abre sozinho, com pedido de permissão aparecendo sempre; (4) ligar "Segurar Ctrl+Alt para clicar através da ilha" e clicar atrás da ilha com as teclas apertadas, sem estragar o ditado nem o Shift direito. `teste do dono`

## Checkpoint CP-R03

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| Ilha grande ocupa cerca de 70 % × 63 % da tela em 1920 × 1080 com 125 % e 150 % de escala e abre em Conversas | PENDENTE | |
| Topo compacto cabe com as cinco abas em 1280 × 720 e 1920 × 1080, sem encostar nas pílulas | PENDENTE | |
| "Esperando você" e o status do Lumen aparecem na ilha, e a recuperação funciona | PENDENTE | |
| Cotas: avisos de 50 a 10 % e as pílulas de Codex e Antigravity mostram 5h e semana | PENDENTE | |
| Player de música: capa, controles e letra funcionam com YouTube, Apple Music e VLC; perfis por app funcionam | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
