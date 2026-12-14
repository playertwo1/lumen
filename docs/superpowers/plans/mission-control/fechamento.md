# Fechamento de cada etapa MC00 a MC11

[Índice](../../../ROADMAP-FORK.md#mission-control) · [Matriz de cenários](briefing.md#7-matriz-de-testes-e-aceite-que-o-plano-futuro-deve-cobrir)

Antes de implementar, aprovar o recorte após MC00, escrever spec e plano conforme AGENTS.md e separar mudanças M/G em PRs pequenas. Confirmar arquivos, contratos, migração e reversão. Preservar a ilha e as telas alheias ao escopo. Usar dados sintéticos.

## Cinco rodadas do Impeccable após cada etapa

Executar na ordem abaixo sobre a entrega da etapa. Guardar a mesma sequência de cenários para comparar antes e depois.

1. `impeccable critique` — percorrer a tarefa principal e um caso de falha. Classificar obstáculos por gravidade e registrar a linha de base.
2. `impeccable polish` — corrigir inconsistências de texto, foco, controles, estados vazios, carregamento e erro.
3. `impeccable layout` — testar janela estreita e ampla, teclado e escalas de 100%, 125% e 150%. Verificar cortes, rolagem e ordem de leitura.
4. `impeccable typeset` — conferir hierarquia, contraste e legibilidade de português, IDs, nomes longos, datas e estados sem depender de cor.
5. `impeccable animate` — conferir transições, interrupção e movimento reduzido. Evitar animação decorativa, perda de foco e atividade em repouso.

Em pesquisa ou backend, examinar o relatório, protótipo ou superfície consumidora disponível. Avaliar as cinco dimensões e justificar N/A por rodada sem objeto aplicável. Não inventar interface nem declarar execução ausente. Se a ferramenta estiver indisponível, registrar NOT_RUN. Repetir as rodadas afetadas por correções e retestar o fluxo completo.

## Evidência para o índice

Registrar por rodada o artefato e versão, cenário, achado, correção, evidência anterior e posterior e resultado. Guardar apenas evidência sanitizada. PASS exige todos os resultados previstos na ficha. Qualquer divergência é FAIL e bloqueia o fechamento. NOT_RUN indica teste pendente e NOT_VERIFIED indica afirmação sem comprovação.

Para código, executar os comandos aplicáveis do [guia](../../../../AGENTS.md), incluindo regressão, privacidade, build sintético e ensaio de reversão quando houver persistência. Registrar separadamente versão publicada e validação no Windows real com o dono. Manter a caixa aberta enquanto faltar evidência exigida. Em MC00 e MC11, avaliar o parecer sem publicar versão.
