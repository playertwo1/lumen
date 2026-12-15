# AP03 · Observação supervisionada (núcleo puro)

[Plano AP03](../plans/proativo/AP03.md) · [Contratos](2026-12-14-proativo-contratos.md) · Código: `windows/src-tauri/src/proativo/observacao.rs`

## Estados

| Estado | Lê janela | Indicador | Entra por | Sai por |
|---|---|---|---|---|
| Desligada | não | Desligada | padrão | `LigarManual` (dono) |
| Ativa | sim, só apps permitidos | Observando | `LigarManual`, `Retomar` | `Pausar`, `WindowsBloqueou`, `ApresentacaoIniciou`, `ModoPrivado(true)`, `Encerrar`, `RevogarAcesso` |
| Pausada | não | Pausada | `Pausar`, `ApresentacaoTerminou`, `WindowsDesbloqueou`, `ModoPrivado(true)` | `Retomar` (fora do modo privado) |
| BloqueadaPeloWindows | não | Bloqueada | `WindowsBloqueou` (só de Ativa) | `WindowsDesbloqueou`, que volta a Pausada |
| Apresentacao | não | Apresentação | `ApresentacaoIniciou` (de Ativa ou Pausada) | `ApresentacaoTerminou`, que volta a Pausada |
| Encerrada | não | Desligada | `Encerrar`, `RevogarAcesso` | `LigarManual` (dono) |

## Regras

- Só o dono liga: `LigarManual` a partir de Desligada ou Encerrada, fora do modo privado. Nenhum outro evento liga.
- Sair de Ativa sobe `geracao`; encerrar e revogar também. Resultado com geração antiga não vale.
- `aceitar_resultado` exige geração atual, sessão Ativa, mesma janela e app permitido. Qualquer outro caso é descartado.
- Leitura: acessibilidade primeiro (zero capturas). Imagem só se a acessibilidade falhar e a janela estiver autorizada, com no máximo 1 captura por pedido.
- Sugestão "Abrir pauta" só com leitura permitida, pauta disponível e reunião que começa em até `margem_ms` à frente.
- Clique revalida sessão Ativa, mesma janela da sugestão e pauta ainda disponível.
- Ativa sempre tem indicador "Observando".

## Decisões além do pedido literal

- Pausar, bloqueio, apresentação e modo privado também sobem `geracao` ao sair de Ativa. Assim, um resultado lido antes da pausa não volta depois do Retomar.
- Encerrada mostra "Desligada" na ilha, pois o texto de Encerrada não estava na lista.

## Riscos

- O núcleo só decide permissão. Texto lido pela acessibilidade ainda não tem armazenamento nem log, e isso fica para a próxima fatia.
- A troca de janela entre leitura e clique só é pega se o chamador passar o id atual real da janela.
- O estado fica em memória. Reiniciar o app volta a Desligada, o que é o lado seguro.

## Reversão

Desligar o contexto e manter a invocação manual. Esta entrega não grava nada em disco, então não há migração a reverter.

## Limites desta entrega

- Sem leitura real de janela e sem acessibilidade real.
- Sem captura de imagem.
- Sem indicador na ilha (só o texto que a ilha usaria).
- Teste real: NOT_RUN. O app não foi executado.
- Dados 100% sintéticos.
