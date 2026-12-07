> **Arquivado em 2026-12-07.** Registro do que foi feito nesta etapa (roteiros e evidências). O que ainda falta dela está no [roadmap](../../../ROADMAP-FORK.md), o único lugar com pendências.

# J10b — Contexto da tela no chat

**Estado:** Publicada na 0.7.49; CP10b aguarda o teste real do dono. Começou antes do CP8 por decisão do dono em 2026-12-06. **Checkpoint:** CP10b. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** o dono manda para o chat a janela que está na frente (Ctrl+Alt+F) ou um recorte da tela (Ctrl+Alt+P) e pergunta sobre eles. Junta as Fases [1.5 e 1.6](../../pausadas/fase-1-recursos-mac.md), que estavam paradas com código pronto e sem prova real (D35).

**Spec e plano:** [spec](../../../superpowers/specs/2026-12-06-j10b-contexto-tela.md) e [plano](../../../superpowers/plans/2026-12-06-j10b-contexto-tela.md).

**Pré-requisito:** nenhum bloqueio; começou antes do CP8 por decisão do dono (2026-12-06). Não depende da J10.

Regras desta fase:
- A imagem só sai da máquina quando o dono pergunta no chat; cancelar não deixa arquivo para trás.
- O Ctrl+Alt+F nasce ligado desde a Fase 1.5 (conferido na 0.7.49); o recorte continua como estava.
- O card e o chip seguem o estilo que já existe; nada das telas atuais muda. Frases novas só em pt-BR.

## Subfases
- [x] **J10b.1** Anexar a janela da frente: o código já existe (`shortcuts::dispatch` com `window_context.rs`). Cobrir os casos que faltaram: navegador (com URL), outro app e área de trabalho ou barra de tarefas (Mochi faz cara feia, som de erro, nada muda). (Fase 1.5) *Feito: `window_context::describe` com testes dos três casos; `tests/shortcuts.test.mjs` confere o som de erro e a URL.*
- [x] **J10b.2** Corrigir a espera da captura em `capture.rs`: hoje o fechamento da sobreposição do `ms-screenclip:` encerra a espera antes de a área de transferência publicar o PNG (a sequência muda só depois). Continuar esperando a mudança de sequência por um tempo curto depois do fechamento (valor na spec). Teste de regressão que falha com o código atual antes da correção. A correção parcial de 2026-11-12 (releitura a cada 50 ms por até 2 s) ficou local, sem commit: conferir se ainda existe; senão, refazer. (Fase 1.6) *Feito: espera de 2 s depois do fechamento (`SNIP_GRACE`); a regressão `the_overlay_closing_does_not_end_the_wait_before_the_png_is_published` falhava com o código antigo e passou com a correção. A correção parcial de 2026-11-12 não existia mais no código.*
- [x] **J10b.3** O teste que escreve na área de transferência continua ignorado por padrão, para não apagar o que o dono copiou. *Feito: segue `#[ignore]`, e `tests/capture.test.mjs` trava isso.*
- [ ] **J10b.4** Provar no app o card da captura (colar, copiar, perguntar, cancelar) com um recorte real. (Fase 1.6)
- [x] **J10b.5** Decidir na spec como a imagem chega ao cérebro escolhido pela cota quando o dono pergunta (anexo de imagem pelo CLI oficial ou pela API do login); se o provedor não aceitar imagem, o chip fica só com o caminho e isso é registrado. Hoje o `questionContext` não manda os bytes. (D9, D13) *Feito, ver a spec: `ChatContext::Capture`; a imagem vai pela API do login (Anthropic, ChatGPT e compatíveis com OpenAI) e pelo Claude Code com `Read` só na pasta de capturas. Gemini, Codex, Antigravity, Cursor, Copilot e servidor local não recebem imagem: o chip fica só com o nome e o modelo ouve que a imagem não pôde ser lida (limite registrado na spec).*

## Aceite (CP10b)
- `capture::tests` com a regressão nova, `tests/capture.test.mjs`, `cargo test --lib`, `npx tsc --noEmit` e `npm test` passam.
- Real 1.5: Ctrl+Alt+F num navegador, em outro app e na área de trabalho, cada um com o resultado esperado.
- Real 1.6: um recorte concluído mostra o card; cancelar apaga o PNG; `%TEMP%\CoucouCaptures` nunca passa de 20 arquivos; colar devolve a área de transferência como estava.
- Real: perguntar sobre um recorte traz uma resposta sobre a imagem, ou o limite do provedor fica registrado.
- Nenhuma imagem enviada sem pergunta do dono. Fica aberto até o relato.
