# Plano 03: Fila «Precisa de você»

- [Spec](../specs/openbot-03-fila-precisa-de-voce.md)
- **Pré-requisito:** Etapa 02 (Aprendizado automático local) validada antes de código. A etapa 03 também reutiliza o contrato da 01.
- Ler `AGENTS.md`, [STATE-FORK](../../STATE-FORK.md), [ROADMAP-FORK](../../ROADMAP-FORK.md) e `CLAUDE.md`; use árvore isolada e limpa e reconcilie conflitos primeiro, sem alterar as branches de outros agentes. Registre a etapa no roadmap canônico quando a implementação começar, sem reclassificar pendências de outras etapas.

- [ ] Inventariar eventos reais por origem e como respondem. Criar contrato de projeção com fixtures de concorrência, desconexão e reordenação.
- [ ] Implementar a projeção e lista de pendências sob flag, sem mudar a fila original ou a execução de permissões.
- [ ] Adicionar contador compacto com navegação ao item certo e verificar uso simultâneo de duas sessões.
- [ ] Validar teclado, tela estreita, sem roubo de foco e resposta externa em ambiente com fixtures.

## Comandos e evidência

No Windows, a partir de `windows/`: `npm ci`, `npx tsc --noEmit`, `npm test`, `npm run build` e, se tocar em Rust, `cargo test --workspace --locked`. Rode primeiro os testes focados. Quando houver interface, use as fixtures do projeto e anote a validação em Windows real separadamente. Resultados não executados ficam `NOT_RUN`.

## Reversão

Desligar a flag retorna ao fluxo anterior. Se houver armazenamento, preservar compatibilidade ou oferecer limpeza explícita; não apagar dados aprovados durante uma reversão. Se o caminho antigo ficar indisponível, não concluir a etapa. Na entrega, registre diff, checks, evidência sintética, comportamento real observado e o que falta validar.
