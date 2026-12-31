# Lumen reduzido: roadmap em fatias

**Data:** 2026-12-28 · **Estado:** aprovado pelo dono em 2026-12-28; F0–F6 concluídas, F7/F8 automatizadas concluídas (ver relatorio-f8.md); aguarda validação real e autorização do dono para mesclar na main, instalar e publicar.

As telas de referência estão em `imagens/`, as animações em `animacoes/`, e o `index.html` abre tudo navegável. São direção visual com dados inventados, não código do app.

## O que fica

| Função | Telas de referência |
|---|---|
| WhatsApp | 02 |
| E-mail | 03 |
| Personas, com a Segunda Mente | 07, 08, 16 |
| Lembretes | 04 |
| Agenda | 05, 22 |
| Tempo (clima) | 06 |
| Ditado | 09, 10, 19, 20, 21 |
| nanobot e Agentes: conversa, sessões, fila, permissões e cotas | 11, 12, 23, 24, 25, 29, 34 |
| GitHub | 13, 26, 27 |
| Chat "Mensagem para você mesmo", copiar texto da tela, checagens com instrução, leitura em voz alta, perfis por programa e clique através da ilha | a desenhar na F6 |
| Apoio: Hoje, busca, primeiros passos, ajustes, estados e ilha | 01, 14, 15, 17, 18, 28, 30 a 33 |

## O que sai

Controle do PC, navegação web e extensão do Firefox, radar e vigias, rotinas, ajudantes automáticos de repositório, sugestões pró-ativas e missões, Orbit, histórico da área de transferência, chat geral, comandos de voz ("OK Lumen"), leitura dos avisos do Windows, música, gravação de reuniões, personagem solto na área de trabalho, Google Tasks e backup no Drive.

## O que fica porque as funções mantidas usam

Ilha e avisos, silêncio, fila "Esperando você", ligação com o celular, login do Google, cofre de senhas, provedores de IA, registro de ferramentas e o servidor local que o nanobot usa para pedir trabalho.

## Fatias

Cada fatia é um commit na branch, com todos os testes passando antes da próxima.

### Fechamento de toda fatia: Impeccable em todos os módulos

Pedido do dono em 2026-12-28. Antes de fechar cada fatia:

1. Passar o Impeccable (crítica e auditoria) em todos os módulos que ficam: Hoje, WhatsApp, E-mail, Personas, Lembretes, Agenda, Tempo, Ditado, Agentes, GitHub, Ajustes, busca, primeiros passos e ilha.
2. Aplicar os refinamentos achados, seguindo o `DESIGN.md` e as telas de referência.
3. Repetir os testes e fazer um commit próprio do refinamento, separado da fatia.

Até a F5, o refinamento cuida do que continua valendo nas telas novas: textos, estados vazio, carregando e erro, foco, teclado, contraste e sobras das funções removidas. O visual que a F6 vai trocar fica para a F6.

### F0 · Ponto de volta
- Corrigir as duas falhas do clippy no aviso de e-mail; uma delas desligou um teste antigo.
- Guardar a 0.9.9 em commit, sem publicar.
- Medir o app atual: memória, processador e tamanho.
- **Pronto quando:** testes, clippy e formatação passam.

### F1 · Separar o que fica do que sai
- Tirar de `proativo` só o que é usado: silêncio, entrega de avisos e conversa sem resposta.
- Separar o ditado do controle do PC, da web e dos comandos de voz.
- Separar WhatsApp e e-mail das rotinas e das sugestões; a memória que eles usam vira módulo próprio.
- **Pronto quando:** nenhuma função mantida usa módulo que vai sair.

### F2 · Remover o agente desktop e o agente de internet
- Controle do PC, navegação web, extensão e programa auxiliar do Firefox, com testes e telas.

### F3 · Remover a automação
- Radar, vigias, rotinas, ajudantes, sugestões e missões. O resultado de CI do GitHub passa a ser lido pela própria função GitHub.

### F4 · Remover o restante
- Orbit, área de transferência, música, chat geral, comandos de voz, avisos do Windows, gravação de reuniões e personagem da área de trabalho.
- Limpar, no computador, os registros externos só do que saiu. Os registros dos agentes ficam.

### F5 · Simplificar e otimizar
- Unir código repetido e tirar dependências, permissões e configurações sem uso.
- Aplicar as otimizações da tabela abaixo.

### F6 · Telas novas
- Nova navegação e as telas de referência, uma função por vez, com estados vazio, carregando e erro.
- Animações com respeito a "reduzir movimento" do Windows.

### F7 · Refinar função por função
- Nesta ordem: Lembretes, Agenda, Tempo, Personas, E-mail, WhatsApp, Ditado, nanobot e Agentes, GitHub.
- Em cada uma: seguir o fluxo inteiro, corrigir, repetir e registrar o resultado.

### F8 · Validar e entregar
- Documentos e testes atualizados, medidas repetidas e relatório separando real, simulado e não comprovado.
- **Só com autorização do dono:** mesclar na `main`, instalar e publicar.

## Donos dos arquivos

O Agent Teams não está habilitado neste ambiente. O trabalho usa subagentes comuns, com um dono por arquivo. `lib.rs`, configurações, navegação e estilos globais têm um único dono. F1 a F5 vão em sequência; em F6 e F7, funções em arquivos diferentes podem andar juntas, com uma compilação pesada por vez.

## Otimização

Medido no Lumen 0.9.8 instalado, por 30 segundos, com o computador a 71% de carga. É um retrato, não a medida oficial de antes.

| Ponto | Hoje | O que fazer |
|---|---|---|
| Memória privada somada | cerca de 776 MB | Fechar janelas que saem e criar as outras só no uso |
| Processo gráfico | 317 MB e 9,3% de um núcleo | Parar os desenhos quando nada muda |
| Janela que mais desenha | 7,1% de um núcleo | Desenho a 20–24 quadros por segundo, já escrito na 0.9.9 |
| Processo principal | 4,8% de um núcleo | Achar a causa em F0; menos consultas em F2 a F4 |
| Interface no pacote | 16,8 MB | Retratos de 10,07 MB em PNG passam para WebP; no teste, 0,34 MB |

**Metas a confirmar por medida:** perto de 0% de processador com a ilha parada e nenhum agente trabalhando, e interface abaixo de 8 MB.

## Dados salvos

Os arquivos das funções removidas ficam no disco. Só são apagados com confirmação do dono.
