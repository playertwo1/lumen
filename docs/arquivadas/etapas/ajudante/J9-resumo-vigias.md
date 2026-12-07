> **Arquivado em 2026-12-07.** Registro do que foi feito nesta etapa (roteiros e evidências). O que ainda falta dela está no [roadmap](../../../ROADMAP-FORK.md), o único lugar com pendências.

# J9 — Resumo do dia, vigias e rotinas

**Estado:** Publicada na 0.7.48 (J9.1 a J9.9, PRs #44 e #45); CP9 aguarda o teste real do dono. Começou antes do CP8 por decisão do dono em 2026-12-05. **Checkpoint:** CP9.

> **Decisão do dono (2026-12-05):** a J9 começa antes do registro do CP8 (a J8 ainda não teve a semana de uso), furando a D20 por escolha dele. A J8 continua aberta e o relato dela ainda vale.
>
> **Parte B** (J9.5 a J9.8): spec em [2026-12-05-j9b-rotinas-guardas.md](../../../superpowers/specs/2026-12-05-j9b-rotinas-guardas.md).
>
> **Parte A:** spec em [2026-12-05-j9a-resumo-vigias.md](../../../superpowers/specs/2026-12-05-j9a-resumo-vigias.md) (valores escolhidos: resumo 08:00, intervalo 1 a 1440 min, 12 vigias, 10 falhas, 30 min antes, CI pelo `gh` com 20 s). Tudo vem desligado; configuração no Hub, página "Resumo e vigias". **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** uma vez por dia o Lumen manda um resumo do que precisa do dono; vigias sem modelo acordam o assistente só quando algo muda; 30 min antes de um compromisso chega o contexto; e rotinas salvas (sequências de ferramentas, antiga M8) rodam com gatilho.

**Pré-requisito:** nenhum bloqueio; começou antes do CP8 por decisão do dono (2026-12-05).

## Subfases
- [x] **J9.1** Resumo do dia no horário escolhido: kanban, agenda, WhatsApp, e-mail, Orbit, cotas e CI; vai para a ilha e o chat próprio. Se o PC estava desligado, sai na primeira abertura do dia. (D10, D19) *Feito (código e testes sintéticos, 2026-12-05; teste real pendente): módulo `vigia/` (resumo.rs, motor.rs), contagens sem texto; testes de resumo no horário, na primeira abertura depois do PC desligado e uma vez por dia.*
- [x] **J9.2** Vigias de um catálogo fixo, sem modelo, configurados pelo dono: mensagem de uma pessoa, e-mail de um remetente (pela leitura do MailCraft), CI falhou num repositório, tarefa vence hoje, cota abaixo de 20 %. Intervalo mínimo de 1 min. (D10, D23) *Feito (código e testes sintéticos, 2026-12-05; teste real pendente): 5 tipos do catálogo, até 12 vigias, intervalo de 1 a 1440 min, sem modelo; página do Hub.*
- [x] **J9.3** Regras dos vigias: desligado depois de 10 falhas seguidas, janela perdida é pulada (não recuperada), próxima execução gravada, histórico local só com id, hora e resultado. (D10) *Feito (código e testes sintéticos, 2026-12-05; teste real pendente): 10ª falha desliga e avisa uma vez, janela perdida é pulada, próxima execução gravada, histórico só com id, hora e resultado.*
- [x] **J9.4** Antes do compromisso: 30 min antes de um evento, contexto com as últimas conversas com a pessoa, tarefas e pendências ligadas. Passa na hora (fora do silêncio). (D22, D25) *Feito (código e testes sintéticos, 2026-12-05; teste real pendente): 30 min antes, uma vez por evento, passa na hora fora do silêncio; contexto das últimas mensagens, tarefas e promessas.*
- [x] **J9.5** Rotinas (da antiga M8): lista ordenada de chamadas de ferramenta com argumentos e parâmetros validados pelo schema; o dono vê todos os passos antes de salvar; qualquer mudança pede nova aprovação; o modelo pode propor, nunca salvar. (D23) *Feito (código e testes sintéticos, 2026-12-05; teste real pendente): módulo `rotinas/`, validação pelo schema, aprovação pela impressão do conteúdo inteiro (qualquer mudança, inclusive de vigia, pede nova aprovação), o modelo só propõe pelo cartão.*
- [x] **J9.6** Gatilho de rotina: pedido (chat, voz, chat próprio), horário com data de fim ("todo dia até sexta") ou um vigia. Passo de risco alto pede clique toda vez, mesmo dentro de rotina aprovada; para no primeiro passo que falhar. (D10, D23) *Feito (código e testes sintéticos, 2026-12-05; teste real pendente): pedido "rodar NOME", horário com data de fim e janela de 5 min, e o vigia: `disparar_por_vigia` roda as rotinas aprovadas ligadas ao id do vigia que disparou (não roda com execução ativa nem em pausa); risco alto pede clique toda vez; para no primeiro passo que falha.*
- [x] **J9.7** Guardas do laço (Comma, Leon): parar depois de 5 resultados iguais seguidos; teto de 30 rodadas por ativação de rotina; a mesma ferramenta com os mesmos argumentos não executa duas vezes no mesmo turno. *Feito (código e testes sintéticos, 2026-12-05): 5 resultados iguais, teto de 30 rodadas, mesma chamada não repete (`mochi/guardas.rs`).*
- [x] **J9.8** Resto das guardas do laço, no chat e nas rotinas: reparo só do trivial ("20" ou "20%" vira número quando o schema pede inteiro; espaços nas pontas saem; argumento ausente continua erro) e prazo total por turno (valor na spec), com a resposta final garantida dizendo o que foi feito e o que faltou; a pausa rápida da M1 interrompe o laço no meio. (L-LE1 do [parqueado](../../decisoes/parqueado.md), D35) *Feito (código e testes sintéticos, 2026-12-05; teste real pendente): reparo só do trivial, prazo de 120 s por turno com resposta final montada sem modelo, pausa rápida interrompe o laço.*
- [x] **J9.9** Vigia de build e CI: o resultado de `npm test`/`cargo build` pelos hooks ([Fase 2.8a](../../pausadas/fase-2-melhorias-windows.md), em avaliação) entra no resumo; o CI remoto (2.8b) vira a fonte do vigia "CI falhou" da J9.2, lido pelo `gh` do dono, sem token no app; sem rede, o estado fica "desconhecido", nunca "passou". (Fase 2.8, D35) *Feito (código e testes sintéticos, 2026-12-05; teste real pendente): `gh run list` do dono (20 s, sem token); sem rede ou saída ilegível = desconhecido, nunca passou; `npm test`/`cargo build` dos hooks entram no resumo.*

## Aceite (CP9)
- Testes com relógio falso: resumo no horário, resumo na primeira abertura depois do PC desligado, janela perdida pulada, vigia desligado na 10ª falha, aviso 30 min antes.
- Testes com modelo falso: "20%" vira 20; argumento ausente continua erro; modelo que nunca para estoura o prazo e o relato diz o que faltou.
- CI: falha de rede não vira verde; o resultado mostra o commit e o workflow certos; nenhum código nem log do projeto sai.
- Rotina inválida não é salva nem executada; falha no passo 2 impede os passos 3 e 4; risco alto dentro da rotina pede clique.
- 0 % de CPU com a ilha escondida e nenhum vigia ligado; com 3 vigias ligados, CPU medida e registrada.
- Real: o dono recebe o resumo por 3 dias e cria uma rotina ("modo programar"). Fica aberto até o relato.

## Falta testar (real, pelo dono)
- Receber o resumo do dia por 3 dias seguidos.
- CI com o `gh` logado: o commit e o workflow certos; sem rede, "desconhecido".
- CPU medida com 3 vigias ligados (com nada ligado, 0 %).
- Uma rotina real com horário ("modo programar") e uma ligada a um vigia (escolhido no editor da rotina; mudar o vigia pede nova aprovação).
- Os cliques dos passos de risco alto dentro de uma rotina aprovada.
- O prazo de 120 s com um modelo real lento, e a pausa rápida no meio de uma rotina.
