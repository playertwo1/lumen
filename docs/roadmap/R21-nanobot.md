# R21 — nanobot nos agentes

**Estado:** Não iniciada. **Checkpoint:** CP-R21. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** na aba **Agentes** do painel, o dono conversa com o [nanobot](https://github.com/HKUDS/nanobot) e, dali mesmo, põe o Claude Code, o Codex e o Antigravity (`agy`) para trabalhar, acompanhando tudo na lista de Sessões.
**Pré-requisito:** NB0 e a decisão do dono. NB2 depende do [MC07](../superpowers/plans/mission-control/MC07.md).

## O que a pesquisa de 24/12/2026 mostrou

Leitura do repositório, sem instalar nem executar nada.

- Agente pessoal em Python 3.11+, licença MIT, v0.5.1.
- **Não controla** Claude Code, Codex CLI nem `agy`: não há integração dedicada. Os subagentes dele são o próprio nanobot.
- `nanobot acp` (stdio) deixa outro programa controlar o nanobot. As ferramentas rodam sem pedir aprovação a esse programa.
- No Windows não há sandbox de sistema para a ferramenta de shell.
- Tem cliente MCP. Não achamos API HTTP compatível com OpenAI.
- Aceita a assinatura do ChatGPT (`openai-codex`). Para Claude, só chave de API. Os termos desse uso não foram avaliados.

Quem já delega para Claude Code, Codex e `agy` é o próprio Lumen (J11). Por isso o caminho é o nanobot **pedir ao Lumen**, e o Lumen delegar com o cartão de sempre.

## Regras da fase

- Nada é instalado pelo Lumen sem clique, e nenhum segredo vai para o repositório.
- A shell do nanobot fica desligada (`tools.exec.enable: false`) e os arquivos presos à pasta do projeto.
- Os canais dele (WhatsApp, e-mail e outros) ficam desligados: o Lumen já cuida disso.
- Conversas, e-mails e dados do trabalho não vão para a memória do nanobot (D2, D24, D31).

## Checklist

Tudo acontece na aba Agentes, sem janela ou terminal à parte.

- [ ] **NB0 · Prova e decisão (P):** em ambiente isolado, confirmar como manter aberta e retomar uma sessão de cada agente (Claude Code, Codex e `agy`), e confirmar no Windows o `nanobot acp`, a shell desligada, onde grava memória e segredos e qual provedor usar (com os termos lidos). `código + decisão`
- [ ] **NB1 · Conversa com o nanobot na aba Agentes (M):** "nanobot" na lista de Sessões; escrever, ver a resposta chegando e parar, por `nanobot acp`, sem processo órfão. Sem nanobot instalado, o item explica como instalar e não instala nada. `código`
- [ ] **NB2 · Pedir trabalho a Claude, Codex ou `agy` pela conversa (G):** o nanobot **propõe** pelo MCP local; o cartão (agente, pasta e texto) aparece na própria conversa e nada roda sem clique. Reusa a delegação da J11. Hoje o `delegar_codigo` é escondido dos programas externos de propósito: liberar é decisão do dono. `código + decisão`
- [ ] **NB3 · A sessão fica aberta ali (G):** a sessão do Claude Code, do Codex ou do `agy` roda dentro do Lumen, não num terminal à parte. Na aba Agentes dá para ler a resposta, mandar a próxima mensagem, aprovar o que ela pedir e encerrar. Fechar o painel não a derruba, e depois de reiniciar o Lumen ela pode ser retomada quando o agente permitir. O resultado volta para o nanobot. `código`
- [ ] **NB4 · Piloto de uma semana (P):** pedidos reais nos três agentes, e o dono decide se o nanobot fica. `dono`

## Checkpoint CP-R21

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| NB0: prova no Windows e decisão do dono registradas | PENDENTE | |
| NB1: conversa com o nanobot na aba Agentes | PENDENTE | |
| NB2: pedido vira cartão e só roda com clique, nos três agentes | PENDENTE | |
| NB3: sessão aberta na aba, com nova mensagem, aprovação e retomada, nos três agentes | PENDENTE | |
| NB4: piloto avaliado pelo dono | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
