# Agent Desktop 1.4: o que o Lumen aproveita

**Data:** 2026-12-11 · **Branch:** `feat/agent-desktop-atualizacao` · **Etapa:** J15 (Controle do PC), pendência técnica sem UX nova.

## Contexto

O Lumen usa o [agent-desktop](https://github.com/vercel-labs/agent-desktop) em `windows/src-tauri/src/computer_use/`: `adaptador.rs` (processo, envelope JSON e versão), `leitura.rs` (`ler_tela`) e `acao.rs` (`agir_na_tela`). O código foi escrito contra a 1.3.x e aceita a série 1 a partir da 1.3. A máquina de desenvolvimento tem a 1.3.1. Saíram depois a [1.4.0](https://github.com/vercel-labs/agent-desktop/releases/tag/v1.4.0) (2026-11-29) e a [1.4.1](https://github.com/vercel-labs/agent-desktop/releases/tag/v1.4.1) (2026-12-09).

Regras que valem (AGENTS.md, etapa J/M): a API nativa primeiro, a acessibilidade (Agent Desktop) depois e a visão por último; o risco é fixo por ferramenta (`agir_na_tela` é médio, com cartão); nunca por coordenada; verificar depois de agir.

## O que mudou nas releases e o que o Lumen faz com isso

| Release | Mudança | Decisão | Por quê |
|---|---|---|---|
| 1.4.1 | **Digitação sem foco no Windows** (#804): `type` sem `--headed` insere no Edit/RichEdit nativo ou preenche um valor vazio e lê de volta; controles só com `TextPattern` também aceitam | **Aplicável, entrou** | Quando o `set-value` é recusado, o Lumen ia direto ao teclado real (`--headed type`). Agora tenta antes o `type` sem foco, que não toma o mouse nem o teclado. Só com a 1.4.1 ou mais nova (a versão vem do `version`) |
| 1.4.0 | **`disposition` no envelope 2.7** (#666, #704): todo erro diz se a entrada chegou (`not_delivered`, `delivery_uncertain`, `delivered_unverified`, `delivered_verified`) | **Aplicável, entrou** | Antes, um `POLICY_DENIED` ou `ACTION_NOT_SUPPORTED` sempre levava ao teclado real. Se a recusa diz que o gesto pode ter chegado, repetir por outra via poderia digitar duas vezes: agora o passo para com "confira a tela antes de repetir". Recusa com `not_delivered` diz "nada foi enviado" em vez de "pode ter chegado" |
| 1.4.0 | **Efeito lido pelo programa** (`data.disposition.delivery = delivered_verified`, testemunha de efeito no `click`) | **Aplicável, entrou** | Confirma só o que a leitura do Lumen não alcança: campo que não deixa ler o valor e clique cujo efeito não muda a árvore lida (abre outra janela, por exemplo). Nunca contradiz uma leitura que mostra outra coisa nem uma espera pedida (`esperar`) |
| 1.4.1 | **Digitação conferida em blocos** (#854–#859): `type` relê o campo e falha com `TEXT_DROPPED` quando parte do texto não chegou | **Aplicável, entrou** | `TEXT_DROPPED` vira "parte do texto não chegou ao campo; confira o campo antes de repetir", sem redigitar (o texto parcial já pode estar lá) |
| 1.4.1 | **`TREE_TOO_LARGE`** para árvores com mapa de referências acima de 1 MB | **Aplicável, entrou** | Antes aparecia como "o controle mudou ou sumiu" ou "recusou (TREE_TOO_LARGE)"; agora "a janela tem controles demais para ler de uma vez". `--skeleton`/`--root` ficam para quando houver caso real |
| 1.4.1 | Instalação npm: atalhos relocáveis e runtime MSVC estático (#782) | **Não aplicável (conferido)** | O Lumen procura o `.exe` em `npm\node_modules\agent-desktop\bin\agent-desktop-win32-x64.exe`; a 1.4.1 mantém esse nome (`npm/lib/platform.js`). Nada muda no localizador. O runtime estático só evita depender do Visual C++ Redistributable |
| 1.4.1 | Cobertura do Windows (#765–#787): tabela de processos completa, árvore até profundidade 128, `TextPattern`, estado de rádio, linhas virtualizadas distantes, combo nativo, foco devolvido a janelas de processos filhos | **Não aplicável (vem com a atualização)** | Melhora leitura e ação sem mudar a interface que o Lumen chama |
| 1.4.1 | Refs mais confiáveis (#761–#763): linha de lista pelo nome, célula que mudou de lugar é recusada | **Não aplicável (vem com a atualização)** | O Lumen já relê a janela antes de cada passo e trata `STALE_REF` como "o controle mudou" |
| 1.4.1 | Trava de interação por usuário e conferência do dono da pasta de estado (#590, #780, #788) | **Não aplicável (vem com a atualização)** | Segurança do próprio programa; o Lumen não usa a pasta de estado |
| 1.4.1 | `mouse-click --window-id --window-xy` (clique por coordenada sem foco, #813) | **Não aplicável** | Regra do Lumen: nunca por coordenada. Controle sem referência continua "não consigo ver este controle" |
| 1.4.1 | `wait`, `list-surfaces` e `close-app` com `--window-id`; `get`/`is` com `--timeout-ms` (#767) | **Não aplicável** | O Lumen não usa esses comandos; a espera dele é por texto na tela |
| 1.4.0 | `wait --surface` e `list-surfaces` para menus, popovers e janelas flutuantes (#702, #705) | **Precisa decisão** | Ajudaria a agir em menus e drop-downs (o `ler_tela` hoje só lê a janela). É ferramenta ou passo novo, com spec própria; o dono decide se vale |
| 1.4.0 | Modo sem foco por padrão: `POLICY_DENIED` quando o caminho exige `--headed`; a documentação pede para não trocar de modo sozinho | **Precisa decisão** | O Lumen ainda usa `--headed` quando a acessibilidade não dá o gesto, porque o dono aprovou o cartão (J15.0a) e a via aparece no resultado. Com a digitação sem foco da 1.4.1 isso fica mais raro. Se o dono quiser seguir a recomendação à risca, basta tirar o recurso ao `--headed` (perde cliques em botões sem `Invoke`) |
| 1.4.0 | `press` sem foco exige `--app`/`--window-id`; `clipboard-set`, `focus-window`, `restore` e `launch --activate` recusados sem `--headed` | **Não aplicável** | O Lumen não usa `press`, área de transferência, foco ou janelas pelo Agent Desktop (janelas e apps vêm da API nativa da M2) |
| 1.4.0 | Células com posição na grade, `row_count`/`column_count` (#689) | **Não aplicável** | `ler_tela` não mostra tabelas como grade; só se surgir um caso real |
| 1.4.0 | Correções do Windows: `select` virtualizado e combo, janela de cima por foco UIA, campo longo (`value_exceeds_read_limit`), sem `RangeValue` em campo de senha | **Não aplicável (vem com a atualização)** | O Lumen não usa `select`. Campo longo ilegível já cai em "o campo não deixa ler"; campo de senha continua recusado pelo `bloqueio.rs` |
| 1.4.0 / 1.4.1 | Sandbox macOS, Wayland, X11, AT-SPI, Notification Center do macOS, CI, docs e OG | **Não aplicável** | Não são Windows ou não mudam o programa |
| 1.3.1 | Sandbox macOS e `rustix` no Linux | **Não aplicável** | Não são Windows |

## O que muda no código

- `adaptador.rs`: `ErroAdaptador::Recusou(código, Entrega)`, com a entrega lida de `error.disposition.delivery` (sem `disposition`, como na 1.3, fica `Desconhecida` e o comportamento é o de antes); `digita_sem_foco(versão)` (1.4.1 ou mais nova); `efeito_lido_pelo_programa(data)`; explicações próprias para `TREE_TOO_LARGE` e `TEXT_DROPPED`.
- `acao.rs`: a ordem das vias ao digitar passa a ser `set-value` → `type` sem foco (só 1.4.1+) → `--headed type`; uma recusa que pode ter chegado para no lugar; `confirmar` aceita o efeito lido pelo programa só onde a leitura do Lumen não alcança.
- Sem frase nova de interface: os motivos novos vão ao relatório da ferramenta, que o cérebro lê (pt-BR).
- A versão mínima continua a 1.3: quem tem a 1.3.1 segue funcionando como hoje.

## Testes

- `cargo test --lib computer_use`: envelope com `disposition` (as quatro entregas, valor desconhecido, `ok:false` com código 0), `digita_sem_foco` por versão, efeito lido; no motor, a ordem das vias com e sem a 1.4.1, recusa que pode ter chegado sem segunda tentativa, `TEXT_DROPPED` sem redigitar, recusa sem entrega, efeito lido confirmando só o que o Lumen não lê e respeitando a espera.
- `cargo test --lib`, `npx tsc --noEmit` e `npm test` em `windows/`.

## Teste com o programa real (2026-12-11)

Agent Desktop atualizado na máquina de desenvolvimento de 1.3.1 para 1.4.1 (`npm i -g agent-desktop@1.4.1`; `version` responde 1.4.1 com envelope 2.7; o `.exe` em `npm\node_modules\agent-desktop\bin\` confere com o `.sha256` do pacote). Teste num arquivo vazio aberto no Bloco de Notas, com os argumentos que o adaptador monta:

| Fluxo | Observado |
|---|---|
| `launch` (sem `--activate`) | Janela aberta sem tomar o foco (`focus_returned: true`) |
| `list-windows --app Notepad` | `data` é a lista; o app vem como `Notepad.exe` e o foco em `is_focused` |
| `snapshot -i --compact` | Editor `textfield` com referência; o valor só aparece na leitura sem `-i`, que é a que o Lumen usa para conferir |
| `set-value REF --stdin` | `data.disposition.delivery = delivered_verified` (via `Win32.EM_REPLACESEL`) e o texto na releitura |
| `type REF --stdin` sem `--headed` | Texto inserido sem foco (`EM_REPLACESEL.insert`), `delivered_verified`, a janela continuou sem foco |
| `press` sem `--app` | `POLICY_DENIED` com `error.disposition.delivery = not_delivered` |
| `click` num botão | `delivered_unverified` e `effect: not_observed`/`indeterminate`: o Lumen continua conferindo pela própria leitura |
| Motor do Lumen (`executar_sequencia`, teste temporário fora do commit) | `digita_sem_foco = true` com a 1.4.1; digitar (substituir) e digitar (acrescentar) com efeito confirmado pela acessibilidade; o clique no "Negrito" ficou em "ação enviada" (a árvore não mostra o estado do botão) |

O teste do dono no app instalado (CP15 e a linha do grupo (c)) continua `NOT_RUN`.

**Achado do teste, corrigido nesta PR:** o motor relia a janela antes de cada passo, mas não percebia se o aplicativo tinha trocado de aba. Se a aba mudasse no meio da sequência, o passo seguinte agia na aba nova. Agora o `agir_na_tela` guarda o título da janela (sem as marcas de "não salvo", `*`, `●` e `•`) e para com "a janela trocou de aba ou de documento" em dois casos: quando o título muda entre achar o controle e agir, e quando muda entre um passo e o seguinte. A mudança que a própria ação causa é aceita. Isso custa dois `list-windows` a mais por passo. Teste real: duas abas sintéticas no Bloco de Notas, passo 1 em B, troca para A antes do passo 2. O passo 2 foi recusado e A ficou "Não modificado".

## Rollback

Reverter o commit. Nenhum dado, configuração ou contrato persistente muda.
