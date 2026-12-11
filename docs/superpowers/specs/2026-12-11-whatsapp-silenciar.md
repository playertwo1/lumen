# Silenciar o WhatsApp, pessoas e grupos

**Pedido do dono:** 2026-12-11. **Branch:** `feat/whatsapp-silenciar`. **Escopo:** o WhatsApp que avisa na ilha (`src-tauri/src/whatsapp/mod.rs`, ponte do Orbit, GOWA ou OpenWA). O WhatsApp pessoal (`pessoal.rs`) não avisa na ilha e fica de fora.

## Decisões do dono

1. **Silenciar uma pessoa ou um grupo esconde de vez** as mensagens dela, como o "Ignorar" que já existe. Não é um segundo mecanismo: silenciar um chat grava o id em `prefs.ignored`, e reativar o tira de lá.
2. **O WhatsApp inteiro pode ser silenciado por um tempo:** 1 hora, 8 horas, até amanhã às 8h ou até reativar.
3. **As duas coisas também podem ser feitas na própria conversa**, não só nos Ajustes.

## Comportamento

### Silêncio geral

- `Prefs.silenced_until: i64` (ms Unix, `silencedUntil` no JSON). `0` desliga; `SILENCE_FOREVER = 253402300799000` (ano 9999) significa "até reativar". Um valor já passado vale como desligado. `cleaned()` troca negativo por `0`.
- Enquanto `agora < silenced_until`:
  - mensagem nova é guardada e conta como não lida, mas `Inbox::add` devolve `Quiet`: sem pílula, sem som, sem reação do Mochi;
  - `Inbox::visible` devolve vazio, então a ilha não mostra a pílula nem as conversas do WhatsApp;
  - o painel de Conversas, aberto de propósito, continua listando as conversas.
- Quando o prazo acaba, um único temporizador (sem laço, sem polling: regra de 0 % de CPU) chama `changed()` e, se houver não lidas visíveis, mostra a pílula com o nome da conversa mais recente. Ao abrir o app com um silêncio ainda valendo, o temporizador é armado de novo. Mudar o silêncio invalida o temporizador anterior por um contador de geração.
- Comando `whatsapp_set_silence(until: i64)`, aceito da ilha (cartão e painel) e dos Ajustes.

### Silenciar uma pessoa ou um grupo

- Reaproveita `whatsapp_ignore` e `whatsapp_unignore`. `whatsapp_unignore` passa a aceitar também a janela da ilha.
- `SettingsView.recent`: as até 50 conversas mais recentes do inbox que não estão silenciadas (`{ id, name }`), para escolher pelo nome em vez de digitar o número.

### Telas (textos novos só em pt-BR, Fase L)

- **Ajustes → WhatsApp:** linha "Silenciar o WhatsApp" com os botões "1 hora", "8 horas", "Até amanhã" e "Até eu reativar". Com o silêncio ativo, a dica "Silenciado até 14:30" (ou "Silenciado até você reativar") e o botão "Reativar agora". Logo abaixo, "Silenciar pessoa ou grupo": uma lista de escolha com as conversas recentes e o botão "Silenciar". A lista atual de ignorados passa a se chamar "Silenciados", com "Reativar" em cada item. A entrada por número continua lá.
- **Na conversa (cartão do WhatsApp na ilha e conversa aberta no painel):** botão "Silenciar conversa", que esconde a conversa (pede confirmação com um segundo clique, como o "Ignore this chat" de hoje), e um botão "Silenciar WhatsApp" que abre as mesmas quatro opções de tempo. O restante da tela não muda de visual.

## Funções puras (testáveis em TypeScript)

Em `src/core/whatsapp.ts`:
- `silenceUntil(option: "1h" | "8h" | "amanha" | "sempre", now: number): number`. "amanha" é o dia seguinte às 8h, no horário local.
- `silenceLabel(until: number, now: number): string | null`. `null` quando não há silêncio; "Silenciado até HH:MM", "Silenciado até amanhã, HH:MM" ou "Silenciado até você reativar".
- `SILENCE_FOREVER`.

## Testes

- Rust (`cargo test --lib`): prefs (padrão `0`, limpeza do negativo, JSON `silencedUntil`); model (silenciado → `Quiet`, não lida conta, `visible` vazio; acabado o prazo → `Notify`); `settings_view().recent` sem os ignorados.
- TS (`npm test`, `npx tsc --noEmit`): `silenceUntil` e `silenceLabel`, incluindo a virada do dia.

## Aceite (validação real, do dono)

1. Ajustes → WhatsApp → "1 hora": chega mensagem e nada aparece na ilha; "Reativar agora" faz a pílula voltar com as não lidas.
2. Silenciar uma pessoa pela lista e pela conversa aberta: as mensagens dela não aparecem mais; "Reativar" nos Silenciados as traz de volta nas próximas.
3. Um silêncio de tempo acaba sozinho e a pílula volta sem precisar de mensagem nova.

## Rollback

`silencedUntil` é um campo novo com padrão `0`: uma versão anterior ignora o campo e continua lendo `whatsapp.json`. Os silenciados são a mesma lista `ignored` de antes.
