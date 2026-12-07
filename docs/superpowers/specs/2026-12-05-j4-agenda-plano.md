# J4 — Agenda unificada e plano do dia (spec e plano curtos)

Etapa J, fase J4. Índice: [J4](../../arquivadas/etapas/ajudante/J4-agenda-plano.md). Decisões: D25, D32 e D35 do [questionário de 2026-12-04](../../questionario/2026-12-04-lumen-ajudante.md). Depende da [J2](2026-12-05-j2-resposta-kanban.md) (quadro, token de uso único) e da [J3](2026-12-05-j3-email-limpeza.md) (e-mails da conta pessoal).

Branch: `feat/j4-agenda-plano`. Nada é criado sem clique, e **o único arquivo que chama o criador de evento é `agenda/criar.rs`**; um teste varre os demais.

## Onde mora

Módulo novo `windows/src-tauri/src/agenda/`:

| Arquivo | Papel |
|---|---|
| `fontes.rs` | J4.1: `AgendaEvent`, o trait `AgendaSource`, as fontes `GoogleSource` e `CalcomSource`, a junção (`merge`) e as janelas de dia e de semana (`range_for`). |
| `extrai.rs` | J4.2 e J4.6: a extração de data, hora e fuso, por regra. |
| `proposta.rs` | J4.2: do texto ao cartão de proposta, e a varredura das mensagens e e-mails. |
| `plano.rs` | J4.4: o plano do dia. |
| `criar.rs` | J4.2 a J4.5: o único lugar que cria evento (trait `EventCreator`, `Gate` de tokens). |
| `mod.rs` | Os comandos Tauri, só para a janela do Hub. |

Mudanças fora dele: `google.rs` ganha a leitura da agenda (`GoogleAgendaSnapshot` já existia) e a criação de evento a partir de uma proposta (`ProposalEvent`, com convidados), compartilhando o cálculo de início e fim com o fluxo da L7; `calcom.rs` expõe a leitura das reservas; `mail/quadro.rs` e `whatsapp/kanban.rs` expõem o mínimo para a varredura (assuntos da conta pessoal; ids dos cartões "A fazer").

## J4.1 — Visão de dia e de semana

- `agenda_view(view, date)`: `day` ou `week` (segunda a domingo) a partir de uma data `aaaa-mm-dd` (sem ela, hoje), sempre no fuso do dono (`America/Sao_Paulo`, o mesmo das tarefas).
- Cada fonte é um `AgendaSource` e devolve um relatório com o estado (`ok`, `not_connected`, `reconnect`, `offline`) e os eventos. Fonte desconectada aparece como "não conectada" e não vira erro. Os eventos guardam o **fuso do próprio evento** (`tz`); a tela mostra no horário do dono e, se o fuso do evento é outro, a hora lá ("15:00–16:00 (13:00 em New York)").
- **Ponto de extensão do Orbit (J5)**: `fontes::AgendaSource` e a lista `agenda::sources()` em `mod.rs`. A J5 acrescenta uma terceira fonte (uma linha na lista, com uma implementação do trait); a visão, o plano e as propostas não mudam. O id `orbit` já é aceito pela página.
- Só leitura: reaproveita a leitura do Google (`google.rs`) e do Cal.com (`calcom.rs`); nenhuma chamada nova de escrita.

## J4.2, J4.6 — Proposta de evento (extração por regra)

`extrai::extract(texto, contexto)` devolve data, hora e fuso, cada um `Clear`, `Ambiguous(motivo)` ou `Absent`, mais o título sugerido ("Reunião", "Call com a Ana Souza"). Sem modelo e sem rede; o texto só passa pela memória.

- **Claro**: `dd/mm`, `dd/mm/aaaa`, `aaaa-mm-dd`, "3 de dezembro", "dia 3 de dezembro", "hoje", "amanhã"; hora `15h`, `15h30`, `15:30`, `às 15`, "3 da tarde", "3pm", "meio-dia"; faixa "das 14h às 16h".
- **Dia da semana**: claro só com hora no mesmo texto ("reunião terça 15h" → a próxima terça) ou com a semana dita ("semana que vem"). "Sexta" sozinha é ambígua (`semana`); "sexta que vem" é ambígua enquanto a sexta desta semana não passou; o mesmo dia da semana de hoje é ambíguo.
- **Ambíguo**: hora de 1 a 7 sem período (`manha_ou_tarde`), só o período ("de tarde"), duas datas ou duas horas diferentes, data ou hora que já passou, dia do mês sem mês quando é o de hoje. **Ambíguo nunca é gravado**: o cartão chega com o campo vazio e o motivo ao lado; o dono preenche.
- **Fuso**: `UTC`, `GMT±N`, `BRT`, `EST/EDT`, `PST/PDT`, `CET/CEST`. Data e hora valem no fuso dito; sem ele, no do dono. O cartão mostra o fuso e o início no horário do dono.
- **Quando uma mensagem vira proposta** (`agenda_proposals`): precisa de intenção (reunião, call, consulta, almoço, marcar…) e de data ou hora; só WhatsApp pessoal (cópia cifrada, últimos 7 dias, até 20 mensagens por conversa) e assuntos da conta pessoal do e-mail (J3.5). No máximo 2 por conversa e 20 no total; as já tratadas (criadas ou dispensadas) não voltam.
- **Modelo**: não é usado. Se um dia fizer falta, o caminho é o de `whatsapp/resposta.rs`, com o texto marcado como dado.
- **Criar** (`agenda_create`): confere tudo de novo no Rust (título, data e hora válidas, duração de 5 min a 8 h, fuso conhecido, horário no futuro), gasta o **token de uso único** da proposta e só então chama o Google Agenda pelo mesmo fluxo da L7. Falha devolve um token novo e não marca a proposta como tratada.
- **J4.6, Anotador**: cada frase da transcrição que tem data ou hora ganha "Virar evento" (`agenda_detect`), que chama `agenda_propose_text` e abre **o mesmo cartão** (`proposalCard`), já preenchido; o ambíguo fica vazio. Nada é criado antes do clique no cartão.

## J4.3 — Convidados pedem clique toda vez

Evento com convidados avisa gente de verdade (`sendUpdates=all`). O cartão troca o botão para "Criar e convidar N" e só liga depois da caixa "Eu confirmo: essas pessoas vão receber um convite", marcada **a cada evento** (nunca lembrada); o Rust recusa sem `guestsConfirmed`. Sem convidados, `sendUpdates=none`. Até 20 convidados, e-mails validados; o plano do dia nunca leva convidados.

## J4.4 — Plano do dia

- `agenda_plan(date?)`: lê o dia (todas as fontes), os cartões da coluna "A fazer" do quadro (até 12, em ordem, 30 min cada, título "Responder: …") e propõe blocos nos horários livres. Sem data: hoje, ou amanhã quando faltam menos de 30 min de dia útil.
- Regras (`plano.rs`, testadas com agenda sintética): nada se sobrepõe a evento (folga de 5 min antes e depois, também entre blocos); evento de dia inteiro não ocupa horário; hoje nada começa antes de agora (arredondado ao próximo quarto de hora); cada cartão vai ao primeiro buraco em que cabe, e quem não cabe é listado; no máximo 10 blocos.
- **Silêncio (D25)**: o dia útil vai de 7h a 22h. **Não existe configuração de silêncio no Lumen ainda** (a dose dos avisos é da J6), então os limites são a constante `plano::QUIET` (22h às 7h). Quando a J6 trouxer a configuração, ela só troca essa constante.
- O plano é **só proposta**: a tela mostra os blocos, o dono move de 15 em 15 min, remove, e só "Aceitar plano" cria os eventos. O Rust confere os blocos de novo (dentro do dia útil, sem sobrepor evento nem entre si), exige o token de uso único do plano e se recusa a gravar se alguma fonte conectada não respondeu (agenda incompleta).

## J4.5 — Nada é criado sozinho

Não existe caminho que crie evento sem clique: `agenda_proposals`, `agenda_detect`, `agenda_propose_text`, `agenda_view` e `agenda_plan` são só leitura. Bloqueios automáticos (criados sem o dono pedir) ficam de fora, como a D32 diz ("para depois").

## Privacidade

Nenhum texto de conversa, e-mail ou evento vai a log: o log recebe só frases fixas e contagens ("agenda: evento criado (proposta)"). O que persiste em `agenda/` (na pasta de configuração) são só ids de propostas já tratadas (hash). Um teste varre os arquivos do módulo: nenhuma chamada ao criador fora de `criar.rs` e nenhum `log::line` com título ou texto.

## Interface

Página "Agenda" no grupo "Assistente" do Hub, ao lado de "Quadro de conversas" (`hub/pages/agenda.ts`, tipos e funções puras em `core/agenda.ts`), no estilo dela: borda inteira, sem barra lateral colorida, `hub-note`, `ag-*` no CSS. Barra com Dia/Semana, Anterior/Hoje/Próximo e "Planejar o dia"; a lista de fontes com o estado; os dias; "Eventos propostos"; o plano. No Anotador entra só o botão "Virar evento" nas frases com data ou hora. Todo texto de conversa, e-mail e evento entra como texto (`textContent`). Frases novas só em pt-BR (`extra.json`, `PT_BR_ONLY` em `i18n.rs`, `tests/i18n.test.mjs`).

## Testes (dados sintéticos; nada chama Google ou Cal.com)

- Extração: explícita, ambígua ("sexta" sem semana clara, hora pequena, duas datas), ausente, com fuso diferente, faixa, data passada.
- Fontes: Google e Cal.com viram eventos com o fuso de cada um; fonte desconectada vira "não conectada"; uma fonte extra (Orbit falso) entra sem mudar a junção.
- Plano: não sobrepõe evento nem bloco, respeita o silêncio, dia tarde fica vazio, bloco ajustado é conferido de novo.
- Criar (com `EventCreator` falso): sem clique nada é criado, token de uso único, convidados sem a confirmação são recusados, falha devolve token novo, plano com agenda incompleta não grava.
- Front (`tests/agenda.test.mjs`): fusos e rótulos, abrir a página não chama nenhum comando de criar, cartão com data ambígua não envia, convidados pedem a confirmação.

## Aceite e rollback

CP4 como no arquivo da fase; criar de verdade um evento a partir de uma conversa e de uma nota, e usar o plano do dia, ficam para o dono (só se confirmam com o Google real). Rollback: tudo é aditivo; apagar a pasta `agenda/` só faz as propostas tratadas voltarem.
