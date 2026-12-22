# Plano: NW-A, extensão do Lumen para Firefox

Data: 2026-12-17. Spec: [spec](../specs/2026-12-17-nwa-firefox-extensao.md). Roadmap: NW-A, sub-item Firefox.

## Regras de execução

- Uma subetapa por PR, na ordem. A seguinte só começa com o checkpoint sintético da anterior fechado.
- Cada PR: testes sintéticos (Rust e `node --test` nos `.mjs`), `python3 scripts/pre-commit-check.py` com os arquivos em stage, nova versão publicada só depois do teste real do dono (regra do AGENTS.md).
- Sem worktree nova: trabalhar na branch atual, reaproveitando o target do cargo na pasta que `CARGO_TARGET_DIR` aponta (nunca um `target/` novo dentro de worktree).
- Testes do host e da extensão não abrem rede nem o Firefox do dono. Dados sintéticos (página de fixture, token falso, nome de arquivo de exemplo).
- Pelo teste real a caixa do roadmap só vira `[x]` com o relato do dono.

## Subetapas

### NW-A.1, host nativo mínimo (sem o dono)

- Criar `windows/firefox-host/Cargo.toml` e `windows/firefox-host/src/main.rs`: lê quadros (4 bytes, tamanho em little-endian, JSON UTF-8), responde `ping` com `{"ok":true,"versao":"..."}`, sai quando a entrada fecha.
- Criar `windows/firefox-host/src/quadro.rs`: codec puro (`ler_quadro`, `escrever_quadro`), limite de 1 MB na entrada.
- Criar `windows/src-tauri/src/web/firefox/registro.rs`: `registrar(caminho_host)` e `remover()` na chave `HKCU\Software\Mozilla\NativeMessagingHosts\lumen_web` e no manifesto em `%LOCALAPPDATA%\Lumen\firefox\lumen_web.json`.
- Criar `windows/src-tauri/src/web/firefox/mod.rs` (módulo vazio com `pub mod registro;`) e adicionar `pub mod firefox;` em `windows/src-tauri/src/web/mod.rs`.
- Editar `windows/src-tauri/tauri.conf.json`: incluir `../firefox-host/target/release/lumen-firefox-host.exe` nos `resources`, como o `coucou-hook.exe`.
- Testes: `quadro.rs` (ida e volta, quadro acima de 1 MB recusado, JSON inválido recusado); host lido com stdin/stdout falsos responde `ping`; `registro.rs` usa a subchave de teste `Software\Mozilla\NativeMessagingHosts\lumen_web_teste` e a remove no fim.
- Aceite sintético: `cargo test` nas duas crates; o host rodado à mão com `ping` na entrada padrão responde.
- Checkpoint: caminho do manifesto e chave gravados e removidos sem sobras.

### NW-A.2, canal autenticado host ↔ Lumen (sem o dono)

- Criar `windows/src-tauri/src/web/firefox/canal.rs`: servidor do pipe `\\.\pipe\lumen-web-<sid>` com `platform::create_private_pipe(nome, true)`; antes de qualquer quadro, `platform::pipe_client_is_same_user`; depois, o primeiro quadro precisa trazer o token, comparado em tempo constante; sem token válido, fecha.
- Criar `windows/src-tauri/src/web/firefox/token.rs`: gera 32 bytes aleatórios (`getrandom`), guarda no Credential Manager (`lumen-web-firefox`), lê no início; nunca grava em arquivo nem em `log`.
- Criar `windows/firefox-host/src/pipe.rs`: o host conecta ao pipe, envia o token como primeiro quadro e faz a ponte stdin/stdout ↔ pipe, com prazo de conexão de 2 s.
- Adicionar `Navegador::Firefox` em `windows/src-tauri/src/web/autorizacao.rs` (`de_texto("firefox")`); o padrão `#[serde(other)]` continua valendo para arquivos antigos.
- Testes: token errado fecha o pipe; token ausente fecha; quadro antes do token é recusado; `Navegador::de_texto("firefox")` e a volta ao padrão de um valor desconhecido.
- Aceite sintético: um teste de integração abre o pipe em ambiente de teste com um cliente falso e troca `ping` e `pong`.
- Checkpoint: nenhum processo fica preso depois que o cliente sai.

### NW-A.3, extensão MV3 mínima (sem o dono; carregar como temporária)

- Criar `windows/firefox-extension/manifest.json`: `manifest_version` 3, `browser_specific_settings.gecko.id` igual ao `EXTENSAO_ID` de `registro.rs` (`lumen-web@playertwo1.github.io`: o registro já usa esse ID, no formato de e-mail que a Mozilla exige; este plano falava em UUID, o que foi corrigido; sem nome pessoal), `strict_min_version` `109.0` (primeiro Firefox com MV3, fonte: notas de versão do Firefox 109 no MDN), permissões `nativeMessaging`, `tabs`, `scripting`, `downloads`, `storage`; `optional_host_permissions` para `<all_urls>`; sem `cookies` e sem `host_permissions` fixas.
- Criar `windows/firefox-extension/fundo.js`: `runtime.connectNative("lumen_web")`; responde `ping`; reconecta só quando o Hub ou um pedido pede (sem timer).
- Criar `windows/firefox-extension/pagina-permissoes.html` e `.js`: botão "Permitir os sites" que chama `permissions.request` (o clique é do dono).
- Criar `windows/tests/firefoxextensao.test.mjs`: confere o manifesto (sem `cookies`, sem `<all_urls>` fixo, id estável, `allowed_extensions` batendo com o registro).
- Aceite sintético: `node --test` passa; a extensão carregada como temporária em `about:debugging` (Firefox do dono, com o pedido do chat) conecta e o host responde `ping`.
- Checkpoint: o Hub mostra "Conectado" só depois do `ping` real.

### NW-A.4, `ler_pagina` no Firefox (sem o dono)

- Criar `windows/firefox-extension/conteudo.js`: monta o snapshot no formato `@eN [papel] "nome"`, guarda as referências só no passo atual.
- Criar `windows/src-tauri/src/web/firefox/pagina.rs`: `PaginaFirefox` implementa a trait `Pagina` de `web/pagina.rs` falando com o canal.
- Criar `windows/src-tauri/src/web/firefox/ler.rs`: fluxo `tabs.create` → espera → `tabs.get` (URL final conferida) → snapshot → `tabs.remove`.
- Editar `windows/src-tauri/src/web/leitura.rs` para escolher o motor pelo navegador da configuração, sem mudar o cartão nem o registro.
- Testes: snapshot da fixture HTML (`windows/tests/fixtures/firefox/`, sintética) igual ao formato de `pagina.rs::parse_linha`; redirecionamento para fora da lista recusado; aba é sempre fechada, mesmo com erro.
- Aceite sintético: `cargo test --lib web::firefox`; leitura com o host falso.
- Checkpoint: nenhuma URL nem texto em log (teste de varredura).

### NW-A.5, `agir_na_pagina` e `enviar_formulario` (sem o dono)

- Criar operações fixas na extensão em `windows/firefox-extension/acao.js`: `clicar(ref)` e `preencher(ref, texto)`; o texto chega como argumento estruturado.
- Editar `windows/src-tauri/src/web/firefox/pagina.rs` para implementar `clicar`, `preencher` e `valor` com as mesmas recusas de `acao.rs`.
- Testes: reaproveitar o padrão de `Falsa` em `acao.rs` com `PaginaFirefox` sobre o canal falso; campo de senha e de cartão recusados; botão de envio só com `enviar_formulario`; efeito confirmado obrigatório.
- Aceite sintético: `cargo test --lib web::acao web::firefox`.
- Checkpoint: nenhum `eval` no pacote da extensão (teste que procura `eval(`, `new Function` e `innerHTML` nas ações).

### NW-A.6, `baixar_arquivo` (sem o dono)

- Criar `windows/src-tauri/src/web/firefox/baixar.rs`: a extensão chama `downloads.download` com `saveAs: false` e nome `Lumen/<nome seguro>`; `downloads.onChanged` avisa o Lumen ao concluir.
- O Lumen confere tamanho (≤ `download::MAX_BYTES`) e nome, move para `Downloads\Lumen` sem sobrescrever e apaga a cópia se falhar.
- Testes: nome seguro reaproveitado de `download.rs`; download acima do limite cancelado; nome que já existe ganha sufixo; nenhum `Command` nem abertura do arquivo (varredura).
- Aceite sintético: `cargo test --lib web::firefox::baixar`.
- Checkpoint: clique do dono antes de qualquer `downloads.download` (teste de ordem).

### NW-A.7, domínios e "Todos os sites" nas duas camadas (sem o dono)

- Editar `windows/firefox-extension/fundo.js`: antes de cada operação, `permissions.contains` para o domínio final e para a lista recebida do Lumen; sem permissão, recusa com código.
- Editar `windows/src-tauri/src/web/firefox/canal.rs`: o Lumen envia a lista e a opção "Todos os sites" a cada pedido, pelo mesmo `autorizacao::Config::autoriza`.
- Testes: `firefoxextensao.test.mjs` (recusa sem permissão; lista sem o domínio; "Todos os sites" com `<all_urls>` concedido) e Rust (`autoriza` é a única decisão; redirecionamento para fora recusado).
- Aceite sintético: testes dos dois portões passam; o teste de "Todos os sites" mantém a rede local recusada.
- Checkpoint: as duas camadas são necessárias: retirar uma delas faz um teste falhar.

### NW-A.8, UI no Hub com os estados (sem o dono)

- Editar `windows/src/core/navegacaoweb.ts` (novo navegador "firefox" e os quatro estados) e `windows/src/hub/pages/navegacaoweb.ts` (botões "Conectar ao Firefox" e "Permitir os sites" e a linha de estado), sem reestilizar o que existe.
- Editar `windows/src/i18n/extra.json` só em pt-BR (Fase L).
- Comandos Tauri novos em `web/mod.rs`, só pelo Hub (`only_hub`), com os mesmos padrões de `web_navegador_definir`.
- Testes: `windows/tests/navegacaoweb.test.mjs` cobre os quatro estados; o teste de varredura confirma que `web_estado` continua sem `only_hub`.
- Aceite sintético: `npx tsc --noEmit`, `npm test`, `npm run build`.
- Checkpoint: "Firefox fechado" aparece quando nenhum `firefox.exe` roda (checagem só de leitura).

### NW-A.9, assinatura não listada e atualização (depende do dono)

Passo a passo para o dono (o Lumen não faz isto):
1. Criar conta no addons.mozilla.org (Firefox Add-on Developer Hub).
2. Em "Chaves de API", gerar o par emissor e segredo. Guardar o segredo no Credential Manager (ou em um cofre do dono), nunca no repositório.
3. Rodar a assinatura não listada com o `.xpi` da extensão (`web-ext sign --channel=unlisted` com as variáveis de ambiente do dono); receber o `.xpi` assinado.
4. Publicar o `.xpi` e um `updates.json` numa release pública do GitHub; o `manifest.json` ganha `browser_specific_settings.gecko.update_url` apontando para o `updates.json`.
5. Confirmar no Firefox do dono que o aviso de instalação mostra as permissões corretas.

O que o Lumen faz depois da assinatura:
- Gerar o `updates.json` e o `.xpi` assinado na release pública (o passo de publicação fica no `docs/release-checklist.md`, sem arquivo novo).
- Abrir a URL do `.xpi` no Firefox pelo clique "Conectar ao Firefox" (o Lumen não baixa nada sozinho; o aviso do Firefox é o clique do dono).

Aceite: instalar a versão assinada no Firefox do dono com um clique; a extensão conecta; uma nova versão atualiza sozinha pelo `updates.json`.

## Resumo de dependências

| Subetapa | Precisa do dono | Teste real |
|---|---|---|
| NW-A.1 a NW-A.8 | não (extensão temporária) | sim, no Firefox do dono com o pedido do chat |
| NW-A.9 | sim (conta, chave, release) | sim, instalação e atualização |

## Riscos que a subetapa precisa confirmar

- `isTrusted` (cliques de script): medir na NW-A.5 com um site de teste; registrar o resultado na caixa.
- Destino do `downloads.download`: medir na NW-A.6 com um arquivo sintético.
- Vida do fundo da extensão: medir na NW-A.3 se a conexão sobrevive a ociosidade; se não, a reconexão é pelo pedido.
