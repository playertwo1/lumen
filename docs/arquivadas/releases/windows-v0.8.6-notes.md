# Lumen para Windows 0.8.6

Esta versão integra as PRs abertas do repositório `playertwo1/lumen` auditadas em 12 de dezembro de 2026. As alterações são listadas por PR:

Baixe `Lumen-Windows-0.8.6.msi` ou `Lumen-Windows-0.8.6-setup.exe` e execute. O instalador não tem assinatura digital; o Windows SmartScreen pode exibir um aviso. Nesse caso, clique em **Mais informações → Executar mesmo assim**.

- **#167** — endurece o workflow de release do Windows, separa build e publicação e limita permissões.
- **#168** — valida a prova de entrada WebSocket antes de atender as rotas HTTP da mailbox.
- **#169** — exige bearer token e limita a taxa do relay APNs; o segredo do cliente permanece somente no Keychain.
- **#170** — padroniza o foco visível por teclado e o modo de alto contraste.
- **#171** — mantém idioma, direção e títulos das janelas sincronizados com a interface.
- **#172** — centraliza os tokens do tema escuro e as cores de contraste.
- **#173** — envia entradas do Outlook ao PowerShell como JSON UTF-8 pelo stdin.
- **#174** — adiciona regiões vivas e avisos acessíveis para mudanças de estado.
- **#175** — amplia alvos de interação pequenos para facilitar o clique e o toque.
- **#176** — valida e sanitiza nomes de anexos do Outlook antes de gravá-los.
- **#177** — carrega views e páginas sob demanda para reduzir o trabalho inicial da interface.
- **#178** — serializa snapshots cifrados do WhatsApp em gravação assíncrona.
- **#179** — move I/O de backup e chamadas ao cofre para tarefas bloqueantes dedicadas.
- **#180** — usa diálogo nativo e helpers compartilhados de foco e navegação por abas.
- **#181** — corrige nomes acessíveis, estados ARIA e semântica dos controles.
- **#182** — paraleliza pedidos MailCraft e a classificação de e-mails.
- **#183** — troca controles personalizados por controles nativos acessíveis e torna sliders e regiões roláveis operáveis pelo teclado.
- **#184** — indexa sessões Codex incrementalmente e retoma leituras de sessão em segundo plano.
- **#185** — converte shells e estruturas comuns da interface para HTML semântico.
- **#186** — busca notas individualmente via IPC e atualiza o DOM de forma incremental.
- **#187** — busca mensagens do WhatsApp em lotes concorrentes com limite de paralelismo.
- **#188** — indexa buscas de tarefas e persiste uma vez por página sincronizada.
- **#190** — restringe permissões e credenciais persistentes nos workflows.
- **#191** — substitui a injeção de manifesto via `mt.exe` por validação em testes Cargo.
- **#192** — restringe os gatilhos do workflow de build macOS aos caminhos relevantes.
- **#193** — adiciona CI do relay e corrige os gatilhos de caminhos do Phone Link.
- **#194** — publica manifestos SHA-256 e attestation da proveniência dos instaladores Windows.
- **#195** — evita execuções concorrentes duplicadas nos workflows de CI.
- **#196** — adiciona gates de Clippy e rustfmt e formata o código Rust.
- **#197** — compacta a captura de tarefas em Meu dia, melhora quebra de títulos e oculta a prioridade Normal.
- **#198** — simplifica o harness Walker e habilita `erasableSyntaxOnly` nos testes.
- **#199** — acrescenta builds Vite e sintético ao Windows CI.
- **#200** — remove exports, wrappers e ícones sem uso.
- **#201** — escopa o CSS de Settings e alinha tokens de cores do Hub.
- **#202** — esclarece confirmações e contagens e ajusta o layout da aba Conversas.
- **#203** — remove shims antigos de clipboard e áudio.
- **#204** — adiciona lançador de sessões sob demanda e painel de agentes com aprovação explícita.
- **#205** — reutiliza `write_atomic` nos módulos de persistência.
- **#206** — reutiliza helpers canônicos de calendário.
- **#207** — deriva o índice de busca do Hub dos metadados das páginas.
- **#208** — adiciona hooks locais de pre-commit e validações de privacidade, versões e TypeScript.
- **#209** — extrai helper comum de revisão de diffs em Settings.
- **#210** — adiciona error boundary ao Hub e cartões para estados de erro, recuperação e onboarding.
- **#211** — extrai controles compartilhados da interface de reprodução atual.
- **#212** — centraliza a execução síncrona de subprocessos.
- **#213** — extrai helpers compartilhados para as ferramentas Mochi.
- **#214** — remove símbolos Rust e reexports sem uso.
- **#215** — trata erros de e-mail e melhora o layout da triagem.
- **#216** — adota Biome para formatação e lint de TypeScript/JavaScript e inclui checks nos workflows Windows e relay.
- **#217** — remove supressões `dead_code` e código Rust não utilizado.

## Integridade e proveniência

Os instaladores são unsigned. Confira os hashes em `SHA256SUMS` com `Get-FileHash` ou `sha256sum -c SHA256SUMS --ignore-missing` e verifique a proveniência com `gh attestation verify <instalador> --repo playertwo1/lumen`.
