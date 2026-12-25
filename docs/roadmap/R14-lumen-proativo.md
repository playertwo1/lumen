# R14 — Lumen proativo

**Estado:** Em andamento. **Checkpoint:** CP-R14. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** o Lumen avisa na hora certa, com silêncio, cutucadas limitadas e avisos que o dono controla.
**Pré-requisito:** o item 5 (L-LB3) depende da decisão em [R10](R10-decisoes-do-dono.md); a L-MB5 depende do Gmail ([R13](R13-integracao-google-email.md)).

Pedido e decisão do dono em 2026-12-12, inclusive voz e L-LB3; [spec](../superpowers/specs/2026-12-12-lumen-proativo.md). Um PR por item.

## Checklist

- [ ] **Pauta e cobrança (0.8.16)** `teste do dono`

### Lumen proativo, itens 1 a 5

- [ ] **1. Bom dia na ilha** (código na `main`, PR #164 e correções depois; falta o teste real). `teste do dono`
- [ ] **2. Cutucadas** (teto de 3 por dia, "Menos disso"; código na `main`, PR #149; falta o teste real). `teste do dono`
- [ ] **3. Fechar o dia** (18h, "Adiar tudo para amanhã"; código na `main`, PR #150; falta o teste real). `teste do dono`
- [ ] **4. Ler as falas em voz alta** (código na `main`, pelo merge da branch `claude/project-thread-gj3sdr-voz` em #152; falta o teste real). `teste do dono`
- [ ] **5. L-LB3, rotina com instrução** (teto de 6 chamadas por dia, corte abaixo de 10 %; código na `main`, PR #152; falta o teste real de 5 dias úteis). A decisão sobre a L-LB3 está em [R10](R10-decisoes-do-dono.md). `teste do dono`

### Ideias do OpenMausBot (L-MB*)

- [ ] **Ideias do OpenMausBot** (pedido de 2026-12-12; [estudo](../superpowers/specs/2026-12-12-estudo-openmausbot.md), [plano](../superpowers/plans/2026-12-12-ideias-openmausbot.md)). Cada uma num PR próprio. As quatro primeiras ajustam as falas do Lumen proativo (PRs #147 a #152) e saem empilhadas sobre elas. Código só como ideia (Apache-2.0 fora de `enterprise/`, que fica de fora). `código`
  - [x] **L-MB1, checagem com IA só quando o retrato mudou (P):** igual à última chamada, ou vazio, pula sem gastar o teto. Aceite: testes do Rust; teste real de uma semana contando os pulos. `código` Feito e testado (`cargo test --lib falas`, clippy); falta o teste real de uma semana. `teste do dono`
  - [x] **L-MB2, resposta "quieto" em JSON (P):** `{"avisar": …}` validado; texto fora do formato vira falha, nunca fala. Aceite: testes de `ler_resposta`. `código` Feito e testado (`cargo test --lib falas`, clippy).
  - [x] **L-MB3, falas que aguentam falha (P):** a checagem com IA tenta de novo aos 15 e 30 min dentro da janela; o dia só é marcado no fim que encerra. Em aberto (decisão do dono): recuperar uma vez um horário perdido com o PC dormindo. Aceite: testes com relógio falso. `código` Feito (testes JS com relógio falso). Decisão do dono em 2026-12-23: `sem_cota` segue tentando de novo na janela, como desde 14/12, apesar do texto do estudo.
  - [ ] **L-MB4, "Reconectar" no bom dia (P):** uma linha diz que fonte não deu para ler e o botão abre os Ajustes. Aceite: testes de `bomDia`; teste real com uma fonte desconectada. Código na `main` (`484ec92c`, "bom dia diz que conta não deu para ler e oferece Reconectar"). `teste do dono`
  - [ ] **L-MB9, respostas curtas no chat (P):** o prompt troca "seja completo" por poucas linhas, até cerca de 120 palavras, salvo pedido ou código. Aceite: teste do prompt; teste real com três perguntas. Código na `main` (`ffaf31b2`). `teste do dono`
  - [ ] **L-MB5, família Google pelos MCP oficiais do Google (M; depois do Gmail, #158):** Tasks, Contatos, Drive e Docs para o cérebro do chat, um login e escopo por serviço. O client OAuth precisa de "Use this client for an AI-powered agent". `código`
  - [ ] **L-MB6, rodada "ler e rascunhar" cercada (M; junto da L-DU11 e da J2).** `código`
  - [ ] **L-MB7, memória com segredos redigidos, diário com Desfazer e medidor (M; critérios da L-DU2 se a J13.4 abrir).** `código`
  - [ ] **L-MB8, triagem de e-mail com modelo auxiliar barato (M; espera decisão do dono, esbarra em "sem chave de API").** `decisão`
  - [ ] **L-MB10, ligar o cérebro enquanto o dono digita (P; só se a medição da L-LE2 mostrar demora).** `código`

### Assistente com o retorno do dono (O2 a O6)

- [ ] **Assistente com o retorno do dono** (pedido de 2026-12-11; [estudo do OpenBot](../superpowers/specs/2026-12-11-estudo-openbot-assistente.md)). Cada item num PR próprio, com spec curta antes do código e frases novas só em pt-BR. Nada grava nem envia sem clique; nenhum item chama modelo sozinho nem cria timer novo. `código`
  - [ ] **O2, "Útil" e "Não foi útil" nos avisos** (depois do CP6): "Não foi útil" oferece "Não avisar mais sobre esta conversa" ou "Esperar mais antes de avisar". A regra vira uma frase em Ajustes, com botão para apagar. Sem painel de números (D26); a contagem, se houver, fica só local. Aceite: testes de `proativo/` com a regra aplicada e apagada; uma semana de uso real com pelo menos uma regra criada. `código` **Conferido em 24/12/2026:** código e testes prontos; falta só o teste do dono.
  - [ ] **O3, "Avisar agora" no que a dose segurou** (depois do CP6): o que o silêncio ou o grupo das 2 h seguraram aparece numa linha da aba de avisos, com "Avisar agora". Aceite: teste de `proativo/dose.rs` em que o item segurado sai na hora pelo clique e não sai de novo no grupo. Código na `main` (`ecf4f5bc`, "avisos segurados (Avisar agora)"). `teste do dono`
  - [ ] **O4, avisos pausam sozinhos** (depois do CP6): depois de N dias sem nenhum clique em aviso (5 por padrão, na spec), um último aviso diz por que parou e oferece "Religar". Aceite: teste com relógio falso de 4 dias (continua), 5 dias (pausa com um aviso só) e religar (zera a contagem). Código na `main` (`ecf4f5bc`, "pausa automática após 5 dias"); "Religar" não encontrado na `main`. `código` **Conferido em 24/12/2026:** `proativo_religar` existe e tem teste; falta só o teste do dono.
  - [ ] **O5, "Testar" um vigia** (depois do CP6): ao criar um vigia, mostra o que ele teria avisado nos últimos 7 dias, pelo histórico que o Lumen já tem (runs do `gh`, cópia cifrada da J1). Não chama modelo, não grava e não conta como falha. Aceite: teste com histórico sintético e teste real com o vigia de CI. Código na `main` (PR #529, 17/12/2026), sintético PASS; teste real pendente. `teste do dono`
  - [ ] **O6, rotina por frase** (depois do CP9): uma caixa no topo de Rotinas manda a frase ao cérebro conectado, que devolve pronta, falta algo, recusada ou não é rotina. A leitura não grava nada; "pronta" abre o formulário atual preenchido, e o dono aprova os passos como hoje. O que não cabe é recusado com o porquê, nunca aproximado. "Desfazer" logo depois de salvar. Sem cérebro, a caixa some. Aceite: testes das quatro respostas com cérebro falso, de "a cada 5 min" recusada e de Desfazer; uma rotina real criada por frase. Código na `main` (PR #556, 17/12/2026), sintético PASS; teste real pendente. `teste do dono`

## Checkpoint CP-R14

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| Bom dia, cutucadas, fechar o dia, falas em voz alta e L-LB3 PASS no uso real; L-LB3 com 5 dias úteis, avisos úteis e pulos contados | PENDENTE | |
| L-MB1 e L-MB2: a checagem com IA pula quando nada mudou e não fala com texto fora do formato, medido em uma semana | PENDENTE | |
| O3, O4 e O5 em uso real: avisos segurados saem pelo clique; pausa após 5 dias com "Religar" | PENDENTE | |
| O6: uma rotina real criada por frase, com "Desfazer" depois de salvar | PENDENTE | |
| L-MB5: família Google pelos MCP oficiais depois do Gmail, com um login por serviço | PENDENTE | |
| Pauta e cobrança (0.8.16) funcionam no uso real | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
