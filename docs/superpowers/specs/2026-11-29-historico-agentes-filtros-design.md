# Histórico de agentes: projeto, filtros e últimas 24 h (Lumen Windows)

Referência: a tarefa em [agent-tasks/2026-11-29-historico-agentes-filtros.md](../../agent-tasks/2026-11-29-historico-agentes-filtros.md). Inspiração: Session Analyzer, que organiza sessões por projeto. Este incremento só usa o histórico local que o Lumen já lê; não há novo coletor, nem armazenamento novo.

## Escopo

- Fica no Lumen Windows, no cartão "Sessões recentes" da Estatística (Hub → Estatística → Uso de agentes). A cabana do Agent Habitat e a placa ficam de fora; o desenho pode ser reaproveitado depois sem duplicar armazenamento.
- Fonte: o histórico de Codex que `windows/src-tauri/src/agent_usage.rs` já lê sob demanda. Claude, Antigravity e Hermes continuam sem histórico local (não são listados como sessões nem como zero).
- Sem mudança em retenção, MQTT, ESP32, `historico-24h` do Bento, nem na cobertura de Antigravity.

## Dados novos por sessão (somente metadados)

Cada sessão do histórico ganha três campos, derivados do mesmo JSONL já lido, sem prompt, resposta, caminho completo ou token:

- `agent`: `"codex"` (único provedor com histórico local).
- `state`, só de marcadores explícitos de turno (`task_started`, `task_complete`, `turn_aborted`), casados por `turn_id` quando presente:
  - `active`: há um turno iniciado sem fim do mesmo `turn_id` (sem id nos dois lados, o fim vale se for do mesmo instante ou posterior ao início). Um fim de outro turno, mesmo lido depois de um início novo, não o fecha; turnos simultâneos na mesma sessão mantêm a sessão ativa enquanto algum estiver aberto.
  - `done`, `error` (`is_error` ou `error` presente e não nulo/falso; o conteúdo do `error` nunca é guardado) ou `interrupted`: todos os turnos tiveram fim; vale o fim mais recente.
  - `unknown`: sem marcador, fonte com linhas perdidas ou ilegíveis (histórico parcial) ou um fim sem `turn_id` que poderia pertencer a um início com id. Um estado nunca é inferido do que a fonte não sustenta.
- `lastActiveAt`: o instante UTC mais recente entre metadados da sessão, contagens de tokens e marcadores de término; `null` quando não há horário válido. O campo `date` continua como hoje (data do início da sessão) para não mudar os totais.

Tudo é calculado na leitura e não é gravado em disco.

## Comportamento

- **Agrupamento por projeto:** cada grupo tem o nome da pasta do projeto ou "Projeto não identificado". Grupos e sessões dentro deles ficam do mais recente para o mais antigo; sessões sem horário vão por último.
- **Filtros combináveis:** agente, estado, janela de tempo e a busca existente (projeto, data e agente). Todos valem ao mesmo tempo.
  - Agente: "Todos os agentes", "Codex" e Claude, Antigravity e Hermes marcados "sem histórico local". Escolher um desses mostra "não tem histórico local neste computador", nunca zero.
  - Estado: "Todos os estados", "Em andamento", "Concluído", "Com erro", "Interrompido", "Estado desconhecido".
  - Janela: "Últimas 24 h" (padrão) ou "Tudo". Na janela de 24 h, sessões com mais de 24 h e sessões sem horário ficam ocultas, com uma nota que diz quantas são e como vê-las ("Tudo"). Com o cartão aberto, a janela continua andando: o cartão agenda um novo desenho para o próximo vencimento de uma sessão visível, cancela o agendamento a cada desenho e para quando o cartão sai da tela. "Tudo" mostra o histórico como antes.
- **Limpar filtros:** volta busca, agente, estado e janela ao padrão.
- **Preservado:** busca, abertura por clique e teclado (controles nativos), estado vazio "Nenhuma sessão encontrada.", aviso de histórico parcial do cartão de uso e a falha "Não foi possível abrir a sessão.".
- **Sem preenchimento:** horário ausente vira "Horário desconhecido"; estado ausente vira "Estado desconhecido"; projeto ausente vira "Projeto não identificado". Nada disso vira zero, concluído ou ativo.
- **Eventos distintos:** o estado do histórico de sessões (concluído, com erro, interrompido, desconhecido) não se mistura com o estado ao vivo dos agentes na ilha; sessões simultâneas continuam sendo linhas separadas por ID.

## Textos

Frases novas são só em português (Fase L, D-053.7). Ficam em `windows/src/i18n/extra.json` só com a entrada `pt-BR`; o teste de i18n trata essa lista como exceção explícita (ver o plano).

## Privacidade e contratos

- Nenhum prompt, transcrição, token individual, caminho completo ou ID bruto novo sai do leitor. Os IDs de sessão já existentes continuam sendo o único identificador usado para abrir.
- Abrir continua exigindo clique explícito e passa só o ID validado (`open_codex_session`).
- O comando que lê o uso dos agentes ganha campos; os antigos mantêm nome e significado.

## Aceite

- Fixture sintética com dois projetos, dois agentes e uma sessão sem projeto: agrupamento, filtros combinados, reset e ordenação (testes Node com dados inventados).
- Sessão com mais de 24 h sai da janela de 24 h; histórico parcial, provedor sem histórico e estado desconhecido não viram zero nem conclusão (testes Node e Rust).
- Leitura não grava nada; nenhuma string nova inclui prompt ou caminho.
- `npm test`, `npx tsc --noEmit`, `npm run build`, `cargo test --lib` passam. Teste no Windows real: pendente de validação do dono (checkpoint real aberto).

## Reversão

Sem migração e sem índice novo. Reverter o commit remove os campos novos e o cartão volta ao formato anterior; os campos antigos seguem no mesmo lugar.
