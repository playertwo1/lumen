# Plano e aceite: J12.0, PR em rascunho no Lumen

[Spec](../specs/2026-12-06-j12-0-equipe-github.md)

## Arquivos

- `windows/src-tauri/src/github_drafts.rs`: comandos `github_draft_repositories` e `github_create_draft`, trait `Ports` (rede, clique, estado, registro) e `run_draft`.
- `windows/src/views/github-draft.ts`: formulário, prévia e recibo; botão na pílula GitHub em `windows/src/views/integrations.ts`.
- `windows/src/settings/main.ts` e `windows/src-tauri/src/secrets.rs`: campo e chave `github-pr-token`.
- Frases novas só em pt-BR: `windows/src/i18n/extra.json`, `PT_BR_ONLY` em `windows/src-tauri/src/i18n.rs` e `windows/tests/i18n.test.mjs`.

## Código e testes (feito)

- Fake sem rede para o trait `Ports`: um POST no máximo; negar, expirar, sem resposta e "sempre" sem POST; pausa sem nenhuma leitura; repositório sem escrita sem pedir aprovação; branch ou token mudando durante a espera sem POST; 422, falha de rede e corpo ilegível sem repetição; recibo só com a PR lida de volta (rascunho aberto, mesmo repositório e branches); registro fixo sem texto do usuário.
- `github.test.mjs`: o botão aparece só no cartão do GitHub, não no GitLab nem no Gitea.
- `npx tsc --noEmit`, `npm test`, `node scripts/gen-strings.mjs --check` e `cargo test --lib` passando.

## Pendente do dono (POST real)

Em repositório descartável, com branch sintética já publicada: criar um token fine-grained dedicado limitado a esse repositório (Pull requests: leitura e escrita; Contents: leitura) e colar em Ajustes, Integrações, GitHub, "Token opcional para PR em rascunho"; abrir Nova PR em rascunho; conferir a prévia; permitir uma vez na ilha. Esperado: uma PR em rascunho, sem push nem merge, e o recibo com o link que abre a PR. Repetir negando e deixando expirar: nada é criado. Apagar o token desliga a abertura sem afetar a consulta. Não publicar release nem fazer merge sem decisão do dono.
