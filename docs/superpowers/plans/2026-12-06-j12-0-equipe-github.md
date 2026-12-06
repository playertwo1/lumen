# Plano e aceite: equipe GitHub no Lúmen

[Spec](../specs/coucou-openbot-equipe-github.md)

- V1: escolher dois repositórios permitidos com bases diferentes e um terceiro sem escrita; provar seleção, primeira página e página adicional, digitação e prévia na pílula. Com a mesma origem, trocar destino não pode reaproveitar aprovação.
- No Windows: permitir uma vez, negar, expirar, pausar, trocar token e mover a branch enquanto aguarda. Deve haver no máximo um POST por autorização, apenas em rascunho, e nenhum em recusa/expiração. Simular 403/422/timeout, corpo truncado e retorno de commit divergente. Depois faça um teste real em repositório descartável, com branch sintética, mediante clique do dono.
- Verificar que o token de escrita não aparece em logs, eventos ou chat; que GitHub, GitLab e Gitea existentes mantêm o comportamento; que apagar o token desabilita abertura sem afetar a consulta. A desinstalação do piloto não mexe no GitHub.
- Checar TypeScript, testes Node, build e workspace Rust no Windows. Não registrar passagem de testes não executados. Não publicar release ou fazer merge automaticamente.
- Só após V1: plugar rascunhos do agente; montar fila e equipe com evidência por projeto; habilitar aprendizado local seletivo. Consulte [spec](../specs/coucou-openbot-equipe-github.md) para limites e referências.
