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

- O núcleo só decide permissão. A leitura da fatia 2 (`observacao_vigia`) guarda app e título só em memória, sem disco e sem log (teste `nada_da_janela_vai_para_disco_nem_para_log`).
- A troca de janela entre leitura e clique só é pega se o chamador passar o id atual real da janela.
- O estado fica em memória. Reiniciar o app volta a Desligada, o que é o lado seguro.

## Ligação ao app: indicador na ilha

- Estado em memória no app (`proativo/mod.rs`, `OBSERVACAO`), começa em Desligada. O tipo `Observacao` junta a sessão e o instante em que a situação atual começou.
- `proativo_observacao` (só a ilha) devolve `{ situacao, desdeMs }`. `situacao` é `observando` (Ativa), `pausada` (Pausada, BloqueadaPeloWindows e Apresentacao) ou `encerrada` (Desligada e Encerrada). `desdeMs` muda só quando a situação muda.
- `proativo_observacao_encerrar` (só a ilha) aplica `Encerrar`, devolve a visão e emite `proativo-observacao-changed` para as janelas.
- Nada além de situação e instante vai para a ilha: sem app, janela, título ou texto lido. O teste `visao_expoe_so_situacao_e_desde_quando` confere o JSON.
- Indicador (`windows/src/island/observacao.ts`): botão nativo com nome "Encerrar observação" (aria-label), dica "Observando desde HH:MM" e a explicação de que nada mais é lido. Aparece com `observando` ou `pausada` e some com `encerrada` ou sem resposta. O clique chama `proativo_observacao_encerrar`; se o comando falhar, o indicador fica como estava, porque a sessão pode seguir aberta.
- `proativo_observacao` e `proativo_observacao_encerrar` aceitam a ilha e o Hub (o Hub tem o botão Encerrar).

## Ligar e ler (fatia 2)

- **Ligar só do Hub.** `proativo_observacao_ligar` (janela do Hub, `only_hub`) aplica `LigarManual`. Os apps são a lista de "Controle do PC" (`computer_use::autorizacao`), normalizada com `chave_app` (`.exe` e alias de Bloco de Notas). Sem nenhum app na lista, o comando recusa. A opção "Todos os apps" não entra: a observação lê só a lista.
- **Laço de 5 s só com a sessão ativa.** `observacao_vigia` sobe uma thread (`garantir_rodando`, chamada com o lock da observação segurado). A thread dorme 5 s, dá um passo e para quando a sessão não está `Ativa` (pausa, bloqueio, apresentação ou encerramento). Com a sessão desligada não há thread nem leitura. O flag `RODANDO` muda só com o lock, então um ligar novo não perde a parada.
- **O que é lido.** Pelo Win32 que o app já usa (`flow::os::foreground_target`, `GetWindowTextW`, `foreground_is_elevated`): o programa e o título da janela em primeiro plano. Não lê conteúdo nem captura imagem.
- **Não lê** a janela do próprio Lumen (sem programa legível), app que não está na lista, processo elevado, nem o que `computer_use::bloqueio::janela_bloqueada` recusa (senha, credencial, UAC, administrador).
- **Tela bloqueada e apresentação** (`avisos_windows::tela_bloqueada` e `apresentacao`, os mesmos sensores do aviso) viram `WindowsBloqueou` e `ApresentacaoIniciou` na hora do passo, sem ler a janela.
- **Só em memória.** O último app e título aceitos ficam em `ULTIMA`. Qualquer passo que não lê (pausa, bloqueio, troca, encerramento) limpa a memória. Encerrar também limpa. Nada vai a disco, a log, à ilha ou ao Hub. A ilha continua recebendo só situação e instante.
- **Passo testável.** `passo` recebe o leitor (`LeitorJanela`) e os sensores (`Sensores`) por trait. Os testes usam fakes, sem Win32.
- **Hub.** Cartão "Observação de janela" na página Controle do PC, depois de "Apps autorizados" (`hub/observacao.ts`). Mostra a situação e desde quando, o botão "Observar esta sessão" (desligada) ou "Encerrar" (observando ou pausada), e o que é lido. Redesenha com o evento `proativo-observacao-changed`. Erros do Rust (por exemplo, lista vazia) aparecem na faixa de aviso.

## Reversão

Desligar o contexto e manter a invocação manual. Esta entrega não grava nada em disco, então não há migração a reverter. Tirar o indicador é remover o `observacao.el` de `assembleIsland`. Tirar a leitura é remover o `proativo_observacao_ligar` da lista de comandos: sem ele a sessão nunca liga.

## Riscos desta fatia

- Pausa por bloqueio ou apresentação não volta sozinha. A thread para na pausa e não há comando de retomar no Hub. O dono encerra e observa de novo. Desbloquear não reativa nada, como manda o núcleo.
- Elevação é checada no mesmo instante da leitura, mas pelo primeiro plano, não pelo HWND lido. Uma troca de janela entre as duas chamadas é uma janela de corrida pequena. O que vale na leitura é a geração e o estado sob o lock.
- Tela cheia não pausa; só a apresentação (`ocupado() == apresentacao`).
- Um encerramento pode levar até 5 s para a thread sair. Nenhuma leitura é guardada depois dele, porque a memória é limpa na hora e a checagem de estado é feita sob o lock.

## Limites desta entrega

- Leitura real no Windows: NOT_RUN. Os testes Rust usam leitor e sensores falsos.
- Sem captura de imagem e sem acessibilidade (UI Automation). A leitura é Win32 (programa e título).
- Indicador na ilha: testado com dados sintéticos (TS). Visual no Windows real e foco pelo teclado no app instalado: NOT_RUN.
- Cartão do Hub: testado com dados sintéticos (TS, 8 testes). Visual no app real: NOT_RUN.
- Rodadas Impeccable (critique, polish, layout, typeset, animate): NOT_RUN, ficam para o fechamento da AP03 inteira.
- Teste real: NOT_RUN. O app não foi executado.
- Dados 100% sintéticos.
