# Ditado: prévia que não some cedo e colagem que confere a janela

## Problema

1. **Prévia ao vivo some cedo.** `flow/live_preview.rs` desligava a prévia para a gravação inteira na primeira fatia (depois da primeira, isenta) que levasse mais de 1800 ms. Nesta máquina o Whisper large-v3-turbo int8 leva cerca de 1,5 a 2 s por fatia de qualquer tamanho (até 5 s de áudio), então a prévia sumia após cerca de 2 s de fala.
2. **Colagem no lugar errado.** `flow/paste.rs` conferia só o PROGRAMA em primeiro plano. Se o usuário clicava noutra janela ou campo do mesmo programa durante os cerca de 4 s da primeira transcrição (modelo carregando), o Ctrl+V ia para lá.

## Regra nova

- Prévia: `ok == false` desliga na hora; a primeira fatia continua isenta; uma fatia é lenta se passar de 4000 ms; só desliga após 2 fatias lentas seguidas (uma rápida zera a sequência). Log só com números: `flow: preview shown (N chars)`, uma vez por gravação.
- Colagem: junto com o programa, a tecla guarda o identificador da janela em primeiro plano (número, nunca logado). Se na hora de colar o programa ou a janela mudou, devolve `WindowChanged` (texto fica no clipboard, aviso "pressione Ctrl+V" já existente). Sem alvo (`None`), nada muda. Se a janela inicial não pôde ser lida (Linux), vale só a conferência do programa.
- Log `paste timing` ganha `front_changed=true/false` e `target=none|some`.

## Aceite

- Testes unitários: prévia (primeira lenta, 1 lenta isolada, 2 lentas seguidas, lenta-rápida-lenta, `ok=false`); colagem (mesma app e janela, mesma app e outra janela, outra app, sem alvo).
- `npx tsc --noEmit`, `npm test`, `gen-strings --check` e `cargo test --lib` passam.

## Fora do escopo

Pré-carregar o modelo quando o Alt desce (carregaria 1 GB a cada Alt+Tab). Textos de UI e visual da pílula. Medir os ms entre o fim da fala e a colagem (exigiria refatorar `process`).

## NOT_RUN

O teste real do dono no app instalado: ditar mais de 5 s com a prévia visível, e clicar noutra janela do mesmo programa durante a primeira transcrição.
