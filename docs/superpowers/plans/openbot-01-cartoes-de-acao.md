# Plano 01: Cartões de ação com prévia e recibo

- [Spec](../specs/openbot-01-cartoes-de-acao.md)
- **Pré-requisito:** Nenhuma etapa deste recorte. Verifique os checkpoints atuais do fork antes de iniciar.
- Ler `AGENTS.md`, [STATE-FORK](../../STATE-FORK.md), [ROADMAP-FORK](../../ROADMAP-FORK.md) e `CLAUDE.md`; use árvore isolada e limpa e reconcilie conflitos primeiro, sem alterar as branches de outros agentes. Registre a etapa no roadmap canônico quando a implementação começar, sem reclassificar pendências de outras etapas.

- [ ] Criar fixture pública fictícia com uma execução verde, uma falha de código e uma indisponibilidade de runner. Escrever teste da projeção do cartão antes do componente.
- [ ] Implementar cartão de leitura no Hub, com a abertura de link limitada ao GitHub e indicação de fonte e horário.
- [ ] Implementar em teste a decisão única no backend e o recibo da ação fictícia; revisar meta de segurança e ausência de I/O externo.
- [ ] Validar o fluxo no app sintético e em Windows real, com redução de movimento, teclado e zoom; não publicar automaticamente.

## Comandos e evidência

No Windows, a partir de `windows/`: `npm ci`, `npx tsc --noEmit`, `npm test`, `npm run build` e, se tocar em Rust, `cargo test --workspace --locked`. Rode primeiro os testes focados. Quando houver interface, use as fixtures do projeto e anote a validação em Windows real separadamente. Resultados não executados ficam `NOT_RUN`.

## Reversão

Desligar a flag retorna ao fluxo anterior. Se houver armazenamento, preservar compatibilidade ou oferecer limpeza explícita; não apagar dados aprovados durante uma reversão. Se o caminho antigo ficar indisponível, não concluir a etapa. Na entrega, registre diff, checks, evidência sintética, comportamento real observado e o que falta validar.
