# Plano 02: Aprendizado automático local

- [Spec](../specs/openbot-02-aprendizado-local.md)
- **Pré-requisito:** Etapa 01 (Cartões de ação com prévia e recibo) validada antes de código. A etapa 03 também reutiliza o contrato da 01.
- Ler `AGENTS.md`, [STATE-FORK](../../STATE-FORK.md), [ROADMAP-FORK](../../ROADMAP-FORK.md) e `CLAUDE.md`; use árvore isolada e limpa e reconcilie conflitos primeiro, sem alterar as branches de outros agentes. Registre a etapa no roadmap canônico quando a implementação começar, sem reclassificar pendências de outras etapas.

- [ ] Definir eventos de correção confirmada e resultado confirmado com fixture, escopo explícito e exclusões. Escrever duração, dedupe, reinício e deleção antes de qualquer UI.
- [ ] Implementar motor de padrões sem rede e armazenamento versionado, limitado. Usar escrita atômica e tratamento de corrupção, sem copiar dados existentes.
- [ ] Implementar a aba Aprendizados e o opt-in por sessão/projeto. Aplicar procedimento aprovado somente no próximo pedido elegível, sem alterar a política de execução.
- [ ] Rodar teste negativo de isolamento entre projetos e de vazamento, inspeção de tráfego/artefatos com dados fictícios e aceite com dois exemplos diferentes no Windows.

## Comandos e evidência

No Windows, a partir de `windows/`: `npm ci`, `npx tsc --noEmit`, `npm test`, `npm run build` e, se tocar em Rust, `cargo test --workspace --locked`. Rode primeiro os testes focados. Quando houver interface, use as fixtures do projeto e anote a validação em Windows real separadamente. Resultados não executados ficam `NOT_RUN`.

## Reversão

Desligar a flag retorna ao fluxo anterior. Se houver armazenamento, preservar compatibilidade ou oferecer limpeza explícita; não apagar dados aprovados durante uma reversão. Se o caminho antigo ficar indisponível, não concluir a etapa. Na entrega, registre diff, checks, evidência sintética, comportamento real observado e o que falta validar.
