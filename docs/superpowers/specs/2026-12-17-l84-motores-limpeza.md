# L8.4: motores da limpeza testados e aviso sem login

Data: 2026-12-17. Etapa: L8.4 (`docs/arquivadas/etapas/l8-ajustes-uso-real.md`). Código: `windows/src-tauri/src/flow/cleanup.rs` e a chamada em `flow/mod.rs`.

## Comportamento atual

- O estilo "Do jeito que foi dito" (`Style::Verbatim`) não chama motor: `flow/mod.rs` pula a limpeza, e `cleanup::wants_engine` também recusa antes de qualquer chamada.
- O motor "Desligado" e um ditado com menos de 3 palavras também não chamam motor.
- `cleanup::clean` checa se o motor está pronto (`chat::summary_ready`, sem rede) e, se não estiver, cola o texto cru e grava só no log (`flow: clean-up skipped`). O dono não vê nada.
- Falha de rede, timeout ou resposta estranha: texto cru, causa no log, sem aviso na pílula.
- Os testes de `clean_with` já cobrem: um motor por vez com mock (`each_engine_returns_the_cleaned_text`), desconectado sem chamada, erro com texto cru e Verbatim sem chamada.

## O que muda

1. **Aviso sem login.** `cleanup::clean` passa a devolver `Cleaned { text, notice }`. `notice` é `Some` quando:
   - o motor não está conectado (`summary_ready` falso), ou
   - o motor respondeu com recusa de login: erro com status HTTP 401 ou 403 (`is_login_refusal`, comparando números isolados na mensagem).
   Texto do aviso, em pt-BR, no padrão `Sem login no <motor>: colei o texto como foi dito.`. Nomes: Claude, ChatGPT / Codex, Antigravity / Gemini, Chat.
2. **Onde aparece.** Na pílula, com `pill::announce` (ícone `error`, cor `#F7B32B`, 8 s), só quando a colagem foi `Sent` e não há outro aviso de colagem (restauração da área de transferência). Se a colagem cair no caminho do clipboard, o aviso do clipboard vence e o aviso de login vai para o log. Frase só em pt-BR, literal no Rust, como as outras frases de `flow/mod.rs`: não entra em `extra.json` nem nas listas `PT_BR_ONLY`.
3. **Erro genérico** (timeout, resposta vazia, rede, erro que não é 401/403): texto cru, sem aviso na pílula, causa no log, como hoje.
4. **Verbatim e Desligado:** a checagem de prontidão (`ready`) só roda depois de `wants_engine`, para que o estilo "Do jeito que foi dito" nunca toque no motor, nem para sondar.
5. Sem mudança de comportamento em produção nas chamadas: a costura `clean_with` já recebe `connected` e a função de chamada; só o retorno ganha o aviso.

## Testes (Rust, `flow/cleanup.rs`)

- Por motor (Claude, ChatGPT, Gemini, Chat), com mock: sucesso devolve o texto limpo e `notice` é `None`.
- Por motor, desconectado: texto cru, sem chamada, `notice` com o nome do motor.
- Por motor, erro 401 ou 403 do mock: texto cru e `notice` de login.
- Por motor, erro genérico ("no answer within 10 s"): texto cru e `notice` `None`.
- `is_login_refusal`: "Claude API 401: ..." e "403" sim; "4010 ms" e texto sem número não.
- "Do jeito que foi dito" (Verbatim) com mock que dá `panic!` se for chamado: nenhuma chamada, para todos os motores.
- `wants_engine` continua recusando Desligado e ditado curto.

## Aceite

- `cargo test --lib` verde, com as contagens reais coladas no relatório.
- fmt, clippy com `-D warnings`, `tsc --noEmit` e `npm test` verdes (sem mudança TS prevista).
- Sintético PASS. Teste real: NOT_RUN (precisa de motor desconectado e conectado no notebook do dono).

## Fora desta etapa

- Detectar login expirado do ChatGPT pela mensagem "sessão expirou" (sem número de status): hoje só 401/403 numérico conta.
- Motor "Mesmo provedor do Chat" sem chave: `summary_ready` sempre responde sim para ele; a falta de login aparece só se o provedor devolver 401/403.
- Qualquer UX nova além da linha de aviso.
