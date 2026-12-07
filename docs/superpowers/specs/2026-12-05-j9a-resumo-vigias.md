# J9a — Resumo do dia, vigias, antes do compromisso e CI (J9.1 a J9.4 e J9.9)

> Fase: [J9](../../arquivadas/etapas/ajudante/J9-resumo-vigias.md). Decisões: D10, D19, D22, D23, D25, D35 do [questionário de 2026-12-04](../../questionario/2026-12-04-lumen-ajudante.md). Rotinas e guardas do laço (J9.5 a J9.8) são a parte B, em outro PR.

## O que entra
Um módulo novo `windows/src-tauri/src/vigia/` e a página "Resumo e vigias" no Hub. Tudo vem **desligado**; o dono liga no Hub.

- **J9.1 Resumo do dia.** No horário escolhido o Lumen monta um resumo só com contagens (conversas esperando resposta, tarefas de hoje, compromissos de hoje, e-mails não lidos da conta pessoal, itens do Orbit, cota, CI e builds locais) e o manda para a ilha e para o chat próprio. Sem modelo.
- **J9.2 Vigias** de um catálogo fixo: mensagem de uma pessoa, e-mail de um remetente, CI falhou num repositório, tarefa vence hoje, cota abaixo de 20 %.
- **J9.3 Regras:** desligado na 10ª falha seguida, janela perdida pulada, próxima execução gravada, histórico só com id, hora e resultado.
- **J9.4 Antes do compromisso:** 30 min antes de um evento, o contexto (últimas mensagens da conversa da pessoa, tarefas e promessas ligadas).
- **J9.9 CI:** o vigia de CI lê pelo `gh` do dono; os resultados de `npm test` e `cargo build` vistos pelos hooks entram no resumo.

## Valores escolhidos (os que a fase deixou para a spec)
| Item | Valor |
|---|---|
| Horário padrão do resumo | 08:00 no fuso do dono (`America/Sao_Paulo`), ajustável (hora e minuto) |
| Resumo atrasado (PC desligado) | sai na primeira checagem depois do horário, uma vez por dia (guarda a data) |
| Intervalo dos vigias | mínimo 1 min, máximo 1440 min. Padrão: mensagem 5, e-mail 5, CI 10, tarefa 30, cota 15 |
| Quantos vigias | no máximo 12 |
| Alvo de cada vigia | mensagem: uma conversa da cópia cifrada (id do cartão); e-mail: trecho do endereço do remetente (3 a 80 caracteres, sem espaço); CI: `dono/repositório`; tarefa e cota: nenhum |
| Falhas | 10 seguidas desligam o vigia (e avisam uma vez); qualquer leitura boa zera. Cota sem dado atual não conta como falha |
| Janela perdida | se `agora - próxima > intervalo` a execução é pulada (registrada como "pulada") e a próxima é `agora + intervalo`; nada é recuperado |
| Cota baixa | abaixo de 20 % de saldo na pior assinatura conhecida; só volta a avisar depois de subir a 20 % ou mais |
| Mensagem e e-mail | a primeira leitura só marca o que já existe (sem aviso); depois avisa a cada mensagem nova da outra pessoa (mensagem) ou e-mail novo não lido do remetente |
| CI | `gh run list --repo R --limit 1 --json databaseId,status,conclusion,headSha,workflowName`, 20 s de prazo, sem token no app. Estados: passou, falhou, rodando, neutro, desconhecido. Qualquer erro do `gh`, falta de rede ou saída ilegível é **desconhecido** (nunca passou) e conta como falha de leitura. Avisa uma vez por execução que falhou |
| Antes do compromisso | 30 min; agenda lida a cada 5 min (janela de 2 h) e conferida a cada minuto; avisa uma vez por evento; passa na hora fora do silêncio, e dentro do silêncio espera o fim dele (se o evento ainda não começou) |
| Dose | a da J6: o silêncio do dono (22h–7h por padrão) vale para tudo; só o "antes do compromisso" passa na hora; resumo e alertas dos vigias saem agrupados (uma dose a cada 2 h, instância própria do `Doser`) |
| Histórico | no máximo 30 por id e 300 no total: `{id, hora, resultado}` (resultado: ok, alerta, falha, pulada, desconhecida, enviada, desligado). Nunca texto |
| Onde fica o estado | `vigia/vigia.json` na pasta de configuração, no estilo do `proativo` (gravação por temporário e troca). Guarda a escolha do dono, ids em hash, datas e números; nenhum texto de conversa ou e-mail. O alvo de um vigia é escolha do dono |
| Agendador | **um só**: uma tarefa que só existe enquanto há resumo, "antes do compromisso" ou vigia ligado, dorme até o próximo instante devido (no máximo 60 s) e termina quando tudo é desligado. Não há timer por vigia |
| Chat próprio | só por `chat_proprio::notify_text`, que usa o envio da J7 (só o próprio número, marcador, teto por hora) |
| Gancho para a parte B | evento Tauri `vigia-disparou` (`{ id, kind }`) quando um vigia dispara, para o gatilho "um vigia" das rotinas |

## Privacidade
- O log recebe só frases fixas e contagens. Um teste varre o código atrás de texto no log.
- O toast e a ilha são genéricos. O chat próprio recebe contagens; o contexto do compromisso leva trechos curtos das últimas mensagens (com limite de tamanho) só para o próprio número do dono, como o `summary_text` da J7.
- O vigia de CI só lê status, commit curto e nome do workflow. Nenhum código nem log do projeto sai; não há token no app.

## CPU
Com nada ligado não existe tarefa, timer nem leitura (`ensure_scheduler` não cria nada). Com vigias ligados a tarefa acorda no máximo uma vez por minuto; a medida real com 3 vigias fica para o teste do dono (CP9).

## Testes (relógio falso)
Resumo no horário e na primeira abertura depois do PC desligado; janela perdida pulada; vigia desligado na 10ª falha; aviso 30 min antes uma vez só; CI que falha na rede nunca vira "passou"; resultado do CI com o commit e o workflow certos; varredura do código sem timer fora do agendador e sem texto no log.

## Fora desta parte
Rotinas, gatilhos de rotina, guardas do laço e prazo por turno (J9.5 a J9.8): parte B, em `mochi/`.
