# Pesquisa de referência — Blinko e outros projetos para o Lúmen

Escopo: produto e padrões técnicos do Anotador; não instruções para instalar ou copiar dependências. Baseline do Lúmen: [`c7e8185a`](https://github.com/playertwo1/lumen/commit/c7e8185a237f9e821ca4a818a9b5564a3449bd8a). [Spec](../superpowers/specs/2026-12-03-anotador-inbox-busca.md) · [Roadmap](../arquivadas/etapas/anotador-inbox-busca.md).

## Blinko — fonte principal

[GitHub do Blinko](https://github.com/blinkospace/blinko) · [revisão examinada `5a962d93`](https://github.com/blinkospace/blinko/tree/5a962d93bcb562a10ec665a968aac26e5e31dab0) · [GPL-3.0](https://github.com/blinkospace/blinko/blob/5a962d93bcb562a10ec665a968aac26e5e31dab0/LICENSE). Lúmen é MIT; para esta proposta o Blinko é **só referência de comportamento**. Implementar de forma independente e não copiar código, CSS, ícones, documentação ou componentes.

- **Captura:** [BlinkoAddButton](https://github.com/blinkospace/blinko/blob/5a962d93bcb562a10ec665a968aac26e5e31dab0/app/src/components/BlinkoAddButton/index.tsx) separa entrada de texto e voz. Não duplicar a captura já existente nem repetir o gesto longo se atrapalhar uso por teclado.
- **Revisão e arquivamento:** [note.ts](https://github.com/blinkospace/blinko/blob/5a962d93bcb562a10ec665a968aac26e5e31dab0/server/routerTrpc/note.ts#L672-L695) filtra notas não revisadas, não arquivadas e recentes. Trazer o estado e a separação da lista; não trazer o limite de 24h.
- **Busca:** [GlobalSearch.tsx](https://github.com/blinkospace/blinko/blob/5a962d93bcb562a10ec665a968aac26e5e31dab0/app/src/components/Layout/GlobalSearch.tsx) para trechos e filtros; [roteador](https://github.com/blinkospace/blinko/blob/5a962d93bcb562a10ec665a968aac26e5e31dab0/server/routerTrpc/note.ts#L105-L151) para separação entre palavra-chave e IA. Não fazer a busca local depender de um provedor IA.
- **Relações:** [schema Prisma](https://github.com/blinkospace/blinko/blob/5a962d93bcb562a10ec665a968aac26e5e31dab0/prisma/schema.prisma) para referência por ID, não por título; [notas relacionadas](https://github.com/blinkospace/blinko/blob/5a962d93bcb562a10ec665a968aac26e5e31dab0/server/routerTrpc/note.ts#L750-L824) para avaliar uma etapa posterior. Não importar o banco nem capturar termos/conteúdo em logs.
- **Explorar mais no GitHub:** editor com histórico, filtros e ordenação, referências de entrada/saída, erros de busca e importação/exportação. Registrar no máximo três oportunidades novas por rodada, cada uma com arquivo/commit, licença, fluxo no Lúmen que melhora, custo e um teste de aceite. Distinguir código visto de hipótese; propostas novas ficam fora da implementação até decisão.

## Referências adicionais verificadas

| Prioridade | Projeto e ponto de partida | Aproveitar como referência | Não trazer |
| --- | --- | --- | --- |
| P1 | [Memos](https://github.com/usememos/memos/tree/a05e7cc30210d53e2f3ad483ab74736ddc601ee8) | Linha do tempo pessoal, nota curta Markdown e ligação com a origem. Comparar velocidade para capturar e reencontrar. | Servidor Go, feed social, extensões e publicação |
| P1 | [LLawli/note](https://github.com/LLawli/note/tree/12ed42e48a9efdd6fd92307dedf90047c4ef2c21) | Referência de Rust, SQLite FTS5, busca por prefixo e links, somente se o MVP linear ficar lento. Verificar os testes de ranking e o tokenizer. | Trocar a fonte canônica de notas ou adicionar novo CLI ao Hub |
| P2 | [Trilium Notes](https://github.com/TriliumNext/Trilium/tree/8583afb10c5a1241b60c577d53cdda09c6a35ba9) | Referências reversas e relações explícitas; comparar um painel pequeno “Referenciada em”. | Árvore paralela, mapas completos, scripts configuráveis ou editor novo |
| P2 | [Handy](https://github.com/cjpais/Handy/tree/ac669351b6e9541dfed831bf9dddeab453893ec4) | Experiência de gravação local em Rust/Tauri, indicador de estado, cancelamento e falha de modelo. Comparar com Flow e Anotador existentes. | Segundo motor de ditado ou substituição da captura atual; nome, ícone e assets |
| P2 | [gencord](https://github.com/genkigenki/gencord/tree/20b4ea7da32d719f1e1eda12845aec0caf2787a0) | Separação de captura no dispositivo e processamento posterior; falhas de envio e WAV recuperável. Projeto é para Cardputer, referência de fluxo, não firmware para a 2,16″. | WebDAV, exigência de GPU do pipeline de referência ou outro sincronizador |
| P2 | [whisper.cpp](https://github.com/ggml-org/whisper.cpp) | Referência técnica de transcrição local; comparar operação, idiomas e formatos só se o caminho de áudio existente do Lúmen não servir à importação. | Acrescentar motor, binário ou download de modelo sem prova de necessidade |

**Recomendação:** Memos para UI, LLawli/note como alternativa de desempenho após benchmark, Trilium para vínculos, Handy/gencord para etapa de áudio. Os links não aprovam reuso de código. Se uma etapa realmente precisar de código ou dependência externa, fixar versão/revisão e revisar licença, atribuição, manutenção e impacto de build em Windows antes de propor inclusão. Não executar instaladores das referências durante o estudo.
