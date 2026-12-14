# Plano 04: Ponte AG-UI opcional

- [Spec](../specs/openbot-04-ponte-ag-ui.md)
- **Pré-requisito:** Etapa 03 (Fila «Precisa de você») validada antes de código. A etapa 03 também reutiliza o contrato da 01.
- Ler `AGENTS.md`, [STATE-FORK](../../STATE-FORK.md), [ROADMAP-FORK](../../ROADMAP-FORK.md) e `CLAUDE.md`; use árvore isolada e limpa e reconcilie conflitos primeiro, sem alterar as branches de outros agentes. Registre a etapa no roadmap canônico quando a implementação começar, sem reclassificar pendências de outras etapas.

- [ ] Fixar a versão/especificação de eventos adotada e montar fixture sintética localhost, sem credencial.
- [ ] Escrever testes do parser/mapeamento, limites e estados terminais antes de conectar à interface.
- [ ] Adicionar adaptador opt-in somente de observação e renderizar o card externo no Hub.
- [ ] Testar regressões dos provedores atuais e anotar limites do experimento. Não habilitar endpoints externos, ferramentas ou bridge de cotas nesta etapa.

## Comandos e evidência

No Windows, a partir de `windows/`: `npm ci`, `npx tsc --noEmit`, `npm test`, `npm run build` e, se tocar em Rust, `cargo test --workspace --locked`. Rode primeiro os testes focados. Quando houver interface, use as fixtures do projeto e anote a validação em Windows real separadamente. Resultados não executados ficam `NOT_RUN`.

## Reversão

Desligar a flag retorna ao fluxo anterior. Se houver armazenamento, preservar compatibilidade ou oferecer limpeza explícita; não apagar dados aprovados durante uma reversão. Se o caminho antigo ficar indisponível, não concluir a etapa. Na entrega, registre diff, checks, evidência sintética, comportamento real observado e o que falta validar.
