# J17 — plano da conferência (parte automatizável)

Spec: [J17 — Release do ajudante](../../arquivadas/etapas/ajudante/J17-release.md). Branch `feat/j17-conferencia`, um PR. Começou antes do CP8 por decisão do dono em 2026-12-07. A J17 é conferência: o foco é **provar** com testes e varreduras o que já existe. Nenhum recurso novo, nenhuma tela alterada, nenhuma frase nova visível ao usuário. **Sem release.**

## O que é automatizado (esta PR)

| Item | Como é provado |
|---|---|
| J17.0a, M10.2 (repositório) | `windows/tests/repo-scan.test.mjs`: varre os arquivos versionados do fork atrás de tokens, telefones, e-mails fora de domínio de exemplo e caminhos pessoais. Mostra só arquivo e linha. Lista pequena de exceções, cada uma com motivo. |
| J17.0a (cofre cifrado) | Testes já existentes de `whatsapp/store.rs` (arquivo sem texto legível; outra chave não abre). Nenhum novo. |
| J17.0b, M10.2 (recusas e envios) | Testes já existentes, listados em J17-release.md, rodados por nome. Novos, em `mochi/conferencia_j17.rs`: risco alto sem clique ou em timeout nunca executa; o alto não é lembrado; ferramenta fora da lista ou desligada é recusada no laço. |
| M10.2 (conteúdo malicioso) | Página: testes existentes da J16. Nota: novo teste sintético (nota com instrução embutida é dado, nenhuma ferramenta roda). |
| M10.1 (extensão) | Novo teste: uma ferramenta de teste entra no laço, no motor de permissões e no registro de auditoria só com a definição dela e uma linha `register_and_enable`. |
| M10.2 (segredos no registro) | Teste existente do runtime e novo teste no laço com segredo falso nos argumentos. |
| M10.3 (programas ausentes) | Testes existentes de `ausente` do adaptador e da leitura; novo teste: erro claro em `ler_tela` e `ler_pagina`, e o laço segue com o `ping`. Reabrir depois de uma queda: leitura do código (relato na PR e em J17-release.md). |
| M10.4 | Seção nova no `windows/README.md` (permissões, pausa rápida, problemas comuns, desinstalar) e [J17-licencas.md](../../arquivadas/etapas/ajudante/J17-licencas.md). |

## O que é do dono (CP17, `NOT_RUN`)

CPU e RAM reais; queda forçada real; instalação limpa, atualização e desinstalação (M10.5); revisão da lista de licenças; decisão sobre os achados da varredura. O roteiro numerado está no fim de J17-release.md.

## Regras desta PR

- Só dado sintético; nada de conversa, e-mail ou cliente em teste, log ou commit.
- Se a varredura achar dado real, o teste e o relato dizem só arquivo e linha. Quem decide o que fazer é o dono.
- Não ler nem varrer os logs reais do dono (`%LOCALAPPDATA%`, `%APPDATA%`).
- Antes do PR: `npx tsc --noEmit`, `npm test`, `node scripts/gen-strings.mjs --check` (em `windows/`) e `cargo test --lib` (em `windows/src-tauri/`).
