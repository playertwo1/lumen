# Revisão do Hub tela a tela (22/12/2026)

Revisão do app instalado, página por página, com as regras do `DESIGN.md`: um botão principal por tela,
vermelho só para erro, linha quieta e nada de caminho ou comando na frente do dono.

| Tela | O que atrapalhava | Mudança |
| --- | --- | --- |
| Todas | O banner ocupava um quinto da janela | Banner mais baixo |
| Menu | "Buscar ou executar" e o estado do ditado cortados | Textos mais curtos |
| Avisos, Rotinas | Faixas vazias entre os blocos | Lista ou nota vazia não ocupa espaço |
| Agentes | Sessão concluída com ponto vermelho; nome de pasta como título; todo botão laranja; caminhos de arquivo em cada linha | Ponto neutro (vermelho só em erro); título legível; botões neutros quando já instalado; caminho na dica do nome |
| Chat | "Ainda não entrou?" mesmo com a conta conectada | A dica só aparece para quem não entrou |
| Integrações | Client ID e segredo do Google abertos com a conta já conectada | Ficam em "Credencial do Google Cloud", fechado |
| E-mail | Erro com comando e caminho do computador | Frase simples que aponta o botão Abrir MailCraft |
| Agenda | Dia/Semana com a mesma cor da ação principal | Seletor de abas do Hub |
| Tarefas | Só "Concluídas" na tela, sem dizer que está em dia | Nota "Tudo em dia" |
| Regras, VIP, Palavras proibidas, Trechos | Dois botões principais iguais na tela vazia | O da área vazia fica neutro |
| Trechos | Campos dinâmicos com nome em inglês | Nomes em português; o texto inserido não muda |
| Resumo e vigias | Hora em dois números; lista de envios sempre aberta | Um campo de hora; envios em "Últimos envios" |
| Ajudantes | Título da PR cortado em uma linha | Até duas linhas |
| Celular | IP no selo e de novo logo abaixo | Selo só com o estado |

Fora desta rodada: escolher os aplicativos do Controle do PC numa lista e deixar a leitura das PRs mais rápida.

Aceite: testes, `tsc` e lint verdes; conferência no app instalado. Sem migração de dados: desfazer é reverter o commit.
