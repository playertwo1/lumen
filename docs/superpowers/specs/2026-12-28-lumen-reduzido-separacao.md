# Lumen reduzido, F1: separar o que fica do que sai

**Estado:** decisões para a F1. Roadmap: `docs/referencia-app/roadmap.md`.

**Regra:** mover sem mudar comportamento. Arquivos salvos, chaves do cofre e formatos ficam nos mesmos lugares.

## Extrair para quem fica

| Hoje | Destino | Motivo |
|---|---|---|
| `proativo::{escolha, reserva, fixadas}` e `dose::{Clock, SystemClock}` | cotas dos agentes | escolher a conta do agente é função de Agentes |
| `ajudantes::config::{RepoConfig, limpar_repo, …}` | GitHub e fila | `mc_fila`, `mc_quadro` e `github_prs` usam |
| pausa global (`silencio`, `pausa_global_ativa`) | `pausa_global` | nanobot, ferramentas e permissões leem |
| silêncio (`is_quiet_now`, `modos_no_app`) | avisos | lembretes, notas e ilha usam |
| `broker::{Surface, direct_surface_for_app}` | avisos | lembretes usam |
| acompanhamento de e-mail (`motor`, `clamp_followup_days`, `followup_days`, `is_muted_id`) | `mail` | "sem resposta" é função do e-mail |
| `estado::hash_id` | infraestrutura | oito linhas usadas por vários |
| memória (`memoria`, consulta e gravação de `memoria_hub`) | módulo próprio | e-mail, WhatsApp e ferramentas usam; não estava na lista de saída aprovada |
| `falas::{escolher_motor, SemMotor}` | junto de `Engines` | e-mail usa |
| `clipboard`: contador, sequência e janela de destino | `flow` | colar o texto ditado depende disso |
| `voice::wake::normalize`, `voice_control::normalize_utterance` | texto puro | notas e ferramentas usam |
| `web::radar::decidir_acesso` e `analisar_url` | `prepared_actions`, só se sobrar uso após a F2 | hoje valida endereço |

## Retirar o uso junto com a função

- F2: `flow/agente.rs` (atalho por voz para o PC e a web) e registros de ferramentas de `computer_use` e `web`.
- F3: produtores da fila vindos de `proativo`, `vigia` e `rotinas`; "rodar NOME" no chat; ganchos de retomada do Windows.
- F4: Orbit no painel e na agenda; ligação do ditado com os comandos de voz.
- A fila `prepared_actions` fica, com os produtores que ficam.

## Compatibilidade

`settings.json` antigo precisa continuar abrindo: campos de funções removidas são aceitos e preservados. Teste obrigatório com um arquivo que tenha `fala_instrucoes`.

## Ficam, por decisão do dono em 2026-12-28

- Chat "Mensagem para você mesmo" no WhatsApp (`chat_proprio`).
- "Copiar texto da tela" (`ocr`, `capture`).
- Checagem com instrução e leitura em voz alta (`falas` e a parte de `voice` que fala).
- Perfis por programa (`app_profiles`) e clique através da ilha (`click_hold`).

Os usos dessas funções em `proativo`, `rotinas`, `computer_use` e `web` precisam ser separados na F1, como os demais.
