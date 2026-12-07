# J11 — Delegar código (spec curta)

**Fase:** J11.1 a J11.6 da etapa J ([fase](../../arquivadas/etapas/ajudante/J11-delegar-codigo.md)). **Decisões:** D9, D15 e D35 do [questionário](../../questionario/2026-12-04-lumen-ajudante.md); Fase 2B.6. Começa antes do registro do CP8 por decisão do dono em 2026-12-06, como a J9, a J10 e a J10b.

## Onde vale
A ferramenta `delegar_codigo` entra no registro da M1 (`ToolRegistry::with_default_tools`), habilitada, mas só **disponível** no chat do Lumen, por uma capacidade própria (`delegar_codigo`) que só o laço do chat dá. Ela não vai ao MCP dos agentes externos nem às rotinas (as rotinas têm a capacidade `perguntar`, mas não esta): um CLI aberto pelo Lumen não abre outro sozinho, e nada abre uma sessão sem o dono estar olhando o cartão. Fora do chat, a lista de ferramentas não a mostra e a chamada falha como "ferramenta indisponível".

## A ferramenta (J11.1 e J11.6)
- **Risco médio**, fixo no registro: clique na primeira vez, com "sempre permitir" (a regra geral das ferramentas médias, sem exceção aqui).
- **Argumentos:** `projeto` (nome da pasta ou caminho completo), `pedido` (até 500 caracteres) e `agente` (`auto`, `claude` ou `codex`; padrão `auto`).
- **Projeto só da lista das sessões.** A lista de pastas das sessões mora no armazenamento da webview (`core/launch.ts`, até 10, nunca a pasta do usuário, uma raiz ou uma temporária). A ilha manda uma cópia ao Rust a cada mudança (`delegar_projetos_sincronizar`, que a `Launch.onProjects` chama), e o Rust a revalida (caminho absoluto, pasta existente, não uma raiz) e a guarda em `%LOCALAPPDATA%\Coucou\delegar-projetos.json`. O `projeto` do pedido precisa ser um caminho dessa lista ou o nome de uma pasta que só uma entrada tem; o caminho que vale é sempre o da lista, nunca o texto do modelo. Fora dela, ou com nomes repetidos, a ferramenta recusa e lista só nomes de pasta.
- **O pedido é argumento, não shell.** A ferramenta chama o mesmo `launch_session(folder, prompt, agent)` da Nova sessão. No Windows o processo é o executável do CLI com o texto como um argumento só (os `.cmd` do npm viram `node.exe` + o `.js`); no Linux o texto vai no ambiente do terminal. Nada é montado em shell nem em PowerShell.
- **Pedido que o CLI leria como outra coisa.** Um texto que começa com `-` viraria opção (`--dangerously-skip-permissions` seria uma aprovação automática), com `/` um comando, com `!` uma linha de shell e com `#` uma nota de memória. Esses são recusados com uma frase que explica; o resto (aspas, `;`, `&`, `|`, `%VAR%`, `$(…)`, quebras de linha) é texto e chega intacto.
- **O Lumen só abre a sessão.** Ele não aprova nada do que o Claude Code ou o Codex pedirem depois: isso continua no terminal, na ilha e no celular, como hoje.
- **Verificação:** o `launch_session` devolvendo `ok` (o processo subiu) é o que o `verify` lê. Falha de pasta, de CLI ausente ou de terminal vira falha, nunca "feito".
- **Registro:** o `audit_summary` leva só "sessão aberta com claude|codex" ou "falhou", mais a hora e o risco que o registro já guarda. Nunca o pedido, nunca a pasta.

## Agente pela cota (J11.2)
- **Leitura que já existe.** Não há leitura nova nem processo novo. O Rust já guarda a cota do Claude (módulo `uso_agentes`, antes `esp32_bridge`, removido em 2026-12-07) (a linha de status do Claude Code, entregue pelo relay: janelas de 5 h e da semana) e a do Codex (lida dos arquivos locais dele), no estado do `Esp32Runtime` (`build_live_tokens_snapshot`), com a marca de "velha". O `delegar_codigo` lê essa foto; se o estado não existe, é como não ter leitura.
- **Regra do `auto`** (`delegar::escolher`, função pura):
  1. só um dos dois CLIs instalado: esse;
  2. as duas cotas lidas e atuais: o de **mais folga**, onde folga = 100 − o maior uso entre 5 h e semana; diferença menor que 5 pontos é empate e vale o padrão;
  3. qualquer leitura faltando (uma janela só, leitura velha, sem o relay): o **padrão, Claude Code**. A ausência de leitura nunca vira 0 % nem 100 %.
- **Escolhível.** `agente: "claude"` ou `"codex"` fura a cota. Pedido explícito com o CLI ausente falha com a razão, sem trocar de agente em silêncio. Uma configuração fixa de agente padrão fica pendente (ver o fim).
- **O cartão manda.** A escolha do `auto` aparece no cartão (com a razão) e é guardada por 10 minutos; a execução abre o agente que o cartão mostrou, mesmo que a cota vire no meio. Outro pedido ou outra pasta não herda a escolha.
- Antigravity e Hermes continuam na Nova sessão da ilha; esta ferramenta é Claude Code ou Codex (D9).

## MCP local (J11.3)
O servidor MCP da M1 (`mochi/mcp_server.rs`) já entrega ao CLI as ferramentas do registro, e toda `tools/call` passa por `MochiRuntime::invoke_tool`: pausa rápida, disponibilidade, schema, simulação, risco e clique, execução, verificação e registro. Nada novo foi preciso no servidor: a fase só prova isso com um teste. Baixo executa direto; médio pede clique na primeira vez e, com "sempre permitir", não pede mais; alto pede sempre e nunca é lembrado, mesmo que o requisitante responda "sempre". O `delegar_codigo` não aparece na lista do CLI.

## Cartão e chat próprio (J11.5)
- O texto do cartão de clique é o resumo da simulação: `Abrir Codex (o Codex tem mais cota sobrando) no projeto "api" com o pedido: "…"`, com o **texto inteiro** do pedido (até 500 caracteres) e só o **nome** da pasta. Quebras de linha viram ` / ` só para caber numa linha.
- O chat próprio do WhatsApp ("Mensagem para você mesmo") recebe esse mesmo cartão como "Pedido a: …", e o "1" vale como clique no médio. O resumo do chat próprio é cortado em 160 caracteres para as outras ferramentas; para o `delegar_codigo` o corte é 700, para que o dono nunca aprove um texto cortado. Hoje o chat próprio não manda texto livre ao modelo (só frases fechadas): o pedido de delegar chega a ele quando nasce no chat do Lumen e o dono responde pelo celular.

## Kanban (J11.4) — decidido, não feito nesta fase
O quadro (J2) é do Rust (`whatsapp/kanban.rs`), com colunas fixas (precisa, a fazer, esperando, feito, não) e tipos de cartão `conversa`, `tarefa`, `promessa` e `email`. O desenho para a próxima passada:
- um tipo novo `sessao`, criado quando o `delegar_codigo` abre a sessão, na coluna **a fazer** (a coluna "Em andamento" ainda não existe; o quadro a ganha como o rótulo da coluna a fazer para esse tipo, sem coluna nova);
- o título é o nome do projeto e o agente (nunca o texto do pedido, que não fica em disco);
- o `Stop`/`SessionEnd` do hook do mesmo `session_id` move o cartão para **feito**;
- o vínculo entre a sessão aberta e o `session_id` do hook é o ponto em aberto (o `launch_session` não conhece o id): a ligação mais segura é por pasta e janela de tempo, e isso precisa do teste real.
Como mexe no quadro, no estado dele e na página do Hub, e o aceite de CP11 não depende disso, ficou **pendente**, explícito no documento da fase.

## Testes
- Rust, `delegar.rs`: a lista (revalidada, persistida, 10 no máximo, sem raízes); projeto fora da lista, por nome repetido ou por caminho que sobe é recusado, e o aceito é sempre o da lista; o pedido com `-`, `/`, `!`, `#`, vazio, com NUL ou acima de 500 é recusado e o hostil passa intacto; a escolha pela cota (mais folga, empate, leitura velha ou faltando, um só CLI, nenhum, pedido explícito com CLI ausente); o cartão mostra agente, nome do projeto e texto, nunca o caminho; a execução entrega ao `launch` o pedido idêntico (abertura injetada, nenhum processo); falha vira erro; o `audit_summary` não tem pedido nem pasta; o cartão mostrado manda na execução; o risco é médio e a ferramenta só existe com a capacidade do chat.
- Rust, `launch.rs`: o pedido hostil (aspas, `;`, `&`, `|`, `^`, `%PATH%`, `$(…)`, crase, quebra de linha) chega ao `Command` como **um** argumento, sem shell, para Claude e Codex, direto e pelo `node.exe` do shim; no Linux, só no ambiente.
- Rust, `mcp_server.rs`: baixo direto, médio um clique, alto um clique cada vez, e o `delegar_codigo` invisível ao CLI.
- Rust, `chat_proprio`: o resumo do `delegar_codigo` não é cortado em 160.
- TypeScript: a lista de projetos avisa cada mudança uma vez e o comando de sincronização sai pela ponte.
- Nenhum teste abre CLI, terminal ou processo real.

## Fica para o teste real (CP11)
- Pelo chat do Lumen: "corrige o bug X no projeto Y" (cartão com projeto e texto; clique; a sessão abre na pasta certa com o pedido idêntico), com o Claude Code e com o Codex; conferir quem o `auto` escolheu e se a razão faz sentido com as cotas que a ilha mostra.
- A validação real da Fase 2B.6: cada CLI disponível (Claude Code, Codex, Antigravity e Hermes) abre na pasta certa com o prompt idêntico, com agente, versão e resultado anotados.
- Pelo celular: o pedido de delegar chega no chat próprio com o texto inteiro e o "1" abre a sessão.

## Pendente
- **J11.4** (kanban Em andamento/Feito), desenhado acima.
- Um agente padrão escolhível nas configurações (hoje só o argumento `agente` do pedido; o padrão do `auto` sem leitura é o Claude Code).
- A cota do Claude só chega com o relay da linha de status ligado; sem ele o `auto` fica no padrão.
