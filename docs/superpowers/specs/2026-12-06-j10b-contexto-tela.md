# J10b — Contexto da tela no chat (spec curta)

**Fase:** J10b.1 a J10b.5 da etapa J ([fase](../../arquivadas/etapas/ajudante/J10b-contexto-tela.md)). **Decisões:** D9, D13 e D35 do [questionário](../../questionario/2026-12-04-lumen-ajudante.md). Começa antes do registro do CP8 por decisão do dono em 2026-12-06, como a J9 e a J10.

## O que já existe
- Ctrl+Alt+F: `shortcuts::dispatch` lê a janela da frente (`window_context::front`) numa thread e manda `window-context` para a ilha; sem janela vai `null` (Mochi faz cara feia e toca o som de erro, nada muda).
- Ctrl+Alt+P: `capture::begin` abre o `ms-screenclip:`, espera a mudança da sequência da área de transferência, guarda o PNG em `%TEMP%\CoucouCaptures` (no máximo 20 arquivos) e manda `capture-ready` ou `capture-empty`. O card da captura tem Colar, Copiar, Perguntar e Cancelar (cancelar apaga o arquivo).
- Hoje o chip da captura aparece, mas `questionContext` não manda nada: a imagem não chega ao cérebro.
- Atalhos: o `captureScreen` (Ctrl+Alt+P) nasce desligado. O `attachFrontWindow` (Ctrl+Alt+F) está **ligado** por padrão desde a Fase 1.5, e os testes de hoje exigem isso; esta fase não muda esse padrão (anotado no relatório do PR para o dono decidir).

## (a) Espera pela área de transferência (J10b.2)
**Defeito:** `wait_for_snip` devolvia `false` assim que a sobreposição do recorte sumia, e o Windows só muda a sequência da área de transferência um instante depois. Um recorte concluído virava `capture-empty`.

**Decisão:** depois que a sobreposição foi vista e fechou, a espera continua por **2 segundos** (`SNIP_GRACE`), lendo a sequência a cada 200 ms (o passo de hoje). Se a sequência mudar nesse tempo, o recorte vale e segue para `await_png` (releitura a cada 50 ms por até 2 s, que já existe). Se não mudar, foi Esc: `capture-empty`. Custo: o Esc passa a avisar 2 s depois. A espera total continua com o teto de 3 minutos. Os 2 s cobrem com folga a publicação do PNG; se o teste real mostrar recorte perdido, sobe-se o valor numa constante só.

**Testabilidade:** a espera vira `wait_for_snip_with(before, sequência, sobreposição, pausa, relógio)`, com a área de transferência, a sobreposição, a pausa e o relógio injetados. Os testes usam um mundo falso, sem área de transferência real e sem dormir.

## (b) Como a imagem chega ao cérebro (J10b.5)
Como o chat manda contexto hoje (`ChatContext`, só texto na `plain_question`; o histórico guarda só texto):

| Cérebro | Hoje com arquivo | Captura |
|---|---|---|
| Anthropic (login/API, `claude.rs`) | bloco `image` em base64 | igual: bloco `image` |
| ChatGPT por login (`chatgpt.rs`) e compatíveis com OpenAI (`openai_compat.rs`) | `image_url` em data URL | igual |
| Claude Code (CLI oficial, `claude -p`) | ferramenta `Read` só na pasta da caixa de entrada | `Read` liberada **só** para `%TEMP%\CoucouCaptures`, sem web nesse turno; o Claude Code abre o PNG pelo caminho |
| Outros CLIs (Gemini, Codex, Antigravity, Cursor, Copilot) | só texto | **sem imagem**: o prompt leva a captura como "arquivo que não dá para ler aqui" (nome, sem caminho) |
| Servidor local (`local_chat.rs`) | só uma nota com o nome | idem, sem imagem |

**Decisão:** a captura vira uma variante nova, `ChatContext::Capture { name, path }`, e **não** um `File`. Motivos: o `File` só vai na primeira pergunta e só vale para a caixa de entrada; a captura vale no turno em que o dono pergunta, em qualquer ponto da conversa, como a janela. As leituras de imagem que os provedores de API já têm são reaproveitadas, sem código novo de imagem.

- **Validação em Rust** (`checked_context`): o caminho tem de ser um `.png` diretamente em `%TEMP%\CoucouCaptures` (canônico, sem `..`). Qualquer outra coisa é recusada com frase em pt-BR. Assim a página não consegue mandar um arquivo qualquer.
- **Front:** `questionContext` devolve `{ kind: "capture", name, path }` quando o chip é uma captura, **uma vez só** (a imagem sai com a primeira pergunta depois do recorte; as seguintes seguem sem ela). Se a janela da frente (Ctrl+Alt+F) também está anexada, a janela vai neste turno e a captura espera o próximo, sem se perder.
- **Histórico:** guarda só o texto "captura anexada: nome" (sem bytes), como já é para arquivos.
- **Limite registrado:** com um provedor que não aceita imagem (os outros CLIs e o servidor local), o chip continua só com o nome e o modelo recebe a nota de que a imagem não pôde ser lida; nenhum byte sai. O limite fica anotado neste documento e na fase J10b. O Claude Code lê imagem pela ferramenta `Read`; se o teste real mostrar que ele não lê, o limite dele entra no mesmo registro.
- **Nada sai sem pergunta:** os bytes só são lidos dentro do envio de uma pergunta do chat. Copiar, Colar e Cancelar não leem nada para fora; cancelar apaga o arquivo. O máximo de 20 arquivos não muda.

## Frases novas (só pt-BR)
Uma só, a recusa de captura fora da pasta: "Só uma captura de tela do Lumen pode seguir com a pergunta." Vai em `extra.json`, `PT_BR_ONLY` e `tests/i18n.test.mjs`.

## J10b.1 e J10b.3
- `window_context.rs` ganha uma função pura (`describe`) com as três situações: navegador (leva a URL), outro app (nunca lê a barra de endereço) e área de trabalho ou barra de tarefas (sem contexto). Testes em Rust. No TypeScript, o teste de "sem janela" passa a conferir também o som de erro.
- O teste que escreve na área de transferência segue `#[ignore]`; um teste novo trava isso lendo o próprio arquivo.

## Testes
- Rust: a regressão da espera (falha antes da correção), Esc só depois da carência, mudança durante a sobreposição, tempo limite; `describe`; `checked_context` aceita só PNG da pasta de capturas; `for_turn` deixa a captura passar em qualquer turno; as mensagens de cada provedor levam a imagem (Anthropic e compatíveis) e o CLI sem imagem leva só a nota; `read_dir` do Claude Code é a pasta de capturas.
- TypeScript: `questionContext` manda a captura uma vez, a janela tem prioridade e o arquivo solto continua como estava.

## Fica para o teste real (CP10b)
Ctrl+Alt+F num navegador, em outro app e na área de trabalho; um recorte real (card, colar, copiar, perguntar, cancelar, no máximo 20 arquivos); perguntar sobre o recorte em cada cérebro que o dono usa e anotar quem não lê imagem.

## Rollback
Sem migração. Reverter o PR volta o chip a ser só visual e a espera ao valor antigo.
