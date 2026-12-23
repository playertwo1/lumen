# R10 — Decisões do dono

**Estado:** Condicional a decisões do dono. **Checkpoint:** CP-R10. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** cada decisão que espera o dono está tomada e registrada na fatia que ela destrava.
**Pré-requisito:** nenhum. Cada item diz o que o dono precisa fazer.

## Checklist

- [ ] **J12.0, POST real de PR em rascunho** `decisão` — Um token fine-grained com Pull requests e Contents: escrita. Depois dela: o teste real do PR em rascunho no CP12 ([R06](R06-rotinas-vigias-tarefas-delegacao.md)). [J12](../arquivadas/etapas/ajudante/J12-ajudantes-repositorio.md)
- [ ] **J13.1, memória** `decisão` — Juntar 10 perguntas reais em que a busca atual falhou ("o que eu combinei com X sobre Y?"); sem 10 falhas reais, registrar e marcar N/A. Se houver: **J13.4** integrar como opcional, com "apagar a memória" em Ajustes (busca textual melhor primeiro, a consolidação só se ainda faltar, o aprendizado do PR #22 por último) e **J13.5** medir as 10 perguntas antes e depois. [J13](../arquivadas/etapas/ajudante/J13-memoria.md). Referência para a spec da J13.4: o desenho em duas camadas do LangBot (L-LB4 do [estudo](../superpowers/specs/2026-12-11-estudo-langbot.md)). Como deixar a memória à vista: a [L-DU2](R15-chat-memoria.md).
- [ ] **L-LB3, rotina com instrução** `decisão` — Decidir se uma rotina pode chamar o cérebro no horário, só com ferramentas de risco baixo e só leitura, e pular o aviso quando não houver nada ("todo dia útil às 8h, só me chame se houver algo de cliente ou do banco"). Esbarra na D10 (vigias sem modelo) e gasta assinatura sem pedido do momento. Se sim: spec curta, tipo `instrucao` desligado por padrão, teto por dia, sem chamada abaixo de 10 % de cota (D23), e o teste real de 5 dias úteis contando avisos úteis e pulos. [Estudo](../superpowers/specs/2026-12-11-estudo-langbot.md). Desenho proposto: a [L-DU1](R15-chat-memoria.md). A implementação já está na `main` (ver [R14](R14-lumen-proativo.md)).
- [ ] **J14.5, trocar o motor de voz** `decisão` — Só se a J14.4 ficar abaixo da taxa mínima ou o dono rejeitar a voz de resposta. Rever as licenças (Piper é GPL) antes de testar; repetir as 20 frases com o whisper.cpp/Piper e trocar só se o ganho for claro. [J14](../arquivadas/etapas/ajudante/J14-voz.md). Detalhe em [R17](R17-voz-arara-deskdive.md).
- [ ] **J16, visita a domínio fora da lista** `decisão` — Hoje a visita e o redirecionamento para fora da lista são recusados com explicação; decidir se vira um cartão de visita única. Se sim: spec curta e o cartão. [J16](../arquivadas/etapas/ajudante/J16-web.md). Detalhe em [R08](R08-navegacao-web-firefox.md).
- [ ] **Anotador, o que seguir** `decisão` — Escolher entre A2, A3 e A6 ([R12](R12-anotador-a2-a3-a6.md)); A4 e A5 já saíram do plano. A etapa escolhida.

## Checkpoint CP-R10

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| J12.0 decidido: POST real de PR em rascunho autorizado ou recusado | PENDENTE | |
| J13.1 decidido: 10 perguntas juntadas, ou registradas como N/A | PENDENTE | |
| L-LB3 decidido: rotina com instrução sim ou não, com teto e corte de cota | PENDENTE | |
| J14.5 decidido: manter o motor de voz ou trocar | PENDENTE | |
| J16 decidido: visita a domínio fora da lista, com cartão ou sem | PENDENTE | |
| Anotador: A2, A3 ou A6 escolhido como próxima etapa | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
