> **Arquivado em 2026-12-07.** Registro do que foi feito nesta etapa (roteiros e evidências). O que ainda falta dela está no [roadmap](../../../ROADMAP-FORK.md), o único lugar com pendências.

# J4 — Agenda unificada e plano do dia

**Estado:** Publicada na 0.7.47; CP4 aguarda o teste real do dono. Spec: [2026-12-05-j4-agenda-plano.md](../../../superpowers/specs/2026-12-05-j4-agenda-plano.md). **Checkpoint:** CP4. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** o dono vê o dia e a semana com Google Agenda, Cal.com e (a partir da J5) o Orbit juntos; compromissos combinados em conversas e e-mails viram propostas de evento; e o Lumen propõe um plano do dia com as tarefas do kanban.

**Pré-requisito:** J3 publicada.

## Subfases
- [x] **J4.1** Visão de dia e semana juntando Google Agenda (`google.rs`) e Cal.com (`calcom/`), com o fuso de cada evento; ponto de extensão para a agenda do Orbit (J5). (D32)
- [x] **J4.2** "Reunião terça 15h" num WhatsApp ou e-mail vira cartão de proposta de evento; um clique cria pelo fluxo da L7; data ou hora ambígua nunca é gravada. (D32)
- [x] **J4.3** Evento com convidados continua pedindo clique toda vez (regra do fork).
- [x] **J4.4** "Planejar o dia": encaixa os cartões A fazer nos horários livres e propõe; o dono ajusta e aceita; nada vai para a agenda sem aceitar. (D32)
- [x] **J4.5** Bloqueios criados sozinho ficam de fora (para depois, D32).
- [x] **J4.6** No Anotador, frase com data e hora claras ("reunião com o contador dia 3 às 14h") ganha "Virar evento", que abre o mesmo cartão da J4.2 já preenchido; ambígua fica para o dono. (L-SP4 do [parqueado](../../decisoes/parqueado.md), D35)

## Aceite (CP4)
- [x] Testes da extração de data: explícita, ambígua ("sexta" sem semana clara), ausente e com fuso diferente.
- [x] Plano do dia com agenda sintética não sobrepõe eventos e respeita o horário de silêncio (D25).
- [x] Nenhum evento criado sem clique. Evento com convidados pede o clique toda vez.
- [ ] Real: o dono cria ao menos um evento a partir de uma conversa e um a partir de uma nota do Anotador, e usa o plano do dia uma vez. Fica aberto até o relato.

## Evidência do código (04/12 a 05/12/2026)
- `cargo test --lib`: 1282 passaram, 0 falharam; `npm test`: 887 passaram; `npx tsc --noEmit` limpo; `node scripts/gen-strings.mjs --check` em dia.
- Extração, fontes, plano e criação com criador falso: testes em `windows/src-tauri/src/agenda/*.rs`. Tela e cartão: `windows/tests/agenda.test.mjs`.
- Silêncio: constante `plano::QUIET` (22h às 7h) porque ainda não há configuração (ver a spec).
- Ponto de extensão do Orbit (J5): `AgendaSource` em `agenda/fontes.rs`, lista em `agenda::sources()`.
