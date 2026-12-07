# Lúmen — Anotador: Revisar, buscar e vincular

**Status:** proposta para implementação, sem código. **Alvo:** Hub do Windows, Tauri 2/Rust/TypeScript. **Base da leitura:** Lúmen `c7e8185a`, Blinko `5a962d93`.
[Roadmap](../../arquivadas/etapas/anotador-inbox-busca.md) · [Plano técnico e testes](../plans/2026-12-03-anotador-inbox-busca.md) · [Pesquisa e fontes GitHub](../../pesquisas/blinko-e-referencias-anotador.md)

## O que queremos

Capturar uma ideia e poder reencontrá-la e decidir o que fazer depois. Hoje o Lúmen já captura texto e voz, guarda notas no Anotador, transcreve reuniões, oferece resumo, converte itens em tarefas e exporta Markdown. Preservar esses fluxos. O Blinko inspira a organização e a recuperação, sem instalar seu servidor nem copiar código.

## MVP: Revisar e busca local no Anotador

- Na aba existente do Hub, mostrar **Revisar (n)** e **Todas**. Mantenha uma lista simples no estilo atual, sem criar uma grade ou redesenhar a ilha. Cada linha: título, origem (quando conhecida), data e um trecho, sem gravar conteúdo da nota em logs.
- Uma **nova captura rápida** de texto ou voz concluída entra em Revisar. Não promover reuniões, falhas ou notas antigas indiscriminadamente. Em notas anteriores, manter **Todas** e oferecer ação explícita **Enviar para revisão**. Uma pendência antiga continua pendente, inclusive após reiniciar; não copiar a janela de 24 h do Blinko.
- **Manter** sai de Revisar, sem excluir. **Arquivar** sai de Revisar e da lista padrão, com filtro **Arquivadas** e ação de restaurar; o texto, exportação e links permanecem. **Virar tarefa** abre confirmação com título editável e não cria duas tarefas em clique duplo ou repetição. Reaproveitar as regras existentes de tarefas, sem aceitar datas ambíguas automaticamente; preservar link para a nota de origem. Se a tarefa não for persistida, a nota continua pendente. Permitir acessar a tarefa criada após sucesso. Arquivar nesta fase não é apagar.
- Campo **Buscar nas notas**: título, resumo e texto/transcrição, com comparação sem acento e sem distinção de maiúsculas em pt-BR; filtros por Ideia/Reunião e data, com categoria explícita para origem desconhecida. Resultados mostram origem, trecho e abertura do registro correto; quando possível, ao trecho da transcrição. Priorizar título e coincidências exatas; usar desempate estável por data e ID. Busca vazia mantém a lista; sem resultado não sugere conteúdo inventado.
- Não iniciar gravação, enviar texto externamente, habilitar personas, pedir resumo à IA nem acessar a rede apenas por revisar, arquivar, buscar ou abrir um resultado. Não alterar o comportamento dos modos de captura e resumo já existentes fora dessas ações. Navegação por teclado, foco visível, contraste e texto de estado; sem depender da cor para indicar pendência.

Exemplo: registrar uma ideia para o gravador Bento, achar pelo termo “gravador” dias depois, abrir o trecho e criar uma tarefa uma única vez após confirmar.

## Depois do MVP

1. **Vínculos manuais:** nota ↔ nota, nota ↔ projeto por ID estável onde já houver identidade confiável, e origem nota → tarefa. Mostrar “Relacionadas” e “Referenciada em”, sem construir um grafo completo. Renomear não quebra; arquivar preserva; origem removida fica marcada como indisponível, sem perder a tarefa.
2. **Obsidian:** usar a trilha [M3](../../arquivadas/etapas/m3-obsidian.md): cofre de teste, pastas autorizadas explicitamente, leitura separada e resultado que cita o arquivo. Não importar tudo, reorganizar o cofre ou tratar anexos/texto como instruções. Escrita, se aprovada no M3, só após o fluxo definido lá.
3. **Bento → Drive → PC:** em etapa separada, a placa grava e o áudio chega ao Drive sem depender do PC ligado. O piloto do Lúmen recebe um WAV **escolhido no Windows**, inclusive de uma pasta sincronizada autorizada, e o transcreve localmente em português com o motor existente onde viável. Sem login Google na placa, sem upload/monitoramento obrigatório pelo Lúmen. Consultar a [ponte parqueada](../../arquivadas/decisoes/parqueado.md) sem confundir os sentidos: aqui entrada de WAV no PC, não exportação automática de nota para o Drive. Opção de devolver só o Markdown à pasta mediante escolha explícita.
4. **Sugestões e busca semântica:** experimento posterior, só se consultas reais mostrarem lacuna. Sugestões não criam vínculos nem tarefas. Exibir fonte/trecho e oferecer fallback textual. Proibidos embeddings em nuvem por padrão, tarefas agendadas permanentes, indexação de cofre inteiro e coleta indiscriminada de transcrições.

## Fora do escopo

Postgres/Prisma, servidor do Blinko, marketplace, novo editor complexo, compartilhamento público, cópia de código/assets GPL-3.0, instalação externa, mudança no protocolo do Bento/Segunda Mente neste PR e automação que executa ações sem confirmação.

## Aceite

Checklist detalhado no [plano de implementação](../plans/2026-12-03-anotador-inbox-busca.md). MVP demonstrável: criar nota em modo avião, deixar para outro dia, reiniciar, localizar por termo com/sem acento, abrir exatamente a nota, criar tarefa com confirmação sem duplicar e arquivar/restaurar sem perder conteúdo. Conferir sem regressão no ditado, reunião, exportação Markdown e sincronização existente. Nenhum aceite de Windows real só com teste unitário.
