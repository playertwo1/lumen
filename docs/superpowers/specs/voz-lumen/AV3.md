# AV3 · Exibir a fala e confirmar trecho por trecho

[Roadmap](../../../ROADMAP-FORK.md#voz-arara-e-deskdive) · [Referências e critérios comuns](README.md) · Depende de [AV0](AV0.md) · Planejada

Pontos de entrada em `windows/src-tauri/src` (Rust) e `windows/src` (TypeScript) — flow/live_preview.rs, flow/pill.rs, flow/mod.rs, core/flow.ts, pill/live-preview.ts, pill/main.ts.

## AV3.1

Corrigir com o motor ONNX instalado, sem exigir download. Preservar DecodeGate, exclusão de prévias concorrentes e distinção entre Yielded e Unavailable. Teste que falha antes e passa depois. Avaliar motor leve separado na AV1.

## AV3.2

Evento com sessão, sequência, fase, confirmado e provisório. Só substituir o sufixo instável, consolidar na pausa, deduplicar sobreposição, descartar retornos antigos após Esc, reinício ou término. Só o resultado final pode ser colado, uma vez.

## AV3.3

Mostrar “A reunião mudou” em cinza, depois branco e “para sexta” cinza. No claro usar grafite e cinza legíveis. Duas linhas com rolagem suave, cursor e anúncio só do novo confirmado. Se lenta, indicar “Prévia atrasada” e manter o final. Se falhar, explicar e oferecer recuperação.

## Critério de aceite

Repetir AV0. Meta proposta a quente para fala contínua de 10 s em máquina documentada, p95 até 2,5 s para primeiro texto e até 1,5 s da pausa à confirmação. Frase abaixo do mínimo precisa de final, sem exigir parcial. Conferir captura da janela instalada e eventos fora de ordem.

Registrar separadamente o teste automatizado e o resultado no aplicativo instalado. Atualizar a caixa somente no roadmap.

Entregar os eventos à própria pílula conforme [AV4](AV4.md). Testar ausência de balão duplicado e continuidade do trecho durante a passagem de listening para locked e thinking.

## Referências de interface

[Seu primeiro ditado](telas/ensaio.png) · [Pílula durante a fala](telas/aparencia.png) · [Da fala ao texto](telas/fala.png) · [Quando algo interrompe o ditado](telas/falhas.png) · [Diagnóstico do ditado](telas/diagnostico.png) · [Ditar ideia](telas/notas.png)
