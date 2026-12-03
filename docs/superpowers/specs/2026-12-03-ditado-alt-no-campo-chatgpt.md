# Lúmen Windows — ditado no campo ativo ao soltar Alt

**Estado:** diagnóstico inicial e especificação, sem correção aplicada. **Base:** [`c7e8185a`](https://github.com/playertwo1/lumen/commit/c7e8185a237f9e821ca4a818a9b5564a3449bd8a). Retoma o aceite real da [L8.1](../../roadmap/l8-ajustes-uso-real.md), sem reabrir os PRs #11 e #12 do Anotador.

## Relato e comportamento esperado

No campo de conversa do ChatGPT no Windows, com cursor na caixa: segurar o **Alt configurado**, falar, soltar e ver a frase inserida como rascunho na posição do cursor, mantendo o restante do texto. O Lúmen não pressiona Enter, não envia o chat e não precisa de integração com o ChatGPT para colar. Não mudar o atalho por padrão. O relato não estabelece versão instalada, tipo de cliente, nem se a transcrição entrou na área de transferência; confirmar antes de fechar causa.

## Evidência de código

- [`flow/mod.rs`, captura e destino](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/flow/mod.rs#L340-L378): guarda nome/ID do aplicativo para estilo/histórico, não a identidade do campo. [Processamento](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/flow/mod.rs#L442-L495): transcreve, opcionalmente limpa o texto, espera soltar a tecla e chama colagem no foco que existir depois.
- [`flow/paste.rs`](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/flow/paste.rs#L29-L55): grava a área de transferência, espera 40 ms, envia combinação e marca `Pasted` se a API retorna sucesso. A [Win32 SendInput](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput) confirma eventos aceitos na fila, não que o editor inseriu a frase. `Failed` tem caminho de log, sem aviso específico nesta ramificação. Não usar o rótulo atual como prova de entrega.
- [`os_windows.rs`, espera e envio](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/flow/os_windows.rs#L229-L275): a espera tem limite de 1 s; ao expirar, o chamador ainda envia Ctrl+V, mesmo se um modificador continua ativo. [Gancho do Alt](https://github.com/playertwo1/lumen/blob/c7e8185a237f9e821ca4a818a9b5564a3449bd8a/windows/src-tauri/src/flow/os_windows.rs#L122-L169): Alt físico é encaminhado; tentativa de impedir menu é assíncrona. Verificar se o campo perde foco, não presumir que esse é o motivo.
- Se o usuário alternar janelas ou o foco não estiver mais disponível, a colagem genérica pode cair no destino errado. Segurança antes de conveniência: não forçar foco, não elevar o app e não tentar descobrir conteúdo de abas/janelas privadas.

## Primeiro: separar as causas no Windows

1. Em um campo de teste local `textarea` e `contenteditable`, digitar texto fictício antes/depois do cursor. Ditar frase única, soltar, observar estado e resultado; repetir na janela do ChatGPT usada pelo dono, sem enviar. Comparar navegador e desktop se ambos estiverem disponíveis. Não ler conteúdo de uma conversa real para diagnosticar.
2. Caso a frase não entre, colar manualmente no mesmo campo de teste: **Ctrl+V contém a frase nova** indica transcrição/cópia funcionaram e isola colagem automática/foco; **não contém** pede separar áudio vazio, modelo indisponível ou erro de clipboard. Se o Bloco de Notas funciona e ChatGPT não, seguir o caminho específico do foco/editor, sem reescrever motor de voz.
3. Registrar somente tempos e códigos de fase (`key_up`, captura, transcrição não vazia, espera liberada/expirada, foco alterado, clipboard ok/falhou, combinação enviada/rejeitada). Sem texto, URL, título de janela, identificador persistente ou conteúdo da área de transferência. Confirmar cliente e atalho usado (Alt esquerdo ou AltGr) apenas se mudarem o diagnóstico.

## Correção mínima a partir do resultado

- Explicitar resultado de espera. Se o modificador não soltou, não injetar Ctrl+V; manter a frase para colagem manual e explicar. Se Windows negar a combinação ou falhar ao copiar, mostrar o motivo apropriado; não recomendar execução como administrador.
- Validar a janela em primeiro plano antes de injetar, usando somente identidade transitória e rechecando perto do envio. Se o destino mudou, não trazer a janela antiga para a frente nem colar no novo campo por conta própria. Se precisar verificar foco mais fino, investigar primeiro o que [GetGUIThreadInfo](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getguithreadinfo) cobre no cliente real. Uma janela igual não garante a mesma aba ou editor; não afirmar que garante. Quando não houver confirmação suficiente após uma mudança observada, deixar o texto copiado e avisar.
- Manter a inserção como rascunho. Não tentar uma segunda colagem automaticamente só porque não há confirmação do editor; isso pode duplicar texto. Conservar Ctrl+V manual e o comando **Colar novamente**. Avaliar qualquer fallback de método somente em campo de teste, sem ler, selecionar ou substituir o conteúdo inteiro do usuário.
- Se a raiz for anterior à colagem, corrigir o ponto mínimo (soltura, captura, modelo ou escrita no clipboard) no fluxo existente. Não instalar extensão, mudar a permissão do ChatGPT, ativar rastreamento permanente ou reconfigurar o teclado do usuário.

## Critérios para fechar

- Em Windows, 20 ditados de teste com atalho configurado, divididos entre o campo do ChatGPT, editor simples e campo web de teste. Frase entra uma vez, no ponto do cursor, sem Enter, sem perder árvore de foco ou texto que já estava lá. Cobrir português com acentos, trecho selecionado, atalho pressionado durante outra tarefa, dois ditados próximos, atalho sem soltar, AltGr quando aplicável e troca de janela/aba durante a limpeza do texto.
- Sem captura/resultado ou clipboard recusado: aviso coerente em vez de sucesso falso. Com janela trocada: nenhum texto no destino errado, frase recuperável quando a cópia funcionou. Regressão do atalho de combinação e modo mãos livres. Rodar testes existentes de `KeyLogic` e novos testes com injeção fictícia para decisões de foco/modificadores.
- Esta revisão é estática. Reproduzir no cliente real antes de atribuir causa ou declarar o bug corrigido. Não mesclar/publicar automaticamente; não enviar mensagens de teste.
