# Lumen proativo: a ilha puxa a conversa

**Data:** 2026-12-12. **Pedido do dono:** "pensei no UI/UX no Lumen falando comigo, sendo mais proativo". **Decisão do dono (2026-12-12, cartão no projeto):** fazer tudo, inclusive voz e a L-LB3, o que revisa a D10 só no ponto da L-LB3 (uma rotina com instrução pode chamar o modelo no horário, com teto e corte de cota). **Base:** `main` na 0.8.3.

## O problema

O Lumen já tem resumo do dia, vigias, aviso antes do compromisso (J9), avisos pró-ativos (J6) e voz. Mas tudo vem desligado, mora no Hub e, quando sai, sai como contagem num aviso de 9 s ou no chat "Mensagem para você mesmo". O dono não sente o Lumen falando com ele.

## A ideia: falas

Uma **fala** é um cartão curto que a ilha abre sozinha: o personagem, 1 a 3 linhas e até 3 botões. Ela não grava nem envia nada; os botões abrem a aba certa ou fazem uma ação que já existe e é reversível (adiar tarefa, com Desfazer).

Regras de todas as falas:
- saem pelo agendador único do resumo e dos vigias (`vigia/agendador.rs`); nenhum timer novo. Com as falas e os vigias desligados, nada roda (0 % de CPU);
- nada no silêncio do dono (o mesmo da J6, padrão 22h às 7h); o que cair no silêncio é pulado, não recuperado (como as janelas perdidas da J9.3);
- pausa rápida (`PAUSED`) e ilha pausada calam tudo;
- texto montado em Rust por funções puras com testes; nomes de pessoas só com "Mostrar nomes nas falas" ligado (desligado por padrão, a ilha pode estar numa tela compartilhada; sem ele, a fala diz "1 conversa esperando");
- histórico local só com tipo, hora e resultado (`mostrou`, `clicou`, `dispensou`, `pulou`), nunca o texto;
- frases novas só em pt-BR.

## 1. Bom dia

- Uma vez por dia, a partir do horário escolhido (padrão 08:00, igual ao resumo da J9.1), na primeira vez que o agendador roda com o dono presente. Se o PC estava desligado, sai na primeira abertura do dia até as 12:00; depois disso o dia é pulado.
- Texto, só com o que existe, nessa ordem e no máximo 3 linhas: "Bom dia, {nome}." + o próximo compromisso ("Às 10:00, Revisão da oficina") + tarefas atrasadas e de hoje + conversas esperando e e-mails não lidos. Fonte sem leitura some da fala (nunca vira zero). Dia vazio: "Bom dia, {nome}. Nada marcado para hoje."
- Botões: **Ver meu dia** (abre a ilha grande na aba Meu dia), **Responder** (só com conversa esperando; abre a aba Conversas), **Depois** (fecha).
- **Ligado por padrão** (não gasta modelo). Ajuste em Hub → Ilha → Geral: ligar, horário (05:00 a 11:00) e "Mostrar nomes nas falas".
- Feito em TypeScript, como o resumo de segunda (`recap/recap.ts`): `core/falas.ts` (texto e regra, puros, com testes), `core/bom-dia.ts` (junta agenda, tarefas, quadro e e-mail), `views/fala.ts`. Sai quando a saudação de abertura acaba, 8 s depois de abrir o app e quando a ilha acorda do escondido; o dia em que saiu fica no armazenamento da janela da ilha. Respeita a pausa, o perfil "só avisos importantes" e não cobre aprovação nem o que o dono estiver fazendo. O silêncio da J6 ainda não é lido aqui: com o padrão (22h às 7h) e o bom dia a partir das 05:00, só um silêncio que termina depois do horário escolhido muda algo; entra junto com as cutucadas.

## 2. Cutucadas

Falas de um motivo só, no momento certo:
- compromisso começa em 10 min (com "Entrar" quando há link), além do contexto de 30 min da J9.4 que continua;
- tarefa com hora vence em 1 h;
- promessa do dono vence hoje (J6.2);
- conversa esperando além do limite da J6.1.

- **Teto de 3 cutucadas por dia.** Passado o teto, o motivo continua como hoje (aviso curto e contagem), sem abrir fala.
- Cada cutucada tem **Menos disso**: aquele tipo fica calado por 7 dias (o Hub mostra e deixa reativar).
- Uma cutucada nunca interrompe uma aprovação de agente nem o que o dono estiver fazendo na ilha: nesse caso sai o aviso curto de sempre, na hora.
- **Ligado por padrão.**
- **Feito na primeira entrega:** compromisso em 10 min (o aviso gentil da ilha vira fala, com Entrar quando há link) e conversa esperando (o aviso urgente da J6 vira fala, só com a contagem). Tarefa com hora já tem o lembrete acionável da L4 e promessa vence hoje sai no grupo da J6; ficam como estão. Ajustes em Ilha → Geral: "Cutucadas" e a lista dos tipos calados com "Reativar". O teto do dia fica no armazenamento da janela da ilha; os calados, no `settings.json` (`falaCutucadas`, `falaCaladas`).

## 3. Fechar o dia

- Dias úteis, no horário escolhido (padrão 18:00), só se houver tarefa de hoje aberta ou atrasada.
- Texto: "Ficaram {n} tarefas de hoje." (+ "e {m} atrasadas").
- Botões: **Adiar tudo para amanhã** (adia para amanhã, com a mesma hora, cada tarefa aberta de hoje e atrasada; as recorrentes ficam como estão), **Ver meu dia**, **Depois**. Depois de adiar, a fala vira "Até amanhã!" com **Desfazer** enquanto estiver aberta.
- **Ligado por padrão.** Ajuste em Ilha → Geral (15:00 a 21:00). Sai, como o bom dia, quando a ilha acorda, ao abrir o app e na releitura de 5 min da agenda com a ilha à vista; até as 22h.

## 4. Ler em voz alta

- Opção "Ler as falas em voz alta", **desligada por padrão**, em Hub → Ilha → Geral, junto das outras falas.
- Usa a saída de voz que já existe (`voice::speak`: sistema ou ElevenLabs; "desligada" vale).
- Não fala com outra voz em ação (comando de voz, turno falado), com o Anotador gravando nem fora das 7h às 22h. O "Até amanhã!" depois de adiar não é dito.
- Comando novo `voice_say_fala` (`voice/mod.rs`): limpa o texto (sem controle, até 400 caracteres) e chama o mesmo `speak` da voz.

## 5. Rotina com instrução (L-LB3)

Como no [estudo do LangBot](2026-12-11-estudo-langbot.md#l-lb3--rotina-com-instrução-que-pode-decidir-não-avisar-m-precisa-de-decisão-sobre-a-d10):
- tipo novo de rotina, `instrucao`, **desligado por padrão**: o texto do dono entra na impressão aprovada; mudou, volta a pedir aprovação;
- no horário, uma chamada ao cérebro escolhido pela cota, só com ferramentas de **risco baixo e só leitura**; nenhuma de risco médio ou alto, nem `perguntar_ao_dono`;
- a resposta é um JSON curto (L-MB1 e L-MB2, [estudo do OpenMausBot](2026-12-12-estudo-openmausbot.md)): `{"avisar": false}`, vazio ou o `[NADA]` antigo não geram fala ("pulou"); texto fora do formato é "falhou" e nunca vira fala; retrato igual ao da última chamada da mesma instrução não chama o modelo ("sem_novidade", sem contar no teto); `{"avisar": true, "texto": …}` vira uma fala com o texto do modelo (sanitizado, até 280 caracteres) e **Abrir no chat**;
- abaixo de 10 % nas duas assinaturas não chama ninguém (D23, "sem_cota");
- **teto de 6 chamadas por dia somando todas as rotinas com instrução**, e no máximo 1 por rotina por horário; horário perdido não é recuperado;
- registro só com `pulou`, `avisou`, `sem_cota` ou `falhou`, nunca a resposta.
- **Como saiu:** em vez de ferramentas, o modelo recebe um retrato só de leitura que a ilha já tem (agenda de hoje, tarefas atrasadas e de hoje, conversas esperando com o resumo, remetente e assunto dos e-mails não lidos), marcado como dado e com `<` e `>` escapados; sem ferramenta nenhuma, nada pode ser feito em nome do dono. As instruções (até 5, 300 caracteres) ficam em `settings.json` (`falaInstrucoes`) e são editadas em Ilha → Geral → "Checagens com IA": salvar ali é a aprovação do dono, e a ilha manda só o id ao Rust (`falas::falas_instrucao_rodar`), que lê o texto salvo. Janela de 1 h depois do horário, conferida nos mesmos momentos das outras falas; uma tentativa que falha (cérebro sem resposta, ocupado ou fora do formato) tenta de novo aos 15 e 30 min dentro da janela, e o dia só é marcado quando o Rust diz um fim que encerra (L-MB3); o teto de 6 por dia fica em `falas-instrucoes.json` (só o dia e a contagem). Se o dono estiver ocupado, a fala espera a próxima volta tranquila.

## Ordem e entregas

Um PR por item, nessa ordem: 1, 2, 3, 4, 5. A ilha grande compacta (cabeçalho com contadores nas abas) vem depois, em outro PR.

## Aceite

- Testes com relógio falso: bom dia uma vez por dia, depois do horário, pulado depois das 12:00 e no silêncio; teto de 3 cutucadas; "Menos disso" cala 7 dias; fechar o dia só em dia útil e só com tarefa aberta; teto de 6 chamadas da L-LB3 e corte abaixo de 10 %.
- Testes dos textos: com e sem nomes, fonte sem leitura, dia vazio.
- Teste que varre os módulos novos atrás de timer, como já existe na J6.
- Real (dono): 5 dias úteis com bom dia, cutucadas e fechar o dia ligados, contando falas úteis, dispensadas e "Menos disso".
