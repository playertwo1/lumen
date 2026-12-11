# Estudo: o que o OpenBot tem para o Lumen como assistente pessoal

**Data:** 2026-12-11. **Fonte:** [CopilotKit/OpenBot](https://github.com/CopilotKit/OpenBot), commit `40123e0` (2026-12-11). Foram lidos o README, `docs/how-openbot-works.md`, `proactivity.md`, `routines.md`, `approvals.md`, `automatic-learning.md`, `personal-edition.md`, `web-research.md`, trechos de `using-openbot.md` e `coworkers.md`, além do adaptador `agent-antigravity/`. **Estado:** o dono trouxe os itens A e B para o roadmap em 2026-12-11, como O1 a O9 em "Trabalho novo" (seção 6). Os itens C ficam só como referência. Correspondência: A1 → O2, A2 → O3, A3 → O4, A4 → O5, B1 → O6, B2 → O7, B3 → O8 ("só nesta conversa"). As anotações MCP (O1) foram descartadas pelo dono em 2026-12-11, porque os agentes rodam em modo liberado e o aviso de risco não mudaria nada; o [PR #138](https://github.com/playertwo1/lumen/pull/138) foi fechado, B4 → O9.

Este estudo revisa a [pesquisa de 2026-11-10](../../arquivadas/pesquisas/openbot-coucou.md). Desde então, o OpenBot ganhou uma edição pessoal e um app desktop Tauri. O Lumen, por sua vez, já trouxe boa parte das regras dele.

## O que o OpenBot é hoje

Um espaço de "colegas de IA" (Bots) organizado em oito peças: Conversas, Rotinas, Memória, Habilidades, Apps, Computador, Aprovações e Atividade.

Desde a pesquisa anterior, três coisas mudaram:
- A **edição pessoal** (`OPENBOT_EDITION=personal`) roda para uma pessoa só, sem login, com um único "Personal Assistant".
- O **OpenBot Desktop** (Tauri) instala essa edição com Docker, PostgreSQL, um contêiner de computador e o servidor.
- O **Chief of Staff** faz um resumo da manhã e olha os apps a cada 4 horas.

A base continua sendo um servidor com banco e contêineres. O aprendizado automático depende da CopilotKit Intelligence, que tem licença separada do template MIT.

## O que o Lumen já tem

| No OpenBot | No Lumen | Onde |
| --- | --- | --- |
| Rotina para sozinha depois de 100 passos | Teto de 30 rodadas por rotina e prazo de 120 s por turno | `mochi/guardas.rs` (J9.7) |
| Bot que anda em círculos: avisa uma vez, depois para | Para depois de 5 resultados iguais; a mesma chamada não roda duas vezes no turno | `mochi/guardas.rs` |
| Regra do cansaço: desliga depois de 10 falhas | Vigia desligado depois de 10 falhas seguidas | `vigia/estado.rs` (`MAX_FAILURES`) |
| Janela perdida é pulada, não recuperada | Igual | D10 |
| Só a pessoa marca uma tarefa como feita | Dispensar, marcar como feita e preencher a data são cliques do dono | `proativo/mod.rs` |
| Avisos do Chief of Staff: Agora e Hoje, com só o Agora notificando | Silêncio das 22h às 7h, agrupamento a cada 2 h, só os urgentes passam na hora | `proativo/dose.rs` (D25) |
| Mudança só por cartão, nunca direto de rotina | Rotina proposta por cartão e aprovada inteira | `hub/pages/rotinas.ts` (J9.5) |
| Cartão de aprovação sem JSON, lendo os argumentos pelo nome | Cartões de ação | OpenBot 01 (0.7.45) |

O Lumen também escolheu, de propósito, vigias **sem modelo** (D10). O Chief of Staff, ao contrário, chama o modelo a cada olhada, com limite de 24 por dia. Esta decisão continua certa para o Lumen: não gasta cota à toa.

## O que trazer

A ordem é por valor para o dono e por tamanho. Cada item respeita as regras do fork:
- nada é enviado sem clique;
- sem telemetria;
- tudo local;
- nada de JSON, caminho ou token para o dono preencher.

### A. Pequenos e no caminho da J6 (avisos pró-ativos)

**A1. "Útil" e "Não foi útil" em cada aviso, mais a lista "O que o Lumen aprendeu".**
- **No OpenBot:** cada item levantado tem os dois botões. "Não foi útil" ensina o que não levantar, e as regras aprendidas ficam numa lista que a pessoa edita.
- **No Lumen:** um clique em "Não foi útil" num aviso de conversa esperando oferece "Não avisar mais sobre esta conversa" ou "Esperar mais antes de avisar". A regra fica em Ajustes como uma frase, com um botão para apagar. É regra local, sem modelo.
- **Ganho:** o dono corrige o ruído na hora em vez de desligar tudo. Também ajuda o CP6, que pede contar avisos úteis e ruído numa semana.
- **Decisão do dono:** a D26 recusou "números no app". Estes botões mudam o comportamento e não viram painel de números. A contagem, se existir, fica só local.

**A2. "Seguros" e "Avisar mesmo assim".**
- **No OpenBot:** o que foi segurado aparece numa lista "Held back", com "Raise anyway".
- **No Lumen:** o que a dose segurou (silêncio ou grupo das 2 h) aparece numa linha da aba de avisos, com "Avisar agora". Hoje fica escondido até o grupo sair.

**A3. Pausa sozinha quando ninguém responde.**
- **No OpenBot:** a proatividade pausa se nada é respondido.
- **No Lumen:** depois de N dias (sugestão: 5) sem nenhum clique em aviso, o Lumen manda um último aviso ("Parei de avisar porque nada foi aberto. Religar?") e para. Evita que o dono passe a ignorar a ilha.

**A4. "Testar" um vigia com o que já aconteceu.**
- **No OpenBot:** uma verificação nova roda "Test" sobre eventos passados antes de ser ligada.
- **No Lumen:** ao criar um vigia, o botão "Testar" mostra o que ele teria avisado nos últimos 7 dias. Para o CI, pelos runs que o `gh` já lista; para o WhatsApp, pela cópia cifrada da J1. Não chama modelo e não grava nada.

### B. Médios, depois da validação da J9 e da J7

**B1. Rotina por frase.**
- **No OpenBot:** uma caixa recebe "toda segunda às 9, …". Uma **leitura que não grava nada** devolve uma de quatro respostas:
  - pronta;
  - falta algo (hora, evento ou "uma vez agora");
  - recusada, com o porquê;
  - não é rotina.

  O que não cabe é recusado e **nunca levado ao permitido mais próximo** ("um horário mudado é um horário adivinhado"). Depois de salvar, aparece "Desfazer".
- **No Lumen:** a caixa fica no topo da página Rotinas. O cérebro conectado lê a frase e abre o formulário atual já preenchido, com os passos que o dono vê e aprova como hoje. "Desfazer" vale só logo depois de salvar. Aplica às rotinas a preferência do dono por assistentes e cliques no lugar de campos técnicos.
- **Depende de:** cérebro conectado. Sem ele, a caixa some e fica só o formulário.

**B2. Escrever enquanto o Lumen trabalha.**
- **No OpenBot:** a mensagem enviada durante um turno entra como "Na fila" e chega ao Bot no passo seguinte. "Enviar agora" interrompe o turno.
- **No Lumen:** fila no chat próprio (J7). Hoje é preciso esperar o turno acabar.

**B3. Aprovar "nesta conversa".**
- **No OpenBot:** quatro respostas: uma vez, nesta conversa, sempre para este Bot, negar. O tipo de ação (apagar, enviar, compartilhar, publicar, pagar) é reconhecido pelo **verbo no nome da ferramenta** e pelo `destructiveHint` do MCP, nunca pelo conteúdo. Pagamento e senha continuam sempre com a pessoa.
- **No Lumen:** o risco já é fixo por ferramenta ([AGENTS.md](../../../AGENTS.md), "Risco e clique"). Baixo executa direto. Médio pede clique na primeira vez e oferece "sempre permitir esta ferramenta". Alto pede clique toda vez e nunca é lembrado. Duas coisas do OpenBot cabem aí:
  - "Só nesta conversa", como meio-termo para o **médio**, além de "sempre". O alto continua perguntando toda vez.
  - O inverso do `destructiveHint`: o Lumen é **servidor** MCP das CLIs (`mochi/mcp_server.rs`) e hoje não anota as ferramentas dele. Publicar `readOnlyHint` e `destructiveHint` a partir do risco fixo de cada ferramenta faz o Claude Code, o Codex e o Antigravity também perguntarem antes das de risco alto. É pequeno e não muda nenhuma regra.

**B4. Trazer memória de outro assistente.**
- **No OpenBot:** a pessoa copia um prompt, cola no ChatGPT, Claude, Gemini ou Grok, cola a resposta de volta e vê cada fato antes de aprovar. Colar a mesma resposta duas vezes não duplica nada.
- **No Lumen:** bate com a decisão J13.3 (fatos entram como sugestão até o dono aprovar). Não precisa de chave nem de API.
- **Depende de:** J13.4, que está condicionada às 10 perguntas da J13.1.

### C. Só como referência

- **Aprendizado automático, "Teach a Bot" e habilidades aprendidas:** dependem da CopilotKit Intelligence (licença separada e servidor). O caminho local continua sendo o [PR #22](https://github.com/playertwo1/lumen/pull/22), depois da J13.
- **Busca na web sem chave** (Parallel, Exa e Firecrawl gratuitos): as buscas e endereços vão para terceiros. Pela regra "rede só para serviços que o dono configurou", só entraria como provedor opcional da J16, desligado por padrão, e só com um caso real.
- **Pastas do computador:** o modelo do OpenBot é pasta escolhida no seletor do sistema, só leitura, pergunta antes de cada edição ou comando, e acesso que termina ao fechar. É uma boa conferência para a J15; o Lumen já segue a mesma linha.
- **Adaptador do Antigravity** (`agent-antigravity/`): ensina que o harness do Antigravity perde o histórico ao reiniciar, e por isso o OpenBot manda a conversa inteira a cada sessão. Só interessa se a [ponte AG-UI parqueada](../../arquivadas/decisoes/parqueado.md) voltar.
- **Servidor, PostgreSQL, Docker, contêiner de computador, política Cedar e edição de equipe:** não cabem num app local de uma pessoa.

## Ordem sugerida

1. A1 a A4, numa fase curta depois do CP6. Juntos, mudam pouco código (`proativo/` e `vigia/`) e atacam o maior risco registrado na D26: o dono silenciar o Lumen por ruído.
2. B1 e B2, depois do CP9 e da validação do chat próprio.
3. B3: "Só nesta conversa" precisa de spec própria, porque mexe na regra de aprovação. As anotações MCP foram descartadas.
4. B4 entra pela J13.4, se a J13 abrir.

## Licença

O template do OpenBot é MIT: copiar código exige manter o aviso de copyright. As ideias acima são de comportamento e não copiam código. Nada da CopilotKit Intelligence entra no Lumen.
