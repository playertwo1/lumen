# Lúmen Windows — ditado no campo ativo ao soltar Alt

**Estado:** diagnóstico inicial e especificação, sem correção aplicada. **Base:** [`c7e8185a`](https://github.com/playertwo1/lumen/commit/c7e8185a237f9e821ca4a818a9b5564a3449bd8a). Retoma o aceite real da [L8.1](../../arquivadas/etapas/l8-ajustes-uso-real.md), sem reabrir os PRs #11 e #12 do Anotador.

## Relato e comportamento esperado

No campo de conversa do ChatGPT no Windows, com cursor na caixa: segurar o **Alt configurado**, falar, soltar e ver a frase inserida como rascunho na posição do cursor, mantendo o restante do texto. O Lúmen não pressiona Enter, não envia o chat e não precisa de integração com o ChatGPT para colar. Não mudar o atalho por padrão. **Confirmação do Rafael:** a frase nova aparece ao pressionar Ctrl+V manualmente no campo. Portanto, no caso relatado, captura, transcrição, escrita no clipboard e colagem manual funcionam; falha somente o disparo automático da colagem. O processo Lúmen 0.7.41 foi identificado no Windows. A leitura filtrada do log não permitiu associar um resultado da colagem automática ao episódio, então a causa específica (atalho injetado, modificador ou foco) continua em aberto.

## Evidência de código

- [`flow/mod.rs`, captura e destino](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/flow/mod.rs#L340-L378): guarda nome/ID do aplicativo para estilo/histórico, não a identidade do campo. [Processamento](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/flow/mod.rs#L442-L495): transcreve, opcionalmente limpa o texto, espera soltar a tecla e chama colagem no foco que existir depois.
- [`flow/paste.rs`](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/flow/paste.rs#L29-L55): grava a área de transferência, espera 40 ms, envia combinação e marca `Pasted` se a API retorna sucesso. A [Win32 SendInput](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput) confirma eventos aceitos na fila, não que o editor inseriu a frase. `Failed` tem caminho de log, sem aviso específico nesta ramificação. Não usar o rótulo atual como prova de entrega.
- [`os_windows.rs`, espera e envio](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/flow/os_windows.rs#L229-L275): a espera tem limite de 1 s; ao expirar, o chamador ainda envia Ctrl+V, mesmo se um modificador continua ativo. [Gancho do Alt](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/flow/os_windows.rs#L122-L169): Alt físico é encaminhado; tentativa de impedir menu é assíncrona. Verificar se o campo perde foco, não presumir que esse é o motivo.
- Se o usuário alternar janelas ou o foco não estiver mais disponível, a colagem genérica pode cair no destino errado. Segurança antes de conveniência: não forçar foco, não elevar o app e não tentar descobrir conteúdo de abas/janelas privadas.

## Primeiro: separar as causas no Windows

1. Em um campo de teste local `textarea` e `contenteditable`, digitar texto fictício antes/depois do cursor. Ditar frase única, soltar, observar estado e resultado; repetir na janela do ChatGPT usada pelo dono, sem enviar. Comparar navegador e desktop se ambos estiverem disponíveis. Não ler conteúdo de uma conversa real para diagnosticar.
2. O teste de Ctrl+V manual já fechou a primeira triagem. Agora comparar o **Ctrl+V automático** no Bloco de Notas/campo web local versus o cliente ChatGPT. Instrumentar somente a liberação real do modificador, estabilidade do foco e o envio do atalho. No campo sintético, observar a ocorrência do evento paste e o valor final do rascunho; assim se distingue tecla enfileirada, paste entregue e texto inserido. Não fazer o usuário repetir Ctrl+V como solução e não alterar o motor de voz.
3. Registrar somente tempos e códigos de fase (`key_up`, captura, transcrição não vazia, espera liberada/expirada, foco alterado, clipboard ok/falhou, combinação enviada/rejeitada). Sem texto, URL, título de janela, identificador persistente ou conteúdo da área de transferência. Confirmar cliente e atalho usado (Alt esquerdo ou AltGr) apenas se mudarem o diagnóstico.

## Correção mínima a partir do resultado

- Explicitar resultado de espera. Se o modificador não soltou, não injetar Ctrl+V; manter a frase para colagem manual e explicar. Se Windows negar a combinação ou falhar ao copiar, mostrar o motivo apropriado; não recomendar execução como administrador.
- Validar a janela em primeiro plano antes de injetar, usando somente identidade transitória e rechecando perto do envio. Se o destino mudou, não trazer a janela antiga para a frente nem colar no novo campo por conta própria. Se precisar verificar foco mais fino, investigar primeiro o que [GetGUIThreadInfo](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getguithreadinfo) cobre no cliente real. Uma janela igual não garante a mesma aba ou editor; não afirmar que garante. Quando não houver confirmação suficiente após uma mudança observada, deixar o texto copiado e avisar.
- Manter a inserção como rascunho. Não tentar uma segunda colagem automaticamente só porque não há confirmação do editor; isso pode duplicar texto. Conservar Ctrl+V manual e o comando **Colar novamente**. Avaliar qualquer fallback de método somente em campo de teste, sem ler, selecionar ou substituir o conteúdo inteiro do usuário.
- Se a raiz for anterior à colagem, corrigir o ponto mínimo (soltura, captura, modelo ou escrita no clipboard) no fluxo existente. Não instalar extensão, mudar a permissão do ChatGPT, ativar rastreamento permanente ou reconfigurar o teclado do usuário.

## Critérios para fechar

- Em Windows, 20 ditados de teste com atalho configurado, divididos entre o campo do ChatGPT, editor simples e campo web de teste. Frase entra uma vez, no ponto do cursor, sem Enter, sem perder árvore de foco ou texto que já estava lá. Cobrir português com acentos, trecho selecionado, atalho pressionado durante outra tarefa, dois ditados próximos, atalho sem soltar, AltGr quando aplicável e troca de janela/aba durante a limpeza do texto.
- Sem captura/resultado ou clipboard recusado: aviso coerente em vez de sucesso falso. Com janela trocada: nenhum texto no destino errado, frase recuperável quando a cópia funcionou. Regressão do atalho de combinação e modo mãos livres. Rodar testes existentes de `KeyLogic` e novos testes com injeção fictícia para decisões de foco/modificadores.
- A falha está confirmada pelo relato e seu teste manual; o mecanismo exato ainda precisa de reprodução instrumentada. Reproduzir no cliente real antes de atribuir causa ou declarar o bug corrigido. Não mesclar/publicar automaticamente; não enviar mensagens de teste.

## Validação em 2026-12-04

Continuação da #15, nesta máquina Windows, sem teclado nem microfone, com texto sintético e sem enviar nenhuma tecla (`send_paste` não é chamado).

**Bug achado e corrigido.** `SystemEnv::save_clipboard` tratava `ContentNotAvailable` do arboard como "vazio". No Windows esse erro também vem quando a área de transferência guarda imagem ou arquivos. Depois de um Ctrl+V enviado, `deliver` limpava a área (`clear`) e o conteúdo não textual do usuário se perdia. Agora o erro só vale como vazio se `CountClipboardFormats()` for 0 (no Linux, se não houver lista de arquivos); caso contrário volta `Saved::Other`, que nunca é sobrescrito. Leitura com outro erro do arboard (ex.: área ocupada) continua `Saved::Other`. No Linux imagem pura não é detectável sem a feature `image-data`; fica documentado, não testado.

**Executado**
- `cargo test --lib flow::` em `windows/src-tauri/`: 53 passaram, 0 falharam, 3 ignorados (os testes reais).
- `cargo test --lib flow:: -- --include-ignored`: 56 passaram, 0 falharam. Os 3 testes reais usam o `SystemEnv` e o clipboard real, restauram o texto original da máquina e param sem tocar se ele tiver conteúdo não textual: salvar texto sintético, colocar o ditado e restaurar; clipboard vazio continua vazio; lista de arquivos não é confundida com vazio.
- Novo teste unitário `classify_tells_empty_from_non_text` cobre o bug acima.
- A suíte Rust inteira não foi rodada.

**Segue NOT_RUN (exige teste manual do dono)**
- Campo do ChatGPT (navegador e cliente) e Bloco de Notas: o texto entra uma vez, no cursor, sem Enter.
- Troca de janela ou aba durante a transcrição: nada colado no destino errado e aviso "copiado".
- Soltar o Alt devagar (espera de 1 s expirando: nenhum Ctrl+V injetado).
- AltGr.
- Terminal (Ctrl+Shift+V).
- Restauração do clipboard depois de um Ctrl+V real, incluindo cópia feita pelo usuário durante os 400 ms.
- Os 20 ditados do critério de fechamento e a causa original (que continua em aberto).
