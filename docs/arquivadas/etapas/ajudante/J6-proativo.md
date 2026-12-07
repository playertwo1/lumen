> **Arquivado em 2026-12-07.** Registro do que foi feito nesta etapa (roteiros e evidências). O que ainda falta dela está no [roadmap](../../../ROADMAP-FORK.md), o único lugar com pendências.

# J6 — Pró-ativo: conversa esperando, promessas e sugestões

**Estado:** Publicada na 0.7.47; CP6 aguarda o teste real do dono. Spec: [2026-12-05-j6-proativo.md](../../../superpowers/specs/2026-12-05-j6-proativo.md). **Checkpoint:** CP6. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** o Lumen procura o dono sem ser chamado: avisa conversa esperando, cobra promessas tiradas das conversas e sugere o que o dono nem pensaria, na ilha e no Windows Toast, na dose combinada.

**Pré-requisito:** J5 publicada (feito).

## Subfases
- [x] **J6.1** Conversa esperando: sem resposta há mais de 4 h (ajustável por conversa) → aviso com o rascunho pronto. (D22, D27, D23)
- [x] **J6.2** Promessas: "te mando sexta", "vejo isso amanhã" ditas pelo dono viram cartão com data; no dia, lembrete com o contexto. Na J6 a promessa só gera lembrete; virar tarefa é na J10. (D22, D27)
- [x] **J6.3** Sugestões por conta própria, limitadas a WhatsApp, e-mail e agenda ("isso virou compromisso, crio?", "você responde isso toda semana"); sugestão nunca grava nada, vira cartão. (D22, D28)
- [x] **J6.4** Dose: nada entre 22h e 7h (ajustável); não urgentes agrupados a cada 2 h; só conversa esperando passa na hora. (D25)
- [x] **J6.5** Cota abaixo de 10 % nas duas assinaturas: as análises param e o Lumen avisa uma vez. (D23)
- [x] **J6.6** Avisos na ilha e no Windows Toast; o chat próprio entra na J7. (D27)
- [x] **J6.7** Os toasts da J6.6 usam o backend das notificações com Permitir/Negar da [Fase 2.1](../../pausadas/fase-2-melhorias-windows.md) (publicado em avaliação na 0.6.5). Prova sintética pronta (função pura `decide_permission` + testes); a prova real no Windows fica no CP6. O que se prova: o clique chega ao Lumen pela Shell; Permitir abre o cartão certo para revisão; Negar decide só aquele pedido; fechar ou expirar não decide nada. (Fase 2.1, D35)

## Aceite (CP6)
- [x] Testes com relógio falso: aviso às 4 h, nenhum aviso no silêncio, agrupamento a cada 2 h, promessa lembrada no dia certo.
- [x] Testes de extração de promessas com 15 frases sintéticas (promessa, não promessa, data ambígua); data ambígua fica para o dono preencher.
- [x] 0 % de CPU com a ilha escondida e nenhum vigia ligado (regra revista, D10).
- [ ] Real 2.1: toast visível, Permitir abre o cartão certo, Negar nega só o pedido certo, fechar/expirar não decide, dois pedidos ao mesmo tempo não se misturam, e continua funcionando depois de atualizar pelo instalador.
- [ ] Real: numa semana, o dono recebe avisos e diz quantos foram úteis e quantos foram ruído. Fica aberto até o relato.

## Evidência do código (05/12/2026)
- `cargo test --lib`: 1345 passaram, 0 falharam (28 do módulo `proativo`, 5 novos em `permission_notifications`); `npm test`: 900 passaram; `npx tsc --noEmit` limpo; `node scripts/gen-strings.mjs --check` em dia.
- Código: `windows/src-tauri/src/proativo/` (dose, promessa, sugestao, estado, motor, mod); toast de aviso e `decide_permission` em `permission_notifications.rs`; tela `hub/pages/avisos.ts` e `core/avisos.ts`; testes da tela em `windows/tests/avisos.test.mjs`.
- CPU: nenhum timer novo; `after_cycle` roda no ciclo de 60 s da ponte pessoal (teste que varre o módulo).
- Teste instável da J2 corrigido: `Store::save` fecha a pasta do arquivo (0700) e o teste gravava no `/tmp` do runner, que é de outro usuário.
