# Auditoria para decidir as fatias de voz

[Roadmap](../../../ROADMAP-FORK.md#voz-arara-e-deskdive) · Base 1d115bac, versão de código 0.9.0 · 18/12/2026

A ordem parte do defeito observado e mantém o motor constante durante a reprodução. Trocar pesos, interface e captura ao mesmo tempo impediria atribuir a melhora. Os IDs anteriores permanecem para preservar links. O roadmap é a fila oficial.

## Do microfone à tela

| Ponto verificado em windows/ | O que preservar e o que testar |
|---|---|
| src-tauri/src/flow/logic.rs e mod.rs | A máquina de teclas já distingue segurar, travar e cancelar. Conferir proprietário da captura, perfil pronto, gancho, conflito e seleção antes de inferência. Repetir desconexão com e sem fala válida. |
| flow/store.rs e src/hub/pages/flowsettings.ts | live_preview começa falso e pill_mascot em None. Conferir preferência gravada, valor recebido e perfil migrado. Uma prévia desativada não explica falha com a opção ligada. |
| flow/mod.rs, live_preview.rs e speech/mod.rs | Na abertura, Windows, preferência e borda habilitam a instância. Desligar pode removê-la durante a fala. Testar religar no mesmo turno e no próximo. Distinguir silêncio, janela curta, motor indisponível, final prioritário e lentidão. Não contar Yielded como falha. |
| flow/pill.rs e src/pill/main.ts | normalize_state limpa prévia em repouso ou hidden. hide_idle é distinto. pill-state transporta o estado. Um anúncio tem prioridade sobre a decoração. Comparar evento produzido, recebido e efetivamente pintado, inclusive com aviso e no modo travado. |
| src/pill/live-preview.ts e mascot.ts | O cartão já separa spans e anuncia apenas deltas. O mascote é carregado sob demanda. Testar duas frases iguais em sessões consecutivas, carregamento tardio, foco e ausência de área clicável extra na decoração. |
| flow/mod.rs, paste.rs e store.rs | O resultado final passa pela entrega antes de record. Sent não comprova inserção. Em ClipboardFailed a mensagem atual afirma que houve histórico mesmo quando keep_days=0. AV5a trata essa divergência. |
| speech/fetch.rs e notes/mod.rs | Há Range, ETag, SHA-256, retomada, promoção atômica e escritor único. Ditar ideia já seleciona perfil pronto e usa transcribe_profile_exact. Testar separadamente as gravações gerais, sem migrá-las por acidente. |
| flow/text.rs, transfer.rs e update.rs | Preservar gatilho exato, expansão dentro da frase, importação com prévia e canal windows-v. Atualização do Arara é fonte de revisão, sem trocar o destino do atualizador Windows. |
| flow/agente.rs, voice/command.rs e computer_use/acao.rs | Já existem PC, web, comando por regras, botões, autorização, releitura, limite de passos e interrupção por Esc. A lacuna proposta é a intervenção física e a invalidação por mudança de cena. Confirmar no alvo real antes de declarar paridade. |

## Regressões a conservar

- 36840768 introduziu Modo Comando automático. Testar seleção e ausência de seleção, manter edição distinta de comando de PC.
- d950c428 e aee4e867 cobrem cancelar voz e botões PC/web. Exercitar ambos os lados, ocultar o desligado e conferir ordem após reativar.
- 95ed189b e 729d28be tratam foco da ilha e atalhos programáveis. Repetir ditado seguido de agente e AltGr.
- e8fb8efc e 9b78ba1d protegem carregamento sob demanda e orientação da onda. Alternar lateral e base durante o teste.

## Evidência executada

Em windows/, Node 24.20.0, 89 testes passaram, sem falhas nem pulos.

~~~sh
node --import ./tests/setup.mjs --test tests/flow-*.test.mjs tests/dictation-live-preview.test.mjs tests/voice-page.test.mjs tests/pill-colors.test.mjs
~~~

A suíte inclui DOM simulado, renderização da pílula com eventos injetados, preferências, teclas, histórico, diagnóstico, modelos e transferência. Não prova o caminho de áudio até a janela Windows. Testes Rust inspecionados, sem execução nesta revisão. Microfone, GPU, foco e colagem reais seguem NOT_RUN.

Antes de iniciar cada fatia, comparar a revisão atual com esta base e reler os testes das funções afetadas. Se a capacidade já existir, transformar a tarefa em regressão ou ajuste pontual. Só fechar defeito quando reproduzido antes e corrigido depois no mesmo cenário.
