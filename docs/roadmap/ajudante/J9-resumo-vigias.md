# J9 — Resumo do dia, vigias e rotinas

**Estado:** Condicional a CP8. **Checkpoint:** CP9. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** uma vez por dia o Lumen manda um resumo do que precisa do dono; vigias sem modelo acordam o assistente só quando algo muda; 30 min antes de um compromisso chega o contexto; e rotinas salvas (sequências de ferramentas, antiga M8) rodam com gatilho.

**Pré-requisito:** CP8 com decisão "seguir".

## Subfases
- [ ] **J9.1** Resumo do dia no horário escolhido: kanban, agenda, WhatsApp, e-mail, Orbit, cotas e CI; vai para a ilha e o chat próprio. Se o PC estava desligado, sai na primeira abertura do dia. (D10, D19)
- [ ] **J9.2** Vigias de um catálogo fixo, sem modelo, configurados pelo dono: mensagem de uma pessoa, e-mail de um remetente (pela leitura do MailCraft), CI falhou num repositório, tarefa vence hoje, cota abaixo de 20 %. Intervalo mínimo de 1 min. (D10, D23)
- [ ] **J9.3** Regras dos vigias: desligado depois de 10 falhas seguidas, janela perdida é pulada (não recuperada), próxima execução gravada, histórico local só com id, hora e resultado. (D10)
- [ ] **J9.4** Antes do compromisso: 30 min antes de um evento, contexto com as últimas conversas com a pessoa, tarefas e pendências ligadas. Passa na hora (fora do silêncio). (D22, D25)
- [ ] **J9.5** Rotinas (da antiga M8): lista ordenada de chamadas de ferramenta com argumentos e parâmetros validados pelo schema; o dono vê todos os passos antes de salvar; qualquer mudança pede nova aprovação; o modelo pode propor, nunca salvar. (D23)
- [ ] **J9.6** Gatilho de rotina: pedido (chat, voz, chat próprio), horário com data de fim ("todo dia até sexta") ou um vigia. Passo de risco alto pede clique toda vez, mesmo dentro de rotina aprovada; para no primeiro passo que falhar. (D10, D23)
- [ ] **J9.7** Guardas do laço (Comma, Leon): parar depois de 5 resultados iguais seguidos; teto de 30 rodadas por ativação de rotina; a mesma ferramenta com os mesmos argumentos não executa duas vezes no mesmo turno.
- [ ] **J9.8** Resto das guardas do laço, no chat e nas rotinas: reparo só do trivial ("20" ou "20%" vira número quando o schema pede inteiro; espaços nas pontas saem; argumento ausente continua erro) e prazo total por turno (valor na spec), com a resposta final garantida dizendo o que foi feito e o que faltou; a pausa rápida da M1 interrompe o laço no meio. (L-LE1 do [parqueado](../parqueado.md), D35)
- [ ] **J9.9** Vigia de build e CI: o resultado de `npm test`/`cargo build` pelos hooks ([Fase 2.8a](../fase-2-melhorias-windows.md), em avaliação) entra no resumo; o CI remoto (2.8b) vira a fonte do vigia "CI falhou" da J9.2, lido pelo `gh` do dono, sem token no app; sem rede, o estado fica "desconhecido", nunca "passou". (Fase 2.8, D35)

## Aceite (CP9)
- Testes com relógio falso: resumo no horário, resumo na primeira abertura depois do PC desligado, janela perdida pulada, vigia desligado na 10ª falha, aviso 30 min antes.
- Testes com modelo falso: "20%" vira 20; argumento ausente continua erro; modelo que nunca para estoura o prazo e o relato diz o que faltou.
- CI: falha de rede não vira verde; o resultado mostra o commit e o workflow certos; nenhum código nem log do projeto sai.
- Rotina inválida não é salva nem executada; falha no passo 2 impede os passos 3 e 4; risco alto dentro da rotina pede clique.
- 0 % de CPU com a ilha escondida e nenhum vigia ligado; com 3 vigias ligados, CPU medida e registrada.
- Real: o dono recebe o resumo por 3 dias e cria uma rotina ("modo programar"). Fica aberto até o relato.
