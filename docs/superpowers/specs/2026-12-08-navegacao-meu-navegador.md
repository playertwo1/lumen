# Navegação web no meu navegador (spec curta)

Data: 2026-12-08. Área: Lumen Windows, página Ajustes → Navegação web, `windows/src-tauri/src/web/`.

## Decisão do dono

A tela "Navegação web" hoje usa só um navegador isolado (perfil próprio, sem cookies, senhas ou logins). O dono pediu a opção de usar o próprio navegador. Escolha: **conectar ao Chrome/Edge já aberto**, com login do dono.

Esta decisão troca a garantia "nunca toca no seu navegador" por uma escolha explícita. Por isso o modo fica **desligado por padrão** e só ativa com clique do dono, com aviso em uma frase.

## Comportamento

- **Sem modo isolado** (decisão do dono, 2026-12-08): o Lumen só usa o navegador do dono. A tela mostra se ele está aberto com a porta e o comando para abri-lo.
- O Chrome 136 em diante só abre a porta com `--user-data-dir` próprio: o comando usa uma pasta do Lumen e o dono entra nos sites uma vez nessa janela.
- Cada leitura abre uma aba nova e fecha só ela.
- Em "Meu navegador", o Lumen só age em domínios da lista de domínios permitidos (subdomínios entram; redirecionar para fora é recusado).
- Enviar formulário, baixar arquivo e digitar senha continuam exigindo clique. Senha e dados de cartão nunca são preenchidos pelo Lumen.
- Se o navegador do dono não estiver aberto com a conexão ligada, o Lumen diz isso na tela e não abre outro navegador em silêncio.
- O Lumen não lê histórico, senhas salvas nem cookies fora dos domínios permitidos.

## Como conectar (a confirmar na implementação)

- Chrome/Edge aceitam uma porta de depuração remota (`--remote-debugging-port`). O app conecta nela em `127.0.0.1`.
- Iniciar o navegador com essa porta é feito pelo dono (o app mostra o comando em bloco copiável). O app não altera atalhos nem configurações do navegador sozinho.

## Arquivos prováveis

- `windows/src-tauri/src/web/adaptador.rs`: escolher o modo e conectar à porta de depuração.
- `windows/src-tauri/src/web/mod.rs`: guardar o modo na configuração (`ligado`, `dominios`, `modo`), padrão `isolado`.
- `windows/src/core/navegacaoweb.ts` e `windows/src/hub/pages/navegacaoweb.ts`: seletor e aviso.
- `windows/src/i18n/extra.json`: frases novas (Fase L é só pt-BR).
- Testes: `windows/tests/navegacaoweb.test.mjs` e testes Rust do módulo `web`.

## Aceite

- "Meu navegador" com a porta fechada: a página mostra o erro e nenhuma página é aberta.
- Porta aberta: o Lumen lê só domínios permitidos e recusa redirecionamento para fora da lista.
- Teste real no navegador do dono antes de marcar como feito.

## Fora de escopo

- Ler cookies ou senhas do disco do navegador.
- Abrir o navegador com o perfil do dono sem clique.
- Manter o modo isolado (removido).
