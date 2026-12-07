# J9 parte B — Rotinas, gatilhos e guardas do laço (spec curta)

**Fase:** J9.5 a J9.8 da etapa J ([fase](../../arquivadas/etapas/ajudante/J9-resumo-vigias.md)). **Decisões:** D10, D23 e D35 do [questionário](../../questionario/2026-12-04-lumen-ajudante.md); L-LE1 do [parqueado](../../arquivadas/decisoes/parqueado.md). A parte A (resumo do dia, vigias, antes do compromisso, vigia de CI) é de outro PR; aqui só existe o ponto de ligação do gatilho "um vigia".

## Rotina (J9.5)
- **Formato:** `{ id, nome, passos[], horario?, vigia?, aprovacao? }`. Cada passo é `{ ferramenta, argumentos }`: uma ferramenta **do registro** (nunca texto livre, nunca shell). No máximo 20 passos, 20 rotinas, nome de 1 a 40 caracteres e único (sem acento nem caixa). `perguntar_ao_dono` e `propor_rotina` não podem ser passos. Dois passos idênticos (mesma ferramenta, mesmos argumentos) são recusados: a guarda da J9.7 não os deixaria rodar.
- **Validação:** os argumentos passam pelo reparo trivial (J9.8) e pelo `validate_schema` do registro; ferramenta desconhecida, desabilitada ou argumento fora do schema invalida a rotina inteira. Rotina inválida não é salva nem executada (a validação roda de novo na hora de rodar, porque o registro pode ter mudado).
- **Onde fica:** `rotinas/rotinas.json` na pasta de configuração (gravação por temporário e troca). Só o necessário: nome, passos, horário, id de vigia, impressão aprovada, último dia e código da última execução. Nada de resultado de ferramenta, nada de log com argumentos.
- **Aprovação:** a **impressão** da rotina (SHA-256 de nome, passos, horário e vigia, em forma canônica) é o que o dono aprova. O Hub mostra todos os passos (ferramenta, risco, argumentos) e o clique em "Aprovar" grava a impressão que ele viu; o comando recusa se o conteúdo mudou desde então. Qualquer edição muda a impressão, então a rotina volta a "aguarda aprovação" e não roda (nem por horário nem por vigia) até nova aprovação. Só a janela do Hub chama os comandos de salvar e aprovar.
- **O modelo propõe, nunca salva:** a ferramenta `propor_rotina` (risco baixo, só no chat do Lumen) guarda a proposta **só em memória** (até 3, some ao reiniciar). A proposta vira cartão no Hub com todos os passos; "Aprovar e salvar" é o clique do dono, "Descartar" a joga fora.
- **Risco:** o do registro, sem mudança. Médio pede o clique na primeira vez como em qualquer chamada; alto pede clique **toda vez**, também dentro de rotina aprovada (o motor de permissões nunca lembra o alto). Aprovar a rotina não concede nada além disso.

## Gatilhos (J9.6)
- **Pedido:** no chat do Lumen (e na voz, que entra pelo mesmo caminho) e no chat próprio da J7, só a frase fechada `rodar NOME` / `rodar a rotina NOME` / `rodar rotina NOME`. Só vira pedido se existir uma rotina com esse nome; senão o texto segue como conversa normal (no chat do Lumen) ou o Lumen diz que não achou (no chat próprio). Não abre texto livre. No Hub, o botão "Rodar".
- **Horário com data de fim:** `horario = { hora, minuto, ate? }`, todo dia no fuso do dono (`America/Sao_Paulo`, o mesmo das tarefas), com `ate` (`aaaa-mm-dd`, inclusivo) opcional: "todo dia até sexta". **Janela de 5 minutos:** se o Lumen estava desligado ou ocupado, a execução perdida é pulada, não recuperada. No máximo uma vez por dia (o dia fica gravado).
- **Agendador sem timer parado:** `agendador::rearmar` só cria a tarefa de espera quando existe rotina aprovada com horário que ainda não passou do `ate`; senão não há tarefa nenhuma (0 % de CPU). A tarefa dorme até o próximo instante, em fatias de no máximo 60 s (para o computador que dormiu), e se encerra sozinha quando a última rotina com horário sai. Roda de novo a cada salvar, aprovar, apagar e na abertura do app. Não dispara com a pausa rápida ligada nem com outra execução em andamento (a janela segue valendo).
- **Ponto de ligação para a parte A (vigia):** `rotinas::gatilho::disparar_por_vigia(app, vigia_id)` roda, em ordem, as rotinas **aprovadas** cujo `vigia` é esse id; a versão genérica `disparar(vigia_id, store, rodar)` recebe a função que roda cada rotina e é o que os testes usam, com um vigia falso. A parte A só chama essa função quando o vigia dispara; não há agendador de vigias aqui.
- **Falha:** a rotina para no **primeiro** passo que falhar, nega, expira ou é cancelado; os seguintes não rodam. O relato diz o que foi feito, o que falhou e o que não rodou.

## Guardas do laço (J9.7), no chat e nas rotinas
1. **Cinco resultados iguais seguidos** (a mesma observação devolvida ao modelo, inclusive a de "já executada") param o laço com resposta final.
2. **Teto de 30 rodadas por ativação de rotina** (`MAX_RODADAS_ROTINA`). Uma rotina tem no máximo 20 passos, então hoje o teto é uma rede de segurança; ele vale para qualquer executor que reuse o contador.
3. **Mesma ferramenta com os mesmos argumentos não executa duas vezes no mesmo turno**: a chave é a ferramenta mais o JSON com chaves ordenadas e já reparado. A segunda tentativa não executa; o modelo recebe "já executada neste turno" e o resultado anterior. Numa retomada depois de `perguntar_ao_dono`, as chamadas do histórico entram na lista.

## Reparo e prazo (J9.8)
- **Reparo trivial**, antes de validar: texto de inteiro ("20", " 20 ", "20%", "-5") vira número **só quando o schema da propriedade pede `integer` ou `number`**; espaços nas pontas de qualquer texto saem. Nada mais: argumento ausente continua erro (nenhum padrão é inventado), texto que não é só um número ("vinte", "20 por cento", "2,5") não é mexido, nem enum, nem nome de ferramenta.
- **Prazo total por turno: 120 s** de tempo ativo (`PRAZO_TURNO`). Modelo, ferramentas e tentativas dividem o mesmo prazo; o **tempo esperando o clique do dono não conta** (o pedido de aprovação tem prazo próprio). Cada chamada ao modelo é limitada ao que resta. A resposta final **não usa o modelo**: é montada na hora a partir do que foi feito ("Não deu tempo… Feito: … Falhou: … Faltou: …"), então ela sempre existe. Uma ferramenta que já está executando não é interrompida pelo prazo (ela tem o timeout dela). O mesmo prazo vale para uma ativação de rotina.
- **Pausa rápida:** o laço confere a pausa no começo de cada passo e a espera do modelo e da ferramenta já é cortada pelo cancelamento que a pausa dispara. Testado com cancelamento no meio de uma espera do modelo e no meio de uma rotina.

## Hub
Página "Rotinas" (menu do ajudante, ao lado de Avisos): propostas do Lumen, lista de rotinas com os passos, risco, horário, vigia, estado (aguarda aprovação / aprovada / última execução), e os botões Aprovar, Editar, Apagar, Rodar; formulário de edição (nome, passos com ferramenta e argumentos em JSON, horário, vigia). Tudo vazio e desligado por padrão: sem rotinas, nada roda e nada agenda. Estilo das telas da etapa J (`av-card`, `hub-note`, botões do `ui.ts`). Frases novas só em pt-BR (`extra.json`, `PT_BR_ONLY`, `tests/i18n.test.mjs`).

## Privacidade e log
O log recebe só frases fixas ("rotinas: rotina concluída", "rotinas: passo falhou") sem nome de rotina, argumentos nem resultados. Nada é enviado a outra pessoa: as ferramentas já exigem o clique que exigem hoje.

## Testes
Rust (`cargo test --lib`): reparo ("20%" vira 20, ausente continua erro, texto estranho intocado); cinco iguais; mesma chamada não repete; prazo estourado com modelo que não para e relato do que faltou; pausa/cancelamento no meio; rotina inválida (não salva, não roda, mudada depois de aprovada não roda); falha no passo 2 impede 3 e 4; risco alto pede clique a cada execução e negado para; agendador com relógio falso (horário, data de fim, janela perdida, uma vez por dia, sem tarefa sem rotina com horário); vigia falso; gramática `rodar NOME` nos dois chats. TypeScript: página do Hub.

## Fica para o teste real
Uma rotina de verdade ("modo programar") com horário, o clique dos passos médio e alto na ilha, o 120 s com um modelo real lento e a pausa rápida durante uma rotina.

## Rollback
Apagar `rotinas/rotinas.json` (ou apagar as rotinas no Hub) desliga tudo. As guardas do laço não têm configuração; não há migração.
