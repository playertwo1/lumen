# Plano para os agentes — Anotador do Lúmen

Leia [AGENTS.md](../../../AGENTS.md), [STATE-FORK](../../STATE-FORK.md), [ROADMAP-FORK](../../ROADMAP-FORK.md), a [spec](../specs/2026-12-03-anotador-inbox-busca.md) e a [pesquisa](../../pesquisas/blinko-e-referencias-anotador.md). Revalide a main antes de implementar. Revise os PRs atuais e não duplique caminho de captura/backup. Use fixtures, não notas do proprietário ou clientes. Codex pode implementar/testar e Claude revisar o diff em contexto separado; o dono valida o uso real.

## A0 — ponto de partida

- `windows/src-tauri/src/notes/mod.rs`: `Note` e `NoteTaker`, `Notes/<id>/note.json`, `notes_state`, `notes_create_text`, `toggle_idea`, `notes_virar_tarefa`, `notes_markdown` e `notes_export`. Localize referências desses comandos em `windows/src/`; meça o caminho de UI real, não só a função Rust.
- Verificar `docs/ANDROID_LINK.md`, backup/restauração e o contrato da Segunda Mente antes de decidir se os novos campos atravessam o sync. MVP pode ser estado de revisão somente local; documentar isso e não alterar o envelope remoto sem compatibilidade demonstrada. Não introduzir segunda cópia do corpo da nota.
- Levantar arquivo antigo, nota arquivada, importação duplicada e gravação interrompida em fixtures. Documentar baseline com 100, 1.000 e 5.000 notas sintéticas. Proposta de meta (a medir): resposta p95 até 150 ms com 1.000 notas no notebook de referência após aquecimento, sem travar o hub. Relatar abertura a frio separadamente.

## A1–A2 — implementação sugerida

1. Separar estado de revisão de status técnico da gravação. Derivar origens com evidência estável; legado sem origem fica desconhecido. Escolher metadados retrocompatíveis com defaults e conferir que app mais antigo, restauração e escritores alternativos não apagam o estado. Se isso não puder ser garantido, usar metadado local separado por ID, reconstruível sem tocar no texto. Mudanças persistentes exigem gravação verificável e retorno de erro, sem mostrar sucesso falso. Evitar escritas concorrentes com transcrição ou resumo.
2. Usar comandos Tauri com entradas pequenas e ações explícitas. Reutilizar serviço de tarefas; chave estável por nota para idempotência da conversão (incluindo falha parcial e reabertura). Não aceitar caminho de arquivo arbitrário para abrir resultado. Escapar HTML, validar ID e tratar conteúdo da nota como dado.
3. Começar com busca textual sobre os dados que já estão carregados, snapshots mínimos e resultados limitados/paginados. Consultas antigas não sobrescrevem a mais nova; debounce só na UI. Não criar timer de indexação permanente. Só se as medições justificarem, comparar um índice local reconstruível com SQLite FTS5 ou outra opção, sem migrar o armazenador canônico. Filtrar informação técnica e arquivo inapto antes de exibir resultados.
4. Rollback: desativar as ações novas sem apagar notas, áudio original ou vínculos de tarefas já criadas. Se houver metadados extras ou índice, documentar backup e remoção segura que não exclua o conteúdo. Nenhuma alteração de migration/checkpoint sem uma verificação de ida e volta.

## Matriz de testes

| Caso | Resultado esperado |
| --- | --- |
| Texto e captura rápida por voz nova; nota anterior; reunião em processamento/falha | Só capturas elegíveis entram automaticamente; nada se perde em Todas |
| Reinício, virada de dia e fuso | Estado persiste; sem expiração de pendências; filtro de data usa dia local |
| Arquivar/restaurar e erro de disco | Estado compatível e conteúdo intacto; erro é visível; ação pode ser repetida |
| Confirmar/cancelar tarefa, clique duplo e falha entre serviços | Uma só tarefa quando confirmada; nenhuma no cancelamento; reconciliação no retry |
| “reuniao” e “reunião”, filtros combinados, busca antiga lenta, sem resultado | Texto/lugar corretos, última consulta prevalece, abertura por ID, sem conteúdo inventado |
| Artefatos sintéticos com HTML e instruções nas notas | Mostrar como dados; nenhum script executado, nenhuma ferramenta chamada |
| Hub por teclado e validação visual no Windows | Foco, rótulos, leitor de tela e contraste; ilha e captura seguem inalteradas |
| Restore/sync, exportação, reunião e ditado existentes | Sem regressão ou mudança de rede; documentar o que não foi validado em aparelho |
| A3: renomear, apagar origem, vínculo repetido | Estabilidade, referência indisponível visível, sem duplicação |
| A4: fora do escopo, link simbólico e nome duplicado | Somente pastas autorizadas; leitura/citação no M3; sem expor caminhos pessoais |
| A5: mesma gravação em nome diferente, arquivo parcial/cloud-only, WAV inválido, cancelamento, falta de modelo e PC offline | Não duplicar; `processar` só após arquivo completo; estado claro, retry manual, original intacto |

## A5 — ingestão opt-in do WAV

Validar formatos e limites de tamanho/duração com WAVs sintéticos. Processar em trabalho cancelável, leitura em blocos, sem travar o Hub; deduplicar por identidade de conteúdo somente depois de o arquivo estar completo. Estados propostos: selecionado → preparando → transcrevendo → pronto, ou falhou/cancelado. Não tocar no original e remover apenas cópias temporárias próprias após sucesso/cancelamento; permitir retry. Aprovação separada para qualquer exportação ao Drive e origem de gravações reais autorizada. Não inferir identificação dos falantes a partir de áudio mono. Watcher de pasta fica fora do primeiro piloto.

## Entrega

Rodar validação Rust e frontend conforme scripts do repositório; adicionar casos unitários e sintéticos na camada prática que exercita os contratos. Validar o caminho no Windows com áudio e notas fictícias, antes de pedir teste com gravação real autorizada. Registrar ambiente, baseline e comparação, passos não rodados, diff e rollback. Revisar cada etapa separadamente; sem merge/release automáticos.
