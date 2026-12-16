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

## Ligação ao app: indicador na ilha

- Estado em memória no app (`proativo/mod.rs`, `OBSERVACAO`), começa em Desligada. O tipo `Observacao` junta a sessão e o instante em que a situação atual começou.
- `proativo_observacao` (só a ilha) devolve `{ situacao, desdeMs }`. `situacao` é `observando` (Ativa), `pausada` (Pausada, BloqueadaPeloWindows e Apresentacao) ou `encerrada` (Desligada e Encerrada). `desdeMs` muda só quando a situação muda.
- `proativo_observacao_encerrar` (só a ilha) aplica `Encerrar`, devolve a visão e emite `proativo-observacao-changed` para as janelas.
- Nada além de situação e instante vai para a ilha: sem app, janela, título ou texto lido. O teste `visao_expoe_so_situacao_e_desde_quando` confere o JSON.
- Indicador (`windows/src/island/observacao.ts`): botão nativo com nome "Encerrar observação" (aria-label), dica "Observando desde HH:MM" e a explicação de que nada mais é lido. Aparece com `observando` ou `pausada` e some com `encerrada` ou sem resposta. O clique chama `proativo_observacao_encerrar`; se o comando falhar, o indicador fica como estava, porque a sessão pode seguir aberta.
- Nenhum caminho liga a sessão nesta fatia. Sem o ligar do dono (com a lista de apps), o indicador fica escondido no app. O ligar entra junto com a leitura.

## Reversão

Desligar o contexto e manter a invocação manual. Esta entrega não grava nada em disco, então não há migração a reverter. Tirar o indicador é remover o `observacao.el` de `assembleIsland`.

## Limites desta entrega

- Sem leitura real de janela e sem acessibilidade real.
- Sem captura de imagem.
- Indicador na ilha: testado com dados sintéticos (TS, 8 testes). Visual no Windows real e foco pelo teclado no app instalado: NOT_RUN.
- Rodadas Impeccable (critique, polish, layout, typeset, animate): NOT_RUN, ficam para o fechamento da AP03 inteira.
- Teste real: NOT_RUN. O app não foi executado.
- Dados 100% sintéticos.
