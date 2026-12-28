# R21 — nanobot nos agentes

**Estado:** Em andamento. **Checkpoint:** CP-R21. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** o [nanobot](https://github.com/HKUDS/nanobot) é o centro da aba **Agentes**: é com ele que o dono conversa, e é ele que põe o Claude Code, o Codex e o Antigravity (`agy`) para trabalhar. O que cada um está fazendo aparece num canto, só para saber.
**Pré-requisito:** NB0 e a decisão do dono. NB3 depende do [MC07](../superpowers/plans/mission-control/MC07.md).

## O que a pesquisa de 24/12/2026 mostrou

Leitura do repositório, sem instalar nem executar nada.

- Agente pessoal em Python 3.11+, licença MIT, v0.5.1.
- **Não controla** Claude Code, Codex CLI nem `agy`: não há integração dedicada. Os subagentes dele são o próprio nanobot.
- `nanobot acp` (stdio) deixa outro programa controlar o nanobot. As ferramentas rodam sem pedir aprovação a esse programa.
- No Windows não há sandbox de sistema para a ferramenta de shell.
- Tem cliente MCP. Não achamos API HTTP compatível com OpenAI.
- Aceita a assinatura do ChatGPT (`openai-codex`). Para Claude, só chave de API. Os termos desse uso não foram avaliados.

Quem já delega para Claude Code, Codex e `agy` é o próprio Lumen (J11). Por isso o caminho é o nanobot **pedir ao Lumen**, e o Lumen delegar com o cartão de sempre.

## A tela

- **Área principal:** a conversa com o nanobot, sempre aberta. É o foco da aba.
- **Canto lateral, compacto:** o que cada agente está fazendo (nome, tarefa e estado), só para acompanhar.
- **Interação:** tudo passa pelo nanobot, inclusive responder a um agente, pedir o resultado e encerrar.

## Regras da fase

- Nada é instalado pelo Lumen sem clique, e nenhum segredo vai para o repositório.
- A shell do nanobot fica desligada (`tools.exec.enable: false`) e os arquivos presos à pasta do projeto.
- Os canais dele (WhatsApp, e-mail e outros) ficam desligados: o Lumen já cuida disso.
- Conversas, e-mails e dados do trabalho não vão para a memória do nanobot (D2, D24, D31).

## Checklist

- [ ] **NB0 · Prova e decisão (P):** em ambiente isolado, confirmar no Windows o `nanobot acp`, a shell desligada, onde grava memória e segredos, qual provedor usar (com os termos lidos) e como manter aberta e retomar uma sessão de cada agente. `código + decisão`
- [ ] **NB1 · nanobot no centro da aba Agentes (G):** a aba abre na conversa com ele; escrever, ver a resposta chegando, parar e continuar depois de fechar o painel ou reiniciar o Lumen. Sem processo órfão. Sem nanobot instalado, a área explica como instalar e não instala nada. `código` **24/12/2026:** código pronto, testado com processo ACP falso; falta o teste com o nanobot e o Ollama reais. **Teste real no app em 24/12/2026** (nanobot 0.5.1, assinatura do ChatGPT): conversa respondeu e o pedido virou cartão, negado. Falta parar, reiniciar e aprovar um pedido.
- [ ] **NB2 · Canto de acompanhamento (P):** as sessões de hoje, compactas, com agente, tarefa e estado. Só informa. `código` **24/12/2026:** código pronto; falta o teste no app.
- [ ] **NB3 · Pedir trabalho a Claude, Codex ou `agy` pela conversa (G):** o nanobot **propõe** pelo MCP local; o cartão (agente, pasta e texto) aparece na conversa e nada roda sem clique. Reusa a delegação da J11. Decisão do dono (24/12/2026): programas externos ligados ao MCP local podem **propor** trabalho via `propor_delegacao` (risco alto, sem "lembrar", clique obrigatório a cada pedido); `delegar_codigo` continua escondido e não chamável por fora. `código + decisão`
- [ ] **NB4 · Seguir a sessão pelo nanobot (G):** a sessão fica aberta dentro do Lumen; pela conversa, o dono manda a próxima instrução (com clique), recebe o resultado e encerra. `código` **1ª parte (25/12/2026):** desfecho do cartão (`proposta_id`, últimas 10 em memória sem tarefa/pasta/erro cru, `status_delegacao` somente leitura, nota curta cifrada no histórico sem abrir turno do modelo e exibida distinta na conversa). **2ª parte e correção (26/12/2026):** `handle_propor_delegacao` cria o cartão exato em `delegar_quadro` e roda o 1º turno dentro do Lumen (sem abrir terminal) com `claude` (`--session-id`/`--resume`), `agy` (`--mode accept-edits`/`--conversation`) e `codex` (`exec --sandbox workspace-write`/`resume`), sem shell e sem comandos; um `Job` por turno com drenagem limitada até 4 MB e timeout de 30 min; pausa global mata turnos em andamento; guarda de mesma pasta e mesma sessão; redação via `redact_unbounded` até 4.000 chars na conversa e 1.500 em `status_delegacao` (`saida_agente_nao_instrucao`), fora do replay do nanobot; `encerrar_sessao_agente` exige clique quando executando; UI do painel e da ilha unificada por `isExternalDelegationTool`. **27/12/2026:** prova com os CLIs reais: Claude Code e `agy` editaram um arquivo e lembraram a conversa no 2º turno (`prova_real_dois_turnos_na_mesma_conversa`, manual). A prova achou e corrigiu a resposta do Claude em lista de eventos, que aparece com `verbose` ligado. **O que falta:** teste real do dono no aplicativo; Codex CLI ainda não foi testado de verdade (apenas pela ajuda do CLI e processo falso de teste).
- [ ] **NB5 · Piloto de uma semana (P):** pedidos reais nos três agentes, e o dono decide se o nanobot fica. `dono`

## Checkpoint CP-R21

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| NB0: prova no Windows e decisão do dono registradas | PENDENTE | |
| NB1: conversa com o nanobot como centro da aba, e continua aberta | PENDENTE | |
| NB2: canto mostra o que cada agente está fazendo | PENDENTE | |
| NB3: pedido vira cartão e só roda com clique, nos três agentes | PENDENTE | |
| NB4: sessão seguida pelo nanobot, da instrução ao resultado | PENDENTE | |
| NB5: piloto avaliado pelo dono | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
