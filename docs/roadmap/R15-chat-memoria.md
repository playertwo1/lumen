# R15 — Chat e memória

**Estado:** Em andamento. **Checkpoint:** CP-R15. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** o chat próprio entende data e hora, guarda o que o dono pede e mostra o que está na memória.
**Pré-requisito:** a decisão da J13.1 ([R10](R10-decisoes-do-dono.md)) antes de qualquer memória nova. A L-DU1 espera a decisão da L-LB3.

Ideias do LangBot, do Dot, do Muse e do Claude Duet, e o retorno do dono (L-LE2, O7 e O9). Memória (J13) não tem código ainda: a decisão está na [R10](R10-decisoes-do-dono.md).

## Checklist

### Chat e memória

- [ ] **ping pelo chat (0.7.15):** pedir o `ping` e ver a resposta (na 0.7.14 o ChatGPT recusava; a correção deu 3 de 3 no modo dev). [M1](../arquivadas/etapas/m1-fundacao.md) `teste do dono`
- [ ] **Memória (0.8.16)** `teste do dono`
- [ ] **J10b, CP10b (0.7.49):** Ctrl+Alt+F num navegador, em outro app e na área de trabalho (cobre o que faltava da antiga 1.5); o card da captura (colar, copiar, perguntar, cancelar) com um recorte real perguntado a cada cérebro usado, inclusive se o Claude Code lê o PNG. [Roteiro](../arquivadas/etapas/ajudante/J10b-contexto-tela.md). `teste do dono`
- [ ] **L-LB1, hora, fuso e dia da semana no prompt (P)** (código na `main`, `84589317`; falta o teste real): hoje o `chat.rs` põe só a data; acrescentar hora, dia da semana e fuso do dono, e a regra "nunca dizer que criou tarefa, lembrete ou evento sem a ferramenta ter confirmado". Aceite: teste do texto do prompt (inclusive na virada do dia) e teste real com "me lembra daqui a 2 horas" e "o que tenho sexta?" numa quinta à noite. `teste do dono`
- [ ] **L-LB2, vigia de palavra-chave nos grupos do WhatsApp (P a M):** um `Kind` novo de vigia, sem modelo, sobre a cópia cifrada da J1: até 10 palavras, grupos escolhidos por clique, comparação sem acento e sem maiúsculas, espera entre avisos por grupo, aviso pela dose da J6 (urgente opcional). Sem palavras nem trechos no log. Aceite: testes de casamento, espera e silêncio; teste real com um grupo e uma palavra combinada. Código pronto e testes sintéticos passando (falta teste real com um grupo e uma palavra combinada). `teste do dono`
- [ ] **L-LB5, pergunta ao dono com campos (M):** o `perguntar_ao_dono` ganha escolha múltipla e número ou data validados, sem quebrar o formato atual; cartão na ilha e, no chat próprio, "q1 3". Aceite: testes do schema (formato antigo válido, opção fora da lista e número fora da faixa recusados); teste real pela ilha e pelo celular. Código pronto (25/12/2026), falta teste do dono. `teste do dono`

### Ideias do Dot, do Muse e do Claude Duet (L-DU*)

- [ ] **Ideias do Dot, do Muse e do Claude Duet** (pedido de 2026-12-11: "transformar o Lumen em um dot, muse, claude duet" sem reinventar a roda; [estudo](../superpowers/specs/2026-12-12-estudo-dot-muse-duet.md) com os produtos e os repositórios abertos de onde cada ideia vem). Cada uma com spec curta antes do código e num PR próprio. Nada grava nem envia sem clique; nenhuma chama o cérebro sozinha sem a decisão da L-LB3. Código de terceiros só com licença compatível (Tandem, OpenClaudeDuet, open-duet e Pipali são MIT ou Apache-2.0; Inbox Zero, Khoj e Basic Memory são AGPL e entram só como ideia). `código`
  - [ ] **L-DU1, checagem silenciosa (M; espera a [decisão da L-LB3](R10-decisoes-do-dono.md)):** o desenho proposto para a L-LB3. Os vigias atuais filtram primeiro, sem modelo; o cérebro só olha o que eles marcaram e responde "avisar" ou "ficar quieto". Teto de chamadas por dia visível em Ajustes, horário de silêncio, nada abaixo de 10 % de cota (D23); desligada por padrão. Referências: Tandem e OpenClaudeDuet. Aceite: testes com cérebro falso (quieto não avisa, teto e silêncio seguram); teste real de 5 dias úteis contando avisos úteis e pulos. `código`
  - [ ] **L-DU2, memória à vista (M a G; dentro da J13):** anotar as 10 perguntas da J13.1 durante a semana da J8. Se a J13.4 abrir: memórias fixadas sempre no contexto, busca textual por mensagem e resumo de conversa longa (Tandem), separadas em "O que eu pedi para lembrar" e "Sugestões", cada nota visível, editável e apagável (o oposto das notas escondidas do dots). Comparar na spec SQLite FTS5 e `tantivy` (MIT, Rust puro), que também serve à A2. `código`
  - [ ] **L-DU3, "Esperando você" na ilha grande (P):** uma lista só com os cartões de aprovação, as perguntas (L-LB5) e os rascunhos pendentes; só o dono conclui (Claude Duet). Aceite: teste da lista montada a partir das filas atuais; teste real com um cartão de cada tipo. Código na `main` (PR #586, 17/12/2026), sintético PASS; teste real pendente. `teste do dono`
  - [ ] **L-DU4, risco pelo rótulo do botão na web (P):** no `agir_na_pagina` da J16, clicar em algo rotulado "Pagar", "Comprar", "Enviar", "Excluir" ou "Assinar" sobe para risco alto (Tandem). Aceite: testes de classificação por rótulo, inclusive em inglês e sem acento. Código na `main` (PR #578, 17/12/2026), sintético PASS; teste real pendente. `teste do dono`
  - [ ] **L-DU5, rotina como responsabilidade (P a M; junto da O6):** a caixa da O6 aceita o formato do dots (o que deve continuar verdade, fontes, o que merece aviso, o que não fazer) e devolve o formulário preenchido. Aceite: os testes da O6 com uma responsabilidade de exemplo. Código pronto e testes sintéticos passando (falta teste real com o cérebro conectado). `teste do dono`
  - [ ] **L-DU6, aprovação que não trava o resto (M; junto da O7):** com um cartão esperando, o chat próprio segue com as partes que não dependem dele e avisa o que ficou parado (Claude Duet, Tandem). Aceite: teste com cérebro falso em que um passo espera o clique e outro termina antes. Código na `main` (PR #581), falta teste do dono. `teste do dono`
  - [ ] **L-DU7, status do próprio Lumen na ilha (P):** uma etiqueta curta quando o cérebro do Lumen está trabalhando ("lendo e-mails", "esperando seu clique"), além dos agentes de código (dots). Visual novo segue o estilo da ilha atual. Aceite: teste dos estados e teste real com uma pergunta pelo chat próprio. Código na `main` (PR #554, 17/12/2026), sintético PASS; teste real pendente. `teste do dono`
  - [ ] **L-DU8, "Só planejar" na delegação (P; depois do CP11):** a J11 ganha a opção em que o agente devolve o plano antes de mexer no projeto (open-duet). Aceite: teste do pedido montado e teste real com Claude Code e Codex. Código na `main` (PR #537, 17/12/2026), sintético PASS; teste real pendente. `teste do dono`
  - [ ] **L-DU9, conhecer o dono (P; dentro da O9):** em vez de uma entrevista longa (Dot da New Computer), a O9 traz a memória de outro assistente e oferece até 5 perguntas opcionais, cada resposta aprovada antes de virar memória. O Lumen fica assistente, sem personalidade de amigo. `código`
  - [ ] **L-DU10, esperando o outro (M):** e-mails e conversas em que o dono falou por último e ninguém voltou depois de N dias (3 por padrão) viram uma linha no resumo do dia, com "Cobrar" que abre um rascunho (Reply Zero do Inbox Zero). Sem modelo para achar; o rascunho segue a J2. Aceite: testes com relógio falso; teste real de uma semana. Código na `main` (PR #582, 17/12/2026), sintético PASS; teste real pendente. `teste do dono`
  - [ ] **L-DU11, resumo antes da reunião (M):** X minutos antes de um evento com outra pessoa, um cartão com o último e-mail, a última conversa e as tarefas ligadas a ela (Inbox Zero). Aceite: teste com agenda e conversas sintéticas; teste real com uma reunião. `código` **Conferido em 24/12/2026:** código e testes prontos; falta só o teste do dono.
  - [ ] **L-DU12, regras do e-mail em português (M):** o dono escreve "newsletter de banco vai para Arquivo"; o cérebro lê uma vez e propõe a regra comum da triagem, gravada só depois do clique (Inbox Zero). Depois a regra roda sem modelo. Aceite: testes da proposta com cérebro falso e da regra aplicada; teste real com 3 regras. Código na `main` (PR #555, 17/12/2026), sintético PASS; teste real pendente. `teste do dono`

### Assistente com o retorno do dono (L-LE2, O7, O9)

- [ ] **L-LE2, medir a lista de ferramentas** (pode entrar já; saiu do parqueado em 2026-12-11): medir tokens e tempo do primeiro pedido do chat próprio com todas as ferramentas habilitadas (tarefas da J10, delegar da J11, computer use da J15, web da J16, controle do Windows). Só se a medição mostrar ganho claro, abrir a spec de carregar por grupos ([L-LE2](../arquivadas/decisoes/parqueado.md)): o primeiro pedido leva só os grupos e uma ferramenta interna abre o grupo pedido, sem habilitar nada. Aceite: a tabela da medição registrada na spec, com o número de ferramentas, os tokens e o tempo; sem ganho, registrar N/A. `código`
- [ ] **O7, escrever enquanto o Lumen trabalha** (depois da validação da J7): no chat próprio, a mensagem enviada durante um turno fica "Na fila" e entra na rodada seguinte; "Enviar agora" encerra o turno e manda em seguida; "Remover" desiste. Aceite: teste com cérebro falso de três rodadas e uma mensagem na fila entre a 1ª e a 2ª. Código na `main` (PR #538, 17/12/2026), sintético PASS; teste real pendente. `teste do dono`
- [ ] **O9, trazer memória de outro assistente** (só pela J13.4, se a J13 abrir): copiar um prompt, colar no ChatGPT, Claude ou Gemini, colar a resposta de volta e aprovar fato por fato. Colar de novo não duplica. Aceite: teste de dedupe e de que nada entra sem aprovação. `código`

## Checkpoint CP-R15

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| L-LB1: "me lembra daqui a 2 horas" e "o que tenho sexta?" respondidos certo numa quinta à noite | PENDENTE | |
| J10b: captura com cartão (colar, copiar, perguntar, cancelar) testada com cada cérebro usado | PENDENTE | |
| L-DU3, L-DU4, L-DU7, L-DU8, L-DU10 e L-DU12 com teste real do dono | PENDENTE | |
| O7: mensagem na fila entra na rodada seguinte; "Enviar agora" e "Remover" funcionam no chat | PENDENTE | |
| J13.1: decisão registrada em R10 antes de qualquer memória nova | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
