# Avaliação somente no módulo Android herdado: OAuth 2.0 com PKCE

## Início: escopo e decisão

O Lúmen de produção é Windows; existe módulo Kotlin/Compose em `android/` herdado do Coucou. Primeiro confirme se esse módulo ou o companion correto faz parte do produto atual e se há caso de login aprovado. Não reactive o app herdado, não toque no Windows, Phone Link/relay, Segunda Mente nem sincronização. Se não houver alvo Android mantido, registre **NÃO ADOTAR** e encerre sem código de produção.

Referências: [oauth-kmp](https://github.com/collectiveidea/oauth-kmp), [releases](https://github.com/collectiveidea/oauth-kmp/releases), [arquitetura](https://github.com/collectiveidea/oauth-kmp/blob/main/ARCHITECTURE.md), [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252.html), [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html), [regras Google OAuth](https://developers.google.com/identity/protocols/oauth2/policies). Upstream MIT, v0.4.0 nessa análise, API pré-1.0. O README indica dependência transitiva que usa um repositório Maven adicional: audite origem e licença, fixe as versões e limite a origem aos artefatos necessários. Sem adicionar dependência em produção antes do aceite.

## Meio: piloto e migração

1. Inventarie o fluxo atual, provedor, tipo de cliente, escopos, redirect e armazenamento. Registre o link oficial que permite esse cliente/redirect. Sem provedor compatível ou caso aprovado, conclua **NÃO ADOTAR** e mantenha o fluxo atual.
2. Com servidor OAuth de teste, ensaie atrás de uma interface e de opção de desenvolvimento desligada por padrão. Use Authorization Code + PKCE S256 e navegador do sistema; valide estado e redirect esperado exatamente e use nonce quando OIDC exigir. Prefira App Link HTTPS verificado onde suportado. Não abra OAuth em WebView, não inclua segredo de cliente no app, não reutilize credenciais de outro app. Use Auth Tab/Custom Tabs somente conforme compatibilidade do provedor e do app.
3. Separe tokens por provedor/conta, proteja com o armazenamento seguro já adotado pelo app, exclua dos logs e backups e valide expiração, logout e revogação. Recriação da Activity deve continuar de forma segura; morte do processo deve interromper o login de forma clara e permitir reiniciar, sem reaproveitar estado antigo.
4. Preserve o fluxo anterior, permita desligar o piloto sem perder contas ou dados e não implante nem publique release. Migração real exige cliente oficial, sem custos, console ou permissões alterados sem aprovação.

## Final: critérios de auditoria

- **PASS** somente se login sintético, cancelamento, retorno correto, estado/redirect inválido rejeitado, reinício, renovação/logout e rollback estão cobertos conforme aplicável; fluxo antigo não regride.
- **FAIL** se precisar de segredo no binário, reduzir a segurança, quebrar acesso existente/offline ou usar provedor/redirect não autorizado.
- **NOT RUN** para device/conta real não testados. Se houver alvo mantido, build debug/teste desse módulo com provedor sintético. Qualquer aparelho/Phone Link real fica NOT RUN até validação independente.
- Relate decisão (adotar no piloto, usar solução oficial do provedor, ou não adotar), comandos, SHA e evidências por etapa.

Esta PR inicial é somente documentação: dependência, código de autenticação, testes e migração real **NOT RUN**.
