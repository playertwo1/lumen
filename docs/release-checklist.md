> Procedimento de release do fork. Índice: [ROADMAP.md](ROADMAP.md). O registro de cada release publicada fica em [arquivadas/releases/releases-windows.md](arquivadas/releases/releases-windows.md).

# Checklist de release Windows (só com pedido explícito do proprietário)

A autorização recorrente de 2026-11-12 cobre publicar cada etapa concluída depois dos testes sintéticos. Publicar não fecha checkpoint real.

1. [ ] Pedido do proprietário registrado (data e o que entra na versão).
2. [ ] Validações locais: `python3 scripts/pre-commit-check.py --all-files` (instale os hooks `pre-commit` e `pre-push` uma vez por clone com `python3 scripts/install-hooks.py`; projetos TS exigem `npm ci`), `python scripts/test-whats-new.py windows`, em `windows/` `npm run lint`, `npm run format:check`, `npx tsc --noEmit`, `npm test`, `npm run build`, `npm run synthetic:build`, `cargo fmt --all -- --check` e `cargo clippy --workspace --all-targets --locked -- -D warnings`, e em `windows/src-tauri/` `cargo test --lib`.
2a. [ ] Se mudaram as dependências (`windows/Cargo.lock` ou `windows/package-lock.json`), rodar `npm run licencas` em `windows/` e versionar o `THIRD-PARTY-LICENSES.txt` da raiz.
3. [ ] CHANGELOG com a seção da versão, linha na tabela de versões do README, badge de versão no topo do README, notas da release em `docs/arquivadas/releases/windows-vX.Y.Z-notes.md` e What's new em `windows/src/whats-new/whats-new.json`.
4. [ ] A versão é a mesma em `windows/package.json`, `windows/package-lock.json`, `windows/Cargo.toml`, nas entradas `coucou` e `coucou-hook` de `windows/Cargo.lock` e em `windows/src-tauri/tauri.conf.json`. `scripts/test-lumen-upgrade.ps1` lê a versão nova do `package.json`.
5. [ ] Preflight: rodar o workflow `Windows` (`windows.yml`) no branch da release (ele exige Node 24, `pre-commit-check.py --all-files --only-privacy-and-versions`, `npm run lint`, `npm run format:check`, `npm run synthetic:build` e, em tags `windows-v*`, a conferência de versão nos cinco arquivos), baixar os artefatos e examiná-los com o Microsoft Defender. O upgrade sintético MSI/NSIS tem de preservar os dados.
6. [ ] Merge na `main`, push para `origin` (`playertwo1/lumen`) e tag `windows-vX.Y.Z`. Conferir o workflow da tag, a release e os assets (`Lumen-Windows-X.Y.Z-setup.exe`, `Lumen-Windows-X.Y.Z.msi`, `SHA256SUMS`), a attestation de proveniência do build e o `windows-latest` (título, notas da release atualizadas e assets, incluindo `SHA256SUMS`).
7. [ ] Baixar os instaladores finais e o `SHA256SUMS` (da release da tag e, se aplicável, de `windows-latest`), validar os hashes com `Get-FileHash` ou `sha256sum -c SHA256SUMS`, verificar a proveniência com `gh attestation verify <instalador> --repo playertwo1/lumen` e examiná-los com o Defender (os hashes costumam diferir do preflight). Instaladores sem assinatura Authenticode; não comprar certificado.
8. [ ] Registrar a release no topo de [releases-windows.md](arquivadas/releases/releases-windows.md): pedido, validações, workflow, hashes e o que fica **NOT_RUN** para o proprietário validar. O que ficar pendente entra também nas pendências do [STATE](STATE-FORK.md).

Nenhuma release usa o nome ou os assets do Coucou depois da L1.

## Extensão do Firefox

Passo a passo do dono (o Lumen não faz isto). O workflow é `.github/workflows/firefox.yml`: sem os segredos abaixo ele só empacota o `.xpi` sem assinatura, guarda como artefato e não publica nada.

1. Criar a conta no addons.mozilla.org (Firefox Add-on Developer Hub).
2. Em "Chaves de API", gerar o par emissor e segredo.
3. No GitHub, em Settings, Secrets and variables, Actions, criar os segredos do repositório `AMO_JWT_ISSUER` (o emissor) e `AMO_JWT_SECRET` (o segredo). Nunca colar os valores no repositório, em arquivo, em issue ou em log.
4. Conferir que a versão em `windows/firefox-extension/manifest.json` é a que vai sair. Criar e enviar a tag `firefox-v<versão>` (por exemplo `firefox-v0.1.0`). O workflow recusa a tag que não bate com o manifesto.
5. Acompanhar a execução "Firefox" no GitHub Actions. Com os segredos, ela assina na Mozilla (lista não listada) e publica o `lumen-firefox-<versão>.xpi` e o `updates.json` na release `firefox-v<versão>`, e atualiza a release fixa `firefox-latest` (o endereço do botão e o `update_url` do manifesto).
6. Conferir no Firefox do dono o aviso de instalação: as permissões mostradas têm de ser as do manifesto (conexão com o Lumen pelo nativeMessaging, abas, scripts, downloads, armazenamento e alarmes, mais o acesso a sites opcional). Pelo Hub, "Instalar a extensão no Firefox" abre a página; a instalação só acontece com o clique no aviso do Firefox.
7. Aceite: a extensão instala com um clique, conecta ("Firefox conectado" no Hub) e uma nova tag atualiza sozinha pelo `updates.json`.
