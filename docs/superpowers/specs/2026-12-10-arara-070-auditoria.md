# Auditoria da próxima versão do ditado PT-BR — matriz e evidência

Acompanhar a [especificação funcional](2026-12-10-arara-070-ditado-pt-br.md). Definir SHA base/candidato antes de medir. Este documento é um roteiro, não um atestado de PASS.

## Resultado mínimo por execução

| Campo | Preencher |
| --- | --- |
| Build | SHA base, SHA candidato, origem do artefato e checksum |
| Ambiente | OS/edição, app e versão, modelo ASR/idioma, CPU/GPU, microfone ou fixture |
| Cobertura | Teste unitário, integração, CI Windows, execução física; separar cada um |
| Evidência | Nome do caso, comando ou sequência, esperado, obtido, tempo, PASS/FAIL/NOT RUN |
| Privacidade | Fixtures apenas; logs sem transcrição, QR, chaves, nomes de clientes, clipboard ou voz real |
| Saída | Lacunas, responsável, próximo teste e decisão de release |

- **PASS:** reproduziu o caso imposto e anexou evidência verificável para aquele SHA e ambiente.
- **FAIL:** resultado obrigatório não aconteceu, mesmo se o build, a instalação ou partes do fluxo passaram.
- **NOT RUN:** teste não foi executado, ambiente não equivale ao alvo ou evidência não permite julgar. Não converte para PASS por ausência de falhas.
- **N/A:** permitido só para função explicitamente fora da plataforma ou não entregue nesta fase, com justificativa. Não usar N/A para tirar teste físico da aprovação.
- Classificar cada fase separadamente. A primeira versão apta a distribuição exige nenhum FAIL/NOT RUN nos gates de privacidade, colagem e Windows físico aplicáveis. Benchmark com benefício insuficiente bloqueia habilitar normalização por padrão, não justifica esconder o resultado. Sem aprovação explícita do Rafael: nenhuma tag, publicação ou instalação no notebook.

## Matriz mínima

| ID | Cenário e dado de entrada | PASS | FAIL |
| --- | --- | --- | --- |
| D01 | Segurar Alt, ditar “Amanhã às três, revisar a ação”, soltar; ChatGPT e Word | Texto visível no campo, sem Ctrl+V manual ou Enter; prévia não perde texto | Clipboard apenas sem explicar, campo errado, caracteres perdidos, envio automático |
| D02 | VS Code e Terminal, cada um com perfil próprio | Colagem somente conforme o perfil; nenhuma execução automática | Envio de Enter, ignora opção de desabilitar, atua no app errado |
| D03 | Trocar de janela, incluindo duas do mesmo app, antes de soltar; repetir com outra app | Nada é colado fora da janela original; fallback informa resultado real | Cola na janela nova ou avisa sucesso falso |
| D04 | Alt+Tab, AltGr+tecla de layout, pressionar rápido, soltar antes do limiar, falar e cancelar; três repetições | Não sequestra atalho do sistema, não deixa gravação ativa ou cola depois de cancelar | Captura involuntária, teclado preso ou texto tardio |
| D05 | Prévia cinza/branco, ararinha escolhida e opção sem mascote; desativar prévia | Comportamento atual preservado em ambos os modos; sem apagar texto confirmado | Flicker que recria trecho confirmado, perde foco ou ignora preferência |
| A01 | Mesma fala baixa/normal e ruído em A/B local; pico alto, amostra inválida, silêncio | Critérios §3; nenhum clipping novo; planilha por motor e perfil | Saída inventada, regressão, A/B com modelos diferentes |
| S01 | “Prompt revisão!” sozinho; frase longa contendo gatilho; cadeia com dois gatilhos | Só a entrada exata apropriada dispara uma vez; regra legada preservada | Expansão parcial do exato, match em cascata, conflito silencioso |
| S02 | Trecho local com ã/ç, linhas vazias, links e Markdown; limpeza simulada; reiniciar | Igualdade byte a byte da expansão, metadados persistentes, corpo não sai do computador | Perde linhas/acentos, envia ao limpador ou sobrescreve outro trecho |
| M01 | Fixture interrompida em 40%, reabrir o app, retomar | Bytes reaproveitados e total/sha corretos; relatório de transferência | Recomeça sem motivo ou aceita dados incorretos |
| M02 | Falha de desligamento no meio, servidor ignora retomada, ID mudou, hash errado; já existe modelo válido | Rejeita parcial ruim; reinício controlado; mantém modelo válido intacto | Loop, corrompido fica pronto ou sobrescreve modelo bom |
| M03 | Disco cheio, prazo expirado, HTTP 403/429/5xx, proxy simulado, cancelamento | Categorias corretas, tentativas limitadas, diagnóstico sem segredos | Erro genérico enganoso, repetição sem fim ou vaza consulta/credencial |
| P01 | Migrar perfis antigos sem as preferências novas; abrir/fechar/reabrir | Esc e recuperação do clipboard seguem padrão anterior; entradas legadas mantidas | Padrão muda ou configuração se perde |
| P02 | Trocar tecla de cancelar, tentar tecla usada pelo ditado, cancelar com ASR simulado atrasado | Conflito informado, ação cancelada não reaparece nem cola | Não detecta conflito ou saída chega após cancelar |
| P03 | Clipboard com texto antigo, opção OFF/ON; copiar outro texto após início; testar imagem/arquivo sem abrir conteúdo | Não sobrescreve a nova cópia; preserva suportados; limitação visível onde necessário | Perda silenciosa, histórico/sync inesperado, diz que restaurou sem conseguir |
| C01 | Whisper, Parakeet e perfil Arara PT-BR conforme plataforma; atualização sem rede com modelos instalados | Modos e preferências antigas funcionam; nenhuma exigência de download/IA nova | Remove modo, exige nuvem ou força aceleração não demonstrada |

Para os testes que envolvem colagem, aprovar ver o texto final no alvo, não apenas o retorno “tecla enviada”. Executar com frase sintética e janelas de teste, sem abrir conversas ou arquivos de clientes. O PC deve estar com configurações comuns, sem executar apps como administrador só para o teste passar; campos elevados/incompatíveis entram como cenários de fallback em ambiente sintético.

## Execução e entrega

1. Verificar scripts e lockfiles da revisão, rodar a suíte do front end em windows (npm test com os testes em windows/tests) e as suítes Rust da implementação em windows/src-tauri. Na falta de toolchain, marcar casos não executados; não trocar versões do projeto para obter um verde artificial. Adicionar testes direcionados aos componentes alterados, incluindo UI, parsing, opções antigas, colisões, falha de persistência, estado e recusa de colagem fora da janela.
2. Para A/B, salvar tabela sem texto de trabalho: ID sintético, categoria, ganho on/off, referência PT-BR, WER, transcrição espúria sim/não, latência fria/quente. O WER é a soma de substituições, inserções e omissões, dividida pelo total de palavras de referência; silêncio é medido separadamente. Anotar condições e incluir comparação por motor, não uma média que esconda regressão.
3. Fazer smoke com compilação e Windows CI do próprio SHA; concluir teste físico separado com o pacote candidato, no ambiente autorizado. Verificar atualização de perfil existente e novo perfil sem migração forçada. Nenhum merge, release, deploy ou ação no aparelho real por causa deste rascunho.
4. Ordem de rollback de recursos: desligar normalização, voltar tecla a Esc, desligar Manter o texto copiado, manter entradas antigas, voltar downloader anterior sem apagar modelos já íntegros. Se houver risco de incompatibilidade de dados, mostrar migração ida/volta com cópia sintética antes de sugerir release.
5. Entregar um resumo: **PASS / FAIL / NOT RUN por ID**, evidência, esforço pendente, riscos que sobram e se recomendaria a versão. Bugs de foco, cancelamento tardio, vazamento ou corrupção de modelo são impeditivos.
