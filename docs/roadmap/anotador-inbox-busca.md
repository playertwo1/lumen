# Roadmap proposto — Anotador do Lúmen

**Estado:** em proposta; nenhum checkpoint implementado. [Spec](../superpowers/specs/2026-12-03-anotador-inbox-busca.md) · [Plano e testes](../superpowers/plans/2026-12-03-anotador-inbox-busca.md) · [Fontes GitHub](../pesquisas/blinko-e-referencias-anotador.md). Esta trilha não altera a prioridade de M3, L8, L9 ou itens parqueados sem decisão do dono.

| Etapa | Entrega | Condição para avançar |
| --- | --- | --- |
| A0 | Inventário da UI, comandos, persistência, backup e sync de notas; fixtures PT-BR | Identificar caminho real de salvar e como cada tipo de captura é reconhecido; baseline local |
| A1 | Painel Revisar no Hub, manter/arquivar/restaurar e tarefa confirmada | Reinício mantém status; nota antiga não vira pendência por engano; nenhuma duplicação |
| A2 | Busca local com filtros, trechos e resultado abrindo a origem | Funciona offline e com histórico, sem travar; validar no Windows. Encerra o MVP |
| A3 | Vínculos manuais e links de volta | IDs estáveis; não duplicar; renomear/arquivar sem quebrar |
| A4 | Fonte Obsidian, pela etapa M3, inicialmente leitura e citação | Pastas de teste e autorizadas; nenhum acesso ao cofre real por padrão |
| A5 | Importar uma gravação Bento já sincronizada no Drive e transcrever no PC | Prova com áudio fictício e gravação real autorizada; cancelar/falhar sem perder o original |
| A6 | Investigar busca semântica e notas relacionadas | Demonstrar ganho sobre busca textual, custo aceitável e fontes confiáveis antes de propor ativação |

## Ordem de trabalho

- [ ] A0 e A1 em primeiro PR de implementação. Se a persistência da revisão mexer em contrato de sync, dividir e testar separadamente.
- [ ] A2 em segundo PR. Revisão independente, medição e aceite do MVP antes de avançar.
- [ ] A3–A6 em PRs separados, sem adiantar integração externa. A4 e A5 dependem de autorização/configuração dos destinos e não bloqueiam o MVP.
- [ ] A cada estágio anexar resultados automatizados, ambiente, passos do teste real, regressões e o que ficou `NOT_RUN`. Não publicar nem mesclar este documento automaticamente.
