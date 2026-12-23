# R16 — Celular, Orbit, fotos e silenciar WhatsApp

**Estado:** Em andamento. **Checkpoint:** CP-R16. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** a placa e o Orbit mostram o estado do Lumen fora de casa, as fotos das tarefas viajam e o WhatsApp pode ser silenciado.
**Pré-requisito:** o contrato v1.1 da Segunda Mente (fotos) e a placa ligada ao relay (ponte do Orbit).

## Checklist

- [ ] **L6.5, fotos nas tarefas** (pedido de 2026-11-16). Na Segunda Mente as tarefas têm fotos (`attachments`, refs `fs://`) que ficam só no celular e não entram no envelope `task` v1. Depende do contrato v1.1 da Segunda Mente; o checkpoint é definido na spec, junto com o contrato. `código`
  - [ ] Definir no contrato v1.1 (`segundamente/docs/lumen/CONTRATO-SYNC.md` §9) como a foto viaja: mensagem própria em pedaços, por causa do teto de 64 KiB por mensagem e dos 16 MiB por sala. `código`
  - [ ] Mostrar as fotos no inspetor de Tarefas do Lumen. `código`
  - [ ] Preservar anexos que o outro lado ainda não conhece. `código`
- [ ] **Ponte do Orbit com a placa pelo relay** (pedido de 2026-12-09; [decisões](../questionario/2026-12-09-ponte-relay-orbit.md), [spec](../superpowers/specs/2026-12-09-ponte-relay-orbit.md)). Código na branch `feat/ponte-relay-orbit`, sem validação real. Teste real: salvar os quatro campos em Configurações → Ponte do Orbit com a placa, ver a placa fora da rede de casa mostrar o Orbit "Atualizado" e concluir uma tarefa na placa aparecer no Orbit. `teste do dono`
- [ ] **Silenciar o WhatsApp, pessoas e grupos** (pedido de 2026-12-11; [spec](../superpowers/specs/2026-12-11-whatsapp-silenciar.md), [plano](../superpowers/plans/2026-12-11-whatsapp-silenciar.md)). Código na `main` (merge #139, `3e238f17`; veio da branch `feat/whatsapp-silenciar`), sem validação real. Teste real: (1) Ajustes → WhatsApp → "1 hora", chegar mensagem e nada aparecer na ilha, e "Reativar agora" trazer a pílula de volta; (2) silenciar uma pessoa pela lista dos Ajustes e outra pelo botão na conversa aberta (ilha e painel), e as mensagens delas não aparecerem mais; (3) um silêncio por tempo acabar sozinho e a pílula voltar sem mensagem nova. `teste do dono`

## Checkpoint CP-R16

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| Ponte do Orbit: a placa fora da rede de casa mostra o Orbit "Atualizado", e a tarefa concluída aparece no Orbit | PENDENTE | |
| Silenciar 1 hora: nenhuma mensagem aparece na ilha, e "Reativar agora" traz a pílula de volta | PENDENTE | |
| Silenciar pessoa e grupo: as mensagens deles somem da ilha e do painel | PENDENTE | |
| Silêncio por tempo acaba sozinho e a pílula volta sem mensagem nova | PENDENTE | |
| Fotos: as fotos da tarefa viajam pelo contrato v1.1 e aparecem no inspetor de Tarefas | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
