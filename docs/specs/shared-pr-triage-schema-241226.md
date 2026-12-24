# feat(triage): padronizar esquema de prioridade/motivo na triagem de PRs e issues entre Lumen e ControleGitHub

**C3 · lumen · 24/12/2026**

## Contrato compartilhado
- Levantar a triagem existente no [ControleGitHub #80](https://github.com/playertwo1/controlegithub/pull/80) e no [Lúmen](https://github.com/playertwo1/lumen/commit/bef0561). Definir um contrato JSON v1 e fixtures sintéticas idênticas nos dois projetos; preservar as heurísticas atuais até mapear as divergências.
- Proposta: `schemaVersion`, referência do item (repositório, número, tipo PR/issue), ação (`merge`, `rebase`, `fix-ci`, `close`, `needs-review`), prioridade numérica com escala documentada e código de motivo estável separado do texto traduzível. Distinguir CI sem checks, pendente, falho e verde; considerar draft e stale sem confundir inatividade com atraso da branch. Issue não é candidata a merge.
- Não acionar merge, close, rebase ou fix automaticamente, nem alterar permissões. Não exportar corpos, comentários, credenciais ou dados de clientes.
## Aceite
- Testes de serialização, leitura e ida/volta com o mesmo conjunto de fixtures, incluindo CI verde/vermelho/pendente/ausente, draft, stale e issue. Tratar versão ou ação desconhecida conservadoramente, sem sugerir ação destrutiva. Comparar semanticamente a saída Android e Windows.
- No Lúmen, validar Windows e manter a triagem funcionando sem o ControleGitHub conectado. Gerar EXE release superior a 0.9.5 e à última versão publicada, com changelog.

## Entrega
- Antes de editar, verificar o estado atual na branch principal e ler a orientação existente no repo. Mapear arquivos, evitar duplicar mudanças já presentes e executar testes, lint e build pertinentes.
- Documentar comandos, SHA, versões e PASS / FAIL / NOT RUN. Para mudança funcional com APK/EXE, manter identidade/assinatura existentes, incrementar a versão e documentar o changelog; não publicar binário sem as validações requeridas.

Esta PR contém somente a especificação. Implementação, testes, build e release: NOT RUN nesta etapa.
