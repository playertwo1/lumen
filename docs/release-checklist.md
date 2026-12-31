> Procedimento de release do fork. Índice: [ROADMAP.md](ROADMAP.md). O registro de cada release publicada fica em [arquivadas/releases/releases-windows.md](arquivadas/releases/releases-windows.md).

# Checklist de release Windows (só com pedido explícito do proprietário)

A autorização recorrente de 2026-11-12 cobre publicar cada etapa concluída depois dos testes sintéticos. Publicar não fecha checkpoint real.

1. [ ] Pedido do proprietário registrado (data e o que entra na versão).
2. [ ] Validações locais: `python3 scripts/pre-commit-check.py --all-files` (instale os hooks `pre-commit` e `pre-push` uma vez por clone com `python3 scripts/install-hooks.py`; projetos TS exigem `npm ci`), `python scripts/test-whats-new.py windows`, em `windows/` `npm run lint`, `npm run format:check`, `npx tsc --noEmit`, `npm test`, `npm run build`, `npm run synthetic:build`, `cargo fmt --all -- --check` e `cargo clippy --workspace --all-targets --locked -- -D warnings`, e em `windows/src-tauri/` `cargo test --lib`.
2a. [ ] Se mudaram as dependências (`windows/Cargo.lock` ou `windows/package-lock.json`), rodar `npm run licencas` em `windows/` e versionar o `THIRD-PARTY-LICENSES.txt` da raiz.
3. [ ] CHANGELOG com a seção da versão, linha na tabela de versões do README, badge de versão no topo do README, notas da release em `docs/arquivadas/releases/windows-vX.Y.Z-notes.md` e What's new em `windows/src/whats-new/lumen-whats-new.json`.
4. [ ] A versão é a mesma em `windows/package.json`, `windows/package-lock.json`, `windows/Cargo.toml`, nas entradas `coucou` e `coucou-hook` de `windows/Cargo.lock` e em `windows/src-tauri/tauri.conf.json`. `scripts/test-lumen-upgrade.ps1` lê a versão nova do `package.json`.
5. [ ] Preflight: rodar o workflow `Windows` (`windows.yml`) no branch da release (ele exige Node 24, `pre-commit-check.py --all-files --only-privacy-and-versions`, `npm run lint`, `npm run format:check`, `npm run synthetic:build` e, em tags `windows-v*`, a conferência de versão nos cinco arquivos), baixar os artefatos e examiná-los com o Microsoft Defender. O upgrade sintético MSI/NSIS tem de preservar os dados.
6. [ ] Merge na `main`, push para `origin` (`playertwo1/lumen`) e tag `windows-vX.Y.Z`. Conferir o workflow da tag, a release e os assets (`Lumen-Windows-X.Y.Z-setup.exe`, `Lumen-Windows-X.Y.Z.msi`, `SHA256SUMS`), a attestation de proveniência do build e o `windows-latest` (título, notas da release atualizadas e assets, incluindo `SHA256SUMS`).
7. [ ] Baixar os instaladores finais e o `SHA256SUMS` (da release da tag e, se aplicável, de `windows-latest`), validar os hashes com `Get-FileHash` ou `sha256sum -c SHA256SUMS`, verificar a proveniência com `gh attestation verify <instalador> --repo playertwo1/lumen` e examiná-los com o Defender (os hashes costumam diferir do preflight). Instaladores sem assinatura Authenticode; não comprar certificado.
8. [ ] Registrar a release no topo de [releases-windows.md](arquivadas/releases/releases-windows.md): pedido, validações, workflow, hashes e o que fica **NOT_RUN** para o proprietário validar. O que ficar pendente entra também nas pendências do [STATE](STATE-FORK.md).

Nenhuma release usa o nome ou os assets do Coucou depois da L1.
