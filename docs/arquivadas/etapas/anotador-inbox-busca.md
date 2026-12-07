> **Arquivado em 2026-12-07.** Registro do que foi feito nesta etapa (roteiros e evidências). O que ainda falta dela está no [roadmap](../../ROADMAP-FORK.md), o único lugar com pendências.

# Roadmap — Anotador do Lúmen

**Estado:** A0 (baseline sintético) e A1 (painel Revisar no Hub, manter/arquivar/restaurar e tarefa confirmada) feitas e publicadas na 0.7.42 (PR #16), com a validação real em aberto (ver [validação real](../../ROADMAP-FORK.md)). A2 a A6 não começaram; o re-escopo (A4 e A5 fora do plano) e a escolha de A2 a A6 são decisão do dono. [Spec](../../superpowers/specs/2026-12-03-anotador-inbox-busca.md) · [Plano e testes](../../superpowers/plans/2026-12-03-anotador-inbox-busca.md) · [Fontes GitHub](../../pesquisas/blinko-e-referencias-anotador.md). Esta trilha não altera a prioridade de itens parqueados sem decisão do dono.

| Etapa | Entrega | Condição para avançar |
| --- | --- | --- |
| A0 | Inventário da UI, comandos, persistência, backup e sync de notas; fixtures PT-BR | Identificar caminho real de salvar e como cada tipo de captura é reconhecido; baseline local |
| A1 | Painel Revisar no Hub, manter/arquivar/restaurar e tarefa confirmada | Reinício mantém status; nota antiga não vira pendência por engano; nenhuma duplicação |
| A2 | Busca local com filtros, trechos e resultado abrindo a origem | Funciona offline e com histórico, sem travar; validar no Windows. Encerra o MVP |
| A3 | Vínculos manuais e links de volta | IDs estáveis; não duplicar; renomear/arquivar sem quebrar |
| A4 | **Fora do plano.** Fonte Obsidian, pela etapa M3 | M3 retirada em 2026-12-05 (D6) |
| A5 | **Fora do plano.** Importar uma gravação Bento já sincronizada no Drive | A placa Bento foi removida do Lumen em 2026-12-07 |
| A6 | Investigar busca semântica e notas relacionadas | Demonstrar ganho sobre busca textual, custo aceitável e fontes confiáveis antes de propor ativação |

## Ordem de trabalho

- [x] A0 e A1 em primeiro PR de implementação (PR #16, publicado na 0.7.42). Se a persistência da revisão mexer em contrato de sync, dividir e testar separadamente.
  - [x] A0, baseline sintético reproduzível (código; medição em build de debug). Teste `notes::baseline_tests::baseline_100_1000_5000` (`#[ignore]`, só notas fictícias em pasta temporária). Comando, em `windows/src-tauri/`: `cargo test --lib notes::baseline_tests -- --ignored --nocapture`. Ambiente: Windows 11, Intel Core Ultra X7 358H, 31 GB, rustc 1.100.1, perfil `dev` (sem otimização, então é um teto; o app real é `release`), cache de arquivos do SO quente, 12 falas por nota (~2,2 KB de JSON por nota), 2026-12-04.
    | Notas | Escrever todas | Carga do `setup` (read_dir + parse + ordenar) | `notes_state` (clone + serde), JSON | Varredura textual ingênua, p50 / p95 | Salvar 1 nota, p50 / p95 |
    | ---: | ---: | ---: | ---: | ---: | ---: |
    | 100 | 276 ms | 10,7 ms | 7,8 / 8,5 ms (0,22 MB) | 0,46 / 0,56 ms | 2,1 / 3,9 ms |
    | 1.000 | 2.770 ms | 90,3 ms | 71,8 / 74,9 ms (2,2 MB) | 4,8 / 5,8 ms | 2,1 / 2,7 ms |
    | 5.000 | 18.118 ms | 627 ms | 393,6 / 417,8 ms (11,1 MB) | 27,7 / 41,4 ms | 3,3 / 54,2 ms |
    Leitura: a varredura em memória cabe na meta de 150 ms p95 com folga, mesmo em debug. O custo que cresce é `notes_state`, que clona e serializa a lista inteira (~72 ms com 1.000 notas em debug): a A2 deve devolver resultados limitados/paginados em vez de reenviar tudo.
  - [x] A0, mesma medição em build `release` (`cargo test --lib --release notes::baseline_tests -- --ignored --nocapture`). Ambiente: Windows 11, Intel Core Ultra X7 358H, 31 GB, rustc 1.100.1, perfil `release` do projeto sem alterações (LTO e `codegen-units = 1`), cache de arquivos do SO quente, 12 falas por nota, 2026-12-07. Compilação: 13 min 58 s (o teste em si rodou em 42 s).
    | Notas | Escrever todas | Carga do `setup` (read_dir + parse + ordenar) | `notes_state` (clone + serde), JSON | Varredura textual ingênua, p50 / p95 | Salvar 1 nota, p50 / p95 |
    | ---: | ---: | ---: | ---: | ---: | ---: |
    | 100 | 430 ms | 9,7 ms | 1,2 / 1,4 ms (0,22 MB) | 0,29 / 0,52 ms | 2,9 / 4,3 ms |
    | 1.000 | 4.799 ms | 210,1 ms | 20,3 / 34,9 ms (2,2 MB) | 5,9 / 10,2 ms | 3,2 / 7,1 ms |
    | 5.000 | 25.634 ms | 770,6 ms | 66,4 / 69,6 ms (11,1 MB) | 17,8 / 19,2 ms | 3,1 / 4,5 ms |
    Leitura: o `release` reduz o trabalho de CPU (`notes_state` cai de ~394 para ~66 ms e a varredura de ~28 para ~18 ms p50 com 5.000 notas), e a varredura fica com folga abaixo da meta de 150 ms p95 (19 ms com 5.000 notas). Escrita e carga do `setup` são dominadas por disco e não melhoraram (ficaram até um pouco piores que no debug, provavelmente ruído de E/S), então a A2 continua precisando paginar o que `notes_state` envia.
  - [ ] A0, abertura a frio real (primeiro uso após reiniciar o Windows, cache do SO frio) e abertura do Hub com 1.000 notas no app instalado. Exige o app instalado e o dono.
  - [ ] A0, fixtures de arquivo antigo, importação duplicada e gravação interrompida: os casos de gravação interrompida e falha de disco estão nos testes da #14; arquivo antigo e legado sem campos têm teste em `review_tests`; importação duplicada não existe como caminho no código atual (a A5 saiu do plano).
- [ ] A2 em segundo PR. Revisão independente, medição e aceite do MVP antes de avançar.
- [ ] A3 e A6 em PRs separados, sem adiantar integração externa. A4 e A5 saíram do plano (ver a tabela).
- [ ] A cada estágio anexar resultados automatizados, ambiente, passos do teste real, regressões e o que ficou `NOT_RUN`. Não publicar nem mesclar este documento automaticamente.
