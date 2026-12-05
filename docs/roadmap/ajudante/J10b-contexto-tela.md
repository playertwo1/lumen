# J10b — Contexto da tela no chat

**Estado:** Condicional a CP8. **Checkpoint:** CP10b. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** o dono manda para o chat a janela que está na frente (Ctrl+Alt+F) ou um recorte da tela (Ctrl+Alt+P) e pergunta sobre eles. Junta as Fases [1.5 e 1.6](../fase-1-recursos-mac.md), que estavam paradas com código pronto e sem prova real (D35).

**Pré-requisito:** CP8 com decisão "seguir". Não depende da J10; pode vir antes dela.

Regras desta fase:
- A imagem só sai da máquina quando o dono pergunta no chat; cancelar não deixa arquivo para trás.
- Os dois atalhos continuam nascendo desligados, como hoje.
- O card e o chip seguem o estilo que já existe; nada das telas atuais muda. Frases novas só em pt-BR.

## Subfases
- [ ] **J10b.1** Anexar a janela da frente: o código já existe (`shortcuts::dispatch` com `window_context.rs`). Cobrir os casos que faltaram: navegador (com URL), outro app e área de trabalho ou barra de tarefas (Mochi faz cara feia, som de erro, nada muda). (Fase 1.5)
- [ ] **J10b.2** Corrigir a espera da captura em `capture.rs`: hoje o fechamento da sobreposição do `ms-screenclip:` encerra a espera antes de a área de transferência publicar o PNG (a sequência muda só depois). Continuar esperando a mudança de sequência por um tempo curto depois do fechamento (valor na spec). Teste de regressão que falha com o código atual antes da correção. A correção parcial de 2026-11-12 (releitura a cada 50 ms por até 2 s) ficou local, sem commit: conferir se ainda existe; senão, refazer. (Fase 1.6)
- [ ] **J10b.3** O teste que escreve na área de transferência continua ignorado por padrão, para não apagar o que o dono copiou.
- [ ] **J10b.4** Provar no app o card da captura (colar, copiar, perguntar, cancelar) com um recorte real. (Fase 1.6)
- [ ] **J10b.5** Decidir na spec como a imagem chega ao cérebro escolhido pela cota quando o dono pergunta (anexo de imagem pelo CLI oficial ou pela API do login); se o provedor não aceitar imagem, o chip fica só com o caminho e isso é registrado. Hoje o `questionContext` não manda os bytes. (D9, D13)

## Aceite (CP10b)
- `capture::tests` com a regressão nova, `tests/capture.test.mjs`, `cargo test --lib`, `npx tsc --noEmit` e `npm test` passam.
- Real 1.5: Ctrl+Alt+F num navegador, em outro app e na área de trabalho, cada um com o resultado esperado.
- Real 1.6: um recorte concluído mostra o card; cancelar apaga o PNG; `%TEMP%\CoucouCaptures` nunca passa de 20 arquivos; colar devolve a área de transferência como estava.
- Real: perguntar sobre um recorte traz uma resposta sobre a imagem, ou o limite do provedor fica registrado.
- Nenhuma imagem enviada sem pergunta do dono. Fica aberto até o relato.
