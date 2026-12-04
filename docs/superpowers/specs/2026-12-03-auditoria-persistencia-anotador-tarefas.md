# Auditoria do Lúmen — gravações, persistência de tarefas e desempenho do Hub

**Data:** 03/12/2026. **Base:** [`c7e8185a`](https://github.com/playertwo1/lumen/commit/c7e8185a237f9e821ca4a818a9b5564a3449bd8a). **Status:** diagnóstico e critérios de correção; não modifica o aplicativo.
**Amostra:** código Rust de Anotador, escrita WAV, persistência de Tarefas/sync, persistência de ditado e ponte/UI do Hub. Não é auditoria exaustiva do repositório. Escopo separado de [#11, produto do Anotador](https://github.com/playertwo1/lumen/pull/11) e de [#9](https://github.com/playertwo1/lumen/pull/9)/[#10](https://github.com/playertwo1/lumen/pull/10), que tratam Antigravity.

## P1 · N1: transcrição pode parecer pronta e perder o áudio original

**Evidência.** [`NoteTaker::save` e `change`](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/notes/mod.rs#L212-L240) descartam erros de pasta, serialização, escrita e renomeação; `change` altera memória e emite evento mesmo sem confirmar disco. [`transcript`](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/notes/mod.rs#L591-L602) marca Ready, chama `change`, apaga os WAVs e devolve sucesso. [`process`](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/notes/mod.rs#L532-L557) usa esse sucesso para anunciar nota pronta. Na criação de texto, [a mesma escrita sem retorno](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/notes/mod.rs#L1494-L1536) também permite confirmar uma nota não persistida. O risco é de perda **sob falha de gravação**, não afirmação de que dados reais já foram perdidos.

**Correção proposta.** Fazer persistência retornar `Result`; confirmar a transcrição no disco antes de excluir qualquer WAV, anunciar sucesso ou iniciar efeitos dependentes. Guardar a última versão válida e o áudio enquanto a gravação estiver recuperável. Serializar gravação e revisão por ID ou usar controle de versão; hoje a cópia sai do lock antes de gravar e duas atualizações podem competir pelo mesmo `note.json.tmp`. Dar erro recuperável no Hub, sem gravar conteúdo ou caminho pessoal nos logs. Rever também [`Channel::push/close`](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/notes/mod.rs#L101-L133), que ignoram falha de escrita/finalização do WAV, e [exclusão de nota](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/notes/mod.rs#L1474-L1482), que remove da memória antes de verificar o disco. Fazer esses ajustes sem misturar redesign.

**Aceite.** Injetar falha de criação, escrita ou substituição; assegurar versão anterior legível, WAV preservado, erro visível e tentativa posterior que conclui uma vez. Testar editar o título enquanto finaliza, criar texto sem espaço disponível simulado e exclusão do arquivo recusada. No sucesso, manter a política atual de descartar os WAVs após confirmação, não criar retenção permanente.

## P1 · T1: substituição de tarefas e sync apaga antes de trocar

**Evidência.** [`tasks::store::write_atomic`](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/tasks/store.rs#L607-L617) escreve temporário, remove o destino e só então renomeia. Uma interrupção entre essas operações ou um erro na segunda deixa sem o arquivo principal. O helper é usado para [`todo.json` e atalhos](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/tasks/store.rs#L537-L549) e [`sync.json`](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/tasks/sync.rs#L525-L533). Em [`create`](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/tasks/store.rs#L249-L263) e [`toggle_done`](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/tasks/store.rs#L402-L421), alterações em memória precedem persistência; erro não desfaz a alteração. Para recorrência, o próximo item pode ser afetado na mesma operação.

**Correção proposta.** Substituir no mesmo volume sem janela em que o destino some; escolher operação compatível com Windows e validar o comportamento com arquivo ocupado e erro de rename. Manter temporário único, preservar a última versão válida e limpar temporários próprios com política explícita. Não trocar a memória publicada nem emitir sincronização de sucesso em falha. Investigar fronteira entre tarefa e outbox separadamente, com falha entre os dois, antes de mudar protocolo. Não mudar formato de backup/sync no mesmo PR sem necessidade.

**Aceite.** Com dados sintéticos, interrupção ou falha de swap deixa a versão anterior inteira; novo arranque não carrega lista vazia por causa da troca interrompida. Testar criação, conclusão de recorrência, restauração e sync reprocessado sem duplicar. Cobrir migração/retrocompatibilidade com arquivo existente e Windows.

## P2 · N2: um temporizador antigo pode mandar parar a sessão atual

**Evidência.** O worker [verifica a flag antes de dormir e depois chama `notes::stop(&app)` sem ID](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/notes/mod.rs#L399-L427). [`stop`](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/notes/mod.rs#L470-L490) retira a gravação que estiver no estado global. Se a sessão A parar manualmente após a checagem, a B iniciar e a A já tiver atingido um limite quando despertar, o ramo antigo pode parar B e anunciar motivo da A. Janela rara, demonstrável por ordem de eventos, frequência não medida.

**Correção proposta e teste.** Checar cancelamento após o sleep e, dentro do mesmo lock que retira a gravação, exigir o ID esperado para a parada automática. Só avisar se o ID realmente foi parado. Teste com relógio/barreira e capturas fictícias: A cancela no limite, B inicia, o worker A acorda e B segue gravando. Cenários adjacentes: auto-stop normal e parada manual não regridem.

## P2 · O1: evitar recarregar todas as notas a cada trecho ao vivo

**Evidência.** [worker ao vivo](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/notes/mod.rs#L427-L446) anexa trecho por `change` e emite ID; [listener do Hub](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src/hub/pages/notes.ts#L1137-L1140) ignora o ID e [`reload`](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src/hub/pages/notes.ts#L191-L197) busca notas e personas e redesenha lista e detalhe. [`notes_state`](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/notes/mod.rs#L1363-L1377) clona o conjunto inteiro, incluindo transcrições. Isso demonstra trabalho proporcional ao acervo por evento; não demonstra travamento ou percentual de ganho no notebook.

**Recomendação.** Medir tamanho/quantidade de chamadas Tauri, tempo de renderização e digitação com 100/1.000 notas sintéticas e transcrição simulada. Atualizar por ID/revisão, agrupar eventos próximos e separar atualização de personas; manter recarga completa em restore/reconexão quando necessário. Proteger contra respostas antigas e foco/rascunho sobrescritos. Não adicionar banco/indexador por antecipação.

**Ponte com #11.** Já existe [`noteMatches`](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src/core/flow.ts#L240-L253) com busca local sem acentos em título, resumo e falas, usada [na lista do Hub](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src/hub/pages/notes.ts#L314-L335). A etapa de busca do #11 deve **estender**, não substituir: filtros, trecho e navegação; compartilhar o baseline da medição e não abrir duas implementações concorrentes.

## Evidência executada e limites

- Releitura do checkout descartável no SHA fixado e conferência dos PRs abertos.
- Fixtures isoladas em Python, com arquivos descartáveis: N1 exibiu a combinação nota anterior no disco + WAV removido; T1 mostrou só o temporário na fronteira entre apagar/renomear; N2 modelou a sequência que para B. São verificações equivalentes ao fluxo, **não** execução de Tauri, nem uma reprodução de uso real no Windows.
- Node: chamada do corpo de `noteMatches` extraído do fonte, removidas só as anotações TypeScript, **3/3** (título sem acento, trecho da transcrição e ausência de resultado). Sem teste de UI, do instalador ou benchmark de desempenho.
- Ordem: N1 e T1 em PRs de correção pequenos, N2 em seguida, O1 somente após medição. Antes de mesclar, executar as suítes Rust/TS do repositório e conferir Hub/recuperação no Windows com perfil fictício. Sem merge, release, upload, gravação real ou alteração de configuração neste PR.

## Estado em 2026-12-04

Releitura do código da `main` (`fc8cbac4`) depois da mesclagem da [#14](https://github.com/playertwo1/lumen/pull/14) ("Preservar gravações e tarefas após falhas de escrita"). Leitura estática; os testes novos da #14 não foram reexecutados aqui. Os números de linha acima valem para a base `c7e8185a` e não acompanham mais a `main`.

| Achado | Estado | Onde |
|---|---|---|
| N1 · transcrição pode perder o áudio | **Resolvido, com restos** | `windows/src-tauri/src/notes/mod.rs`: `persist_note` (pasta, serialização e troca atômica, com erro), `apply_change` (altera uma cópia, grava e só então publica), `NoteTaker::try_change` (mantém o lock durante a gravação, o que também elimina a corrida pelo mesmo `note.json.tmp`), `discard_audio_if_saved` e `transcript` (WAVs só saem depois da transcrição confirmada; erro recuperável com a gravação mantida), `start_inner` (desfaz tudo se a nota não puder ser salva), `notes_delete` e `delete_note_dir` (disco primeiro, depois memória) e `notes_virar_tarefa`. |
| T1 · tarefas e sync apagam antes de trocar | **Resolvido, com resto** | `windows/src-tauri/src/tasks/store.rs`: `write_atomic` e `write_atomic_with` (temporário único, `sync_all`, `rename` que substitui o destino; sem remover antes; temporário limpo em falha) e `persist_items` (em falha volta à última lista confirmada em `committed` e devolve o erro, cobrindo `create` e `toggle_done`). `tasks/sync.rs`, `SyncStore::persist`, usa o mesmo `write_atomic`. |
| N2 · worker antigo para a gravação seguinte | **Aberto** | `spawn_live` em `notes/mod.rs` continua chamando `crate::notes::stop(&app)` sem ID, e `stop` retira qualquer gravação do estado global. A #14 não tocou nesse trecho. |
| O1 · recarga do acervo a cada trecho | **Aberto** | `spawn_live` emite `notes-changed` por trecho (via `change`), e `windows/src/hub/pages/notes.ts` ainda ignora o ID e chama `reload()`. Segue dependendo de medição. |

### Pendências que restam

- **N1, resto 1:** `Channel::push` e `Channel::close` (`notes/mod.rs`) ainda descartam falha de escrita e finalização do WAV (`let _ =`). Uma falha durante a gravação não é percebida.
- **N1, resto 2:** `change_in_memory` (usado por `stop` e `shutdown`) mantém o estado na memória mesmo se o disco falhar e só registra no log. É uma escolha deliberada da #14, e a nota é retomada no próximo início, mas não há erro visível no Hub.
- **N1, resto 3:** `change` (trechos ao vivo) só registra a falha no log e segue.
- **T1, resto:** `TaskStore::set_shortcut_settings` atribui `self.shortcuts` antes de `persist_shortcuts`; em falha de gravação a memória fica com o valor não salvo (só `persist_items` tem rollback). Também continua em aberto o item de investigar a fronteira entre tarefa e outbox, com falha entre as duas gravações.
- **N2 e O1:** como na tabela. Ordem sugerida: N2 em PR pequeno, O1 somente após medição.
