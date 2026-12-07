# A ilha mostra quem trabalha

## Problema

Quando um agente de código (Antigravity, Claude Code, Codex e outros) começa a trabalhar, a ilha compacta continua na pílula em foco, por exemplo "WhatsApp · 19 novas", e o agente aparece só como um personagem pequeno ao lado. O dono escolheu: a ilha mostra quem trabalha.

## Comportamento

Quando chega `SessionStart`, `UserPromptSubmit` ou `PreToolUse` (perguntas incluídas) para a pílula de um agente, a ilha passa o foco para ela (`State.setFocus`). Não muda a view, não abre a ilha e não muda nada visual: revelar a ilha compacta continua como antes.

O foco não muda quando:

- a pílula em foco é outro agente trabalhando (estado diferente de `idle` e `finished`, fonte diferente de `n8n`): não se rouba de um agente ativo;
- há cartão de permissão ou pergunta na tela (`pendingApproval`), ou um foco emprestado por um cartão (`focusBeforeApproval`): o cartão continua devolvendo o foco como hoje;
- a ilha está pausada (o início do tratador já ignora o evento).

Ao terminar (`Stop`, `SessionEnd`) o foco não volta sozinho.

## Fora do escopo

Eventos de término, alertas de outras pílulas (`alertsFromAllPills`) e qualquer mudança de visual.
