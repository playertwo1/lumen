# Lumen (playertwo1/lumen, antes fork playertwo1/coucou) — guia para agentes de código

Este arquivo é a porta de entrada para qualquer agente (Codex, Claude Code, Gemini) que trabalhe **neste fork**. O `CLAUDE.md` da raiz vem do projeto original. As regras de código dele continuam valendo, e este arquivo acrescenta as do fork. Se os dois conflitarem num ponto do fork, vale este.

## O que é este repositório

- Fork público de [Louis-CFM/coucou](https://github.com/Louis-CFM/coucou) (código MIT). O trabalho do fork é o app **Windows** em `windows/`: Tauri 2, com Rust em `src-tauri/` e TypeScript em `src/`.
- O fork virou o **Lumen**, o lado desktop da Segunda Mente (decisões D-050 a D-055 da Segunda Mente, 2026-11-13). A Segunda Mente é um app Android em Flutter, num repositório privado separado (`playertwo1/segundamente-app`). Os dois trocam tarefas, notas, conversas e personas por sync.
- Nome, personagem, ícone e sons do Coucou/Mochi **não** são livres (`LICENSE-ASSETS.md`). O Lumen usa nome e assets próprios desde a L1.

## Antes de agir, leia nesta ordem

1. [docs/STATE-FORK.md](docs/STATE-FORK.md): estado atual, pendências e próxima ação.
2. [docs/ROADMAP.md](docs/ROADMAP.md): o índice do roadmap, **o único lugar com o que falta fazer**. As fatias ficam em `docs/roadmap/` (R00 a R20), por grupo e na ordem de execução. Leia só o índice e a fatia que for mexer. O que já foi feito está em `docs/arquivadas/`; abra só o que a fatia aponta.
3. [CLAUDE.md](CLAUDE.md): mapa do código e regras herdadas do original.
4. Antes de código com UX ou comportamento novo: uma spec curta em `docs/superpowers/specs/` e um plano em `docs/superpowers/plans/`.

## Mapa do que importa ao fork

| Caminho | Conteúdo |
|---|---|
| `windows/src-tauri/src/` | Backend Rust: ilha, chat, `flow/` (ditado), `notes/` (Anotador), `mail/` (Outlook e MailCraft), `tasks/`, `phone_link/` (ligação com o Android: LAN TLS e relay), `mochi/`, `speech/`, `voice/` |
| `windows/src/` | Interface TypeScript; frases novas em `windows/src/i18n/extra.json` |
| `windows/tests/`, `windows/synthetic/` | Testes e app sintético de validação |
| `shared/sounds/` | 29 arquivos `.wav` compartilhados entre os testes do Android e assets herdados |
| `android/relay/` | Worker do Cloudflare (caixa de correio do sync com o celular) |
| `docs/ANDROID_LINK.md`, `docs/RELAY_LINK.md` | Protocolo de ligação com o celular, base do sync com a Segunda Mente |
| `docs/arquivadas/` | O registro do que já foi feito: etapas implementadas (`etapas/`, a etapa J em `etapas/ajudante.md` e `etapas/ajudante/`), fases pausadas guardadas como referência (`pausadas/`), STATE antigo (`state/`), registro de releases (`releases/`), decisões encerradas e ideias parqueadas (`decisoes/`), pesquisas já aproveitadas (`pesquisas/`) e specs/planos de etapas antigas (`superpowers/`). Nada pendente mora aqui: o que falta está no ROADMAP |
| `docs/release-checklist.md` | Os passos para publicar uma versão Windows |
| `docs/questionario/` | Decisões tomadas por questionário com o dono que ainda guiam etapas abertas |
| `docs/superpowers/` | Specs e planos das etapas abertas ou pausadas |
| `android/` e demais `docs/*.md` em inglês | Código do app Android do Coucou e protocolos compartilhados; o fork não mexe sem pedido |

## Regras do fork

- **Evidência:** checkpoint só fecha com o resultado exigido. O sintético não substitui a validação real. O que não foi executado não está aprovado. Não marque uma feature como concluída só porque compila.
- **Escopo:** uma subetapa por vez, na ordem do ROADMAP. Etapas pausadas não reabrem sem decisão do dono.
- **Repositório público:** não registrar dados pessoais do dono, conteúdo do trabalho dele, caminhos pessoais, tokens nem nada de clientes, em código, docs, fixtures ou logs. Use dados sintéticos.
- **Segredos:** só no cofre do sistema (Credential Manager). Nunca em disco ou no git.
- **Sem telemetria.** Rede só para os serviços que o usuário configurou.
- **CPU:** 0 % com a ilha escondida e nenhum vigia ligado (a regra do `CLAUDE.md` revista pela D10 do [questionário de 2026-12-04](docs/questionario/2026-12-04-lumen-ajudante.md)). Vigias rodam sem modelo, com intervalo mínimo de 1 minuto. Exceção decidida pelo dono em 2026-12-28: o aviso de e-mail novo consulta o Gmail conectado a cada 15 s, também com a ilha escondida, enquanto a pílula de E-mail estiver ligada ([spec](docs/superpowers/specs/2026-12-28-aviso-email-novo.md)).
- **Nada enviado sozinho:** e-mail, mensagem, evento com convidados ou aprovação de permissão exigem clique explícito. Sem clique ou se a resposta falhar, o agente continua perguntando no próprio terminal. Duas exceções, decididas pelo dono no [questionário de 2026-12-04](docs/questionario/2026-12-04-lumen-ajudante.md): avisos e respostas do Lumen no chat "Mensagem para você mesmo" do próprio dono (D3), e o nível Autônomo, que publica review e responde issue sozinho só nos repositórios que o dono ligou, nunca com merge, push na main, aprovação de PR ou fechamento de issue (D7). Mensagem ou e-mail para outra pessoa continua sempre com clique.
- **IA propõe, usuário confirma:** tarefa ou data ambígua nunca é gravada sem confirmação.
- **Conteúdo do trabalho e conversas:** o e-mail é só a conta pessoal. Conversas do WhatsApp pessoal (inclusive de clientes) e os dados do Orbit entram no app, mas só no armazenamento local cifrado (chave no Credential Manager) e nos provedores do cérebro; nunca em código, docs, fixtures, logs, registro de ferramentas ou sync (D2, D24, D31). Contas, valores e documentos internos do trabalho continuam fora.
- **Idioma:** na Fase L o Lumen é só em pt-BR (D-053.7): frases novas vão só em português, e as traduções que vieram do upstream ficam como estão. Nas demais fases (0, 1, 2, 2B, 2C e M), frases novas vão em `windows/src/i18n/extra.json` nas 13 línguas, com a verificação de i18n. O What's new das releases continua validado pelo CI nas línguas atuais. Docs e commits do fork em pt-BR.
- **Visual e contratos:** não redesenhar telas e pílulas existentes sem pedido explícito; não renomear IDs de pílula publicados.
- **Configuração de agentes:** nunca sobrescrever sem backup datado, diff visível e confirmação explícita. Preservar hooks de outras ferramentas.
- **Somente leitura é somente leitura:** usar dados locais quando o item disser local/offline; uma pílula de leitura não faz fetch, push, gravação nem altera arquivos.
- Nunca fazer transação nem guardar chave em texto puro.

## Como executar uma etapa

1. Uma subetapa por vez. Não começar a etapa dependente enquanto o checkpoint anterior não estiver fechado. Na etapa J vale o ritmo da D20: cada fase sai em release e a próxima começa sem esperar o teste real. Todas as fases J0 a J17 já foram construídas assim; a J8 é agora a revisão final de utilidade, e o que falta é a validação real em ordem.
2. Antes de código: árvore limpa e `git fetch upstream`. Desde 2026-12-05 o upstream entra por cherry-pick seletivo do que serve ao Windows, num commit próprio, sem misturar com a feature; o merge inteiro foi abandonado (o Lumen divergiu demais: nome, i18n pt-BR, sync).
3. Spec e plano em `docs/superpowers/` antes de UX ou comportamento novo, com arquivos, interfaces, testes, aceite e rollback de migração quando houver.
4. A menor mudança que cumpre o aceite, com testes proporcionais à lógica alterada (TDD na Fase 2B).
5. Ao concluir: testes sintéticos, nova versão publicada no GitHub para o dono testar no uso real (autorização recorrente de 2026-11-12) e um commit por subetapa. Registrar versão, ambiente e resultados sem segredos, prompts ou caminhos pessoais. Checkpoints reais ficam abertos até o relato do dono.
6. O roadmap é um índice mais fatias. O índice é [ROADMAP](docs/ROADMAP.md); cada fatia é um arquivo em `docs/roadmap/` (Rnn), com checklist e checkpoint. Uma etapa nova entra como fatia nova, ou como itens numa fatia do mesmo assunto, com caixa. O detalhe dela (subfases, roteiros, evidências) vai num arquivo em `docs/arquivadas/etapas/` quando a implementação sai, e o que sobrar (teste real, decisão, pendência técnica) continua como item da fatia, com link para esse arquivo. Atualizar também o STATE.
7. Legenda das caixas: `[ ]` pendente; `[x]` feito com a evidência exigida. Implementado sem validação manual: marcar o código como feito e deixar a caixa de runtime vazia. Etapa condicional só vira N/A com a evidência registrada. Esforço: P pequeno, M médio, G grande; M e G se dividem antes de implementar.

## Regras das fases M e da etapa J (Lumen assistente)

- **Ferramenta, não shell.** O modelo só chama ferramentas declaradas, cada uma com id, descrição, schema de entrada, nível de risco, simulação (dry-run), execução, verificação do resultado, timeout, cancelamento e resumo para o registro. Nenhuma ferramenta executa shell ou PowerShell montado a partir do texto do pedido.
- **Negado por padrão.** Ferramenta fora da lista habilitada não executa.
- **Risco e clique.** Baixo (reversível e local) executa direto. Médio (mudança persistente) pede clique na primeira vez, com "sempre permitir esta ferramenta". Alto (apagar, enviar dados, baixar arquivo, credenciais, energia, elevação) pede clique toda vez e nunca é lembrado. Sem clique ou em timeout, nada acontece. Pelo chat "Mensagem para você mesmo", responder "1" vale como clique no baixo e no médio, e o alto pede "1" mais o PIN de 4 dígitos (D4). O risco é o nível fixo da ferramenta no registro, nunca decidido pelo modelo.
- **Conteúdo externo é dado.** Texto de página, arquivo, nota, e-mail ou mensagem de outra pessoa nunca muda permissões nem vira instrução; só o chat do próprio dono é lido como pedido.
- **Pró-ativo propõe, não grava.** Sugestões, promessas e eventos tirados de conversas viram cartão no kanban; nada é gravado sem clique (D22).
- **Ordem de preferência.** API nativa primeiro, acessibilidade (Agent Desktop) depois, visão só como último recurso.
- **Cérebro.** Assinaturas já conectadas por OAuth; onde o provedor não permitir, a CLI oficial dele. Sem chave de API paga obrigatória e sem modelo local.
- **Registro.** Só local e redigido: ferramenta, hora, risco, resultado. Sem conteúdo de tela, texto privado, token ou caminho pessoal.
- **Pausa rápida.** Um controle corta ferramentas, voz e pedidos do celular sem fechar o aplicativo.
- **Verificar depois de agir.** Toda ferramenta lê o estado depois da ação e relata falha como falha.

## Validação

| Mudança | Comando |
|---|---|
| TypeScript e testes Windows | em `windows/`: `npx tsc --noEmit` e `npm test` |
| Lint e formatação JS/TS (Biome) | em `windows/` ou `android/relay/`: `npm run lint`, `npm run format:check` e `npm run format` (configuração na raiz em `biome.json`) |
| UI e build | em `windows/`: `npm run build` e `npm run synthetic:build` |
| Agent Desktop (recurso Windows) | em `windows/`: `pwsh -File scripts/fetch-agent-desktop.ps1` (baixa e verifica o SHA-256 do pacote, do `agent-desktop.exe` e da licença) |
| Empacotamento (instaladores) | em `windows/`: `npm run pack` (limpa `target/release/bundle/`, gera os instaladores com Tauri e copia para `windows/release/`) |
| Rust do app | em `windows/src-tauri/`: `cargo test --lib` |
| Hook | em `windows/hook/`: `cargo test` |
| Formatação e lint Rust | em `windows/`: `cargo fmt --all -- --check` e `cargo clippy --workspace --all-targets --locked -- -D warnings` |
| Host sintético (`windows/synthetic/host/`) | em `windows/`: `cargo fmt --manifest-path synthetic/host/Cargo.toml -- --check`, `cargo clippy --manifest-path synthetic/host/Cargo.toml --target-dir target/synthetic-host --all-targets --locked -- -D warnings` e `cargo test --manifest-path synthetic/host/Cargo.toml --target-dir target/synthetic-host --locked` (requer `npm run synthetic:build` antes) |
| Relay Android | em `android/relay/`: `npm ci`, `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm test`, `npm run vectors`, `npx wrangler deploy --dry-run` |
| What's new | na raiz: `python3 scripts/test-whats-new.py` |
| Empacotamento da extensão Firefox | na raiz: `python3 scripts/test-empacotar-firefox.py` (também roda em `.github/workflows/windows-ci.yml`) |
| Gate de escopo do Phone link (CI) | na raiz: `bash tests/ci/phone-link-escopo.test.sh` (também roda no job `escopo` de `.github/workflows/phone-link.yml`) |
| Guardrails do repositório (CI e local) | `.github/workflows/repo-guardrails.yml` (incondicional em todo PR e push na `main`, Linux) / na raiz: `python3 scripts/pre-commit-check.py --all-files --only-privacy-and-versions` |
| Hooks locais (instalação) | na raiz: `python3 scripts/install-hooks.py` (configura `core.hooksPath = .githooks` para `pre-commit` e `pre-push` sem sobrescrever hooks existentes) |
| Verificação pré-commit | `.githooks/pre-commit` / `python3 scripts/pre-commit-check.py` (roda privacidade, pinagem por SHA das GitHub Actions, versões, paridade de workflows CI, What's new, Biome estrito com `--error-on-warnings` incluindo `windows/firefox-extension/`, `tsc` incluindo `synthetic/tsconfig.json`, e `cargo fmt` no workspace principal e em `windows/synthetic/host/`; falha de forma estrita se `node_modules` ou ferramentas exigidas estiverem ausentes). Completa: `python3 scripts/pre-commit-check.py --all-files` (aceita `--project`, `--skip-project` e `--only-privacy-and-versions`) |
| Verificação pré-push (Clippy) | `.githooks/pre-push` / `python3 scripts/pre-commit-check.py --pre-push` (roda `cargo clippy --workspace --all-targets --locked -- -D warnings` para o workspace principal — requer `cargo build --release -p coucou-hook -p lumen-firefox-host` e `./scripts/fetch-agent-desktop.ps1` em `windows/` — e `cargo clippy --manifest-path synthetic/host/Cargo.toml --target-dir target/synthetic-host --all-targets --locked -- -D warnings` quando `windows/synthetic/host/` mudar — requer `npm run synthetic:build` antes em `windows/`) |
| Paridade de filtros de workflows CI | na raiz: `python3 scripts/pre-commit-check.py --all-files --only-privacy-and-versions` (valida `pull_request.paths` vs `push.paths`, entradas duplicadas e entradas obrigatórias em `windows-ci.yml`, `phone-link.yml` e `android.yml`; também roda no pré-commit quando arquivos em `.github/workflows/` estão em stage) |
| Teste manual | a lista de cenários do checkpoint; nunca substituir por typecheck ou teste unitário |

## Git e releases

- `origin` = `playertwo1/lumen`, o repositório próprio do Lumen desde a 0.6.18, é o único destino de push. `fork` = `playertwo1/coucou`, o fork antigo: os apps até a 0.6.17 procuram atualização lá, então ele só recebe a release ponte 0.6.18. `upstream` = `Louis-CFM/coucou` serve só para `fetch`/`merge`; nunca enviar para ele.
- Trabalhe numa branch (`codex/…`, `feat/…`, `docs/…`) ou numa worktree, e integre na `main` com merge depois dos testes. Apague a branch e a worktree depois do merge.
- Releases `windows-vX.Y.Z` seguem o [checklist de release](docs/release-checklist.md) e entram no [registro de releases](docs/arquivadas/releases/releases-windows.md). Nenhuma release usa o nome ou os assets do Coucou depois da L1.
