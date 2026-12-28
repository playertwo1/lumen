> Registro das releases Windows do fork, da mais nova para a mais antiga. O procedimento está em [release-checklist.md](../../release-checklist.md). Cada release nova entra no topo.

# Releases Windows do fork

### Windows 0.9.8 — Mission Control, nanobot e sincronização v1.1 com o celular

- [x] Pedido do dono em 2026-12-28: publicar a 0.9.8. Notas: [windows-v0.9.8-notes.md](windows-v0.9.8-notes.md). Tag `windows-v0.9.8` em `6c904be1`, da PR #897, com o mesmo conteúdo do ensaio. A tag tinha sido criada antes em `2e42a24f`; aquele [workflow](https://github.com/playertwo1/lumen/actions/runs/52309414649) falhou na conferência de versão, sem publicar nada, e a tag foi movida com autorização do dono.
- [x] [Ensaio](https://github.com/playertwo1/lumen/actions/runs/52307630787) e [workflow da tag](https://github.com/playertwo1/lumen/actions/runs/52339559781) verdes, este na segunda tentativa. Hashes conferidos com `SHA256SUMS` (os da `windows-latest` são iguais), proveniência verificada e Defender sem ameaças.
  - EXE `Lumen-Windows-0.9.8-setup.exe` (28.377.748 bytes): `cbf4a72a3df9f1b6b49bf263d6dbabeb8755f622a2173c7d0fa78b2ce1062007`
  - MSI `Lumen-Windows-0.9.8.msi` (34.033.664 bytes): `40ca730a59ca56b96a5e67f536ce880e278b147f571eef27f63fb472c19e1941`
- [ ] **Achado:** na primeira tentativa falharam dois testes sensíveis à velocidade da máquina: a latência de busca em `command-palette-fuzzy.test.mjs` (23,95 ms para um limite de 16 ms) e o anúncio de resultados em `live-region.test.mjs`. Passaram na repetição, no mesmo commit.
- [ ] **NOT_RUN:** instalação no PC do dono, teste de tela, voz, celular, envio de mensagens e tela de novidades.

### Windows 0.9.7 — layout da aba GitHub e consolidação da PR #771

- [x] Pedido do dono em 2026-12-24: publicar a 0.9.7 e testar de novo. Notas: [windows-v0.9.7-notes.md](windows-v0.9.7-notes.md). Tag `windows-v0.9.7` em `01b87112`, já com a PR #772, que ficou fora da 0.9.6. A PR #771 passou por auditoria somente leitura.
- [x] [Ensaio](https://github.com/playertwo1/lumen/actions/runs/51659020741) e [workflow da tag](https://github.com/playertwo1/lumen/actions/runs/51664908629) verdes. Hashes conferidos com `SHA256SUMS`, proveniência verificada e Defender sem ameaças.
  - EXE `Lumen-Windows-0.9.7-setup.exe`: `87d80aefc0b01cc09b25864b4fa2e19cb143ff36e1e5d883abbe6f5fd77a48ef`
  - MSI `Lumen-Windows-0.9.7.msi`: `d1e5dc8895208d2e0fed2db85ecf4af78dd7fa18e53c4c171051884e34334322`
- [x] Instalada no PC do dono em modo silencioso (`/S`, código 0). Teste de tela das abas do painel grande, sem enviar mensagens.
- [ ] **Achado:** em GitHub > Atividade, "Sua atividade" fica em "Carregando…"; o painel só pede o pulso, nunca a atividade.
- [ ] **NOT_RUN:** voz, celular, envio de mensagens e tela de novidades.

### Windows 0.9.5 — roadmap em fatias, sem AG-UI, e correções

- [x] Pedido do dono em 2026-12-23: testar e publicar a 0.9.5. Notas: [windows-v0.9.5-notes.md](windows-v0.9.5-notes.md). Tag `windows-v0.9.5` em `f01e6274`, no ramo `release/0.9.5`, para sair exatamente o que foi testado. A PR #752, mesclada na `main` durante o teste, fica para a próxima versão. A PR #754 (merge `4135920e`) levou a versão para a `main`.
- [x] [Ensaio](https://github.com/playertwo1/lumen/actions/runs/51342599431) e [workflow da tag](https://github.com/playertwo1/lumen/actions/runs/51351039171) verdes, com a atualização MSI e NSIS da 0.7.10 para a 0.9.5 em dados sintéticos. Hashes conferidos com `SHA256SUMS` (da tag e da `windows-latest`), attestation verificada e Defender sem ameaças.
  - EXE `Lumen-Windows-0.9.5-setup.exe` (27.842.353 bytes): `66498755d03f55bb871580472b77bc02643cfb841075bbd4b9525320852d3ce0`
  - MSI `Lumen-Windows-0.9.5.msi` (33.218.560 bytes): `528806f5703209271f15efaaaca6193754e14ab142e34e4e9e65356bc5e573d5`
- [x] O instalador oficial entrou em 2026-12-23 no PC do dono em modo silencioso (`/S`, código 0), com os arquivos de ajustes iguais antes e depois. Abriu sem erro no log.
- [x] Teste de tela: páginas do Hub, busca, pílula e abas Agenda e Visão geral da ilha. A caixa do microfone em Ditado, que cobria o rótulo, foi corrigida antes da tag e conferida na versão oficial. Os achados menores estão na [R11](../../roadmap/R11-pendencias-tecnicas.md).
- [ ] **NOT_RUN:** tela de novidades da 0.9.5, abas Perguntar e Nova tarefa da ilha, voz com microfone real, celular e envio de mensagens.

### Windows 0.9.1 — Voz, Arara, DeskDive e Freefall (AV0–AV10.10)

- [x] Pedido do dono em 2026-12-20: executar o roadmap AV0–AV10.10, gerar o instalador release, publicar no GitHub e instalar no PC. Notas: [windows-v0.9.1-notes.md](windows-v0.9.1-notes.md). Tag `windows-v0.9.1`.
- [x] Merge na `main` (`bffbf346b33be9cc1fdd2d64e3b53df1159d8d59`), tag `windows-v0.9.1` publicada em `playertwo1/lumen` junto com `windows-latest`.
- [x] Validações locais: Rust `cargo fmt --check` PASS, `cargo clippy --lib --locked -- -D warnings` PASS, testes integrados AV0–AV10 **118/118 PASS** (`flow::` completo **274/274 PASS**, 3 `#[ignore]`); TypeScript `npx tsc --noEmit` PASS, suíte JS voz/pílula/AV0/AV4 **105/105 PASS**; `pre-commit-check.py --only-privacy-and-versions --all-files` PASS; `npm run pack` PASS.
  - EXE `Lumen-Windows-0.9.1-setup.exe` (23,18 MiB): `1db085635207f5dc878bfa8033c85ab17f8c6c87d462c5f96e8ea02f94650aad`
  - MSI `Lumen-Windows-0.9.1.msi` (28,27 MiB): `b3305418a8c67df5593c45dccdc13329172e28a451c41089fe1c112e703dd2c1`
  - `SHA256SUMS` publicado com a release (`windows-v0.9.1` e `windows-latest`).
- [x] Instalada em 2026-12-20 no PC do dono em modo silencioso (`/S`) em `%LOCALAPPDATA%\Lumen\lumen.exe` (0.9.1).
- [ ] **NOT_RUN (validação real do dono):** microfone real, prévia ao vivo em fala contínua, colagem em múltiplos apps, 5 araras em 4 bordas e múltiplos monitores/DPI, aceleração Vulkan real, Parakeet opcional, e homologação física de DeskDive/Freefall no Windows instalado.

### Windows 0.8.18 — pacote e botão de instalar a extensão do Firefox

- [x] Pedido do dono em 2026-12-17: publicar a 0.8.18. Notas: [windows-v0.8.18-notes.md](windows-v0.8.18-notes.md). Tag `windows-v0.8.18`.
- [x] PR #613, merge `4605d988`, tag `windows-v0.8.18`. [Preflight](https://github.com/playertwo1/lumen/actions/runs/50205377303) verde (success), artefatos examinados pelo Defender sem ameaças; [workflow da tag](https://github.com/playertwo1/lumen/actions/runs/50215305306) verde (success). Validações locais da PR: `npm test` 2270 PASS; `cargo test --lib` 3328 PASS com `--test-threads=1`; teste do empacotador da extensão 8 PASS. Hashes conferidos com `SHA256SUMS` (da tag e da `windows-latest`), attestation verificada e Defender sem ameaças.
  - EXE `Lumen-Windows-0.8.18-setup.exe` (24.127.640 bytes): `7ddd293b0f4c850f1e5b9ae954938016e8e006ecd39f66635d71f72344a84369`
  - MSI `Lumen-Windows-0.8.18.msi` (29.413.376 bytes): `c2b92943cbad018015a8f7b7cc57de54828d217c5a1d1fdf4608a4688fa75709`
- [x] Instalada em 2026-12-18 no PC do dono, por cima da 0.8.17, em modo silencioso (`/S`, código 0); o `lumen.exe` é a 0.8.18 e abriu.
- [ ] Teste real NOT_RUN: a extensão ainda não está assinada; o botão "Instalar a extensão no Firefox" só funciona depois da conta no AMO, dos segredos `AMO_JWT_ISSUER` e `AMO_JWT_SECRET` e da tag `firefox-v0.1.0`.

### Windows 0.8.17 — a base do Firefox, ditado sem login e Esperando você

- [x] Pedido do dono em 2026-12-17: publicar a próxima versão e instalar no PC. Notas: [windows-v0.8.17-notes.md](windows-v0.8.17-notes.md). Tag `windows-v0.8.17`.
- [x] PR #610, merge `395a03ba`, tag `windows-v0.8.17`. [Preflight](https://github.com/playertwo1/lumen/actions/runs/50190471360) verde (success), artefatos examinados pelo Defender sem ameaças e o MSI conferido com o `lumen-firefox-host.exe` ao lado do `lumen.exe`; [workflow da tag](https://github.com/playertwo1/lumen/actions/runs/50196291196) verde (success). Validações locais da PR: `npm test` 2267 PASS; lint, format, tsc, build, synthetic:build, fmt e clippy OK; `pre-commit-check --all-files` OK; `cargo test --lib` 3325 PASS com `--test-threads=1` (em paralelo, de 4 a 7 testes de tempo falharam por carga da máquina, um conjunto diferente a cada vez, e passaram isolados; o CI passou). Hashes conferidos com `SHA256SUMS` (da tag e da `windows-latest`), attestation verificada e Defender sem ameaças.
  - EXE `Lumen-Windows-0.8.17-setup.exe` (24.122.218 bytes): `38453010d7f4f2749d8918df371bdca1df0abd7ba1415ccfb18062a80355f079`
  - MSI `Lumen-Windows-0.8.17.msi` (29.409.280 bytes): `2d0f2fc97086b4347547bf4baea103a040961a8fc326708d0658f452f021da46`
- [x] Instalada em 2026-12-17 no PC do dono, por cima da 0.8.16, em modo silencioso (`/S`, código 0); o `lumen.exe` é a 0.8.17, abriu, e o `lumen-firefox-host.exe` está na pasta do app.
- **NOT_RUN para o dono:** Firefox (NW-A.4 a NW-A.8: a extensão ainda não está assinada nem publicada, por isso o Firefox não funciona de ponta a ponta), ditado sem login, ✕ e Esc na voz do agente, Esperando você com recuperação e regras proativas.

### Windows 0.8.16 — voz na pílula, trava de risco, rotinas e memória

- [x] Pedido do dono em 2026-12-17: publicar e instalar no PC o que entrou na `main` em 17/12. Notas: [windows-v0.8.16-notes.md](windows-v0.8.16-notes.md). Tag `windows-v0.8.16`.
- [x] PR #591, merge `099e3019`, tag `windows-v0.8.16`. [Preflight](https://github.com/playertwo1/lumen/actions/runs/50075396740) verde (success); [workflow da tag](https://github.com/playertwo1/lumen/actions/runs/50080767706) verde (success). Validações locais da PR: `cargo test --lib` 3208 PASS; `npm test` 2161 PASS; lint, format, tsc, build, synthetic:build, fmt e clippy OK; `pre-commit-check --all-files` e `test-whats-new` OK. Hashes conferidos com `SHA256SUMS`, atestação verificada com `gh attestation verify` (OK) no instalador e Defender sem ameaças.
  - EXE `Lumen-Windows-0.8.16-setup.exe` (24.017.420 bytes): `8fe0c72518a3eecb5e0fb6c8dc204f4d305ab5b87c8e0bd8b18ed350da78f38a`
  - MSI `Lumen-Windows-0.8.16.msi` (29.196.288 bytes): `a566464a1705adae777222ccdfa30cffed04ce02346ceeb71dc6f07003ca0d17`
  - `SHA256SUMS` publicado com a release.
- [x] Instalada em 2026-12-17 no PC do dono, por cima da 0.8.15, em modo silencioso; abriu na 0.8.16. O MSI não foi examinado pelo Defender (NOT_RUN).
- **NOT_RUN para o dono:** botão de voz na pílula, trava de risco na web, Esperando você, rotina por frase e Só planejar, regras do e-mail, vínculos de notas, Testar vigia, status do Lumen na ilha, memória, pauta e cobrança.

### Windows 0.8.15 — atalho do agente, acesso a apps e sites e proativo

- [x] Pedido do dono em 2026-12-16: publicar e instalar no PC o que entrou na `main` depois da 0.8.14. Notas: [windows-v0.8.15-notes.md](windows-v0.8.15-notes.md). Tag `windows-v0.8.15`.
- [x] PR #564 com checks verdes (windows, test, interop, relay, relay-e2e), merge `12e6a716`. Android verde na segunda tentativa: o teste `LinkClientTest.decisionsAndStopNeverTouchTheNetworkOnTheCallersThread` falhou por tempo na primeira, sem mudança no Android. [Workflow da tag](https://github.com/playertwo1/lumen/actions/runs/49872800504) verde. Hashes conferidos com `SHA256SUMS`, atestação verificada com `gh attestation verify` nos dois instaladores e Defender (`MpCmdRun -Scan -ScanType 3`) sem ameaças.
  - EXE `Lumen-Windows-0.8.15-setup.exe`: `abd01a2bb7b0b2199504d008d4f635cf6ed192013ec853b7e9e9850763bd4292`
  - MSI `Lumen-Windows-0.8.15.msi`: `e80be4c3f3589f9235ef5826c08b18d90f11e03f0ba8d475d019744ed9b9b95d`
- [x] Instalada em 2026-12-16 no PC do dono, por cima da 0.8.14, em modo silencioso (`/S`, código 0); o `lumen.exe` é a 0.8.15 e abriu. Nenhuma tela foi usada.
- **NOT_RUN para o dono:** Shift direito e atalho programável do agente (modo tocar), "Todos os aplicativos" com confirmação, "Todos os sites", agir no Edge ou Chrome já abertos (precisa ligar a depuração uma vez em `edge://inspect` ou `chrome://inspect`), modo privado e horário de silêncio, simulação e versões das rotinas.
- Depois da tag entrou também a PR #565 (os testes do celular pulam quando só a versão do Windows muda); não está nesta release.

### Windows 0.8.14 — assistente proativo no Hub e na ilha

- [x] Pedido do dono em 2026-12-16: publicar o pró-ativo dos lotes #499 a #506 e instalar no PC. Notas: [windows-v0.8.14-notes.md](windows-v0.8.14-notes.md). Tag `windows-v0.8.14`.
- [x] PR #522 com checks verdes (windows, test, android, interop, relay, relay-e2e), merge `e5aac6c5`. Três testes instáveis do CI foram corrigidos no caminho (corrida de saúde do áudio em dois testes, latência do CommandIndex pelo melhor de cinco, e o job de e-mail repetido). [Workflow da tag](https://github.com/playertwo1/lumen/actions/runs/49776038923) verde na segunda tentativa. Hashes conferidos com `SHA256SUMS`, atestação verificada com `gh attestation verify` (tag `windows-v0.8.14`) e Defender (`MpCmdRun -Scan -ScanType 3`) sem ameaças.
  - EXE `Lumen-Windows-0.8.14-setup.exe`: `b06adbec1f34acefc86caac1f708f8dd6a8a5bcda784cd69307dacf791893c6d`
  - MSI `Lumen-Windows-0.8.14.msi`: `3500d905a7010a9a14b0cde373b69a9b09a3131133bca9f70d762d7aca58e6fa`
- [x] Instalada em 2026-12-16 no PC do dono, por cima da 0.8.13, em modo silencioso; o `lumen.exe` é a 0.8.14 e abriu. Nenhuma tela foi usada.
- **NOT_RUN para o dono:** silêncio (concentração, privado, pausa) na página Avisos e na ilha, prévia das decisões, Pauta de hoje, Missões, Propostas de rotina, Contas dos agentes, memória pessoal, interesses do radar e indicador de observação.

### Windows 0.8.13 — microfone, ilha e painel grande

- [x] Pedido do dono em 2026-12-15: publicar a UI (#496) e o microfone (#494) e instalar no PC. Notas: [windows-v0.8.13-notes.md](windows-v0.8.13-notes.md). Tag `windows-v0.8.13`.
- [x] PR #497 com checks verdes (windows, test, android, interop, relay, relay-e2e), merge `5709684e`. [Workflow da tag](https://github.com/playertwo1/lumen/actions/runs/49618687723) verde. Hashes conferidos com `SHA256SUMS`, attestation verificada e Defender sem ameaças.
  - EXE `Lumen-Windows-0.8.13-setup.exe`: `f2a9687bfe73426574a96d6533d3c330d9e62d909af51141c9a605e7861235ff`
  - MSI `Lumen-Windows-0.8.13.msi`: `a81f4c8886a3994160c512af0c92bab54551e0c539ffea0f4f7c8375a2beb35a`
- [x] Instalada em 2026-12-15 no PC do dono, por cima da 0.8.11, em modo silencioso; o `lumen.exe` é a 0.8.13 e abriu. Nenhuma tela foi usada.
- **NOT_RUN para o dono:** ditado com o microfone SoundWire, menu ⋯ da ilha nas bordas, Meu dia da ilha, marcar conversas como lidas, concluir no Quadro, cotas do OpenUsage e aba GitHub.

### Windows 0.8.12 — núcleos do proativo e mudanças locais de 15/12

- [x] Pedido do dono em 2026-12-15: commitar as mudanças locais, mesclar, fazer push e publicar o exe. Notas: [windows-v0.8.12-notes.md](windows-v0.8.12-notes.md). Tag `windows-v0.8.12`.
- [x] Validações locais: `test-whats-new windows`, `tsc`, 1811 testes JS, `npm run lint`, `format:check`, `pre-commit-check --only-privacy-and-versions`, `cargo fmt --check`, `cargo clippy -D warnings` e `cargo test --lib` (2755).
- [x] PR #495, merge `795dac56`. [Workflow da tag](https://github.com/playertwo1/lumen/actions/runs/49610906559) verde. Hashes conferidos com `SHA256SUMS`, attestation verificada e Defender sem ameaças.
  - EXE `Lumen-Windows-0.8.12-setup.exe`: `54ce8be101106e5292f7326f2872a5cc8efda25f0009e89fa41e6e26d79245b5`
  - MSI `Lumen-Windows-0.8.12.msi`: `575e731d4b330e38c7d322fb9087be6cba2c5a02ccae9eba9752fd8a7745f723`
- **NOT_RUN para o dono:** Quadro com Concluir e remarcar do Orbit, clima em dias, repositórios do GitHub numa lista, navegador próprio do Lumen. Não instalada por mim.

### Windows 0.8.11 — os lotes F, G e H e o inventário AP00

- [x] Pedido do dono em 2026-12-15: publicar e instalar a release Windows 0.8.11 com o que entrou na `main` depois da 0.8.10. Notas por PR: [windows-v0.8.11-notes.md](windows-v0.8.11-notes.md). Tag `windows-v0.8.11`.
- [x] Validações locais: `test-whats-new windows`, `tsc`, 1759 testes JS, `npm run lint`, `format:check`, `npm run build`, `npm run synthetic:build`, `cargo metadata --locked`, `cargo fmt --check`, `cargo clippy -D warnings` e `cargo test --lib` (2558 aprovados e 2 falhas de tempo do WhatsApp que passam isoladas).
- [x] PR #468 com checks verdes (windows, test, android, interop, relay, relay-e2e), merge `34a73334`. [Workflow da tag](https://github.com/playertwo1/lumen/actions/runs/49503916821) verde, com build, attestation e publish; `windows-latest` atualizado. Hashes conferidos com `sha256sum -c SHA256SUMS`; `gh attestation verify` do instalador com saída 0. Defender não rodado.
  - EXE `Lumen-Windows-0.8.11-setup.exe` (23570894 bytes): `8ebe232ddd71b82236e8d62ba810f73ffcc4fc07c377f86708b4abef6b00bfbf`
  - MSI `Lumen-Windows-0.8.11.msi` (28561408 bytes): `4475a1ef00616478460d01adda8c34d19aa8d0854853111b145a163771d5178d`
- [x] Instalada em 2026-12-15 no PC do dono, por cima da 0.8.9, em modo silencioso; o processo `lumen` abriu na 0.8.11. Nenhuma tela foi usada.
- **NOT_RUN para o dono:** primeiros passos, paleta de comandos, triagem e lote de tarefas, desfazer e backup do ditado, erro inline do chat e a pausa durante uma ação. Nenhum teste real desta versão foi feito.

### Windows 0.8.10 — o lote E e a ilha em qualquer borda

- [x] Pedido do dono em 2026-12-14: publicar a release Windows 0.8.10 com o que entrou na `main` depois da 0.8.9. Notas por PR: [windows-v0.8.10-notes.md](windows-v0.8.10-notes.md). Tag `windows-v0.8.10`.
- [x] Integração pelo PR #419 (versão, CHANGELOG, README, notas e What's new; merge `9a214577`). A tag leva o lote E (#416: PRs #410 a #414) e a #417 (ilha grudada em qualquer borda e canto).
- [x] Validações locais da release: `test-whats-new windows`, `tsc`, 1728 testes JS, `npm run lint`, `format:check` e `cargo metadata --locked`. O lote E e a #417 já tinham passado, antes do merge, por `cargo fmt`, `cargo clippy -D warnings` e 2554 testes Rust (15 ignorados). Não rodados: `pre-commit-check.py --all-files` e os testes do hook e do host sintético.
- [x] Checks do PR #419 verdes (windows, test, android, interop, relay, relay-e2e); o job `windows` do workflow `Windows` no PR serviu de preflight.
- [x] [Workflow da tag `49360856297`](https://github.com/playertwo1/lumen/actions/runs/49360856297) (evento push em `windows-v0.8.10`) verde, com build e publish. `windows-latest` atualizado com os instaladores e o `SHA256SUMS` (mesmos hashes). Hashes conferidos com `sha256sum -c SHA256SUMS`; `gh attestation verify` aprovado nos dois instaladores; Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.8.10-setup.exe` (23529822 bytes): `0eec43116fd5fbe0ef3f93fc4b72bfa58ac24ad42629dbe183028284a3b3fad7`
  - MSI `Lumen-Windows-0.8.10.msi` (28504064 bytes): `0ce26a4dc9e1fd45dac34766afad90ebbf8dc49357c004bd0695535664b4aaab`
- [ ] **NOT_RUN:** validação real no PC do dono: ilha grudada embaixo, nas laterais e nos cantos (arrasto, painel grande abrindo a partir dela, multimonitor), pílula de ditado com falha da área de transferência, teste de microfone, falas proativas no horário local, gaveta de personas do Anotador e o visual do painel grande com os tokens novos.

### Windows 0.8.9 — as mudanças dos lotes A a D e a correção do WhatsApp

- [x] Pedido do dono em 2026-12-14: publicar a release Windows 0.8.9 com o que entrou na `main` depois da 0.8.8. Notas por PR: [windows-v0.8.9-notes.md](windows-v0.8.9-notes.md). Tag `windows-v0.8.9`.
- [x] Integração pelo PR #409 (versão, CHANGELOG, README, notas e What's new; merge `5048f090`). A tag leva os lotes #404, #406, #407 e #408 e a #405 (conversa do WhatsApp presa na última mensagem).
- [x] Validações locais: `test-whats-new windows`, `npm run lint`, `format:check`, `tsc`, 1718 testes JS, `build`, `synthetic:build`, `cargo fmt`, `cargo clippy -D warnings` e 2550 testes Rust (15 ignorados). Não rodados: `pre-commit-check.py --all-files` e os testes do hook e do host sintético.
- [x] Windows CI da `main` (`5362c568`) verde e checks do PR #409 verdes. Preflight do workflow `Windows` por `workflow_dispatch` na `main` ([run `49300193358`](https://github.com/playertwo1/lumen/actions/runs/49300193358)) verde.
- [x] [Workflow da tag `49307619916`](https://github.com/playertwo1/lumen/actions/runs/49307619916) (evento push em `windows-v0.8.9`) verde, com build e publish. Release publicada em 2026-12-14T14:40:34Z; `windows-latest` atualizado com os instaladores e o `SHA256SUMS`. Hashes conferidos com `sha256sum -c SHA256SUMS`; `gh attestation verify` aprovado nos dois instaladores; Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.8.9-setup.exe` (23522944 bytes): `db4d492d4895a361020b2166dea70bff94206173e603c4abd74954ea41f552fc`
  - MSI `Lumen-Windows-0.8.9.msi` (28491776 bytes): `4cf41add2f6058b6a8826d2f03894c81f695822380fbd807fdfc64a7ac065f41`
- [ ] **NOT_RUN:** validação real no PC do dono: acessibilidade (leitor de tela, anunciador ao vivo, foco nos diálogos e no Hub), ditado e captura de voz (árbitro de sessão, estabilização pós-colagem, retry, "ditar de novo"), proativo (ilha silenciosa, fila de avisos, entrega confirmada, rascunhos de WhatsApp), conversa do WhatsApp com rolagem, e-mail direto do Outlook pessoal e do Gmail, e o painel e o Hub com sinais de atenção e contadores.

### Windows 0.8.8 — as 90 mudanças integradas depois da 0.8.7

- [x] Pedido do dono em 2026-12-14: publicar uma nova release Windows (.exe) depois de mesclar as PRs pendentes na `main`. Notas por PR: [windows-v0.8.8-notes.md](windows-v0.8.8-notes.md). Tag `windows-v0.8.8`.
- [x] Integração pelo PR #372 (versão, CHANGELOG, README, notas e What's new; merge `bd290bd7`). A tag leva as 90 mudanças da `main` depois de `windows-v0.8.7`. As PRs abertas #269, #276, #278, #289, #338, #344, #351 e #362 não entram.
- [x] Validações locais: pre-commit `--all-files`, `test-whats-new windows`, `npm run lint`, `format:check`, `tsc`, 1639 testes JS, `build`, `synthetic:build`, `cargo fmt`, `cargo clippy -D warnings` e 2484 testes Rust (15 ignorados).
- [x] Windows CI da `main` (`c5966bb3`) verde e checks do PR #372 verdes. Preflight do workflow `Windows` por `workflow_dispatch` na `main` ([run `49223054120`](https://github.com/playertwo1/lumen/actions/runs/49223054120)) verde.
- [x] [Workflow da tag `49227459478`](https://github.com/playertwo1/lumen/actions/runs/49227459478) (evento push em `windows-v0.8.8`) verde, com build e publish. Release publicada em 2026-12-14T06:53:19Z; `windows-latest` atualizado com os instaladores 0.8.8 e o `SHA256SUMS`. Hashes conferidos com o `SHA256SUMS`; `gh attestation verify` aprovado nos dois instaladores; Defender (assinaturas `1.465.81.0`) sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.8.8-setup.exe` (23473145 bytes): `ffb7f7cac16fcc7bd78b6205916a99dee0679b69894898cdb19f872b3a797cf5`
  - MSI `Lumen-Windows-0.8.8.msi` (28438528 bytes): `2e3fa0a587dd7a489592582ad327a00e9c0b337638a2640dd6864ccf86460804`
- [ ] **NOT_RUN:** validação real no PC do dono: ditado e colagem (microfone, voz, "OK Lumen", Ctrl+Alt+V, devolução de foco, janela elevada, restauração da área de transferência), UI Automation (menu aberto), leitor de tela e foco visível (WCAG), atalhos novos da paleta de comandos e do Meu dia/Quadro, e-mail Gmail/Outlook com contas reais, zoom do WebView2, 0% de CPU e suspensão/retomada no notebook, e o proativo com a política única (pausa automática, silêncio, entrega e rotinas).

### Windows 0.8.7 — Codex sem travar e as PRs integradas depois da 0.8.6

- [x] Pedido do dono em 2026-12-13: corrigir o Lumen travando o Codex e publicar; depois, publicar a release com tudo o que está na `main`. Notas por PR: [windows-v0.8.7-notes.md](windows-v0.8.7-notes.md). Tag `windows-v0.8.7`.
- [x] Integração pelo PR #300 (correção, merge `72eefe31`) e pelo PR #301 (notas, merge `081aee98`). A tag leva também as 48 PRs integradas na `main` depois da 0.8.6.
- [x] Validações locais: pre-commit, `tsc`, 1345 testes JS, 2181 testes Rust (15 ignorados), testes do `coucou-hook`, `cargo fmt`, `cargo clippy -D warnings` e `test-whats-new`.
- [x] Checks verdes dos PRs #300 e #301.
- [x] O primeiro build da tag (run `49139031837`) foi cancelado antes de publicar, porque a tag levava as 48 PRs ainda sem notas. A tag foi recriada no merge do #301 (`081aee98`).
- [x] [Workflow da tag `49141480516`](https://github.com/playertwo1/lumen/actions/runs/49141480516) (evento push em `windows-v0.8.7`) verde, com build e publish. Release publicada em 2026-12-13T18:12:23Z; `windows-latest` com os instaladores 0.8.7 e o `SHA256SUMS`. Hashes conferidos com o `SHA256SUMS`; `gh attestation verify` aprovado nos dois instaladores; Defender (assinaturas `1.465.72.0`) sem ameaças.
  - EXE `Lumen-Windows-0.8.7-setup.exe` (23282644 bytes): `f9f23a440d5358674041feeef8b1278ee520e5537bdfd392f3a5d787ebb62cfe`
  - MSI `Lumen-Windows-0.8.7.msi` (28180480 bytes): `64a6332adaef1b101be179df9e39d316c3c5c081227ed9385ea020a92ea5fd66`
- [ ] **NOT_RUN:** validação real no PC do dono: o Codex com o Lumen aberto não para mais nas chamadas MCP; as 48 PRs no uso real.

### Windows 0.8.6 — integração das PRs #167–#217

- [x] Pedido do dono em 2026-12-12: auditar e integrar as PRs abertas de `playertwo1/lumen`, gerar o `.exe` e publicar a release. Plano único: [spec e ordem da integração UI](../../superpowers/specs/2026-12-12-integracao-ui-acessibilidade-painel.md) e [plano de execução](../../superpowers/plans/2026-12-12-integracao-ui-acessibilidade-painel.md). Notas completas por PR: [windows-v0.8.6-notes.md](windows-v0.8.6-notes.md). Versão assumida pelo padrão: `windows-v0.8.6`.
- [x] Integração pelo PR #218 (merge `fa0f3917`), que leva os commits das 50 PRs; todas ficaram como mescladas e não restou PR aberta. Tag `windows-v0.8.6`. Cada lote passou por auditoria antes do merge (CI, UI e Rust); as correções da auditoria entraram no PR de integração.
- [x] Validações locais: `tsc` limpo, 1345 testes JS, 2180 testes Rust (15 ignorados) e 58 do `coucou-hook`, `cargo fmt --check`, `cargo clippy -D warnings`, builds Windows e sintético, relays e pre-commit.
- [x] Checks do PR #218 verdes no escopo: Windows CI, Phone link (`windows`, `interop`, `relay-e2e`), relays e build Mac. Única falha: `PillsTest` do app Android, fora do Lumen Windows e já vermelho na `main` antes da integração.
- [x] [Workflow da tag `49027255250`](https://github.com/playertwo1/lumen/actions/runs/49027255250) verde (build e publish). Release publicada em 2026-12-12T21:46:34Z; `windows-latest` atualizado com `SHA256SUMS`. Hashes dos baixados conferem com o `SHA256SUMS`; `gh attestation verify` aprovado nos dois instaladores; Defender (assinaturas `1.465.60.0`) sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.8.6-setup.exe` (23150041 bytes): `2911295ca8e8418e7c4d8364df58104043dce1eb639bdc3587962dc3065a7043`
  - MSI `Lumen-Windows-0.8.6.msi` (28016640 bytes): `a80b75e474a69950d0e16e9865e9b82a78cdcd15415dcca7fd55095f22bb68ad`
- [ ] **NOT_RUN:** validação real das mudanças no computador do dono e instalação no PC; testes do app Android original não fazem parte do Lumen Windows e ficam relatados à parte.

### Windows 0.8.5 — Lumen proativo, e-mail nativo e ilha grande

- [x] Pedido do dono em 2026-12-12: implementar e fechar todos os PRs abertos, publicar a release com o `.exe`, documentar as novidades no README e instalar no PC. Conteúdo: Lumen proativo (#147, #149 a #152, #162 a #164), chat (#146, #165), e-mail nativo Outlook e Gmail (#155, #158, #159), ilha grande (#153, #156, #160) e a correção do painel GitHub pelo `gh` (#157). Cada PR passou por revisão de subagente e auditoria antes do merge; as correções da revisão entraram nos próprios PRs. Release pelo PR #166 (merge `81375d42`); tag `windows-v0.8.5`.
- [x] Validações locais: `tsc` limpo, 1236 testes JS, 2126 testes Rust (15 ignorados), `npm run build` e What's new.
- [x] Preflight: [workflow `48967579009`](https://github.com/playertwo1/lumen/actions/runs/48967579009) verde; Defender (assinaturas `1.465.53.0`) sem ameaças nos três artefatos. Checks do PR verdes.
- [x] [Workflow da tag `48970222729`](https://github.com/playertwo1/lumen/actions/runs/48970222729) verde. Release publicada em 2026-12-12T12:04:02Z; `windows-latest` atualizado. SHA-256 dos finais baixados igual aos digests do GitHub; Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.8.5-setup.exe` (23050471 bytes): `a23204b36872adc18baa81dc7f33ec530d97806a4cebb5bb91c9ef584ab98f9b`
  - MSI `Lumen-Windows-0.8.5.msi` (27901952 bytes): `eabcda4680165cf22dbb2497d3675f5e1cb74a8a794b34568b82605e1c649e1e`
- [x] Instalada no PC do dono por cima da 0.8.4 (NSIS silencioso, saída 0; `lumen.exe` 0.8.5 aberto depois).
- [ ] **NOT_RUN:** bom dia, cutucadas, fechar o dia e voz no uso real; checagem com IA gastando a assinatura dentro do teto; login real do Outlook pessoal e do Gmail (o Gmail pede `gmail.modify`, que inclui envio; a trava no código impede enviar); chat e Quadro na ilha grande; não perturbe do WhatsApp; seletor de pasta do agente.

### Windows 0.8.4 — delegar ao Antigravity e margem das contas agy

- [x] Pedido do dono em 2026-12-11: aproveitar só o Antigravity da branch `wip/j11-4-antigravity-delegar`, ler as 3 contas agy pelo OpenUsage e soltar a 0.8.4. Conteúdo: J11.7 (`delegar_codigo` abre o Antigravity quando pedido; quadro liga a sessão e leva a Feito pelo hook) e J11.8 (o cartão mostra a margem das 3 contas pela cota do OpenUsage; o `agy` abre na conta logada). Release pelo PR #148 (merge `4b159c96`); tag `windows-v0.8.4`.
- [x] Teste real na investigação: `agy usage` com `GEMINI_HOME` ou `HOME` apontando para as pastas de cada conta no T3 sempre devolve a conta logada; por isso o Lumen não promete abrir em outra conta.
- [x] Validações locais: `tsc` limpo, 1172 testes JS, 2068 testes Rust (15 ignorados) e What's new. Dois testes do painel dependiam do fuso (o CI roda em UTC) e foram corrigidos no PR.
- [x] Preflight: [workflow `48911129962`](https://github.com/playertwo1/lumen/actions/runs/48911129962) verde; Defender sem ameaças. Checks do PR verdes.
- [x] [Workflow da tag `48913599034`](https://github.com/playertwo1/lumen/actions/runs/48913599034) verde. Release publicada em 2026-12-12T02:00:38Z. SHA-256 dos finais baixados igual aos digests do GitHub; Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.8.4-setup.exe` (22978523 bytes): `c6d0156067c9d51ffc2867d07a5ff93ba9c2c00d98a0eb5117d1569fe05e5763`
  - MSI `Lumen-Windows-0.8.4.msi` (27803648 bytes): `b067b1060d5be6788e8d0dcc8c84a9f94589b14c2cef4071e1f35be7693c1432`
- [x] Instalada no PC do dono por cima da 0.8.3 (NSIS silencioso, saída 0).
- [ ] **NOT_RUN:** delegar ao Antigravity pelo chat do Lumen (cartão com as 3 margens iguais às do app do OpenUsage, `agy` abrindo na pasta certa com o pedido idêntico, cartão indo a Feito).

### Windows 0.8.3 — agent-desktop 1.4.1 embutido e ilha como assistente

- [x] Pedido do dono em 2026-12-11: levar a versão mais nova do agent-desktop junto com o Lumen, testar de verdade, instalar no PC e publicar. Conteúdo: agent-desktop 1.4.1 (Apache-2.0) no instalador, baixado por `windows/scripts/fetch-agent-desktop.ps1` com SHA-256 fixado, e o Controle do PC usando primeiro a cópia ao lado do Lumen; PR #142 (ilha como assistente). Release pelo PR #143 (merge `477a4a2f`); tag `windows-v0.8.3`.
- [x] Validações locais: `tsc` limpo, 1172 testes JS, 2034 testes Rust (15 ignorados) e What's new. Checks do PR (`build` e `test`) verdes.
- [x] Preflight: [workflow `48893190053`](https://github.com/playertwo1/lumen/actions/runs/48893190053) verde; o setup traz `agent-desktop.exe` (4483584 bytes) e `licenses/agent-desktop-LICENSE.txt`; Defender sem ameaças.
- [x] [Workflow da tag `48897358967`](https://github.com/playertwo1/lumen/actions/runs/48897358967) verde. Release publicada em 2026-12-11T23:49:01Z. SHA-256 dos finais baixados igual aos digests do GitHub; Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.8.3-setup.exe` (22973440 bytes): `a0fd30d8b5a3e1455bcc1b85d3c8cbd64bef2cf8574bb66781952559a4e17151`
  - MSI `Lumen-Windows-0.8.3.msi` (27795456 bytes): `b9c974c611889abe4ec0641a864400e17e99997a78c5baf97676fb8414bc74de`
- [x] Instalada no PC do dono por cima da 0.7.60 (NSIS silencioso, saída 0); o `agent-desktop.exe` instalado responde 1.4.1.
- [x] Teste real com o agent-desktop embutido, numa janela de teste descartável: `list-windows` e `snapshot` acham a janela, o campo e o botão; `set-value` com acentos entregue e verificado, com o texto idêntico lido de volta; `click` no botão muda o título da janela.
- [ ] **NOT_RUN:** o Controle do PC pedido pelo chat do Lumen (o modelo escolhendo a ação e o cartão de clique) com a cópia embutida; a aba Meu dia e "Criar tarefa" da ilha no uso real.

### Windows 0.8.1 — ditado PT-BR inspirado na Arara 0.7.0

- [x] Pedido do dono em 2026-12-11: fazer as PRs abertas e as specs que pedem, gerar um exe versionado e publicar a release no GitHub. Conteúdo: PR #112 (mutex envenenado), PR #113 (badge do README), PR #132 (spec) e as fases 1 a 5 da [spec](../../superpowers/specs/2026-12-10-arara-070-ditado-pt-br.md): gravações baixas, frases-atalho exatas, downloads que retomam, tecla de cancelar e clipboard, e o [estudo de CPU/GPU](../../superpowers/specs/2026-12-11-ditado-cpu-gpu-estudo.md). Release pelo PR #133 (merge `320d3928`); tag `windows-v0.8.1`.
- [x] Validações locais: `tsc` limpo, 1139 testes JS, build, 2018 testes Rust (15 ignorados) e What's new.
- [x] Preflight: [workflow `48781671289`](https://github.com/playertwo1/lumen/actions/runs/48781671289) verde; Defender sem ameaças. Checks do PR (`build` e `test`) verdes.
- [x] [Workflow da tag `48785540323`](https://github.com/playertwo1/lumen/actions/runs/48785540323) verde. Release publicada em 2026-12-11T13:08:34Z. SHA-256 dos finais baixados igual aos digests do GitHub; `windows-latest` atualizado; Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.8.1-setup.exe` (21379450 bytes): `5cd5ad2f1ffe027d6579cb009d96b2515f4b459a21bf4c231d8d13f768e2dc50`
  - MSI `Lumen-Windows-0.8.1.msi` (25710592 bytes): `f14b7e19ebc3d81238194dd471d812a979241c4d29353dbfb33319c2307f68dc`
- [ ] **NOT_RUN:** instalar a 0.8.1 no PC do dono; A/B de 30 trechos PT-BR (WER e latência) antes de ligar "Melhorar gravações baixas" por padrão; colagem real (D01–D03), Alt+Tab/AltGr e tecla de cancelar no teclado real (D04, P02); clipboard real com imagem/arquivo (P03); frase-atalho exata ditada de verdade (S01, S02); download real de modelo interrompido e retomado (M01–M03); estudo de CPU/GPU no Galaxy Book.

### Windows 0.8.0 — restauração de backup, navegador e ponte do Orbit

- [x] Pedido do dono em 2026-12-10: integrar as duas correções auditadas e publicar como 0.8. Conteúdo: `49f27c5c` (porta do navegador fechada não abre um Chrome do Agent Browser), `68028263` e `274b511d` (restauração de backup com rollback) e PR #127 (ponte do Orbit). Release pelo PR #130 (merge `1e6ebd6d`); tag `windows-v0.8.0`.
- [x] Auditoria independente com PASS nas três correções.
- [x] Validações locais: `tsc` limpo, 1134 testes JS, build, 1976 testes Rust (15 ignorados) e What's new.
- [x] Preflight: [workflow `48612273386`](https://github.com/playertwo1/lumen/actions/runs/48612273386) verde, com upgrade sintético MSI/NSIS; Defender sem ameaças. O check macOS do PR não rodou (o GitHub não alocou runner).
- [x] [Workflow da tag `48618588325`](https://github.com/playertwo1/lumen/actions/runs/48618588325) verde. Release publicada em 2026-12-10T18:56:53Z. SHA-256 dos finais baixados igual aos digests do GitHub e ao `windows-latest`; Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.8.0-setup.exe` (21362486 bytes): `106d4538e2a37b6331a58228e3a486c39a1300a833521e3ae2474dee40264301`
  - MSI `Lumen-Windows-0.8.0.msi` (25690112 bytes): `90fa03b3206776ff1af60f4cc1b0a8bc6cf849927f306da71f6b2c36f810b1ca`
- [ ] **NOT_RUN:** interface (GUI) da 0.8.0; instalar no PC do dono; restaurar um backup real; navegador real pelo app; ponte do Orbit com a placa.

### Windows 0.7.63 — fusos do Brasil nas tarefas

- [x] Pedido do dono em 2026-12-10: integrar a PR #111 e publicar pelo fluxo normal, incluindo mover o `windows-latest`. Conteúdo: PR #111 (os 16 fusos do Brasil nas tarefas). Release pelo PR #128 (merge `f7c6ea05`); tag `windows-v0.7.63`.
- [x] Validações locais: `tsc` limpo, 1134 testes JS, build, 1971 testes Rust (15 ignorados) e What's new.
- [x] Preflight: [workflow `48558078436`](https://github.com/playertwo1/lumen/actions/runs/48558078436) verde, com upgrade sintético MSI/NSIS; Defender sem ameaças.
- [x] [Workflow da tag `48570694086`](https://github.com/playertwo1/lumen/actions/runs/48570694086) verde. Release publicada em 2026-12-10T15:01:50Z. SHA-256 dos finais baixados igual aos digests do GitHub e ao `windows-latest`; Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.7.63-setup.exe` (21360447 bytes): `33d047f43cfe32c57c06f6661c4657221017b8f5bbf916b8808464440fdf162f`
  - MSI `Lumen-Windows-0.7.63.msi` (25686016 bytes): `2118337800126823d9c41f2003a07612e6222cee50724074d92144abc2f75da6`
- [ ] **NOT_RUN:** instalar a 0.7.63 no PC do dono; conferir no uso real o horário de uma tarefa em fuso diferente de São Paulo.

### Windows 0.7.62 — áudios do WhatsApp e barra lateral por função

- [x] Pedido do dono em 2026-12-09: ouvir os áudios recebidos no WhatsApp, reorganizar a barra lateral e "pode lançar a 0.7.62". Conteúdo: PR #123 (aba Conversas com áudio e foto), PR #124 (navegação web), ponte do Orbit com a placa, [barra lateral](../../superpowers/specs/2026-12-09-barra-lateral.md) com grupos que abrem e fecham, telas dos Ajustes sem esperar o Orca e textos do Mac removidos. Release pelo PR #125 (merge `b0a49ed0`); tag `windows-v0.7.62`.
- [x] Validações locais: `tsc` limpo, 1134 testes JS, build, 1970 testes Rust e What's new.
- [x] Preflight: [workflow `48438777658`](https://github.com/playertwo1/lumen/actions/runs/48438777658) verde, com upgrade sintético MSI/NSIS; Defender sem ameaças. A primeira tentativa (`48437548547`) falhou num teste do painel com data fixa, corrigido antes.
- [x] [Workflow da tag `48440929686`](https://github.com/playertwo1/lumen/actions/runs/48440929686) verde. Release publicada em 2026-12-10T00:52:04Z. SHA-256 dos finais baixados igual aos digests do GitHub e ao `windows-latest`; Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.7.62-setup.exe` (21359830 bytes): `0725118c0014937dd83338d3fe74f3893e3c79db2a51f289c36677ed1b5b57dd`
  - MSI `Lumen-Windows-0.7.62.msi` (25686016 bytes): `28183a745e9c968251487a4f65fdd8e11b375e281a5d60547c7f22aa73e69607`
- [x] Instalada no PC do dono pelo setup silencioso (0.7.61 → 0.7.62); app reaberto na 0.7.62.
- [ ] **NOT_RUN:** ouvir um áudio recebido no painel; usar a barra lateral nova; ponte do Orbit com a placa fora de casa.

### Windows 0.7.55 — a ilha mostra quem trabalha

- [x] Pedido do dono em 2026-12-07: "a ilha mostra quem trabalha". Conteúdo: PR #89 (a ilha passa o foco para o agente que começa um pedido ou abre uma sessão; não troca com a ilha aberta, com cartão na tela nem tirando o foco de outro agente ocupado). Release pelo PR #90 (merge `82400e5c`); tag `windows-v0.7.55`.
- [x] Preflight: [workflow `47868239113`](https://github.com/playertwo1/lumen/actions/runs/47868239113) verde.
- [x] Validações locais: `tsc` limpo e 971 testes JS passando.
- [x] [Workflow da tag `47872575042`](https://github.com/playertwo1/lumen/actions/runs/47872575042) verde. Release publicada em 2026-12-07T17:16:49Z. SHA-256 dos finais baixados igual aos digests do GitHub; Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.7.55-setup.exe` (21020824 bytes): `87ab0d82b05268e0ca55f54916d28149dfc5cc9a8adf06b770500a40283f5ed6`
  - MSI `Lumen-Windows-0.7.55.msi` (25214976 bytes): `ca97d3d705d912b8c3ce59e3dc721c063bc51dc86a4a86d017675400ad617c6e`
- [x] Instalada no PC do dono pelo setup silencioso (0.7.54 → 0.7.55); app reaberto na 0.7.55.
- [ ] **NOT_RUN:** ver no uso real a ilha trocar para o agente (Antigravity pelo terminal, pelo T3 e pelo app) e conferir que ela não rouba o foco de outro agente ocupado.

### Windows 0.7.54 — J11.4 (sessão delegada no quadro) e painel com as não lidas

- [x] Pedido do dono em 2026-12-07: o painel grande mostrar as mensagens do WhatsApp e os e-mails. Conteúdo: PRs #82 (J11.4, sessão delegada no quadro) e #83 (o painel lista as conversas e os e-mails não lidos que a pílula conta). Release pelo PR #85 (merge `7726de9a`); tag `windows-v0.7.54`.
- [x] Preflight: [workflow `47862058573`](https://github.com/playertwo1/lumen/actions/runs/47862058573) verde.
- [x] Validações conforme a PR #85: 965 testes JS e 1768 testes Rust.
- [x] [Workflow da tag `47867679674`](https://github.com/playertwo1/lumen/actions/runs/47867679674) verde. Release publicada em 2026-12-07T16:52:47Z. SHA-256 conferidos; Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.7.54-setup.exe` (21019259 bytes): `f641c7e1561e4207e7de89e9f44f9296fee0ae5a27f8fd47c4b08d2263f72628`
  - MSI `Lumen-Windows-0.7.54.msi` (25214976 bytes): `10515f4d8d4984c440a815e3cd979226ca7b3e1a399fd785160e22dfda307318`
- [x] Teste real do dono na 0.7.54: os e-mails apareceram, mas sem o botão Excluir; a aba Conversas ficou vazia (a ponte do WhatsApp estava parada e o painel só listava não lidas com a ligação conectada) e não dava para responder. Corrigido na PR #91 (já na `main`), que vai para a 0.7.56.
- [ ] **NOT_RUN:** conferir na release que levar a #91 (0.7.56) que as conversas aparecem, que dá para responder pelo painel e que o Excluir aparece nos e-mails não lidos.

### Windows 0.7.53 — J16 (navegação web), J17 (conferência) e remoção da placa ESP32

- [x] Pedido do dono em 2026-12-07: "Release 0.7.53: publica a J16 (navegação web) e os testes da J17", depois de pedir a remoção da placa ESP32 (Bento). Conteúdo: PRs #75 e #76 (J16), #78 (J17, só testes e documentação) e #79 (remoção da placa); a #77 só tem documentação. Release pelo PR #80 (merge `f33f75a3`); tag `windows-v0.7.53`.
- [x] Preflight: [workflow `47761467326`](https://github.com/playertwo1/lumen/actions/runs/47761467326) verde, com testes, build e upgrade sintético MSI/NSIS; Defender sem ameaças nos instaladores do preflight.
- [x] Validações locais na branch da release: `test-whats-new` ok (3 itens pt-BR), `tsc` limpo, `npm test` 962 passaram/0 falharam, `gen-strings` em dia, `npm run build` ok, `cargo test --lib` 1756 passaram/0 falharam/15 ignorados (menos testes que na 0.7.52 porque os da placa saíram com o código dela).
- [x] [Workflow da tag `47765168931`](https://github.com/playertwo1/lumen/actions/runs/47765168931) verde. Release publicada em 2026-12-07T06:57:02Z; `windows-latest` atualizado com os mesmos digests. SHA-256 dos finais baixados igual aos digests do GitHub; Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.7.53-setup.exe` (21016221 bytes): `4cd7fc430130587473888fadc33875bdeb4e2b3fbf0c04648c57b03ff5b86a52`
  - MSI `Lumen-Windows-0.7.53.msi` (25206784 bytes): `41a2819a657062eba20048b4ac2b9ca115edf43ea62f6d42cdc1ea346e221582`
- [x] Limpeza local da placa no PC do dono, feita à mão em 2026-12-07: 6 senhas `esp32-*` apagadas do Credential Manager; hook `--esp32-codex-permission` e servidor MCP `lumen_placa` removidos de `~/.codex` (backups `*.antes-remover-placa-20261207014829.bak`). `~/.claude` e `~/.gemini` não tinham nada da placa.
- [ ] **NOT_RUN:** o teste real do dono:
  - CP16: os 5 fluxos e a página maliciosa local do [plano da J16](../../superpowers/plans/2026-12-06-j16-web.md), com o Agent Browser 0.42 instalado;
  - CP17: o roteiro no fim de [J17-release.md](../etapas/ajudante/J17-release.md) (CPU e RAM com a ilha escondida, queda forçada, instalação limpa, atualização e desinstalação, revisão de licenças);
  - conferir, depois de atualizar, que a página da placa sumiu e que as opções `esp32*` saíram do `settings.json`.

  O formato das respostas do Agent Browser veio só da documentação dele.

### Windows 0.7.52 — J15 (controle do PC)

- [x] Pedido do dono em 2026-12-06: "Faça a release depois avance o j16". Conteúdo: PRs #72 e #73 (J15); a #71 só tem documentação. Release pelo PR #74 (merge `72a43415`); tag `windows-v0.7.52`. A J16 (PRs #75 e #76) entrou na `main` depois da tag e não está nesta versão.
- [x] Preflight: [workflow `47729161617`](https://github.com/playertwo1/lumen/actions/runs/47729161617) verde, com testes, build e upgrade sintético MSI/NSIS; Defender sem ameaças nos instaladores do preflight.
- [x] Validações locais na branch da release: `test-whats-new` ok (3 itens pt-BR), `tsc` limpo, `npm test` 962 passaram/0 falharam, `gen-strings` em dia, `npm run build` ok, `cargo test --lib` 1759 passaram/0 falharam/15 ignorados.
- [x] [Workflow da tag `47732310587`](https://github.com/playertwo1/lumen/actions/runs/47732310587) verde. Release publicada em 2026-12-07T02:22:55Z; `windows-latest` atualizado com os mesmos digests. SHA-256 dos finais baixados igual aos digests do GitHub; Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.7.52-setup.exe` (21211483 bytes): `f2ee7bf8c8aea98c8d4b52cb7d4dc255c361fcbaee268909f81fef190d16ce7b`
  - MSI `Lumen-Windows-0.7.52.msi` (25481216 bytes): `ae2c403e6cc0bc09cc97eeb5d91b0d5fff39c9d89344a416483b5af243707f4c`
- [ ] **NOT_RUN:** CP15, o teste real do dono:
  - ligar "Pode controlar este PC" e autorizar o Bloco de Notas e a Calculadora;
  - rodar os 5 cenários do [plano da J15](../../superpowers/plans/2026-12-06-j15-computer-use.md);
  - conferir as recusas de senha, UAC e janela de administrador.

  O formato das respostas do Agent Desktop veio só da documentação dele.

### Windows 0.7.51 — J14 (voz nas ferramentas)

- [x] Pedido do dono em 2026-12-06: "Release 0.7.51". Conteúdo: PR #66 (J14). A #68 só mexe em testes, e a #67 e a #69 são só documentação. Release pelo PR #70 (merge `109e55fe`); tag `windows-v0.7.51`.
- [x] Preflight: [workflow `47710224016`](https://github.com/playertwo1/lumen/actions/runs/47710224016) verde, com testes, build e upgrade sintético MSI/NSIS; Defender sem ameaças nos instaladores do preflight.
- [x] Validações locais na branch da release: `test-whats-new` ok (3 itens pt-BR), `tsc` limpo, `npm test` 957 passaram/0 falharam, `gen-strings` em dia, `npm run build` ok, `cargo test --lib` 1687 passaram/0 falharam/15 ignorados.
- [x] [Workflow da tag `47712870335`](https://github.com/playertwo1/lumen/actions/runs/47712870335) verde. Release publicada em 2026-12-06T23:19:38Z; `windows-latest` atualizado com os mesmos digests. SHA-256 dos finais baixados igual aos digests do GitHub; Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.7.51-setup.exe` (21171920 bytes): `af707b88bc2ec94faa17d965ab8c7685cca30fd43db0c4e66c9de07688176afb`
  - MSI `Lumen-Windows-0.7.51.msi` (25427968 bytes): `3118e31c93e8de6e4cd04ef67b2ce96aade84bef770d041f3648c1601b848fc4`
- [ ] **NOT_RUN:** CP14, o teste real do dono:
  - ligar "Pedidos falados usam o chat" e pedir "volume vinte por cento" por voz;
  - pedir por voz uma ação de risco médio e conferir que dizer "sim" não aprova;
  - testar o Parar e o Ctrl+Alt+V durante a fala;
  - conferir o ponto vermelho do microfone;
  - falar as 20 frases da J14.4 e aprovar a taxa de 90%.

### Windows 0.7.50 — J11 (delegar código) e J12 (ajudantes de repositório)

- [x] Pedido do dono em 2026-12-06: "Faça o exe release". Conteúdo: PRs #56 (J11), #58, #59, #60, #61 e #64 (J12); a #62 (avaliação de memória) só tem documentação e a #63 só mexe em testes. Release pelo PR #65 (merge `a0d45d6a`); tag `windows-v0.7.50`. A J14 (PR #66) entrou na `main` depois da tag e não está nesta versão.
- [x] Preflight: [workflow `47698106514`](https://github.com/playertwo1/lumen/actions/runs/47698106514) verde, com os testes Rust e o upgrade sintético MSI/NSIS; Defender sem ameaças nos instaladores do preflight.
- [x] Validações locais na branch da release: `test-whats-new` ok (4 itens pt-BR), `tsc` limpo, `npm test` 957 passaram/0 falharam, `gen-strings` em dia, `npm run build` ok. No `cargo test --lib`, 1678 passaram e 1 falhou: o teste `esp32_bridge::mqtt` com a máquina carregada. Ele passou quando rodou sozinho e no CI, e foi consertado depois no PR #68 (suíte completa com 0 falhas).
- [x] [Workflow da tag `47701026342`](https://github.com/playertwo1/lumen/actions/runs/47701026342) verde. Release publicada em 2026-12-06T21:17:13Z; `windows-latest` atualizado com os mesmos digests. SHA-256 dos finais baixados igual aos digests do GitHub; Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.7.50-setup.exe` (21166904 bytes): `8f901aa73f48c9ae844fe922ad13208407ced48406a9d2bc38384b8275e3c6e6`
  - MSI `Lumen-Windows-0.7.50.msi` (25419776 bytes): `2bfc2db3711884bf1434f3decff1aa0a81be40c1c668d9498c773254af31015a`
- [ ] **NOT_RUN:**
  - CP11: pedir pelo chat a delegação de código ao Claude Code e ao Codex, e conferir a escolha do `auto`.
  - CP12: ligar um ajudante num repositório de teste, publicar um comentário real com o clique, testar o Autônomo e abrir um PR em rascunho pelo cartão Correção de CI. Para isso o token `github-pr-token` precisa de Pull requests e Contents com leitura e escrita.
  - POST real da J12.0.

### Windows 0.7.49 — J10 (tarefas pelo chat), J10b (contexto da tela) e correções

- [x] Pedido do dono em 2026-12-06: publicar a J10, a J10b, os PRs #35 e #51 e a correção da pílula do ditado (`a6152c7e`, que entrou na `main` sem PR, por outra sessão). Release pelo PR #55 (merge `cd3ba08d`); tag `windows-v0.7.49`.
- [x] Preflight: [workflow `47643988542`](https://github.com/playertwo1/lumen/actions/runs/47643988542) verde; upgrade sintético MSI/NSIS passou; Defender sem ameaças.
- [x] Validações locais na branch da release: `test-whats-new` ok (4 itens pt-BR), `tsc` limpo, `npm test` 947 passaram/0 falharam, `gen-strings` em dia, `npm run build` ok, `cargo test --lib` 1524 passaram/0 falharam/15 ignorados. CI do PR #55: build e test verdes.
- [x] [Workflow da tag `47649722102`](https://github.com/playertwo1/lumen/actions/runs/47649722102) verde. Release publicada em 2026-12-06T12:52Z; `windows-latest` atualizado (`Lumen-Windows-setup.exe` e `Lumen-Windows.msi`). SHA-256 dos finais baixados igual aos digests do GitHub; Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.7.49-setup.exe` (21077049 bytes): `2d389b9fae6535ddea9bcd8e2e73f75389cf0c7d516e8922da296683b205cd69`
  - MSI `Lumen-Windows-0.7.49.msi` (25292800 bytes): `ad3c4eed0c5e098b23c99fc96f01d9a3cd76aecb4794b4d01c67ee86eb2049bf`
- [x] Observação: o Ctrl+Alt+F nasce ligado desde a Fase 1.5; o doc da J10b dizia o contrário.
- [x] A J11 está em PR próprio (#56), sem merge e fora desta release.
- [ ] **NOT_RUN:** CP10 (roteiro em [J10](../etapas/ajudante/J10-tarefas-chat.md)); CP10b (Ctrl+Alt+F num navegador, em outro app e na área de trabalho; recorte real perguntado a cada cérebro, inclusive se o Claude Code lê o PNG); Alt esquerdo no Bloco de Notas; Desfazer da limpeza do e-mail depois de uma interrupção (PR #35); pílula do ditado com o microfone demorando a fechar.

### Windows 0.7.48 — ilha grande, personagens novos e J9 (resumo, vigias, rotinas e guardas)

- [x] Pedido do dono em 2026-12-05: publicar a 0.7.48 com a ilha grande, os personagens novos e a J9. Conteúdo: PRs #42 (limite do GitHub no atualizador e QR no Hub), #33 (personagens novos e ações ociosas), #43 e #46 (ilha grande: a própria ilha cresce, com as abas Conversas, E-mails e Agentes), #48 (corrida ao reabrir a ilha grande), #44 e #45 (J9: resumo do dia, vigias, rotinas e guardas) e #47 (notas). Tag `windows-v0.7.48` em `c7980f2b` (`main`).
- [x] Primeira tentativa cancelada pelo dono antes de sair: a tag estava em `777e2a5d` e o painel abria numa janela separada. A tag foi apagada e recriada em `c7980f2b`, já com a ilha grande e a correção de reabrir (#48).
- [x] Preflight: [workflow `47592455003`](https://github.com/playertwo1/lumen/actions/runs/47592455003) verde; Defender sem ameaças nos instaladores do preflight.
- [x] [Workflow da tag `47594030072`](https://github.com/playertwo1/lumen/actions/runs/47594030072) verde. Release "Lumen para Windows 0.7.48" publicada em 2026-12-06T01:53:28Z; `windows-latest` aponta para os mesmos digests. SHA-256 conferido com os digests do GitHub e com o download; Defender sem ameaças nos instaladores publicados. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.7.48-setup.exe`: `caf901a2e5ea055759610cc7383d43c275d212deb8628e37f27bfa52978aa751`
  - MSI `Lumen-Windows-0.7.48.msi`: `8e402ac9beba68e44c9192d9430fcac87679e0f52c99a65e199b113ec1d77f76`
- [x] Instalada no PC do dono antes da publicação, a partir de um build local de `c7980f2b` (Defender sem ameaças); a validação real continua pendente.
- [x] Os testes de CI do Linux foram desligados no GitHub pelo dono (workflow `disabled_manually`); não contam como verificação desta release.
- [ ] **NOT_RUN:** teste real da ilha grande (abrir, reabrir em menos de 600 ms, abas Conversas/E-mails/Agentes) e dos personagens novos; CP9 da J9 (resumo do dia por 3 dias, CI com `gh` logado, CPU com 3 vigias, rotina real com horário, cliques de risco alto, prazo de 120 s com modelo real). A J9 começou antes do CP8 por decisão do dono; a J8 segue aberta.

### Windows 0.7.47 — etapa J (Lumen ajudante), J0 a J7

- [x] Pedido do dono em 2026-12-05: publicar J0–J7 (etapa J, Lumen ajudante; PRs #28–#32, #34, #38–#41) para instalar e começar a semana de uso real da J8. O número é 0.7.47 porque a 0.7.46 (placa ESP32) já tinha saído sem a etapa J. Commits: release `2b0a33ac` e correção de texto `029526b1`; `main` avançada por fast-forward até `029526b1`; tag `windows-v0.7.47` em `029526b1`.
- [x] Validações locais: notas da versão, `tsc --noEmit` limpo, 900 testes JavaScript, `npm run build`, `gen-strings` e `cargo test --lib` (1.389 aprovados, 0 falhas, 15 ignorados).
- [x] Preflight: [workflow Windows no branch `release/windows-0.7.47`](https://github.com/playertwo1/lumen/actions/runs/47555729919) verde, incluindo o upgrade sintético MSI/NSIS com dados preservados; Defender sem ameaças nos 4 artefatos.
- [x] [Workflow da tag](https://github.com/playertwo1/lumen/actions/runs/47557901080) verde. Release "Lumen para Windows 0.7.47" publicada em 2026-12-05T19:33:10Z; `windows-latest` atualizado com os mesmos digests. SHA-256 conferido com os digests do GitHub; varredura local do Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.7.47-setup.exe`: `111c4734599b84a9c27118209ee8a112a16feb789d0ffc1330ee53402a24ec55`
  - MSI `Lumen-Windows-0.7.47.msi`: `1887adcb94ce2bd49df335e02bf20dba0d0da1397ed8685ad374de8c46368032`
- [x] Ponte: [`whatsapp-pj-mcp#11`](https://github.com/playertwo1/whatsapp-pj-mcp/pull/11) (`POST /api/self-send`) mergeado como `89dfb9f8`. O dono precisa atualizar e recompilar a cópia da ponte usada pelo WhatsApp pessoal para o chat próprio da J7 funcionar.
- [ ] **NOT_RUN:** instalar a 0.7.47; teste real de J0–J7 (cada fase está "código pronto; aguarda teste real"); semana de uso da J8 (J8.1–J8.4, [J8-conferencia.md](../etapas/ajudante/J8-conferencia.md)); nenhuma fase J9+ antes do registro da J8.

### Windows 0.7.46 — placa vê os agentes trabalhando e status dos agentes mais rápido

- [x] Pedido do dono em 2026-12-05 ("faz commit merge push e a release"), depois do relato de que a placa ESP32 mostrava "PC desligado" e não via os agentes rodando. Commit/tag `2fe96d67b015ef80e39a8d66b8b63143f12dfbac`: espera ou erro com mais de 2 min ordena abaixo de "working" no `/api/agent-status` (com o corte em 4 jobs, sessões paradas escondiam as ativas), e a varredura de `~/.claude/projects` usa `entry.file_type()` em vez de `path.is_dir()`.
- [x] Validações locais: notas da versão, `tsc --noEmit`, 855 testes JavaScript e 1.144 testes Rust (14 ignorados) aprovados, com o teste novo `stale_waiting_does_not_hide_working_jobs`.
- [x] [Workflow da tag](https://github.com/playertwo1/lumen/actions/runs/47501350685) verde, incluindo o upgrade sintético MSI/NSIS. Sem preflight em branch antes da tag.
- [x] [Release](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.46) e `windows-latest` com os mesmos instaladores. SHA-256 dos arquivos baixados conferido com os digests do GitHub; varredura local do Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.7.46-setup.exe`: `83fd3ea8a6abffd5794bd5231ae424faeaeae9983c8f1c7bcabcb011a13083b7`
  - MSI `Lumen-Windows-0.7.46.msi`: `0a4cbd6dfa944fb257b2f6e031d0a0ad5c0d46f22cd207710acc3b6c53b95fea`
- [x] Instalado no PC do dono pelo setup (0.7.43 → 0.7.46, silencioso). `/api/agent-status` caiu de 0,4–0,7 s para cerca de 0,08 s pela rede local, com as sessões trabalhando listadas antes das que esperam há muito tempo.
- [ ] **NOT_RUN:** acompanhar na placa, no uso real, se o Clawd e a página Agentes seguem os agentes sem voltar a "PC desligado".

### Windows 0.7.45 — piloto dos cartões de ação (OpenBot 01)

- [x] Pedido do dono em 2026-12-05, depois do merge da PR #25 (etapa 01 do OpenBot). Commit/tag `a0bcdc54`: página **Cartões de ação** no Hub atrás de `actionCardsPilot` (padrão `false`, só pelo `settings.json`), com cartões de CI em leitura vindos de fixture sintética e ação simulada com decisão de uso único e recibo. Sem rede e sem execução real.
- [x] Validações: notas da versão, `tsc --noEmit` e 855 testes JavaScript aprovados localmente na `main` da release. `npm run build` e os 1.143 testes Rust (14 ignorados) aprovados na PR #25 e no CI da PR, sobre o mesmo código; não reexecutados localmente depois do merge.
- [x] [Workflow da tag](https://github.com/playertwo1/lumen/actions/runs/47470456602) verde, incluindo o upgrade sintético MSI/NSIS.
- [x] [Release](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.45) e `windows-latest` com os mesmos instaladores. SHA-256 dos arquivos baixados conferido com os digests do GitHub; varredura local do Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.7.45-setup.exe`: `2769f253bf6a039bbdef86b2b95b310042965184b81eea1ae6a9609f80ef4a14`
  - MSI `Lumen-Windows-0.7.45.msi`: `88786b0f03c8502d792ec8a65cec3a4d491a262604277f29b2b485600ddbd791`
- [ ] **NOT_RUN:** instalação e validação real do piloto no Windows (página, teclado, zoom, movimento reduzido, os três cenários simulados e o Hub igual com a opção desligada).

### Windows 0.7.44 — ditar ideia termina sem erro

- [x] Pedido do dono em 2026-12-04, depois do relato da 0.7.43 (erro "Baixe primeiro o modelo de voz" ao parar a ideia). Commit/tag `63ffee6c023ee81a61f16b4d73ee82da2ee73c98`: toda ideia cria um `system.wav` vazio, que a 0.7.43 tomava por chamada e mandava a transcrição final ao modelo legado. A transcrição final agora identifica a ideia pela origem da nota, usa o modelo do ditado e ignora o áudio do sistema.
- [x] Validações locais: notas da versão, `tsc --noEmit`, 841 testes JavaScript e 1.123 testes Rust (14 ignorados) aprovados. Sem teste unitário novo para esse caminho.
- [x] [Workflow da tag](https://github.com/playertwo1/lumen/actions/runs/47426836405) verde, incluindo o upgrade sintético MSI/NSIS. Sem preflight em branch antes da tag.
- [x] [Release](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.44) e `windows-latest` com os mesmos instaladores. SHA-256 dos arquivos baixados conferido com os digests do GitHub; varredura local do Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.7.44-setup.exe`: `f1ab54d9946951fe1bcb5b355f43f9bca7b302dfd78b0be0c266fac0a4c37d12`
  - MSI `Lumen-Windows-0.7.44.msi`: `fd5f637cb5406a10b402a632a467ac9702c85a56b2b75c40e493dcd9db0d6a3b`
- [ ] **NOT_RUN:** instalação e validação real: ditar e parar uma ideia com o Arara PT-BR, e **Tentar novamente** nas duas gravações que falharam na 0.7.43.

### Windows 0.7.43 — Anotador dita ideias com o modelo do ditado

- [x] Pedido do dono em 2026-12-04, depois do relato da 0.7.42 ("Ditar ideia" pedia o modelo legado com o Arara PT-BR configurado). Commit/tag `d6784047089a93748ee91fae6a8ec0c325df636c`: ideias no Windows usam o perfil do ditado (ou qualquer Whisper baixado); logs locais só com números para a prévia ao vivo e a inserção com Alt; o primeiro trecho da prévia (carga do modelo) não conta para o limite de 1,8 s.
- [x] Validações locais: notas da versão, `tsc --noEmit`, 841 testes JavaScript e 1.123 testes Rust (14 ignorados) aprovados. Sem teste unitário novo para a escolha do modelo do Anotador.
- [x] [Workflow da tag](https://github.com/playertwo1/lumen/actions/runs/47414789945) verde, incluindo o upgrade sintético MSI/NSIS. Sem preflight em branch antes da tag.
- [x] [Release](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.43) e `windows-latest` com os mesmos instaladores. SHA-256 dos arquivos baixados conferido com os digests do GitHub; varredura local do Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.7.43-setup.exe`: `15a9fef4e62992a583169cdfd8d0bf3faad618dc3ac14ba6ee7240c255c9de21`
  - MSI `Lumen-Windows-0.7.43.msi`: `34fc30e3be50ebd8f62e7dfd5aeddc90a4c69a370d82d37172e06e3db1564b96`
- [ ] **NOT_RUN:** instalação e validação real: "Ditar ideia" com o Arara PT-BR, cartão de modelo opcional escondido, e os logs da prévia e do Alt depois de uma nova falha.

### Windows 0.7.42 — ditado Arara PT-BR com prévia ao vivo e Anotador com Revisar

- [x] Pedido do dono em 2026-12-04: limpar as branches já mergeadas, gerar a versão e publicar. Commit/tag `c81fb93f1b82fbfd35b7efa725ec794d2f4e24b3`, com as PRs #11 a #20 (ditado Arara PT-BR, prévia ao vivo, Alt no campo ativo, Anotador A0+A1, preservação de gravações e tarefas).
- [x] Validações locais: notas da versão, `tsc --noEmit`, 841 testes JavaScript e 1.123 testes Rust (14 ignorados) aprovados.
- [x] [Workflow da tag](https://github.com/playertwo1/lumen/actions/runs/47394926013) verde. **Sem preflight** em branch antes da tag (passo 5 do checklist pulado a pedido de publicar direto). O passo "Test MSI and NSIS upgrades with synthetic user data" do próprio workflow da tag passou, sobre os instaladores que a release publicou (upgrade da 0.7.10 para a 0.7.42, dados sintéticos preservados); não foi repetido na máquina local, porque o script grava em `%APPDATA%` e `%LOCALAPPDATA%` do usuário.
- [x] [Release](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.42) e `windows-latest` com os mesmos instaladores. SHA-256 dos arquivos baixados conferido com os digests do GitHub; varredura local do Defender sem ameaças. Instaladores sem assinatura Authenticode.
  - EXE `Lumen-Windows-0.7.42-setup.exe`: `ff4b1821c8128c9ecfd6d40838eefd95afb74f974f6f77f5f5c41dac2a43ff08`
  - MSI `Lumen-Windows-0.7.42.msi`: `745a9075fd1356d820bb651d2f3a7e5f29d735d73ce696ef7a5882b49a64e43b`
- [ ] **NOT_RUN:** instalação e validação real no Windows (ditado Arara PT-BR e prévia, Alt no campo ativo, Revisar no Anotador).

### Windows 0.7.41 — resumos privados do trabalho no Bento

- [x] Commit/tag `130aa054c2667a89e0cddc5bb2a41b82c6d8bdea`: resumos curtos do trabalho dos agentes, enviados cifrados e omitidos quando necessário.
- [x] Preflight Windows [run 46460273917](https://github.com/playertwo1/lumen/actions/runs/46460273917), no commit `130aa054c2667a89e0cddc5bb2a41b82c6d8bdea`: workflow aprovado; upgrade sintético MSI/NSIS PASS, preservando os dados sintéticos; varredura local do Defender nos instaladores baixados do preflight sem ameaças.
- [x] Release numerada [windows-v0.7.41](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.41) contém os instaladores MSI e setup; o rolling pointer `windows-latest` não foi alterado. SHA-256 dos artefatos:
  - MSI `Lumen-Windows-0.7.41.msi`: `2e5197af585a7a251265f98756e4e4f9a4ad3a3b3c190f09a803e015374741f3`
  - Setup `Lumen-Windows-0.7.41-setup.exe`: `4c69bb9d852c5e676f36638feea671541d216b7b30c222a41693b7a554894f5b`
- [ ] **NOT_RUN:** instalação e validação real no Windows; hardware, firmware e broker real.

### Windows 0.7.40 — testes para a projeção das traduções

- [x] [PR #7](https://github.com/playertwo1/lumen/pull/7), merge `9ed7a879`. A projeção existente ganhou testes. O chunk Windows projetado permanece em 133,99 kB (42,27 kB gzip), frente a 1.206,18 kB (432,73 kB gzip) sem projeção.
- [x] TypeScript, build, notas da versão, 829 testes JavaScript e 1.071 testes Rust aprovados. O CI Linux repetiu as falhas de diretório de sessão e energia.
- [x] [Preflight](https://github.com/playertwo1/lumen/actions/runs/46301210305) e [workflow da tag](https://github.com/playertwo1/lumen/actions/runs/46303399796) verdes, com upgrades sintéticos EXE/MSI.
- [x] [Release](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.40) e `windows-latest` com os mesmos instaladores. Digests conferidos, Defender sem detecções e instaladores sem assinatura Authenticode.
  - EXE: `024fc93575671f47cff5c95f9589180a4fc5637dcabdf5c5bc5db9bc4e153753`
  - MSI: `f6197df156372339e34eb4d6ee7756c92f9fe401d1f5519f278c3e7018e4112c`
- [ ] **NOT_RUN:** revisão visual do português no app instalado e medição de abertura a frio.

### Windows 0.7.39 — filtros no histórico de agentes

- [x] [PR #6](https://github.com/playertwo1/lumen/pull/6), merge `e0a549ca`. Agrupa por projeto e combina busca, filtros e janela de 24 horas.
- [x] TypeScript, build, notas da versão, 822 testes JavaScript e 1.071 testes Rust aprovados.
- [x] [Preflight](https://github.com/playertwo1/lumen/actions/runs/46295271605) e [workflow da tag](https://github.com/playertwo1/lumen/actions/runs/46298118352) verdes, com upgrade sintético EXE/MSI. O CI Linux repetiu as três falhas da versão anterior.
- [x] [Release](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.39) e `windows-latest` com os mesmos instaladores. Digests conferidos e Defender sem detecções.
  - EXE: `8591c4a548a35be01e80b881c024b3080f856f58a6762fcd7f5cb8b563a586fb`
  - MSI: `4143ff4b2a903ecab0335d62403a3f8c847d86552b1b1d7c82fe3a8fe93c8430`
- [ ] **NOT_RUN:** testar filtros e navegação por teclado no Windows instalado.

### Windows 0.7.38 — cotas do Antigravity por grupo

- [x] [PR #5](https://github.com/playertwo1/lumen/pull/5), merge `d01d1f05`. Corrige o resumo na virada da janela e exibe cotas e renovações por grupo.
- [x] Validações locais: notas da versão, TypeScript, build, 809 testes JavaScript e 1.068 testes Rust aprovados.
- [x] [Preflight](https://github.com/playertwo1/lumen/actions/runs/46288091213) e [workflow da tag](https://github.com/playertwo1/lumen/actions/runs/46290313706) verdes, com upgrade sintético MSI/NSIS da 0.7.10 preservando os dados. O CI Linux teve três falhas fora dos arquivos da correção.
- [x] Release [windows-v0.7.38](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.38) publicada e `windows-latest` atualizado com os mesmos arquivos. Digests confirmados e Defender sem detecções nos instaladores finais.
  - EXE: `58fc20364bf49e7b071c51e33a188530c68c94478c211fab3e6ad27b87dd7ab5`
  - MSI: `cd6cb7eda5376945b9622aa783b658b6a8c5ed2bb4b281ce95f91839d3d07d3e`
- [ ] **NOT_RUN:** conferir no app instalado a correspondência do cartão por grupo com uma leitura real de `agy /usage`.

### Windows 0.7.37 — histórico de 24 horas do Claude e do Codex na placa

- [x] Pedido do dono em 2026-11-28 ("trabalhe em toda as prs do lumen apos acabar faca o exe release"). As PRs 2 e 3 já estavam no código das `0.7.35` e `0.7.36`; esta versão traz as specs delas e o histórico cifrado de 24 horas (PR 4, `d0d37e5a`). O snapshot vai em `pc/agentes/historico-24h`, só com encerramentos explícitos de Claude e Codex, sem texto, caminho ou identificador bruto. O Antigravity continua no status ao vivo. Release em `c027b81a`.
- [x] Validações locais: `python scripts/test-whats-new.py windows` (`0.7.37: 1 items in 1 languages`), `npx tsc --noEmit`, `npm test` (796/796), `npm run build` e `cargo test --lib --locked` (1065 passaram, 0 falhas, 10 ignorados).
- [x] Workflow `Windows` da tag [run 46200426042](https://github.com/playertwo1/lumen/actions/runs/46200426042): testes, empacotamento, upgrade sintético MSI/NSIS, publicação da release e atualização de `windows-latest`. Windows CI [run 46200421870](https://github.com/playertwo1/lumen/actions/runs/46200421870) verde. Defender nos instaladores baixados: `found no threats`. O workflow não assina; a leitura local do Authenticode não carregou o módulo do PowerShell.
- [x] Tags [`windows-v0.7.37`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.37) e [`windows-latest`](https://github.com/playertwo1/lumen/releases/tag/windows-latest) em `c027b81a`. Os instaladores baixados batem com o digest do GitHub e com os arquivos de `windows-latest`. Cópias da `0.7.36` que ainda estavam em `windows-latest` foram retiradas de lá; continuam na release `windows-v0.7.36`.
  - `Lumen-Windows-0.7.37-setup.exe` / `Lumen-Windows-setup.exe`: `74289a634745d9d6d9f4f250d487961646d775d40fc2858c626e567a737b61f0`
  - `Lumen-Windows-0.7.37.msi` / `Lumen-Windows.msi`: `2cafea8e833848a86be3f24ee2641e13a1ee785ca1d6862beea8d9f8b0cc8c95`
- [ ] **NOT_RUN:** fumaça do `lumen.exe` instalado, placa física e broker real. Sem isso, o histórico na tela da placa não está aceito.
- [ ] **NOT_RUN:** leitura real da Google Agenda, inclusive depois do oitavo dia, e a tarefa do Antigravity na placa. A F13-05 continua aberta e o projeto no Google Cloud não foi alterado.

### Windows 0.7.36 — Google Agenda só para leitura, ao lado do Cal.com

- [x] Pedido do dono em 2026-11-28 ("faca o lumen 3", depois "faca o exe release agora"). A agenda principal do Google entra como fonte só de leitura, separada do Cal.com: paginação, fuso do evento, cache em memória e os estados não conectado, reconectar, sem conexão e sem eventos. Não cria, não convida e não envia a agenda para a placa. Código em `ba1b7003`, release em `b097d607`.
- [x] Validações locais: `python scripts/test-whats-new.py windows` (`0.7.36: 1 items in 1 languages`), `npx tsc --noEmit`, `npm test` (796/796), `npm run build` (dentro do `npm run pack`) e `cargo test --lib --locked` (1062 passaram, 0 falhas, 10 ignorados — inclui paginação, contas separadas, refresh e revogação).
- [x] Empacotamento local (`npm run pack`, `LTO=thin`, `CODEGEN_UNITS=4`). Microsoft Defender em `windows/release/` e nos instaladores baixados (`found no threats`). O commit tem `[skip ci]`; o push da tag não disparou o workflow. Tag [`windows-v0.7.36`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.36) (`--latest=false`) e [`windows-latest`](https://github.com/playertwo1/lumen/releases/tag/windows-latest) publicados.
- [x] Instaladores baixados das duas releases: SHA-256 igual aos digests do GitHub.
  - `Lumen-Windows-0.7.36-setup.exe` / `Lumen-Windows-setup.exe`: `6fd0a36e86321c9275b9fd493c38f4a70303034e12d5a604d1b9016214506e8e`
  - `Lumen-Windows-0.7.36.msi` / `Lumen-Windows.msi`: `aa2f188f4fa7f154b7c99086dba5ba39ca67e4c6378e4c75a52183b076a07e41`
  - `lumen.exe`: `b52c6baed03831771348253ceb389ad955dbccf3b1c982538b7ff89e0896a817`
  - `lumen-hook.exe`: `256207236fc72a34170dac84c7886ccc26fe24e72afd3f84f4c6ce1ce213919b`
- [ ] **NOT_RUN:** script sintético de upgrade MSI/NSIS (`scripts/test-lumen-upgrade.ps1`) e fumaça do `lumen.exe` novo (o Lumen já estava aberto).
- [ ] **NOT_RUN:** leitura real no calendário de teste, inclusive depois do oitavo dia. O cliente OAuth em modo de teste ainda pode perder o refresh token em 7 dias. A agenda guardada some quando o processo fecha. A F13-05 não foi fechada e o projeto no Google Cloud não foi alterado.

### Windows 0.7.35 — Antigravity no status dos agentes da placa

- [x] Pedido do dono em 2026-11-28 ("faz o Lumen mandar o antigravity no status", depois "commita e gera"). O Antigravity não grava JSONL; os hooks que o Lumen já recebe (`pipe.rs`) passam por `note_agent_hook` e viram jobs em `agents.antigravity` do snapshot v2 (`pc/agentes/status`, `/api/agent-status`, status vazio do desligamento). PreInvocation e ferramentas contam como trabalho, `Stop` encerra o turno e falha vira erro; abrir a sessão e o PostInvocation não mudam o estado, conforme a spec da branch `docs/antigravity-status-esp32`. Código em `b793dd90` e `74207ddb`, release em `4e67d298`.
- [x] Validações locais: `python scripts/test-whats-new.py windows` (`0.7.35: 1 items in 1 languages`), `npx tsc --noEmit`, `npm test` (795/795), `npm run build` e `cargo test --lib` (1059 passaram, 0 falhas, 10 ignorados — inclui 3 testes novos do Antigravity).
- [x] Preflight: workflow `Windows` por `workflow_dispatch` na branch da release ([run 46190789453](https://github.com/playertwo1/lumen/actions/runs/46190789453)), com testes, empacotamento e upgrade sintético MSI/NSIS verdes. Microsoft Defender nos artefatos: `found no threats`.
- [x] O commit da release tem `[skip ci]`, então o push da tag não disparou o workflow. Release [`windows-v0.7.35`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.35) (`--latest=false`) e [`windows-latest`](https://github.com/playertwo1/lumen/releases/tag/windows-latest) publicados com os artefatos do preflight, pelos mesmos passos do workflow.
- [x] Instaladores baixados das duas releases: SHA-256 igual aos digests do GitHub e Defender `found no threats`.
  - `Lumen-Windows-0.7.35-setup.exe` / `Lumen-Windows-setup.exe`: `0dddf0d4c3e8c1180a148e7b930e1c7769ab4ffac42a848d992110cc8018de3f`
  - `Lumen-Windows-0.7.35.msi` / `Lumen-Windows.msi`: `95c154fe5e8da5ce273199609792ec4aa7097b76850d9703c44b340de93d2e79`
  - `lumen.exe`: `0f27f9913962e18b735b19fe11a57d606f98b15c3b98dc82a449997531c28a86`
  - `lumen-hook.exe`: `1c489467f987f61a103a69f4d5f561fc8a266719196f62408c16da875b0378dc`
- [ ] **NOT_RUN:** fumaça real com o `lumen.exe` e medição na COM7.
- [ ] **NOT_RUN:** com a 0.7.35 instalada, uma tarefa no Antigravity acende o número verde ao lado da bateria na placa e ele some ao fim do turno; duas sessões contam 2; abrir o Antigravity sem tarefa não acende nada.

### Windows 0.7.34 — menos tráfego MQTT do status de agentes e uso

- [x] Pedido do dono em 2026-11-28 para reduzir o tráfego MQTT de `pc/agentes/status` dentro da cota grátis de 1 GB/mês do EMQX Serverless. Causa: `spawn_telemetry_loop` em `windows/src-tauri/src/esp32_bridge/mod.rs` mantinha `agents.*.jobs[].updated_ms` na normalização, fazendo cada tique de 500 ms contar como mudança. Correção em `cfcc8ae6`: funções puras `normalize_agent_status` (remove `seq`, `pending.expires_in_*` e `jobs[].updated_ms`) e `status_publish_decision` (imediato >= 1 s em `active_count`/`task_id`/`state`/`pending`, >= 10 s em `activity`/`model`/`effort`, refresh a cada 60 s apenas com jobs ativos); `pc/uso` documentado (`hub.c` não desconta o tempo localmente) e limitado a <= 1 msg / 60 s. Release em `33b659a7`.
- [x] Validações locais: `python scripts/test-whats-new.py windows` (`0.7.34: 1 items in 1 languages`), `npx tsc --noEmit`, `npm test` (795/795), `npm run build` e `cargo test --lib --locked` (1056 passaram, 0 falhas, 10 ignorados — inclui 6 testes novos de `status_publish_decision`).
- [x] Fumaça real e medição na COM7 antes de publicar: `windows/release/lumen.exe` permaneceu aberto (> 22 s no teste de fumaça e > 125 s na medição). Com agente Claude ativo (`claude.active_count` 1→7 em `/api/agent-status`), o `rx` na `COM7` (`!h mqtt`) foi: antes (0.7.33) **44 msg/min**; depois (0.7.34) `rx=6` (T=0s) → `rx=10` (T=60s) → `rx=14` (T=125s), ou seja, **4 msg/min** (~91% de redução, abaixo do teto de 8/min).
- [x] Empacotamento e publicação locais (`npm run pack`, `LTO=thin`, `CODEGEN_UNITS=4`). Microsoft Defender em `windows/release/` e nos instaladores baixados (`found no threats`). Tag [`windows-v0.7.34`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.34) (`--latest=false`) e [`windows-latest`](https://github.com/playertwo1/lumen/releases/tag/windows-latest) publicados.
- [x] Digests do GitHub conferidos com o SHA-256 local e dos instaladores baixados:
  - `Lumen-Windows-0.7.34-setup.exe` / `Lumen-Windows-setup.exe`: `c4c640628ea56f3b04c63ff6561436171c48644256060fcd5bf5c80ce6a510eb`
  - `Lumen-Windows-0.7.34.msi` / `Lumen-Windows.msi`: `16aa18aa8898275b4197b6dd111006b381f02f0dabd0f2f71295f1e46966b119`
  - `lumen.exe`: `b2a3e4f2378fc7b3ed94ea091f7760899b67cc281f4c840f1de8d17d763663cd`
  - `lumen-hook.exe`: `668b96357086d8bf20fe17060c17a1a4196a954c800644cd1ab686db14b612f5`
- [ ] **NOT_RUN:** script sintético de upgrade MSI/NSIS (`scripts/test-lumen-upgrade.ps1`).
- [ ] **NOT_RUN:** conferência visual na tela da placa de que os agentes continuam exibidos por > 2 min seguidos sem sumir e voltar, e validação completa da L10/L11.7 no uso real.

### Windows 0.7.33 — Lumen não fecha ao parear a placa por MQTT

- [x] Pedido do dono em 2026-11-28 ("Lançar a 0.7.32", com o relato "colei o código, o app fechou"). Na 0.7.32, colar o código da placa e todo início seguinte fechavam o app: `spawn_mqtt_loop` chamava `tokio::spawn` fora de um runtime Tokio (pânico "there is no reactor running" com `panic = "abort"`, exceção `0xc0000409`). Correção em `ed2ca1a5`: `tauri::async_runtime::spawn` e teste de regressão que falha sem a correção. No mesmo commit: o fechamento do MQTT consulta o eventloop até enviar o DISCONNECT (antes status vazio e presença 0 nunca saíam), e os testes de loopback e e2e deixam de depender do cofre e dos agentes reais do PC. Release em `643b7c00`.
- [x] Validações locais: `python scripts/test-whats-new.py windows`, `npx tsc --noEmit`, `npm test` (795/795), `npm run build` e `cargo test --lib --locked` (1050 passaram, 0 falhas, 10 ignorados).
- [x] Fumaça real antes de publicar: `windows/release/lumen.exe` iniciado com o código da placa já salvo no cofre ficou de pé por 20 s, e a placa passou de `rx=0` para `rx=30` pelo broker EMQX.
- [x] Empacotamento e publicação locais como na 0.7.32. Microsoft Defender em `windows/release/` e nos instaladores baixados (`found no threats`). Tag [`windows-v0.7.33`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.33) (`--latest=false`) e [`windows-latest`](https://github.com/playertwo1/lumen/releases/tag/windows-latest) publicados.
- [x] Digests do GitHub conferidos com o SHA-256 local e dos instaladores baixados:
  - `Lumen-Windows-0.7.33-setup.exe` / `Lumen-Windows-setup.exe`: `ee92004b748832469b0c7384ba55d2a838fd97fb8ebaf6e436d5e5feeae31c0f`
  - `Lumen-Windows-0.7.33.msi` / `Lumen-Windows.msi`: `65dbe2a27da54cb5e8074c88876bf1aef24d8314419a51c3fad97a370b3f4acf`
  - `lumen.exe`: `0ea62fc470d484a605482ebad0d260025f49c27659c43626153009ac3d42a17c`
  - `lumen-hook.exe`: `b516e75d0d43be794cd791a8bf15542ad54616f66f36876527d7de045af57660`
- [ ] **NOT_RUN:** script sintético de upgrade MSI/NSIS (`scripts/test-lumen-upgrade.ps1`).
- [ ] **NOT_RUN:** a 0.7.32 instalada fecha ao abrir, então a atualização precisa do instalador baixado; depois, ver "placa online" e seguir L10 e L11.7 com a placa e o celular.

### Windows 0.7.32 — placa ESP32 por MQTT (L10) e agentes e cotas para a placa (L11)

- [x] Pedido do dono em 2026-11-28 ("Lançar a 0.7.32"): a 0.7.31 instalada não tinha o campo "Código da placa" para parear com o broker MQTT (Q0 concluído com EMQX Serverless). Entram os 18 commits após `cc9f9adf`: Q2.1–Q2.7/L10 (cliente MQTT TLS, código da placa, tarefas retidas, mídia, bearer HMAC em `/v1/voice`, remoção do pareamento 6 dígitos e da bridge do relay, testes com `rumqttd`) e L11.1–L11.6 (monitor de agentes, perguntas e permissões com HMAC v2, previsão de cota, Max Tracker, publicação MQTT e hooks com consentimento). Release em `7c8af0df`.
- [x] Validações locais: `python scripts/test-whats-new.py windows` (`0.7.32: 3 items in 1 languages`), `npx tsc --noEmit`, `npm test` (795/795), `npm run build`, `cargo test --lib --locked` (1049 passaram, 0 falhas, 10 ignorados) e `cargo test --lib --locked version` (8/8).
- [x] Empacotamento e publicação locais como na 0.7.31 (`npm run pack`, `CARGO_PROFILE_RELEASE_LTO=thin`, `CARGO_PROFILE_RELEASE_CODEGEN_UNITS=4`). Microsoft Defender em `windows/release/` e nos instaladores baixados da release (`found no threats`). Tag [`windows-v0.7.32`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.32) (`--latest=false`) e [`windows-latest`](https://github.com/playertwo1/lumen/releases/tag/windows-latest) publicados.
- [x] Digests do GitHub conferidos com o SHA-256 local e dos instaladores baixados:
  - `Lumen-Windows-0.7.32-setup.exe` / `Lumen-Windows-setup.exe`: `b913e129ad26a462152ae964f0afdd28f812929457a1adfd86fb633b66214f68`
  - `Lumen-Windows-0.7.32.msi` / `Lumen-Windows.msi`: `d67faadcf0f48dc9bf44e2fed5b56ea126ef4def989f719f1c385232550566ea`
  - `lumen.exe`: `ca187bbbed95524f4613b160741a4059035efbc545deb997f99c3129884fd6b0`
  - `lumen-hook.exe`: `b70855c2d8fed691efdd6a8a83bb7c2645148bd873a46e07c6ac98aaef41c6b9`
- [ ] **NOT_RUN:** script sintético de upgrade MSI/NSIS (`scripts/test-lumen-upgrade.ps1`).
- [ ] **Falha:** colar o código da placa fechava o app (e todo início seguinte); corrigido na 0.7.33.

### Windows 0.7.31 — painel "Uso" da placa ESP32 com cota zerada, Claude/Antigravity e selo LAN ao vivo

- [x] Pedido do dono em 2026-11-27 para publicar os ajustes pós-0.7.30 na `main` (`f0dcee7e`, `5498b59f`, `625c7f34`, `ad5eab94`, `ece7a1a0`, `e434bc81`; release em `96610772`): janela de cota já zerada passa a ir como `0%` e reset desconhecido (`—`) em vez de porcentagem antiga e `"zera em 0min"` (Codex, Claude e Antigravity); coleta de cota do Claude (OAuth e uso do plano da ilha) e Antigravity (`agy_plan`, busca de `agy.exe` em `LocalAppData` e maior cota entre grupos); preservação de Sala e URL do Relay ao reabrir ajustes; badge LAN/relay verde com atualização ao vivo.
- [x] Validações locais: `python scripts/test-whats-new.py windows` (`0.7.31: 2 items in 1 languages`), `npx tsc --noEmit`, `npm test` (791/791), `npm run build` e `cargo test --lib --locked` (994 passaram, 0 falhas, 10 ignorados).
- [x] Empacotamento e publicação 100% locais por escolha do dono (sem GitHub Actions; `npm run pack` com `LTO=thin` e `CODEGEN_UNITS=4`). Microsoft Defender em `windows/release/` e nos instaladores baixados da release (`found no threats`). Tag [`windows-v0.7.31`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.31) (`--latest=false`) e [`windows-latest`](https://github.com/playertwo1/lumen/releases/tag/windows-latest) publicados.
- [x] Digests do GitHub conferidos bit a bit com o SHA-256 local e dos instaladores baixados:
  - `Lumen-Windows-0.7.31-setup.exe` / `Lumen-Windows-setup.exe`: `1495a7248ed603f953625a2f4ee3e3142841e1718efafa2021cc43b2d4fa2b26`
  - `Lumen-Windows-0.7.31.msi` / `Lumen-Windows.msi`: `b0da2b255ee6c77e0a6c72790ca46e65515ac3deb92098c015a35978d7018f8e`
  - `lumen.exe`: `74cd62ac4ef19fbb975835e9f97dc2284a81bc502c1413ae9d998ec3c7737832`
  - `lumen-hook.exe`: `1dac6cc37ade965d6677a10ce7c60f08d71bfa0e1bd044e348635561fde96b04`
- [ ] **NOT_RUN:** script sintético de upgrade MSI/NSIS (`scripts/test-lumen-upgrade.ps1`).
- [ ] **NOT_RUN:** instalar no PC e conferir na tela "Uso" da placa ESP32 que o Codex aparece com `0%` e `"zera em —"` enquanto a janela estiver zerada (além de Claude, Antigravity e selo LAN ao vivo).

### Windows 0.7.30 — ponte nativa com a placa ESP32-S3 AMOLED (L9)

- [x] Pedido do dono em 2026-11-27 ("publique a release") após conclusão da L9 (`L9.1`–`L9.6`) na `main` (`1bcdfb47`). Inclui servidor HTTP LAN (`:8787`), pareamento seguro de 6 dígitos com chaves no Credential Manager e revogação (`401`), ponte de voz (`POST /v1/voice` com STT local e TTS WAV `22050 Hz` `< 96 KiB`), sync bidirecional idempotente de tarefas (`POST /v1/tasks/sync` `<= 3800 B` + outbox L6), relay Cloudflare AES-256-GCM, controle nativo de mídia/volume (`POST /v1/media`) e painel integrado de cotas e aprovação de agentes (`/api/tokens`, `/api/agents*` em `:8787` e `:8737`).
- [x] Validações locais: `npx tsc --noEmit`, `npm test` (791/791), `npm run build`, `cargo test --lib --locked` (992 passaram, 0 falhas, 10 ignorados — incluindo 22/22 em `esp32_bridge` e 3/3 em `tasks::esp32_sync`), `cargo check --bins --locked`, `python scripts/test-whats-new.py windows` e `cargo test --lib --locked version` (8/8).
- [x] Empacotamento e publicação locais (`npx tauri build && node scripts/pack.mjs`, `LTO=thin`, `CODEGEN_UNITS=4`). Microsoft Defender em `windows/release/` (`found no threats`). Tag [`windows-v0.7.30`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.30) (`--latest=false`) e [`windows-latest`](https://github.com/playertwo1/lumen/releases/tag/windows-latest) publicados.
- [x] Digests do GitHub conferidos bit a bit com o SHA-256 local:
  - `Lumen-Windows-0.7.30-setup.exe` / `Lumen-Windows-setup.exe`: `f908fe0ad46ac0ac1a59c5a85089efa4f0481927a14cd3d5ccff00fd755e247c`
  - `Lumen-Windows-0.7.30.msi` / `Lumen-Windows.msi`: `6299131d55be211d7896c501eae4f78784d7e3d85c3766e7366317cbdc22ce73`
  - `lumen.exe`: `269ceae00e253aa18e4f70138e4e38cc109d91cbc6ec8584a6a4141b2eed418e`
  - `lumen-hook.exe`: `e4d67885f16b9d5465287bfa1bcfc4e31554778db3900d3c3991e67c7ecef231`
- [ ] **NOT_RUN:** script sintético de upgrade MSI/NSIS (`scripts/test-lumen-upgrade.ps1`).
- [ ] **NOT_RUN:** validação real na placa ESP32-S3 AMOLED física (pareamento 6 dígitos, voz, sync de tarefas LAN/relay, mídia/volume, painel `/api/tokens` + `/api/agents` e revogação).

### Windows 0.7.29 — alertas de cota não ficam presos depois de um aviso comum

- [x] Pedido do dono em 2026-11-26 ("faça merge das que tiver prontas … faça exe release"), depois do PR [#1](https://github.com/playertwo1/lumen/pull/1). Causa: `pushCompactNotice` limpava o alerta ativo, e ao expirar a fila só era drenada se ainda houvesse alerta ativo. Correção em [`00d13744`](https://github.com/playertwo1/lumen/commit/00d13744): a fila retoma quando a área de aviso libera, alertas novos entram atrás dos que esperam e a pausa descarta a fila.
- [x] Validações locais na tag: `npx tsc --noEmit`, `npm test` (787/787, com o teste novo de fila em `notch-compact-open.test.mjs`) e `python scripts/test-whats-new.py windows`.
- [x] Empacotamento e publicação locais como na 0.7.28 (`npx tauri build && node scripts/pack.mjs`, `LTO=thin`, `CODEGEN_UNITS=4`, checkout limpo da tag). Defender em `windows/release/` (`found no threats`). Tag [`windows-v0.7.29`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.29) e `windows-latest` publicados.
- [x] Digests do GitHub conferidos com o SHA-256 local:
  - `Lumen-Windows-0.7.29-setup.exe` / `Lumen-Windows-setup.exe`: `d5f1c10e95bd50a2f2471fd6fb99d9aafbaa3834565075e31382d98903442339`
  - `Lumen-Windows-0.7.29.msi` / `Lumen-Windows.msi`: `a3fcf84dccf5ea9b29560d7fda8bf9898d0d5a08999a1870d09355394d83c1eb`
  - `lumen.exe`: `985b1b4c7555c51b983908dd23ce55c21ab395f04a50394cd79112af582212bd`
  - `lumen-hook.exe`: `8f436969ae9e37d70a4715675ea1fc34effb3a7b7c5646444d8d927e919041e1`
- [x] O MSI ficou menor que o da 0.7.28 (24 MB contra 31 MB). A extração administrativa mostra que a 0.7.28 levava um `coucou_lib.dll` (18 MB), provavelmente uma sobra do `target` local daquela build. A 0.7.29 instala só o `lumen.exe`, que já embute a biblioteca.
- [ ] **NOT_RUN:** cargo test completo e script sintético de upgrade MSI/NSIS.
- [ ] **NOT_RUN:** no app instalado, dois alertas de cota com “Nota salva” no meio.

### Windows 0.7.28 — cotas do Codex e do Antigravity voltam a aparecer

- [x] Pedido do dono em 2026-11-25: o app não marcava as janelas de 5h e da semana do Codex e do Antigravity; depois "Publica a 0.7.28". Causa: o processo do Lumen tinha um PATH antigo (19 entradas) sem as pastas do `codex` e do `agy`, e as leituras voltavam vazias. Correção em [`dd01e075`](https://github.com/playertwo1/lumen/commit/dd01e075): `find_on_path` soma o PATH atual do usuário e da máquina, lido do registro.
- [x] Validações locais: `npx tsc --noEmit`, `npm test` (786/786), `cargo test --lib --locked` (964 passaram, 10 ignorados), `python scripts/test-whats-new.py windows`. Reprodução com PATH antigo: antes nenhuma CLI encontrada; depois `codex` e `agy` encontrados e as duas leituras voltam com dados.
- [x] Empacotamento e publicação locais como na 0.7.27; Defender em `windows/release/` (`found no threats`); tag [`windows-v0.7.28`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.28) e `windows-latest` publicados.
- [x] Digests do GitHub conferidos com o SHA-256 local:
  - `Lumen-Windows-0.7.28-setup.exe` / `Lumen-Windows-setup.exe`: `3c0062d6fc8df573f314eb0d849feb06a992de21b54590fb32f2d7bab69d19d0`
  - `Lumen-Windows-0.7.28.msi` / `Lumen-Windows.msi`: `7608bce86aa3ee18685fe3755715bc4e768a87afa371a97a36d54d5944f549ec`
  - `lumen.exe`: `4d8bb9fe357f3805ed61860195d3ac0d8c4fe21df5d0f5c50bd8bc0259c6ec98`
  - `lumen-hook.exe`: `21c80098dee8dc6566efa1ee77f7a72e1119b6b9e0385296ccf42bd6a9270714`
- [ ] **NOT_RUN:** script sintético de upgrade MSI/NSIS (`scripts/test-lumen-upgrade.ps1` de `0.7.10` para `0.7.28`).
- [ ] **NOT_RUN:** no app instalado, as pílulas Codex e Antigravity mostrando 5h e semana, e o Lumen abrindo `codex`/`agy` no monitor de 3 min.

### Windows 0.7.27 — hook dos agentes atualizado com sessões abertas

- [x] Pedido do dono em 2026-11-24 ("Corrige e publica"), depois de ver que os `coucou-hook --mcp` das sessões abertas prendiam o arquivo e o hook instalado era de 23/11. Correção em [`bbb9b68d`](https://github.com/playertwo1/lumen/commit/bbb9b68d): o novo é gravado ao lado, o antigo renomeado (permitido em uso) e as sobras apagadas no início seguinte.
- [x] Validações locais: `npx tsc --noEmit`, `npm test` (786/786), `cargo test --lib --locked` (963 passaram, 10 ignorados, com o teste novo que troca um relay em execução), `python scripts/test-whats-new.py windows`. Conferido à mão que sobrescrever um `.exe` em execução falha e renomear funciona.
- [x] Empacotamento e publicação locais como na 0.7.26 (`LTO=thin`, `CODEGEN_UNITS=4`); Defender em `windows/release/` (`found no threats`); tag [`windows-v0.7.27`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.27) e `windows-latest` publicados.
- [x] Digests do GitHub conferidos com o SHA-256 local:
  - `Lumen-Windows-0.7.27-setup.exe` / `Lumen-Windows-setup.exe`: `a05f5e87d852e66de08ada82a748a14e39e8d6aa2fedd25360913a2a636f99c4`
  - `Lumen-Windows-0.7.27.msi` / `Lumen-Windows.msi`: `65881671a28582da401b83f1b1018d189de1d815c187c7bc31f819eeb024adb5`
  - `lumen.exe`: `b897abbb6f765228248c47f9e6b5945bb3073366064d2dab545c30a1e986de68`
  - `lumen-hook.exe`: `d7748122ae88a1c33b6a91463f7d2e846af60501d9f3924b56ce748e6f52a0e3`
- [ ] **NOT_RUN:** script sintético de upgrade MSI/NSIS (`scripts/test-lumen-upgrade.ps1` de `0.7.10` para `0.7.27`).
- [x] No app instalado (2026-11-24, atualização 0.7.26 → 0.7.27 pelo Lumen com 9 sessões de agente abertas): o hook em `Coucou/bin` passou a ter o SHA-256 do `lumen-hook.exe` publicado, com a detecção do Orca; o antigo ficou como `coucou-hook.old-<pid>` até não estar mais em uso.

### Windows 0.7.26 — personagens trabalhando com o Claude Code no terminal e no Orca

- [x] Pedido do dono em 2026-11-24: os personagens não apareciam trabalhando com Claude, Codex e Antigravity; olhar os dados do Orca; depois "Commita e publica" e incluir a correção das várias sessões na mesma pílula. Causa: com a principal em Claude Desktop (padrão desde `90fe919f`), as sessões do Claude Code sem pílula declarada eram descartadas (`ea14cd49`). Correções em [`3f3ce0f2`](https://github.com/playertwo1/lumen/commit/3f3ce0f2) (rota para a principal Claude Desktop/Orca e `ORCA_PANE_KEY` no hook) e [`23b5dbd8`](https://github.com/playertwo1/lumen/commit/23b5dbd8) (várias sessões na mesma pílula).
- [x] Validações locais: `npx tsc --noEmit`, `npm test` (786/786), `npm run build`, `cargo test --lib --locked` (962 passaram, 10 ignorados), `cargo test` do hook (43/43), `python scripts/test-whats-new.py windows` (1 item em 1 idioma).
- [x] Empacotamento e publicação 100% locais (sem GitHub Actions): `npx tauri build && node scripts/pack.mjs` com `CARGO_PROFILE_RELEASE_LTO=thin` e `CARGO_PROFILE_RELEASE_CODEGEN_UNITS=4`; Microsoft Defender em `windows/release/` (`found no threats`); `lumen-hook.exe` conferido com `ORCA_PANE_KEY`; tag [`windows-v0.7.26`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.26) e `windows-latest` publicados com instaladores, `lumen.exe` e `lumen-hook.exe`.
- [x] Digests do GitHub conferidos com o SHA-256 local:
  - `Lumen-Windows-0.7.26-setup.exe` / `Lumen-Windows-setup.exe`: `fe06b89ed04c3772afcaf943d51092605bbaf44a296c7eff15282f03c876c67c`
  - `Lumen-Windows-0.7.26.msi` / `Lumen-Windows.msi`: `b4344544fd7362e805c64038c5ada5f6ec0851b01ec35f25f541fa613c9fc281`
  - `lumen.exe`: `2380c774991eaf2fcbf4e16c588d67b4aeb2821576956eb5c95eeec0891d95f3`
  - `lumen-hook.exe`: `192fc6c586ba9c7606dd005a2b333973db6fcb1f75a943c18f4abc8bd24cc044`
- [ ] **NOT_RUN:** script sintético de upgrade MSI/NSIS (`scripts/test-lumen-upgrade.ps1` de `0.7.10` para `0.7.26`).
- [ ] **NOT_RUN:** validação real pelo dono: Claude Code no Orca animando a principal, várias sessões sem o personagem parar, e o hook novo copiado para a pasta do relay (com `coucou-hook.exe` em uso, a cópia falha e fica o antigo até reabrir o Lumen sem hooks rodando).

### Windows 0.7.25 — avisos progressivos de cota (50% a 10% restantes)

- [x] Pedido do dono em 2026-11-24: adicionar avisos progressivos em **50%, 40%, 30%, 20% e 10% restantes** (janelas **5h** e **semanal**) para **Claude**, **Codex** e **Antigravity** (`123c4d19`) com cores crescentes de urgência até perto de zero e publicar o `.exe` release versionado no GitHub.
- [x] Validações locais: `npx tsc --noEmit`, `npm test` (783/783), `npm run build`, `cargo test --lib --locked` (962 passaram, 10 ignorados), `python scripts/test-whats-new.py windows` (1 item em 1 idioma).
- [x] Empacotamento e publicação 100% locais (sem GitHub Actions): build local `npx tauri build && node scripts/pack.mjs` com `CARGO_PROFILE_RELEASE_LTO=thin` e `CARGO_PROFILE_RELEASE_CODEGEN_UNITS=4`; varredura do Microsoft Defender em `windows/release/` (`found no threats`); commits [`123c4d19`](https://github.com/playertwo1/lumen/commit/123c4d19) e [`1afe3a76`](https://github.com/playertwo1/lumen/commit/1afe3a76) + tag [`windows-v0.7.25`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.25) enviados para `origin`; `windows-v0.7.25` e `windows-latest` publicados com instaladores (`-setup.exe`, `.msi`), `lumen.exe` e `lumen-hook.exe`.
- [x] Digests do GitHub conferidos bit a bit com o SHA-256 local:
  - `Lumen-Windows-0.7.25-setup.exe` / `Lumen-Windows-setup.exe`: `7f28cbfa5c7536007a325bac28991576ca6cbcc38c2fcf65f2bbe8b08d48b191`
  - `Lumen-Windows-0.7.25.msi` / `Lumen-Windows.msi`: `5983c032a3f6fccd29ffcb74b4670e7b32ee2459eed0ccaa427e154f23ee021b`
  - `lumen.exe`: `19cb1fe2eb6ed074fe688bff59f40ed3efbee99e47b5f49e1a103c981ed7e2f9`
  - `lumen-hook.exe`: `1a039c54c848d716289617b41d4e8a0cd379e2fe7ec8dc0d0334d9e2164d5f4f`
- [ ] **NOT_RUN:** script sintético de upgrade MSI/NSIS (`scripts/test-lumen-upgrade.ps1` de `0.7.10` para `0.7.25`).
- [ ] **NOT_RUN:** validação real pelo dono no app instalado (disparo real na ilha, Windows Toast WinRT e atualização ao vivo de Claude/Codex/Antigravity).
- [x] **Fechado em 2026-12-07:** o upgrade sintético não rodou para a `0.7.25` (release 100% local), mas hoje está coberto. O workflow `.github/workflows/windows.yml` tem o passo "Test MSI and NSIS upgrades with synthetic user data", sem condição `if`, que chama `windows/scripts/test-lumen-upgrade.ps1` sobre o MSI e o setup recém-empacotados (instala os da `0.7.10`, atualiza e confere a versão e os dados sintéticos). Como o passo não tem condição, roda em todo disparo do workflow: no push de tag `windows-v*` e no `workflow_dispatch` do preflight. Os registros mostram o passo verde desde a `0.7.42` (workflow da tag `47394926013`) e, nas últimas, no preflight e na tag: `0.7.52` (preflight `47729161617`, tag `47732310587`) e `0.7.53` (preflight `47761467326`, tag `47765168931`). Nada falta; o item da `0.7.25` fica como NOT_RUN histórico, sem pendência.

### Windows 0.7.24 — botão Excluir ao lado de Abrir nos prioritários do MailCraft

- [x] Pedido do dono em 2026-11-24: adicionar **Excluir** ao lado de **Abrir** nos e-mails prioritários (e demais linhas mantidas) na triagem do MailCraft (`9f84f5cf`) e publicar a release com `.exe`/`.msi` no GitHub.
- [x] Validações locais: `npx tsc --noEmit`, `npm test` (776/776), `npm run build`, `cargo test --lib --locked` (961 passaram, 10 ignorados), `python scripts/test-whats-new.py windows` (1 item em 1 idioma), `impeccable detect --json --changed` (`[]`).
- [x] Empacotamento e publicação 100% locais (sem GitHub Actions): build local `npx tauri build && node scripts/pack.mjs` com `CARGO_PROFILE_RELEASE_LTO=thin` e `CARGO_PROFILE_RELEASE_CODEGEN_UNITS=4`; varredura do Microsoft Defender em `windows/release/` (`found no threats`); commits [`9f84f5cf`](https://github.com/playertwo1/lumen/commit/9f84f5cf) e [`9f255e3e`](https://github.com/playertwo1/lumen/commit/9f255e3e) + tag [`windows-v0.7.24`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.24) enviados para `origin`; `windows-v0.7.24` e `windows-latest` publicados com instaladores (`-setup.exe`, `.msi`), `lumen.exe` e `lumen-hook.exe`.
- [x] Digests do GitHub conferidos bit a bit com o SHA-256 local:
  - `Lumen-Windows-0.7.24-setup.exe` / `Lumen-Windows-setup.exe`: `7a0052f2b1feceaa2461d0067cdae0925110b1505fd7fecf2b7eba638530ecf8`
  - `Lumen-Windows-0.7.24.msi` / `Lumen-Windows.msi`: `6cb28d9b09879262201971917c7d39678361945ace487766f1f95089915e651c`
  - `lumen.exe`: `455eb2617c51cb12e5defaab294ba70e6432dbe3ebfe10e23d5e323c29392905`
  - `lumen-hook.exe`: `2110ad54501dca96202f193627585b2ecaf21d7df75fe863b1a8e07fa9aa23e6`
- [ ] **NOT_RUN:** script sintético de upgrade MSI/NSIS (`scripts/test-lumen-upgrade.ps1` de `0.7.10` para `0.7.24`).
- [ ] **NOT_RUN:** validação real pelo dono no MailCraft instalado (~54 mensagens em triagem, botão **Excluir** ao lado de **Abrir**, resumo em Markdown) e ditado com Whisper.

### Windows 0.7.23 — triagem completa e resumo estruturado no MailCraft

- [x] Pedido do dono em 2026-11-24: avançar para a versão nova (`0.7.23`), subir tudo para o Git e publicar os instaladores versionados do Lumen Windows (triagem completa, resumo rápido estruturado e master-detail no MailCraft + correção do ditado com Whisper `6350a1ed`).
- [x] Validações locais: `npx tsc --noEmit`, `npm test` (776/776), `npm run build`, `cargo test --lib --locked` (961 passaram, 10 ignorados), `python scripts/test-whats-new.py windows` (3 itens em 1 idioma), `impeccable detect --json --changed` (`[]`).
- [x] Empacotamento e publicação 100% locais (sem GitHub Actions): build local `npx tauri build && node scripts/pack.mjs` com `CARGO_PROFILE_RELEASE_LTO=thin` e `CARGO_PROFILE_RELEASE_CODEGEN_UNITS=4`; varredura do Microsoft Defender em `windows/release/` (`found no threats`); commits [`823656ca`](https://github.com/playertwo1/lumen/commit/823656ca) e [`15f78cf1`](https://github.com/playertwo1/lumen/commit/15f78cf1) + tag [`windows-v0.7.23`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.23) enviados para `origin`; `windows-v0.7.23` e `windows-latest` publicados com instaladores (`-setup.exe`, `.msi`), `lumen.exe` e `lumen-hook.exe`.
- [x] Digests do GitHub conferidos bit a bit com o SHA-256 local:
  - `Lumen-Windows-0.7.23-setup.exe` / `Lumen-Windows-setup.exe`: `1f79a7d64350882e383535aa4fc0e270aed45aeb2d53941e57e5fa2b6e3e9477`
  - `Lumen-Windows-0.7.23.msi` / `Lumen-Windows.msi`: `cdabb0e798e2e3e24b78ad7a27cffd66d7d061f2c37aa75a4515ac5c80313903`
  - `lumen.exe`: `15fc247be49dd307face97b5a207a1d3defa65650d4f717af290623390664511`
  - `lumen-hook.exe`: `57a00c7b8b40602c357f622b2d03e8ea707d3e7188137c444c72d57d269eb596`
- [ ] **NOT_RUN:** script sintético de upgrade MSI/NSIS (`scripts/test-lumen-upgrade.ps1` de `0.7.10` para `0.7.23`).
- [ ] **NOT_RUN:** validação real pelo dono no MailCraft com a caixa real (~54 mensagens em triagem em lote, resumo rápido em Markdown e master-detail) e com o ditado usando o modelo Whisper selecionado.

### Windows 0.7.22 — comando de voz por atalho

- [x] Pedido do dono em 2026-11-23: publicar uma versão para o comando de voz (Ctrl+Alt+V: "brilho a 20%", "tirar som") funcionar no Lumen instalado, com a pílula mostrando "Estou ouvindo…".
- [x] Validações locais: `npm test` (774/774), `npm run build`, `cargo test --lib --locked` (958 passaram, 10 ignorados), `python scripts/test-whats-new.py windows`. No modo dev: brilho 50 → 20% e mudo conferido pelo Core Audio, com fala sintética no lugar do microfone; captura de tela da pílula em "Estou ouvindo…".
- [x] Pré-flight [`45293814513`](https://github.com/playertwo1/lumen/actions/runs/45293814513): upgrades sintéticos MSI e NSIS de 0.7.10 para 0.7.22 preservaram os dados. Artefatos examinados no Microsoft Defender, sem detecção.
- [x] Publicação pelo workflow [`45297578236`](https://github.com/playertwo1/lumen/actions/runs/45297578236), alteração `efa3520c`, tag [`windows-v0.7.22`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.22). `windows-latest` atualizado com os mesmos arquivos.
- [x] Instaladores públicos baixados, conferidos com os digests do GitHub e examinados no Microsoft Defender, sem detecção.
  - EXE: `717d6c384c43d92d09940dee6cf17f1e71c2d69ebd289ef8fe7d93d0457c3755`.
  - MSI: `f5d76e86b06ab7aec60d4608450cfb0268e86a668e85bb749bbcbffcccce698d`.
- [ ] **NOT_RUN:** o dono apertar Ctrl+Alt+V no Lumen instalado e falar "brilho a 20%" e "tirar som" no microfone.

### Windows 0.7.21 — WhatsApp e MailCraft na ilha

- [x] Pedido do dono em 2026-11-23: integrar, publicar o instalador Windows versionado e explicar as mudanças. Inclui mascote do WhatsApp, faixas clicáveis, leitura e recuperação nos cartões e consulta aos limites do Antigravity.
- [x] Validações locais: `npm test` (774/774), `npm run build` (inclui TypeScript), `cargo test --lib --locked` (954 passaram, 10 ignorados), `python scripts/test-whats-new.py windows` e empacotamento x64 local.
- [x] Pré-flight [`45244013325`](https://github.com/playertwo1/lumen/actions/runs/45244013325): upgrades sintéticos MSI e NSIS passaram. Executável e MSI conferidos no Microsoft Defender, sem detecção.
- [x] Publicação pelo workflow [`45248624238`](https://github.com/playertwo1/lumen/actions/runs/45248624238), alteração `3d8032c4`, tag [`windows-v0.7.21`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.21). Upgrades sintéticos passaram, `windows-latest` foi atualizado e a release recebeu as notas em português.
- [x] Instaladores públicos baixados, conferidos com os digests do GitHub e examinados no Microsoft Defender, sem detecção.
  - EXE: `2403ffab7b8ead43215cec0fbf0f246800067b771950149146bdfe5e277b1541`.
  - MSI: `e676628dec1420ad5f7c85fed759683695536d8da4c848affc0261b6f3a56fa7`.
- [ ] **NOT_RUN:** teste pelo dono do Lumen instalado com conta real, incluindo abertura das faixas, leitura no MailCraft e navegação pelo teclado e com NVDA.

### Windows 0.7.20 — interface sem GPU (versão de teste)

- [x] Pedido do dono em 2026-11-22: criar a release com `--disable-gpu` para testar. A flag foi trocada nos três pontos que precisam ser idênticos (`tauri.conf.json`, `tauri.windows.conf.json`, `BROWSER_ARGS`); o Linux não muda.
- [x] Validações locais: `npx tsc --noEmit`, `npm test` (764/764), `cargo test --lib` (950 passaram, 10 ignorados), `python scripts/test-whats-new.py windows`.
- [x] Medição local (build de release, app parado 1 min): WebView2 do Lumen 429 MB sem a flag, 310 MB com `--disable-gpu` (processo de GPU de 169 para 21 MB).
- [x] Workflow [`45074726181`](https://github.com/playertwo1/lumen/actions/runs/45074726181) (tag `windows-v0.7.20`) passou e publicou [Windows 0.7.20](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.20).
  - Digests do GitHub: setup `Lumen-Windows-0.7.20-setup.exe` `1e748180ca6249d7ccdd42e29b89f3258e6af02a9eb0cc2c9eaa13618daa273d`; MSI `Lumen-Windows-0.7.20.msi` `3c71ea57c54be6d66c188a603fd8a46e491b747f49ea566e9bed940c8111912f`.
- [ ] **NOT_RUN:** download dos instaladores finais, conferência do SHA-256 local e varredura do Defender.
- [ ] **NOT_RUN:** com a flag, Mochi, ilha e pílula (janelas transparentes) continuam fluidos e sem falha de transparência; uso de CPU com animação. Se falhar, a `0.7.21` remove a flag.

### Windows 0.7.19 — Whisper não carrega mais na abertura; botões de comando (M2b)

- [x] Causa: o ditado ligado chamava `speech::preload()` a cada início e o Whisper (~1 GB) ficava na memória. Agora carrega ao segurar a tecla e sai após 2 min parado (a liberação por ociosidade já estava na `main`, fora da 0.7.18).
- [x] Medição local: processo do Lumen de ~1.060 MB para 18 MB em repouso.
- [x] Também entram a M2b.1–M2b.4 (botões de comando na pílula) e o movimento reduzido.
- [x] Validações locais: `npx tsc --noEmit`, `npm test` (764/764), `npm run build`, `cargo test --lib` (950 passaram, 10 ignorados), `python scripts/test-whats-new.py windows`.
- [x] A 1ª execução do workflow (commit `6f5fde5`) falhou no passo de teste do Rust: o Cargo do runner gravou o executável de teste fora de `target/debug/deps`. Corrigido em `windows.yml` (commit `aeba98e`) e a tag foi reenviada antes de qualquer release.
- [x] Workflow [`45071723115`](https://github.com/playertwo1/lumen/actions/runs/45071723115) (commit `aeba98e`) passou e publicou [Windows 0.7.19](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.19).
  - Digests do GitHub: setup `Lumen-Windows-0.7.19-setup.exe` `59b5d4e91466dd039024aa1687c944598e5bad07340ce2f2d70fb62fecd66363`; MSI `Lumen-Windows-0.7.19.msi` `d4e2eaf3a5729560d82ad788c6037f9a7b79d033cdba4532b013213cb65f0c75`.
- [ ] **NOT_RUN:** download dos instaladores finais, conferência do SHA-256 local e varredura do Defender.
- [ ] Validação real no app instalado: pendente (RAM no Gerenciador de Tarefas; ditado 2–4 s mais lento no 1º uso depois de parado; botões de comando da M2b.5).

### Windows 0.7.18 — ferramenta principal: Claude Desktop, Orca, Antigravity e Codex

- [x] Validações locais: `python scripts/test-whats-new.py windows` (ok), `npx tsc --noEmit`, `npm run build`, `cargo test --lib` (`941` passaram, `10` ignorados). Testes JS: `761/761` (ajustados ao novo padrão, Claude Desktop).
- [x] Workflow `44357540100` (tag `windows-v0.7.18`, commit `0ffff6c`) passou (`success`) e publicou [Windows 0.7.18](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.18).
- [x] Release [Windows 0.7.18](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.18) publicada (não é rascunho) com os dois instaladores.
  - Digests do GitHub, iguais aos dos arquivos baixados: setup `Lumen-Windows-0.7.18-setup.exe` `48758E17EFBB974E7DE5A74345A7455B170DC370DA2689FC96ED6553017D2E4E`; MSI `Lumen-Windows-0.7.18.msi` `2F388921E896056D9429321155EB79C1F81DC08087592B3AB1973CA76897D4CD`.
- [x] SHA-256 dos arquivos baixados igual ao do GitHub; Defender sem detecções (varredura personalizada).
- [ ] Validação real no app instalado: pendente (dono testa a lista Ferramenta principal e o Claude Desktop como padrão).

### Windows 0.7.17 — organizar as janelas para programar (Codex, Claude Code e Antigravity)

- [x] Validações locais: `python scripts/test-whats-new.py` (ok), `cargo check` (backend real do Windows), `cargo test --lib` (`941` passaram, `10` ignorados, com o `resource.lib` linkado ao exe de teste). Sem mudança em TypeScript, então `tsc` e `npm test` não rodaram. Listagem dos apps da Store e abertura pelo AUMID (Calculadora) confirmadas num programa à parte.
- [x] Workflow `44305316315` (tag `windows-v0.7.17`, commit `b68b372`) passou e publicou [Windows 0.7.17](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.17).
- [x] SHA-256 dos arquivos baixados igual ao do GitHub; Defender sem detecções.
  - Setup `Lumen-Windows-0.7.17-setup.exe`: `41F5CC120D53C39700DAE67B80584923AE9017D0178099544331E64CD7C90E34`.
  - MSI `Lumen-Windows-0.7.17.msi`: `CA49EF670AC5CCACBCA46ACBF2F222BB731C392F361BBD8D4886A87BC4F05DFE`.
- [ ] Validação real no app instalado: pendente (dono testa "organize as janelas para programar" e o desfazer).

### Windows 0.7.16 — correções da M2.7 (brilho, campos soltos, Bloco de Notas)

- [x] Validações locais: `python scripts/test-whats-new.py` (ok), `npx tsc --noEmit`, `npm test` (`761/761`), `cargo test --lib` (`937` passaram, `10` ignorados, com o `resource.lib` linkado ao exe de teste). Brilho: `WmiSetBrightness` pela classe confirmado num programa à parte, mantendo o nível.
- [x] Workflow `44278921986` (tag `windows-v0.7.16`, commit `d0d722f`) passou e publicou [Windows 0.7.16](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.16).
- [x] SHA-256 dos arquivos baixados igual ao do GitHub; Defender sem detecções.
  - Setup `Lumen-Windows-0.7.16-setup.exe`: `18C6183853C5BD86EAB17126F06937DCF0EA543A896C50E0577F75B1EAC897ED`.
  - MSI `Lumen-Windows-0.7.16.msi`: `DEC623E1A26D4CB17199D71BE1A8CD0B42B75B5B830807E176936B7A175AA236`.
- [ ] Validação real no app instalado: pendente (dono repete os 10 comandos da M2.7).

### Windows 0.7.15 — ping pelo chat do ChatGPT como função nativa

- [x] Validações locais: `python scripts/test-whats-new.py` (ok), `npx tsc --noEmit`, `npm test` (`761/761`), `cargo test --lib` (`937` passaram, `10` ignorados, com o `resource.lib` linkado ao exe de teste). Teste real do ChatGPT: `ping` chamado 3 de 3, ida e volta em ~9 s.
- [x] Workflow `44246862486` (tag `windows-v0.7.15`, commit `8538e3d`) passou e publicou [Windows 0.7.15](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.15).
- [x] SHA-256 dos arquivos baixados igual ao do GitHub; Defender sem detecções.
  - Setup `Lumen-Windows-0.7.15-setup.exe`: `823943A5108F95F4A423A114540B6AACD2CE4076A10A7B0E20EDDC464C472541`.
  - MSI `Lumen-Windows-0.7.15.msi`: `E0A55E1831E692187B0FE9AC02F15A0501878B104D8B73D494C3E6F3BF692F8A`.
- [ ] Validação real no app instalado: pendente (dono).

### Windows 0.7.14 — M2 (controle nativo do Windows), ping pelo chat e 6 pílulas

- [x] Pedido explícito do proprietário em 2026-11-18 ("Gera versão nova") depois da M2.1–M2.6 implementada.
- [x] Conteúdo: ferramentas `audio`, `brilho`, `apps`, `janelas`, `midia`, `bloquear_tela`, `suspender`, `reiniciar` e `desligar` (`ec9088c`–`99cf281`); instrução de ferramentas explícita para o ChatGPT e pausa rápida no MCP (`f54f5ef`, `ec9088c`); até 6 pílulas (`f96cc87`).
- [x] Validações locais: `python scripts/test-whats-new.py windows` (`0.7.14: 3 items`), `npx tsc --noEmit`, `npm test` (`757/757`), `npm run build`, `cargo test --lib` (`936` passaram, `10` ignorados, com o `resource.lib` linkado ao exe de teste; rodado antes da troca do número de versão).
- [x] Preflight separado não rodado: o workflow da tag já testa o upgrade antes de publicar.
- [x] Workflow `44236804726` (tag `windows-v0.7.14`, commit `d7bdada`) passou e publicou [Windows 0.7.14](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.14) e `windows-latest`.
- [x] Defender examinou setup e MSI baixados: código 0, `found no threats`. SHA-256 iguais aos digests do GitHub:
  - Setup `Lumen-Windows-0.7.14-setup.exe`: `A27E8157DEB90A0C27D30B0DC094369B93970C8A950A0041CC4D4869EBFA8709`.
  - MSI `Lumen-Windows-0.7.14.msi`: `80C525292FF2EF702801D7300C7867CDC8B8EA2A6C25B44DE996E51864952941`.
- [ ] Proprietário validar: `ping` pelo chat (e se ainda está lento) e a M2.7 (10 comandos × 3, retomar da suspensão, app ausente, troca de áudio); **NOT_RUN**.

### Windows 0.7.13 — cristal na janela de abertura (a bússola vinha de `src/lumen/greeting.ts`)

- [x] Pedido explícito do proprietário em 2026-11-17 para corrigir de vez o ícone antigo ao iniciar e publicar (`playertwo1/lumen`).
- [x] Causa: `vite.config.ts` troca `src/mochi/greeting` por `src/lumen/greeting.ts` no Windows; esse arquivo ainda desenhava a bússola e a 0.7.11 corrigiu o arquivo do Coucou (não empacotado).
- [x] Validação visual no exe de release local (`lumen.exe` 0.7.13) comparada à instalação 0.7.11, com capturas da tela a cada 250 ms: instalada = 277–627 pixels da cor da bússola por frame; nova = 0, cristal animando e terminando estático.
- [x] Teste novo `tests/lumen-startup-crystal.test.mjs`; `npx tsc --noEmit` e `npm test` (`757/757`).
- [x] Workflow `44045097666` (tag `windows-v0.7.13`, commit `7a390db`) passou e publicou [Windows 0.7.13](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.13).
- [x] Defender examinou setup e MSI baixados: código 0, `found no threats`. SHA-256 iguais aos digests do GitHub:
  - Setup: `451871FEB1AA253B9D3E9EA419D371655C9751282FADE98929350E654559BED8`.
  - MSI: `1CF294F9ECF9E1D88B73D8418C7E9B4EBBF93E83154BAF133746249BAC6AFD21`.
- [ ] Proprietário validar na instalação atualizada; **NOT_RUN**.

### Windows 0.7.12 — L8 (ajustes do uso real) e Apagar/Spam da triagem

- [x] Pedido explícito do proprietário em 2026-11-17 ("Merge, push e release") depois da L8 implementada.
- [x] Conteúdo: L8.1 ditado segurando a tecla, L8.2 mãos livres, L8.3 Anotador → Tarefas, L8.4 motor da limpeza em Estilos, L8.5 Orca em Agentes e Abas ativas, L8.6 WhatsApp pela ponte do Orbit (só leitura) e Apagar/Spam na triagem do MailCraft (`6ca3609`).
- [x] Validações locais: `python scripts/test-whats-new.py windows`, `npx tsc --noEmit`, `npm test` (`755/755`), `npm run build`, `cargo test --lib` (`854` passaram, `10` ignorados; manifesto Common-Controls v6 embutido no exe de teste).
- [x] `scripts/test-lumen-upgrade.ps1` passou a ler a versão nova do `package.json` (o primeiro run `44036881245` falhou porque esperava `0.7.11`).
- [x] Workflow `44039200118` (tag `windows-v0.7.12`, commit `45147c9`) passou, com upgrade MSI/NSIS de `0.7.10` preservando dados sintéticos, e publicou [Windows 0.7.12](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.12) e `windows-latest`.
- [x] Microsoft Defender examinou os instaladores baixados da release: código 0 e `found no threats`. SHA-256 iguais aos digests do GitHub:
  - Setup `Lumen-Windows-0.7.12-setup.exe`: `F1FE648E0DA53B928DD35C85FE1193FE768FEE541A05F0B55B8F16763ABA911E`.
  - MSI `Lumen-Windows-0.7.12.msi`: `8EE6B10445EB0189D80074DC9285B126E452A61EF8CFB294712863FF595DBCAE`.
- [ ] `lumen.exe` e `lumen-hook.exe` de `windows-latest` continuam os da 0.7.9 (o workflow não os atualiza).
- [ ] Checkpoints reais L8.1–L8.6 e da triagem: **NOT_RUN**.

### Windows 0.7.11 — animação do cristal na saudação inicial

- [x] Pedido explícito do proprietário em 2026-11-16 para corrigir o ícone ainda antigo ao iniciar e publicar uma release versionada (`playertwo1/lumen`).
- [x] Saudação inicial da ilha no Lumen agora mostra `/lumen-crystal.gif` uma vez e termina no PNG; `prefers-reduced-motion` usa o PNG estático.
- [x] Validações locais: `python scripts/test-whats-new.py windows` (`0.7.11: 1 item em 1 idioma`), `npx tsc --noEmit`, `npm test` (`750/750`), `npm run build`, `cargo test --lib` (`825` passaram, `10` ignorados; manifesto Common-Controls v6 embutido no exe de teste) e `npm run pack`.
- [x] Preflight Windows `44004540059` passou; upgrade sintético MSI/NSIS preservou os dados de usuário.
- [x] Microsoft Defender examinou os artefatos de preflight e os quatro arquivos de `windows-latest`; em todos, código 0 e `found no threats`.
- [x] SHA-256 dos assets finais (iguais aos digests do GitHub):
  - Setup `Lumen-Windows-0.7.11-setup.exe`: `8CB608BA8EB94F02EE66DE68AF0E4596490282A0FA7BCBB2D1C3AB4E84F0CC56`.
  - MSI `Lumen-Windows-0.7.11.msi`: `7226F72D870B83B65E909A74B4323F887CC151190C8DDB44C0E81EFA470CBEE1`.
  - App portátil no `windows-latest` (`lumen.exe`): `1C85CBFC71E11AF91A7FAFDC7088CEF69E2C52265F138691DDC1D20A23AA24E0`.
  - Hook no `windows-latest` (`lumen-hook.exe`): `EDBE691B65120072DFF141D32DB727137510B85C56ADBF92AE6EF08AF9BBA373`.
- [x] Merge enviado para `origin/main` em `1dd26de` (inclui `d083612`); tag `windows-v0.7.11`; workflow `44007478316` concluiu com sucesso, publicou [Windows 0.7.11](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.11) e atualizou `windows-latest`.
- [ ] Proprietário validar visualmente a saudação na instalação atualizada do Windows; continua **NOT_RUN**.

### Windows 0.7.10 — cristal no ícone de abertura e atualização do ícone no Windows Search

- [x] Pedido explícito do proprietário em 2026-11-16 para corrigir o ícone/abertura e publicar uma release versionada (`playertwo1/lumen`).
- [x] Validações locais: `python scripts/test-whats-new.py windows` (`0.7.10: 1 item em 1 idioma`), `npx tsc --noEmit`, `npm test` (`750/750`), `npm run build`, `cargo test --lib` (`825` passaram, `10` ignorados; manifesto Common-Controls v6 embutido no exe de teste) e `npm run pack`.
- [x] Preflight Windows `43981119101` passou; upgrade MSI/NSIS de `0.7.9` para `0.7.10` preservou os dados sintéticos.
- [x] Microsoft Defender examinou os quatro artefatos finais publicados em `windows-latest`: código 0 e `found no threats`. Os hashes dos instaladores finais diferiram do preflight e foram examinados após o download.
- [x] SHA-256 dos artefatos finais:
  - Setup `Lumen-Windows-0.7.10-setup.exe`: `26EA6A62C20CBB4F131C8710759D864F80EAD399CA7F9B7B213AE1B9ABE6CD5E`.
  - MSI `Lumen-Windows-0.7.10.msi`: `CE7E2E83A6F21DDD60647618D27C8FFE4E1C32482DE79298684AB76E17421EE0`.
  - App portátil `lumen.exe`: `1C85CBFC71E11AF91A7FAFDC7088CEF69E2C52265F138691DDC1D20A23AA24E0`.
  - Hook `lumen-hook.exe`: `EDBE691B65120072DFF141D32DB727137510B85C56ADBF92AE6EF08AF9BBA373`.
- [x] `main` integrada e enviada (`ed68389`); tag `windows-v0.7.10` publicada; workflow `43984761236` concluiu com sucesso e atualizou [Windows 0.7.10](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.10) e `windows-latest`.
- [ ] Proprietário validar visualmente após instalar/atualizar no Windows, incluindo pesquisa do Menu Iniciar e abertura do Hub. Continua **NOT_RUN**.

- [x] CHANGELOG contém seção desta versão e README tem linha na tabela de versões.
- [x] `windows/src/whats-new/whats-new.json` tem 1 item em 14 línguas; `python scripts/test-whats-new.py windows` passa.
- [x] A versão é idêntica em `windows/package.json`, `windows/package-lock.json`, `windows/Cargo.toml`, nas entradas `coucou` e `coucou-hook` de `windows/Cargo.lock` e em `windows/src-tauri/tauri.conf.json` (0.6.5).
- [x] Build/installer não assinado gerado e SHA-256 conferido; não comprar nem exigir certificado. Release `windows-v0.6.5`, setup `baf5092fdfaf1b7034a2a31a4d7184f782dd00b8dfba7aace870a09586ac05e9`, MSI `2f062e8c430e9a63f9882a3d17ce7d0b8eb86b240b7289e21cd2e6cd5c2c61d1`.
- [x] Antes da tag, executar manualmente `Windows` em `windows.yml` no branch de release; baixar os artefatos e examiná-los com Microsoft Defender. Preflight `43346487966`; Defender sem detecções.
- [x] Enviar a tag `windows-vX.Y.Z` ao fork. A tag `windows-v0.6.5` foi enviada; o evento não iniciou um run automaticamente.
- [x] Conferir a execução, a release e os assets em `playertwo1/coucou`; workflow manual no tag `43348587966` concluiu com sucesso e publicou [Windows 0.6.5](https://github.com/playertwo1/coucou/releases/tag/windows-v0.6.5).
- [x] Comparar os SHA-256 dos instaladores publicados com o preflight. Os hashes diferiram; os assets finais foram baixados, conferidos com os digests do GitHub e examinados diretamente pelo Defender sem detecções (evento 1001, exame `{9AD2DD74-E9E4-4DCE-8E77-D2954870AA9F}`).
- Nunca executar esta lista de publicação sem o proprietário pedir release.

### Windows 0.7.9 — Claude Code via `claude.cmd` corrigido na limpeza do ditado, no chat sem chave e nos resumos (publicação local)

- [x] Pedido explícito do proprietário em 2026-11-16 para fazer commit e release (`playertwo1/lumen`, publicação local `no-github-actions`).
- [x] Validações locais: `python scripts/test-whats-new.py windows` (`0.7.9: 2 items in 1 languages`), `cargo test --lib` (`825` passaram, `10` ignorados; manifesto Common-Controls v6 embutido no exe de teste com `mt.exe`), execução real ignorada `a_real_run_takes_a_multi_line_system_prompt` contra o `claude.cmd` do npm (respondeu `pong`) e `npm run pack`. Interface sem mudança desde a 0.7.8 (`750/750`).
- [x] Microsoft Defender (`MpCmdRun.exe -Scan -ScanType 3 -File <arquivo> -DisableRemediation`) examinou individualmente os quatro artefatos gerados: código 0 e `found no threats`.
- [x] SHA-256 dos artefatos:
  - Setup `Lumen-Windows-0.7.9-setup.exe`: `74ECA2D8E66A39FD1DD5FB76C7FAE55196E915C45C2F830F0CF5B3A1E57C181C`.
  - MSI `Lumen-Windows-0.7.9.msi`: `9274098DD9D1982524D3E3EE7EC58542FACA14C44C799D3FCB3E1BB0748C9E5A`.
  - App portátil `lumen.exe`: `1C85CBFC71E11AF91A7FAFDC7088CEF69E2C52265F138691DDC1D20A23AA24E0`.
  - Hook `lumen-hook.exe`: `EDBE691B65120072DFF141D32DB727137510B85C56ADBF92AE6EF08AF9BBA373`.
- [x] Push para `origin` (`playertwo1/lumen`), tag `windows-v0.7.9`, publicação via `gh release create windows-v0.7.9` e atualização da release móvel `windows-latest`.
- [ ] Proprietário validar no notebook: ditar com a limpeza ligada e ver o texto revisado (sem `clean-up skipped` no log). Continua **NOT_RUN**.

### Windows 0.7.8 — Whisper Large v3 Turbo no ditado, texto ditado mantido na área de transferência, ícone cristal e Fase M1 do Mochi (publicação local)

- [x] Pedido explícito do proprietário em 2026-11-16 para fazer commit e release (`playertwo1/lumen`, publicação local `no-github-actions`).
- [x] Validações locais: `python scripts/test-whats-new.py windows` (`0.7.8: 3 items in 1 languages`), `npx tsc --noEmit`, `npm test` (`750/750`), `cargo test --lib` (`824` passaram, `9` ignorados; o exe de teste precisou do manifesto Common-Controls v6 embutido com `mt.exe`, falha de ambiente que também ocorre sem a mudança), `cargo test` em `windows/hook/` (`42/42`) e `npm run pack`.
- [x] Microsoft Defender (`MpCmdRun.exe -Scan -ScanType 3 -File <arquivo> -DisableRemediation`) examinou individualmente os quatro artefatos gerados: código 0 e `found no threats`.
- [x] SHA-256 dos artefatos:
  - Setup `Lumen-Windows-0.7.8-setup.exe`: `2F95354F3E53168CA2A17E49B375D9EF8A87856A18B0D6704C69172CB8EC47EE`.
  - MSI `Lumen-Windows-0.7.8.msi`: `69A05C6E7DEB867FDC8A253A71795A63BC0CB78DE63236B2867AAB89B08D1055`.
  - App portátil `lumen.exe`: `7221AD2B93486A69DD8709295D3D8562DD5302C9873DF324DA3537B5F1E7402F`.
  - Hook `lumen-hook.exe`: `28A727DA8A485EBE3ECF38200E4A28FC350F27ACD70B78471EEC220B8D8ACD4F`.
- [x] Push para `origin` (`playertwo1/lumen`), tag `windows-v0.7.8`, publicação via `gh release create windows-v0.7.8` e atualização da release móvel `windows-latest`.
- [ ] Proprietário validar no notebook: baixar o Whisper, ditar em português com Whisper (precisão e velocidade), texto colado no campo e Ctrl+V colando de novo. Continua **NOT_RUN**.

### Windows 0.7.7 — Notch e pílula arrastáveis até a borda, pílula Em cima/Escondida e engrenagem direto nos Ajustes (publicação local)

- [x] Pedido explícito do proprietário em 2026-11-16 para fazer commit e gerar uma release `.exe` versionada (`playertwo1/lumen`, publicação local `no-github-actions`).
- [x] Validações locais: `python scripts/test-whats-new.py windows` (`0.7.7: 3 items in 1 languages`), `npx tsc --noEmit`, `npm test` (`727/727`), `cargo test --lib` (`755` passaram, `9` ignorados), `cargo test` em `windows/hook/` (`37/37`) e `npm run pack`.
- [x] Microsoft Defender (`MpCmdRun.exe -Scan -ScanType 3 -File <arquivo> -DisableRemediation`) examinou individualmente os quatro artefatos gerados: código 0 e `found no threats`.
- [x] SHA-256 dos artefatos:
  - Setup `Lumen-Windows-0.7.7-setup.exe`: `9BD4880EB7915CCB3886D3618D82578062D3E1DA34F4AC2EC3C7E0D3E76CFB46`.
  - MSI `Lumen-Windows-0.7.7.msi`: `3218CF1B026F83E501695210CF4A9ED16821817B887BE2A66D28385350DEDCA2`.
  - App portátil `lumen.exe`: `318868DEEA24C405E319D878D1DFF5526BA5CEF3DD38CAB28C824610276855D1`.
  - Hook `lumen-hook.exe`: `41AD04B1C85E3EFE544DC7D371B1DDD1C35894B7A2692465360D5896D6F6FED0`.
- [x] Push para `origin` (`playertwo1/lumen`), tag `windows-v0.7.7`, publicação via `gh release create windows-v0.7.7` e atualização da release móvel `windows-latest`.
- [ ] Proprietário validar no notebook: arrastar o notch e a pílula até cada borda, Posição da pílula Em cima/Escondida e a engrenagem abrindo Ajustes → Geral. Continua **NOT_RUN**.

### Windows 0.7.6 — Triagem do MailCraft no lugar do cartão do Outlook (publicação local)

- [x] Pedido explícito do proprietário em 2026-11-16 para fazer commit/merge na `main` e publicar uma nova versão `.exe` no GitHub (`playertwo1/lumen`, publicação local `no-github-actions`).
- [x] Validações locais: `python scripts/test-whats-new.py windows` (`0.7.6: 2 items in 1 languages`), `npx tsc --noEmit`, `npm test` (`727/727`), `cargo test --lib` (`752` passaram, `9` ignorados), `cargo test` em `windows/hook/` (`37/37`) e `npm run pack`.
- [x] Microsoft Defender (`MpCmdRun.exe -Scan -ScanType 3 -File <arquivo> -DisableRemediation`) examinou individualmente os quatro artefatos gerados: código 0 e `found no threats`.
- [x] SHA-256 dos artefatos:
  - Setup `Lumen-Windows-0.7.6-setup.exe`: `D685FF8FB192EAB876F12C5CA2D8F12DA270CF7E021B67F1CEED7B0CA4208EAD`.
  - MSI `Lumen-Windows-0.7.6.msi`: `F1607230412A2C54585CCABE1E2CEEEF9A3A2A45055A4C84D94A517261E0E13E`.
  - App portátil `lumen.exe`: `81441EE741A7DEDEC40847F0D3F5AA108CDC769F2085387A94F4889150303AA5`.
  - Hook `lumen-hook.exe`: `B0B3420E993324041CBC516346B381E4C99099A1B017539941060C06B0798F5D`.
- [x] Push para `origin` (`playertwo1/lumen`), tag `windows-v0.7.6`, publicação via `gh release create windows-v0.7.6` e atualização da release móvel `windows-latest`.
- [ ] Proprietário validar no notebook a Triagem do MailCraft com a caixa real (classificação, recomendações e botões Importante/Marcar lida). Continua **NOT_RUN**.

### Windows 0.7.5 — Atalhos no Notch aberto, Limpar avisos do Mail, seta Abrir funcional e QR de pareamento ampliado (publicação local)

- [x] Pedido explícito do proprietário em 2026-11-15 para consolidar as alterações na `main`, gerar o instalador `.exe` / release e publicar no GitHub (`playertwo1/lumen`, publicação local `no-github-actions`).
- [x] Validações locais: `python scripts/test-whats-new.py windows` (`0.7.5: 3 items in 1 languages`), `npx tsc --noEmit`, `npm test` (`726/726`), `npm run build`, `cargo test --lib` (`748` passaram, `9` ignorados), `cargo test` em `windows/hook/` (`37/37`) e `npm run pack`.
- [x] Microsoft Defender (`MpCmdRun.exe -Scan -ScanType 3 -File <arquivo> -DisableRemediation`) examinou individualmente os quatro artefatos gerados: código 0 e `found no threats`.
- [x] SHA-256 dos artefatos:
  - Setup `Lumen-Windows-0.7.5-setup.exe`: `2FAEC0AA83EC10CFBEA94D1DD9A90AFD3FED244723D8F48CDC023D8423933E3E`.
  - MSI `Lumen-Windows-0.7.5.msi`: `7E2C884B971CE9D3AA73490A2BEBF512C006F083967BA42A0BDFD767A2D0CE01`.
  - App portátil `lumen.exe`: `843B89BECA1145EC27C8FDDA0D42A5A68DAC40FE4A9858836DFB4568915286FC`.
  - Hook `lumen-hook.exe`: `99F0B7FBCB91125B8852F20C0580EE334FF211BFCC8BDA5ED2C4E48089C39037`.
- [x] Push para `origin` (`playertwo1/lumen`), tag `windows-v0.7.5`, publicação via `gh release create windows-v0.7.5` e atualização da release móvel `windows-latest` (`Lumen-Windows.msi` e `Lumen-Windows-setup.exe`).
- [ ] Proprietário validar no notebook: novos atalhos de Anotador e E-mail no Notch aberto, botão Limpar nos avisos do Mail, seta `↗` Abrir com MailCraft/Codex/Claude/Antigravity em foco e leitura do QR code ampliado de pareamento. Continua **NOT_RUN**.

### Windows 0.7.4 — Google no Lumen (L7), redesign editorial do Hub, Notch 2A e personas vivas (publicação local)

- [x] Pedido explícito do proprietário em 2026-11-15 para consolidar as alterações na `main`, gerar os instaladores/executáveis versionados e publicar no GitHub (`playertwo1/lumen`, publicação local `no-github-actions`).
- [x] Validações locais: `python scripts/test-whats-new.py windows` (`0.7.4: 3 items in 1 languages`), `npx tsc --noEmit`, `npm test` (`721/721`), `npm run build` (`tsc --noEmit && vite build`), `cargo test --lib` (`743` passaram, `9` ignorados), `cargo test` em `windows/hook/` (`37/37`) e `npm run pack`.
- [x] Microsoft Defender (`MpCmdRun.exe -Scan -ScanType 3 -File <arquivo> -DisableRemediation`) examinou individualmente os quatro artefatos gerados: código 0 e `found no threats`.
- [x] SHA-256 dos artefatos:
  - Setup `Lumen-Windows-0.7.4-setup.exe`: `ED9D15AF5FFFCD868B151388FF7F19FD984895CF01351BD6ECABEC0B7732BA22`.
  - MSI `Lumen-Windows-0.7.4.msi`: `4209C39D5A80EF226710C8250BE010522401CC95715F551CECF530DA82F2E420`.
  - App portátil `lumen.exe`: `2DCFBF6E48A0605D60C180527E2D946471DC37314F5E25F9468A37E149BF2B98`.
  - Hook `lumen-hook.exe`: `C78837624E06153EF61E5EC7EE3CD2D425942EC22872E47C35A7050ACCE0F5FC`.
- [x] Publicação local via `gh release create windows-v0.7.4` em `playertwo1/lumen` e atualização da release móvel `windows-latest` (`Lumen-Windows.msi` e `Lumen-Windows-setup.exe`).
- [ ] Proprietário validar no uso real: login OAuth Google, backup/restauração no Drive (`Segunda Mente/Lumen-PC`), criação confirmada de eventos no Calendar (`L7`) e novo Notch 2A + Hub redesenhado no notebook. Continua **NOT_RUN**.

### Windows 0.7.3 — L6.2 pareamento via relay, L6.3 sync E2EE de tarefas, L6.4 cancelamento cruzado e animação P3 (publicação local)

- [x] Pedido explícito do proprietário em 2026-11-15 para criar e publicar a release `0.7.3` localmente (`no-github-actions`) para validação da ponte com a Segunda Mente (`v1.0.48+133`).
- [x] Validações locais: `python scripts/test-whats-new.py windows` (`0.7.3: 3 items in 1 languages`), `npx tsc --noEmit`, `npm test` (`699/699`), `npm run build` (`tsc --noEmit && vite build`), `cargo test --lib` (`727` passaram, `9` ignorados), `cargo test` em `windows/hook/` (`37/37`), `npm test` em `android/relay/` (`26` worker + `37` node) e `npm run pack`.
- [x] Microsoft Defender (`MpCmdRun.exe -Scan -ScanType 3 -File <arquivo> -DisableRemediation`) examinou individualmente os quatro artefatos gerados: código 0 e `found no threats`.
- [x] SHA-256 dos artefatos:
  - Setup `Lumen-Windows-0.7.3-setup.exe`: `630AD859149763006F69A0A145B38FC25D71AEEFAFDEF3D5E44CB56E91B95DDE`.
  - MSI `Lumen-Windows-0.7.3.msi`: `A411712EFB7DE4976D819EA6902821EC2AAD7853ED4680A627689099C834E973`.
  - App portátil `lumen.exe`: `D7D50848180453E995599D8431A786875D3083D8A6AC10AB3EABD9495C039819`.
  - Hook `lumen-hook.exe`: `982A7356E5E3333D7C817E7CC3FE458B8D02C296306630AD77CE550D157B91EA`.
- [x] Publicação local via `gh release create windows-v0.7.3` em `playertwo1/lumen` e atualização da release móvel `windows-latest` (`Lumen-Windows.msi` e `Lumen-Windows-setup.exe`).
- [ ] Proprietário instalar a `0.7.3` no notebook e validar ponta a ponta o pareamento e sync de tarefas via relay com o Galaxy S25 Ultra (`v1.0.48+133`). Continua **NOT_RUN**.

### Windows 0.7.2 — L4 Tarefas, L5 MailCraft/Outlook, L6.1 Relay DO SQLite e heróis Lumen (publicação local)

- [x] Pedido explícito do proprietário em 2026-11-14 para criar e publicar a release `0.7.2` localmente (`no-github-actions`).
- [x] Validações locais: `python.exe scripts/test-whats-new.py windows` (`0.7.2: 3 items in 1 languages`), `npx tsc --noEmit`, `npm test` (`692/692`), `npm run build` (`tsc --noEmit && vite build`), `cargo test --lib` (`701` passaram, `9` ignorados), `cargo test` em `windows/hook/` (`37/37`), `npm test` em `android/relay/` (`26` worker + `37` node) e `npm run pack`.
- [x] Microsoft Defender (`MpCmdRun.exe -Scan -ScanType 3 -File <arquivo> -DisableRemediation`) examinou individualmente os quatro artefatos gerados: código 0 e `found no threats`.
- [x] SHA-256 dos artefatos:
  - MSI `Lumen-Windows-0.7.2.msi`: `8F64D8D37E3162F8D3912F44C52A27645BB3FDCE123D0DA098B0852FAE594DCB`.
  - Setup `Lumen-Windows-0.7.2-setup.exe`: `09A2FB08F1C9ECA30DB5DB07112D06895924CA14FA9A40D094790EB4805C8EED`.
  - App portátil `lumen.exe`: `EE76731F8E9C84C184B46407FA296003ECFEBEED5F9D99CA555EBF252334309C`.
  - Hook `lumen-hook.exe`: `E6FFA12AB1B94BE9A64859C8C789467136D74A414DCE3C1794AC2F5DFB59FD97`.
- [x] Publicação local via `gh release create windows-v0.7.2` em `playertwo1/lumen` e atualização da release móvel `windows-latest` (`Lumen-Windows.msi` e `Lumen-Windows-setup.exe`).
- [ ] Proprietário instalar a `0.7.2` (ou atualizar da `0.7.1` via `playertwo1/lumen`) e validar no uso real L3 (ditado e comentário sem duplicar), L4 (captura `Ctrl+Alt+K` e Toast nativo) e L5 (MailCraft resumo seguro e rascunho sem envio). Continua **NOT_RUN**.

### Windows 0.7.1 — 15 Personas da Segunda Mente, Sync via ADB e novos companheiros Canvas (publicação local)

- [x] Pedido explícito do proprietário em 2026-11-14 para versionar como `0.7.1`, incorporar catálogo oficial das 15 personas da Segunda Mente com suporte YAML/Tavern, sync via celular Android (ADB) e novos companheiros Canvas (Grok, Hermes Desktop, ajustes no Antigravity e Genérico), empacotar e publicar localmente (`no-github-actions`).
- [x] Validações locais: `python scripts/test-whats-new.py windows` (`0.7.1: 3 items in 1 languages`), `npx tsc --noEmit`, `npm test` (`681/681`), `npm run build` (`tsc --noEmit && vite build`), `cargo test --lib` (`680` passaram, `9` ignorados), `cargo test` em `windows/hook/` (`37/37`) e `npm run pack`.
- [x] Microsoft Defender (`MpCmdRun.exe -Scan -ScanType 3 -File <arquivo> -DisableRemediation`) examinou individualmente os quatro artefatos gerados: código 0 e `found no threats`.
- [x] SHA-256 dos artefatos:
  - MSI `Lumen-Windows-0.7.1.msi`: `00F47FDA309C2965671456D3C8BEA26196017C6798D046A1BD3B71E62EB559C9`.
  - Setup `Lumen-Windows-0.7.1-setup.exe`: `AD18558C87CA5E138717C635EA9E6E132FED0CC1BBFE3DB52D7095D430514FA2`.
  - App portátil `lumen.exe`: `EDBE3C95FEA5948B57747D020E653647DD0D29B9918A24D1CC3D83DCFDCAB15C`.
  - Hook `lumen-hook.exe`: `B08BF0C549EFA0A19A4B10D72FD4FD97E3126E7ECEE7FDAC4E16715F78547CA0`.
- [x] Publicação local via `gh release create windows-v0.7.1` em `playertwo1/lumen` e atualização da release móvel `windows-latest` (`Lumen-Windows.msi` e `Lumen-Windows-setup.exe`).
- [ ] Proprietário instalar a `0.7.1` (ou atualizar da `0.7.0` via `playertwo1/lumen`), validar as 15 personas, sincronização ADB e novos companheiros no notebook. Continua **NOT_RUN**.

### Windows 0.7.0 — Etapa L3 (Anotador, personas e animação P3) e links completos para `playertwo1/lumen` (publicação local)

- [x] Pedido explícito do proprietário em 2026-11-14 para versionar como `0.7.0`, apontar links/atualizador para o repositório próprio `playertwo1/lumen`, empacotar e publicar localmente (`no-github-actions`).
- [x] `update.rs` já apontava para `playertwo1/lumen` desde a `0.6.18`; `share.ts` e `whats-new.ts` foram atualizados para `playertwo1/lumen` nesta release. `lumen.exe` não contém a string `playertwo1/coucou` e contém `playertwo1/lumen`.
- [x] Validações locais: `python scripts/test-whats-new.py windows` (`0.7.0: 3 items in 1 languages`), `npm run build` (`tsc --noEmit && vite build`), `npm test` (`676/676`), `cargo test --lib` (`676` passaram, `8` ignorados), `cargo test` em `windows/hook/` (`37/37`) e `npm run pack`.
- [x] Microsoft Defender (`MpCmdRun.exe -Scan -ScanType 3 -File <arquivo> -DisableRemediation`) examinou os quatro arquivos: código 0 e `found no threats`.
- [x] SHA-256:
  - MSI `Lumen-Windows-0.7.0.msi`: `FB7D6D625A598DF3CDA3E84C1171BB5F3C366BA12155AB30316ECD8BF5FD1F87`.
  - Setup `Lumen-Windows-0.7.0-setup.exe`: `E053F9A40B2EFE48683BB519F14AEC435882CB460DED4234FB13F848B4D26CF2`.
  - App `lumen.exe`: `1AA310EB0708E0A5FAAADE78C39683B627129909FF87E5616389FB522311DAC2`.
  - Hook `lumen-hook.exe`: `A9312C960360CC68A57828040519ACD122D969B46BD9BA6550363265C701C43E`.
- [ ] Proprietário instalar a `0.7.0` (ou atualizar da `0.6.18` via `playertwo1/lumen`), testar o Checkpoint L3 real no notebook e confirmar o fluxo de atualização em `playertwo1/lumen`. Continua **NOT_RUN**.

### Windows 0.6.18 — personagens (L1.4) e repositório próprio (publicação local)

- [x] Pedido do proprietário em 2026-11-14: publicar as correções dos personagens e sair do fork. Repositório novo público `playertwo1/lumen`, com o histórico e as tags do fork. O remote `origin` passa a ser `playertwo1/lumen`; o fork antigo virou o remote `fork`.
- [x] `update.rs` procura releases em `playertwo1/lumen`; a string antiga não aparece mais no `lumen.exe`. A 0.6.18 também é publicada em `playertwo1/coucou`, como ponte para os apps até a 0.6.17.
- [x] Validações locais: `python scripts/test-whats-new.py windows`, `npx tsc --noEmit`, `npm test` (674/674), `npm run build`, `cargo test --lib` (670 passaram, 8 ignorados) e `npm run pack`. GitHub Actions desabilitado no fork; build local.
- [x] Microsoft Defender, assinaturas `1.463.288.0`, examinou os quatro binários: código 0 e `found no threats`.
- [x] SHA-256:
  - MSI `Lumen-Windows-0.6.18.msi`: `B3AD2D04B2E8765B1DBC2B0D5CAAA1ADBF85153A38F411C9C66AC363016931A8`.
  - Setup `Lumen-Windows-0.6.18-setup.exe`: `16C9977BB697DE870BAFABC81E96F42B08C166D579AB4E1CAABF25178EF78FAC`.
  - App `lumen.exe`: `F1D67C33FC919A120CA9DF48331F4959D3C571A3156864D4683A8A0B32F61FEF`.
  - Hook `lumen-hook.exe`: `0587AF505AD0A2516522A1312883B72FE35710AD94141B1BD93D20EA7BDC976D`.
- [ ] Proprietário atualizar uma instalação 0.6.17 pelo atualizador do app (ponte pelo fork) e confirmar que a 0.6.18 procura a próxima versão em `playertwo1/lumen`. Continua **NOT_RUN**.

### Windows 0.6.17 — chat com internet e localização (publicação local)

- [x] Pedido do proprietário em 2026-11-14 para empacotar e, em seguida, autorização para publicar. Build local (GitHub Actions desabilitado). Os SHA-256 dos instaladores foram conferidos de novo e o Defender reexaminou o MSI e o setup sem ameaças antes da publicação. A tag aponta para o commit empacotado; a `main` recebeu depois um merge com as correções dos personagens (L1.4), ainda fora desta build.
- [x] Validações locais: `python3 scripts/test-whats-new.py windows`, `npx tsc --noEmit`, `npm test` (673/673), `npm run build`, `cargo test --lib` (670 passaram, 8 ignorados) e `npm run pack`.
- [x] Microsoft Defender examinou os quatro arquivos com `MpCmdRun.exe -Scan -ScanType 3 -File <arquivo> -DisableRemediation`: código 0 e `found no threats`.
- [x] SHA-256:
  - MSI `Lumen-Windows-0.6.17.msi`: `CA10E5338648F97663E3DA3C762E53834C1315456CBDF92C9135E47F22DB1ED4`.
  - Setup `Lumen-Windows-0.6.17-setup.exe`: `460611D9E2CF3DC4D123A524C98828C7D57D8377F9387C4C63BE20968684CB94`.
  - App `lumen.exe`: `5DACC5782177D6E0FAFF9AE17623E0A0EDC19560FF628F86F995D83AAFB2E2DF`.
  - Hook `lumen-hook.exe`: `180DDDB1139A02D9D21ED8A36CF7FD6C0A2F5AB34337EF106B4C4FF22DB7ED0E`.
- [ ] Proprietário instalar a 0.6.17 e testar o clima com a conta ChatGPT real e a cidade salva. Continua **NOT_RUN**.

### Windows 0.6.16 — correção do login ChatGPT (publicação local)

- [x] Pedido explícito do proprietário em 2026-11-14. O GitHub Actions está desabilitado no repositório (`HTTP 422: Actions has been disabled`), então a build e a publicação foram locais, como na 0.6.15.
- [x] Causa corrigida: o Credential Manager do Windows recusa valores acima de 2560 bytes e os tokens OAuth passavam disso. `secrets.rs` divide valores longos em partes de 800 caracteres.
- [x] Validações locais: `python scripts/test-whats-new.py windows`, `npx tsc --noEmit`, `npm test` (673/673), `npm run build`, `cargo test --lib` (665 passaram, 8 ignorados) e `npm run pack`.
- [x] Microsoft Defender, assinaturas `1.463.288.0`, examinou individualmente os quatro binários com `MpCmdRun.exe -Scan -ScanType 3 -File <arquivo> -DisableRemediation`: código 0 e `found no threats`.
- [x] SHA-256 dos artefatos publicados:
  - MSI `Lumen-Windows-0.6.16.msi`: `5EB4DF72741D61B74D68612037AE93666ADF32BBCAE89D415848E208222E298C`.
  - Setup `Lumen-Windows-0.6.16-setup.exe`: `FE95D36E1523E2E2F6664650D7A68BEFEA36B32AF020DC6326741CB04F752AA8`.
  - App `lumen.exe`: `E32BF18F43F672710CD5706ACB73815C7C5DB45ACC4000398D239FEC7871834C`.
  - Hook `lumen-hook.exe`: `90E489E359E46C1DC97FD71158843B7BCEE37B73368EC4AA20996DE5802A5B54`.
- [ ] Proprietário validar o login real com ChatGPT (L2.1). Continua **NOT_RUN** até esse teste.

### Windows 0.6.15 — L1.4d-3/d-4 e L2.2 Chat com login ChatGPT (publicação local)

- [x] Pedido explícito do proprietário em 2026-11-14 para publicar `windows-v0.6.15` 100% localmente (`no-github-actions`), sem executar GitHub Actions nem rodar `test-lumen-upgrade.ps1` destrutivo no perfil local.
- [x] Validações locais: `python scripts/test-whats-new.py windows` (`0.6.15: 2 items in 1 languages`), `npm run icons`, `npx tsc --noEmit`, `npm test` (673/673), `cargo test --manifest-path src-tauri/Cargo.toml --lib` (664 passaram, 8 ignorados) e `npm run pack` (`Lumen-Windows-0.6.15.msi` 12,45 MB e `Lumen-Windows-0.6.15-setup.exe` 8,95 MB).
- [x] Microsoft Defender, assinaturas `1.463.288.0` (13/11/2026 15:38:53), examinou individualmente os quatro binários/instaladores locais com `MpCmdRun.exe -Scan -ScanType 3 -File <arquivo> -DisableRemediation`; os quatro retornaram código 0 e `found no threats`.
- [x] SHA-256 dos artefatos locais publicados:
  - MSI `Lumen-Windows-0.6.15.msi`: `BBCEC30907F2E01C1052D240BD8EC71E8D84866666AAF5C3E91194065A7EF7FE`.
  - Setup `Lumen-Windows-0.6.15-setup.exe`: `4BAD63F08E16291F3DFB0229430DA8C3E5CB69A021D7510BFBC7C09FBCBE2E47`.
  - App `lumen.exe`: `D352F490358D3B7CB3A860B2F49D3EE858EACC02789E3310689FD871EF2F7B5E`.
  - Hook `lumen-hook.exe`: `4A172A24F8C782313814907AB437638B9F1FF02D36A90F175A4709D824418F64`.
- [x] Publicação local via `gh release create windows-v0.6.15` e atualização dos assets de `windows-latest` (`Lumen-Windows.msi` e `Lumen-Windows-setup.exe`) apontando para os binários desta build. Release: https://github.com/playertwo1/coucou/releases/tag/windows-v0.6.15.
- [ ] Proprietário validar no uso real: personagens e animações P1/P2 (`L1.4`), cenários da migração (`L1.3`) e login + chat ChatGPT (`L2.1` + `L2.2`). Testes reais seguem **NOT_RUN** até essa verificação.

### Windows 0.6.14 — L2.1 Sign in with ChatGPT

- [x] Autorização recorrente do proprietário para publicar cada etapa depois dos testes sintéticos, registrada em `docs/ROADMAP.md`.
- [x] Validações locais: `npx tsc --noEmit`, `npm test` (659/659), `npm run build`, `cargo test --manifest-path windows/Cargo.toml -p coucou --lib` (660 passaram, 8 ignorados) e `python scripts/test-whats-new.py windows`.
- [x] Workflow manual `Windows` no branch `codex/l2-chatgpt-oauth`, commit `fb3dabafc8558584c5a2ba55e81077e654e66d0a`: CI `43477378762` concluiu com sucesso. Build, testes, notas, ícones, empacotamento e upgrade sintético MSI/NSIS passaram.
- [x] Microsoft Defender, assinaturas `1.463.281.0` (13/11/2026), examinou individualmente os quatro artefatos baixados com `MpCmdRun.exe -Scan -ScanType 3 -File <arquivo> -DisableRemediation`; os quatro retornaram código 0 e “found no threats”. A verificação personalizada da pasta também concluiu sem detecções (evento 1001, exame `{15EB8CCB-EF55-4D39-8DDF-4032CB8A1B5E}`).
- [x] SHA-256 dos artefatos do preflight:
  - MSI `Lumen-Windows-0.6.14.msi`: `41F3852B4F967C7CE0FA5455EED6D3ACA49A98C449E3F9DC6421A60ADA240CB0`.
  - Setup `Lumen-Windows-0.6.14-setup.exe`: `49556A2C5650CC9C519CCB073AB87B3CE614CBA8BF2686361E37B283D55A165F`.
  - App portátil `lumen.exe`: `326B17A034865EBFEB1D9B178404E487CBEA6EDE1C9B22E8155FF388A1609495`.
  - Hook `lumen-hook.exe`: `49C7725C391D4BAA1B9B36198ADCC043C48A58E5D5BAE33034F352F1C25771C9`.
- [x] Integrado na `main` no commit `3129f5f7036cf46ceffec66dbd0bbc85857f53c5`; tag `windows-v0.6.14` publicada. Workflow da release [`43482202733`](https://github.com/playertwo1/coucou/actions/runs/43482202733) concluiu com sucesso, incluindo testes Node/Rust, empacotamento, upgrade sintético MSI/NSIS, publicação e atualização de `windows-latest`. Release: https://github.com/playertwo1/coucou/releases/tag/windows-v0.6.14.
- [x] Baixados os assets finais; os SHA-256 locais conferem com os digests do GitHub. Os instaladores finais foram examinados individualmente pelo Defender, assinaturas `1.463.281.0` (13/11/2026), sem ameaças detectadas.
  - Setup `Lumen-Windows-0.6.14-setup.exe`: `7C9453C21D7051CEF5E97ED345E6AED2E59F2A1B44A4EA224A1A9B5226027E9E`.
  - MSI `Lumen-Windows-0.6.14.msi`: `E7DC4037F732454D1C1E701BB67BA3445149036A0C57E941990F0746F693238E`.
- [x] `windows-latest` aponta para os mesmos assets finais; os digests publicados são idênticos aos da release `windows-v0.6.14`.
- [ ] Proprietário validar login, consentimento, persistência, duas contas, troca e saída. Login real permanece **NOT_RUN** até esse teste.

### Windows 0.6.13 — Lumen

- [x] Pedido de publicação autorizado pelo proprietário; identidade Bússola de papel escolhida.
- [x] Validações locais: `npx tsc --noEmit`, `npm test` (659/659), `npm run build`, `cargo test --lib` (650 passaram, 8 ignorados) e `python scripts/test-whats-new.py`.
- [x] Preflight CI `43424866776` no commit `252639a1efcb670fc16d2b6f5f267688887b430b`: build/empacotamento, testes do app e Rust, notas de release, ícones e upgrades sintéticos MSI/NSIS passaram.
- [x] Microsoft Defender com assinaturas `1.463.281.0` examinou os artefatos baixados do preflight; nenhum arquivo foi detectado (evento 1001, 2026-11-13).
- [x] SHA-256 dos artefatos do preflight:
  - MSI `Lumen-Windows-0.6.13.msi`: `A73368E15A3A2DA184C933F8939D48BB43946307C5BA387EFBA28D3E43C77674`.
  - Setup `Lumen-Windows-0.6.13-setup.exe`: `E98CC0713117828F1E14E9F7A70EE4E26326C9CD61FD7C1BDA4549B4172A5F3A`.
  - App portátil `lumen.exe`: `36F318E2EA17528E9C749E1710E38D7B0B9A007EB9F021D5C9729433CE3818CC`.
  - Hook `lumen-hook.exe`: `3295B2EC302610524E58C3BB32AA84FC8D5CAAA4DD05DCEEABB3764EEA5CBF82`.
- [x] Commit `c3b2af2` enviado a `main`; tag `windows-v0.6.13` publicada. CI de release `43428181413` concluiu com sucesso: https://github.com/playertwo1/coucou/actions/runs/43428181413. Release: https://github.com/playertwo1/coucou/releases/tag/windows-v0.6.13.
- [x] Assets finais baixados; SHA-256 local confere com os digests do GitHub. Os hashes diferem do preflight, então os instaladores finais foram examinados separadamente pelo Defender; nenhuma ameaça detectada (assinaturas `1.463.281.0`, evento 1001, 2026-11-13).
  - Setup `Lumen-Windows-0.6.13-setup.exe`: `FC60E4148044527FC78A4977EDA9B06636591D5C00CBD3D9BC2DF41C55F9D6B9`.
  - MSI `Lumen-Windows-0.6.13.msi`: `856D5CE0C08E51D236233803DF8C01766C6358B61178CBF977A371691E23EEB6`.
- [x] Release móvel `windows-latest` atualizada e verificada: contém somente `Lumen-Windows-setup.exe` e `Lumen-Windows.msi`; os dois assets antigos `Coucou-Windows-*` foram removidos dessa tag móvel. A release histórica `windows-v0.6.11` permanece disponível.
- [x] `README.md` e `windows/README.md` apontam os downloads, atualizações e nomes dos instaladores para Lumen. A tabela herdada de interações no guia Windows está identificada como não validada no app instalado.
- [x] Os instaladores não têm assinatura Authenticode (`NotSigned`); o fluxo não exige certificado e o Windows pode mostrar um aviso do SmartScreen.
- [ ] Proprietário instalará e avaliará no uso real; L1 permanece em avaliação até esse retorno.
