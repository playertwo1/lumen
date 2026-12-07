> **Arquivado em 2026-12-07.** Registro do que foi feito nesta etapa (roteiros e evidências). O que ainda falta dela está no [roadmap](../../../ROADMAP-FORK.md), o único lugar com pendências.

# J17 — dependências novas da etapa J e licenças (M10.4)

**Para o dono revisar** (Checkpoint M10.4). Preparado em 2026-12-07 pela PR `feat/j17-conferencia`. Nada aqui foi assumido como aprovado: a coluna "Conferido" diz o que foi lido nesta máquina e o que vem só do conhecimento do projeto (a confirmar).

## 1. Dependências de código (Rust e npm)

Comparação entre a tag `windows-v0.7.46` (antes da etapa J) e `origin/main` (0.7.52):

```
git diff windows-v0.7.46 origin/main -- windows/Cargo.toml windows/Cargo.lock windows/package.json windows/package-lock.json
```

**Resultado: nenhuma dependência nova.** As únicas diferenças são a troca do número de versão `0.7.46` → `0.7.52` em `windows/Cargo.toml`, `windows/Cargo.lock` (os pacotes `coucou` e `coucou-hook`), `windows/package.json` e `windows/package-lock.json`. `windows/src-tauri/Cargo.toml` e `windows/hook/Cargo.toml` não mudaram. Também não entrou arquivo de imagem, som, fonte ou ícone novo em `windows/` ou `docs/` nesse intervalo (só `.rs`, `.ts`, `.mjs`, `.md` e testes). Como o conjunto de crates e de pacotes npm é o mesmo da 0.7.46, as licenças delas não mudaram desde a última conferência do fork (o `cargo metadata` do `Cargo.lock` atual lista os mesmos pacotes).

O código novo da J (laços, cartões, vigias, adaptadores) usa só os crates que o `Cargo.toml` já declarava.

## 2. Ferramentas externas usadas pela etapa J (não vêm no instalador)

Nenhuma é empacotada, copiada nem redistribuída pelo Lumen: o dono as instala à parte e o Lumen só as localiza e chama como processo. Por isso as obrigações de redistribuição (aviso de licença, arquivo NOTICE) **não se aplicam ao Lumen**; valem para quem as instala. O instalador do Lumen continua com só o `coucou-hook.exe` próprio.

| Ferramenta | Fase | Versão que o Lumen aceita | Licença | Obrigações para o Lumen | Conferido |
|---|---|---|---|---|---|
| [Agent Desktop](https://github.com/lahfir/agent-desktop) (npm `agent-desktop`) | J15 | série 1, de 1.3 em diante (testado com 1.3.1) | Apache-2.0 (campo `license` do `package.json` instalado, 1.3.1) | Nenhuma: só é chamado como programa. O pacote npm não traz o arquivo `LICENSE` na pasta instalada; o `package.json` aponta o repositório `vercel-labs/agent-desktop`, enquanto o README do Lumen cita `lahfir/agent-desktop`. **Dono: confirmar qual é o repositório oficial.** | `package.json` lido nesta máquina |
| [Agent Browser](https://github.com/vercel-labs/agent-browser) (npm `agent-browser`) | J16 | série 0, de 0.42 em diante (testado com 0.42.0) | Apache-2.0 (`LICENSE` e `package.json` instalados, 0.42.0) | Nenhuma: só é chamado como programa. | `LICENSE` lido nesta máquina |
| Navegador do Agent Browser (baixado por `agent-browser install`) | J16 | o que o Agent Browser instalar | Licenças do próprio navegador (a confirmar quando o dono rodar o comando) | Nenhuma para o Lumen; o navegador usa uma pasta de perfil só do Lumen, sem cookies do dono. | A confirmar |
| [GitHub CLI `gh`](https://github.com/cli/cli) | J12 (ajudantes) e vigia de CI | qualquer instalada e autenticada pelo dono (aqui: 2.101.0) | MIT (conhecimento do projeto) | Nenhuma: só é chamado como programa. | Versão lida; licença a confirmar |
| `ffmpeg` | J14 (voz do WhatsApp) | opcional; usado só se existir no `PATH` | LGPL-2.1+ ou GPL-2+, conforme a compilação instalada (aqui: build `full` da gyan.dev, que é GPL) | Nenhuma para o Lumen (não é empacotado nem ligado ao código). Sem ele, só o formato WAV é aceito. | Versão lida; licença a confirmar |
| CLIs de agentes de código (Claude Code, Codex, Antigravity/Gemini) | J11 (delegar) | as que o dono já usa | Cada uma tem o seu termo (Codex: Apache-2.0; Claude Code: termos comerciais da Anthropic) | Nenhuma: o Lumen abre a CLI do dono num terminal, com o pedido como um único argumento literal. | A confirmar |
| `cua-driver` (trycua) | J15.0c | **não usado** | MIT na página oficial (o Bench é FSL-1.1-MIT e o `cua-perception` não é MIT) | Registrado só como reserva; nada foi testado nem instalado. | Só leitura de documentação |

## 3. Ativos e trechos de terceiros

- Nome, personagem, ícone e sons do Coucou/Mochi continuam sob `LICENSE-ASSETS.md`; o Lumen usa assets próprios desde a L1. A etapa J não acrescentou imagem, som nem fonte.
- Código do upstream entra por cherry-pick seletivo em commit próprio (AGENTS.md); a licença do código dele é MIT.
- A varredura `windows/tests/repo-scan.test.mjs` não procura licenças; só dado pessoal. A revisão de "nenhum trecho de terceiros sem licença registrada" (3º item da M10.4) continua com o dono.

## 4. O que o dono precisa revisar

1. Confirmar que a ausência de dependência nova de código está correta (o diff acima reproduz a conclusão).
2. Decidir se as ferramentas externas da seção 2 ganham um aviso no README ou em `NOTICE` (hoje não há obrigação, já que não são redistribuídas).
3. Confirmar o repositório oficial do Agent Desktop.
4. Marcar o Checkpoint M10.4 depois da revisão.
