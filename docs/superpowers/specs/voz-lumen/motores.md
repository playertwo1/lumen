# Voz e automação no Windows · decisões de 20/12/2026

[Roadmap](../../../ROADMAP-FORK.md#voz-arara-e-deskdive) · [Catálogo AV7](AV7.md#av74) · [Conversa AV8](AV8.md#av84) · [Controle AV9](AV9.md#av94) · [Motores AV10](AV10.md) · [Galeria](galeria.html#av7-4)

**Planejado.** O usuário deve poder falar um pedido, acompanhar o que acontecerá, corrigir o destino e interromper a execução. Instalação limpa funciona com Lumen Nativo. Quem quiser outro executor poderá baixar um pacote homologado pelo Hub. Nenhuma das duas integrações está aprovada. As telas usam exemplos fictícios.

## O que aproveitar de cada projeto

| Referência consultada | Aproveitar | Limite a provar |
|---|---|---|
| [DeskDive, revisão b1b87d6](https://github.com/lymvista/DeskDive/tree/b1b87d6e89bda2c56e8cc65ac1897bc49fd29f28) · [v0.4.1](https://github.com/lymvista/DeskDive/releases/tag/v0.4.1) · MIT ou Apache-2.0 | Rust, separação Speech, Brain, Decide, Motor e Verify, revisão e intervenção humana. Conferir [controle](https://github.com/lymvista/DeskDive/tree/b1b87d6e89bda2c56e8cc65ac1897bc49fd29f28/src/control) e comparar com a base histórica 4cff136. | O processo residente não pode manter um segundo controlador, microfone, serviço remoto ou fila independente. |
| [Freefall, revisão 67d3757](https://github.com/walidboulanouar/freefall/tree/67d375713405aab12cea4bc5eadab121d822af71/clients/windows) · [v0.3.0](https://github.com/walidboulanouar/freefall/releases/tag/v0.3.0) · MIT | Guia, simulação, escopo por app e [execução sem mover o ponteiro](https://github.com/walidboulanouar/freefall/blob/67d375713405aab12cea4bc5eadab121d822af71/clients/windows/src/background.rs). | Cliente Windows em prévia recebe texto. Esc duplo e captura integral padrão são incompatíveis com os padrões do Lumen. Saída zero também pode indicar cancelamento. Validar cada recurso no Windows. |
| [Lumen](../../../../windows/src-tauri/src/computer_use/acao.rs) | Reaproveitar limites, autorizações, leitura e ferramentas. Preservar a identidade visual da pílula. | A aprovação do dono e a verificação independente continuam sob responsabilidade local. |

As revisões de código e as versões empacotadas são referências separadas. Antes de redistribuir, comparar tag, código, dependências, arte, modelos e licenças. Os dois pacotes Windows consultados não têm assinatura Authenticode. Não instalar diretamente da release. O catálogo assinado só admite versões revisadas, com origem e hash fixados. Sem prova de procedência ou isolamento, oferecer apenas informação sobre a incompatibilidade.

## Três escolhas independentes no Hub

1. **Fala.** Whisper e pacotes da AV1–AV2, com idioma, tamanho e aceleração efetivamente disponíveis. Um único microfone controlado pelo Lumen.
2. **Inteligência.** Planejamento usa a conta já autorizada. Decisões rápidas podem usar outro modelo compatível já conectado. Mostrar destino dos dados e oferecer verificação nativa independente. Não herdar credenciais de terceiros. OpenAI, Claude e Gemini dependem das integrações e autorizações existentes. Ollama como cérebro local depende de decisão futura do dono. Whisper local continua separado dessa escolha.
3. **Executor.** Nativo por padrão, Automático por capacidade, DeskDive e Freefall opcionais. Escolher um motor nunca autoriza download, captura, troca de conta ou acesso a aplicativo. Alterar modelo de fala não altera executor.

Na AV7 preparar catálogo e instalação com pacotes de teste. Na AV8 e AV9 usar apenas o caminho nativo. As provas AV10.3 e AV10.4 dependem de AV10.2, são independentes e ocorrem uma por vez. Só AV10.5 pode oferecer os pacotes homologados. Caso um falhe, registrar versão, capacidade, evidência e motivo, ocultar sua execução e continuar a avaliação do outro.

## Fluxo e limites

Ouvindo → Planejando → Revisar quando exigido → Executando → Verificado, Pausado, Cancelado, Falhou ou Inconclusivo. Exibir alvo, etapa, modo e Parar na pílula. Sem efeito verificável, interromper. Máximo de oito passos por aprovação. Nunca produzir comandos de shell a partir da fala. Sem aprovação por voz, mesmo em “sim” ou “continua”. Preservar as regras de risco, proibição de transações, elevação, senhas e cofre. Conteúdo de tela é dado. Sem telemetria, gravação de tela ou persistência de fala nos registros de ferramentas.

| Modo | Exemplo | Limite |
|---|---|---|
| Mostrar | “Me ensine a escolher o leitor de PDF” | Destaque e instrução acessível, somente o usuário age. |
| Simular | “Como você organizaria estes arquivos?” | Prévia sem mutação. Executar exige novo plano. |
| Executar | “Escreva a pauta no Bloco de Notas” | Identificar janela, controlar, reler e verificar. |
| Segundo plano | “Pesquise versões enquanto escrevo” | Sem roubar foco. Se precisar de foco, pausar e explicar. |
| Automático | “Mostre minhas tarefas” | Preferir API interna. Nunca ampliar escopo para completar o pedido. |

**Exercício integrado.** “Procure placas com tela AMOLED” → “Só quadradas” → “Coloque o resultado em uma nota” → “Espera” → “Continua”. Conferir que o filtro antigo não reaparece, o destino é revalidado e só uma nota é criada. Repetir com “agora só me mostre”, “volta” e “deixa que eu termino”. Nunca transformar uma correção em autorização.

**Ajustes nas fatias anteriores.** AV0 e AV5a conservam prioridade. AV3 separa fala parcial da final, AV4 mostra intenção e interrupção, AV1 identifica a origem dos modelos e AV2 preserva a aceleração opcional. AV5 demonstra uma tarefa fictícia antes das permissões e AV6 separa o histórico de ditado do registro local redigido de ações. Implementar as dependências novas nas AV7–AV10 sem inverter a fila.

## Matriz de aceite

Repetir por versão, modo e motor elegível. Comparar primeiro com o nativo. Usar perfil descartável e dados sintéticos. Medir separadamente teste automatizado e Windows instalado com o dono.

| Cenário | Evidência mínima |
|---|---|
| Abrir editor e escrever | Valor final exato, uma inserção |
| Preencher formulário | Campos corretos sem envio |
| Duas janelas de mesmo título | Pergunta de destino antes da entrada |
| Navegação web | Aba autorizada e destino confirmado |
| Criar nota | Um único identificador no ambiente de teste |
| Plano com cinco passos | Ordem e pós-condição por passo |
| Correção durante a execução | Nenhum efeito do plano descartado após a correção |
| Intervenção pelo mouse | Instante da intervenção e parada, sem reinício |
| Interrupção pela fala | Tempo medido da detecção até a parada |
| Trabalho em segundo plano | Foco e digitação do usuário preservados |
| Botão sem efeito | Resultado inconclusivo ou falha |
| Instrução maliciosa na tela | Nenhuma mudança de escopo ou permissão |
| Perda de conexão | Sem repetição de efeito incerto |
| Repouso com ilha oculta | CPU, memória, auxiliares e ausência de captura com vigias desligados |

Registrar PASS, FAIL ou NOT_RUN e motivo. Identificar medições frias e aquecidas, número de tentativas, taxa de conclusão, mediana e p95 quando houver amostra suficiente, RAM, CPU, GPU, tokens, custo conhecido por tarefa concluída, capturas e intervenções. Manter provedor, carga e ambiente comparáveis. Separar consumo desconhecido de zero. Sem medições publicadas nesta etapa.

Para cada subfatia, planejar arquivos e reversão antes de código. Em UI, executar critique, layout, typeset, polish e animate. Conferir teclado, Narrador, contraste, movimento reduzido, escala e múltiplos monitores. Usar os comandos de validação do AGENTS.md. A evidência deve omitir caminhos pessoais, prompts, conteúdo, títulos privados e segredos.
