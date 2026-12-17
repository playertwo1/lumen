# NW-A: Navegação web no Firefox pela extensão do Lumen (spec curta)

Data: 2026-12-17. Área: Lumen Windows, página Ajustes → Navegação web (Hub), `windows/src-tauri/src/web/`, `windows/firefox-host/` (novo), `windows/firefox-extension/` (nova).
Roadmap: NW-A, sub-item Firefox ([ROADMAP-FORK](../../ROADMAP-FORK.md), seção 5). Plano: [plano](../plans/2026-12-17-nwa-firefox-extensao.md).

## Objetivo

O Lumen age no Firefox que o dono já tem aberto, com as abas e os logins dele, sem reiniciar o navegador e sem abrir porta de rede. Hoje isso vale para Edge e Chrome (CDP, porta de depuração). O Firefox não fala CDP, e o WebDriver BiDi exige iniciá-lo com `--remote-debugging-port`, o que descartamos (porta sem autenticação).

Decisão (pesquisa de 17/12/2026): extensão WebExtension do Lumen + host de Native Messaging. Ela conversa com o Lumen por mensagens em stdio, e só a extensão do Lumen pode falar com o host.

## O que o dono vê

Hub → Navegação web → escolher **Firefox** → **"Conectar ao Firefox"** → a página do Firefox com a extensão abre → **"Adicionar"** (um clique no aviso do Firefox) → volta ao Lumen → **"Permitir os sites"** (a lista ou "Todos os sites", com a permissão do Firefox pedida pela própria extensão) → **"Firefox conectado"**.

Estados que a página mostra (sem JSON, caminho nem token):
- **Conectado**: a extensão respondeu e tem permissão para os sites da lista.
- **Extensão não instalada ou desligada**: o Firefox está aberto, mas nenhuma extensão do Lumen conectou.
- **Sem permissão**: a extensão está ligada, mas os sites da lista (ou "Todos os sites") não foram permitidos no Firefox.
- **Firefox fechado**: nenhum processo `firefox.exe` ativo (checagem só de leitura, sem abrir nada).

## Arquitetura

```
Firefox (extensão do Lumen, MV3)  <--stdio, JSON com prefixo de 4 bytes-->  lumen-firefox-host.exe  <--pipe nomeado-->  Lumen (web/firefox)
        runtime.connectNative("lumen_web")                                  \\.\pipe\lumen-web-<sid>
```

**Host: binário próprio, não um modo do `lumen.exe`.** Motivo: o Firefox executa o host a cada `connectNative`; um `lumen.exe` nesse papel abriria outra instância com a ilha e o Tauri. O `lumen-firefox-host.exe` não tem interface, não depende do Tauri, sai em milissegundos quando o Firefox fecha e tem superfície menor. Segue o precedente do `coucou-hook.exe` (empacotado em `tauri.conf.json`). Fica em `windows/firefox-host/` como crate própria, respeitando `CARGO_TARGET_DIR`.

**Registro:** chave `HKCU\Software\Mozilla\NativeMessagingHosts\lumen_web`, com valor padrão = caminho do manifesto JSON em `%LOCALAPPDATA%\Lumen\firefox\`. O manifesto tem `type: "stdio"`, `path` = o `lumen-firefox-host.exe` ao lado do app (regravado se o caminho mudar numa atualização), e `allowed_extensions: ["<id fixo da extensão>"]`. Sem essa lista a extensão não conecta. O Lumen grava e remove só essa chave e esse arquivo, sem backup de outros itens (são do próprio Lumen).

**Canal host ↔ Lumen (local, autenticado, sem porta TCP):** pipe nomeado `\\.\pipe\lumen-web-<sid>`, criado com `platform::create_private_pipe` (ACL: SYSTEM, Administradores e o usuário atual) e com `pipe_client_is_same_user` antes de aceitar qualquer quadro. Além disso, um token de 32 bytes gerado pelo Lumen é guardado no Credential Manager; o host o lê e o envia como primeiro quadro. Token errado ou ausente fecha o pipe. O token nunca vai à extensão nem a disco.

**Extensão:** pede só `nativeMessaging`, `tabs`, `scripting`, `downloads` e `storage` (sem `cookies`, `history`, `webRequest` nem `<all_urls>` fixo). Os sites entram por `optional_host_permissions`, pedidos pelo clique do dono na página da extensão. `tabs` dá a URL final para a conferência de domínio.

## Como cada operação mapeia

Os quatro comandos (`ler_pagina`, `agir_na_pagina`, `enviar_formulario`, `baixar_arquivo`) mantêm o nome, o risco, a capacidade (`web_leitura`, `web_acao`) e o cartão de clique de hoje. Só o motor muda: um `Pagina` novo, `PaginaFirefox`, implementa a mesma trait usada por `acao.rs` e `leitura.rs`.

- **Snapshot (leitura).** O script de conteúdo da extensão monta o mesmo formato de linha do Agent Browser (`@e12 [button] "Continuar"`). Assim `pagina.rs` (`parse_linha`, papéis, campos recusados, `parece_envio`) e a lógica de efeito confirmado de `acao.rs` são reaproveitados sem reescrita. As referências são refeitas a cada leitura e não passam de um passo para outro.
- **`ler_pagina`:** `tabs.create` em aba em segundo plano → espera o carregamento → confere a URL final (`tabs.get`) com a lista → snapshot → `tabs.remove` da aba própria. Redirecionar para fora da lista é recusado e nada é devolvido.
- **`agir_na_pagina`:** a extensão só executa duas operações fixas, `clicar(ref)` e `preencher(ref, texto)`. O texto chega como dado (argumento estruturado), nunca como código.
- **`enviar_formulario`:** mesma execução; o clique em botão de envio só depois do clique do dono (risco alto).
- **`baixar_arquivo`:** a extensão chama `downloads.download` com o link já conferido e nome `Lumen/<nome seguro>` (relativo à pasta de downloads do Firefox, `saveAs: false`). Ao concluir (`downloads.onChanged`), o Lumen confere tamanho (≤ 500 MB) e nome, move o arquivo para `Downloads\Lumen`, nunca sobrescreve e apaga a cópia se algo falhar. Nada é aberto nem executado.

## Limites do protocolo

- Native Messaging: a aplicação nativa envia no máximo **1 MB por mensagem** à extensão; a extensão pode enviar até 4 GB ao host (MDN, conferido em 17/12/2026; a pesquisa anterior tinha os sentidos trocados). Os comandos do Lumen são pequenos. A leitura de página vai da extensão ao host e é limitada pelo próprio Lumen (`MAX_PAGINA` = 400 000 caracteres, paginada por `ler_mais`), não pelo protocolo.
- Quadros com prefixo de 4 bytes; o host recusa quadro acima de 1 MB no sentido de entrada também, e o Lumen recusa JSON com campo desconhecido.

## Dois portões de domínio

1. **Na extensão:** antes de cada aba, clique, preenchimento ou download, confere `permissions.contains` para o domínio final e a lista que o Lumen enviou. Sem permissão, recusa e informa.
2. **No Lumen:** `autorizacao.rs` decide antes de mandar qualquer comando (chave ligada, lista, subdomínio, rede local, "Todos os sites"). Redirecionamento que sai da lista é recusado depois da leitura da URL final.

"Todos os sites" vale nas duas camadas: a extensão pede `<all_urls>` como permissão opcional pelo clique do dono. Endereços da rede local e do próprio computador continuam recusados, como hoje.

## Segurança

- Nenhum `eval`, `Function` nem texto do modelo como código; nenhum `innerHTML` de página nas ações.
- Sem cookies, sem `storage` de sites, sem senhas salvas, sem histórico. Senha e cartão nunca são preenchidos (as recusas de `pagina.rs` valem igual).
- Logs e registro (`audit`): só resultado e contagem, nunca URL, texto da página ou valor digitado. Sem `println!` nem `log` no novo código (o teste de varredura de `web/mod.rs` passa a cobrir `firefox/`).
- Host e Lumen validam tudo (campo desconhecido recusado, tamanho limitado, ref no formato `@eN`).
- Clique do dono: enviar formulário e baixar arquivo continuam exigindo clique toda vez; a extensão não tem caminho para isso.
- O host não guarda nada em disco além do que o Lumen já grava.

## O que fica com o dono

- Conta no addons.mozilla.org e chave de API (emissor e segredo) da assinatura **não listada**. Quem gera e guarda a chave é o dono; o segredo vai ao Credential Manager, nunca ao repositório.
- Enviar o `.xpi` para assinatura não listada e hospedar o `updates.json` (`update_url` da extensão), por exemplo em uma release pública do GitHub.
- Confirmar no teste real os riscos abaixo e decidir se vale o esforço (decisão já registrada no roadmap).

## Riscos a confirmar em teste

- **Cliques gerados por script** (`isTrusted: false`): alguns sites recusam. O Lumen mostra a falha como falha, não tenta contornar.
- **Destino do download:** `downloads.download` grava na pasta de downloads do Firefox; uma pasta movida pelo Windows não é seguida (mesmo limite de hoje).
- **Aviso de permissões:** `tabs` e `<all_urls>` opcional aparecem no aviso do Firefox; o texto precisa ser fiel.
- **Vida do fundo:** se o Firefox encerra o fundo da extensão quando ociosa, a conexão precisa ser refeita sem laço nem timer (sem vigia; reconexão só quando o Hub abre ou um pedido chega).

## Fora de escopo

- Chrome/Edge (já existem), WebDriver BiDi, Firefox no Linux ou no Android.
- Modo isolado no Firefox, perfil próprio ou abrir o Firefox sozinho.
- Ler cookies, senhas ou histórico do disco do navegador.
- Publicar na loja pública do Firefox (fica não listada).

## Arquivos prováveis

- `windows/firefox-host/` (crate nova): framing, ping, pipe.
- `windows/firefox-extension/`: `manifest.json`, fundo, script de conteúdo, página de permissões.
- `windows/src-tauri/src/web/firefox/`: registro, canal, token, `PaginaFirefox`, baixar.
- `windows/src-tauri/src/web/autorizacao.rs` (variante `Firefox`), `web/mod.rs` (comandos).
- `windows/src/hub/pages/navegacaoweb.ts`, `windows/src/core/navegacaoweb.ts`, `windows/src/i18n/extra.json` (pt-BR apenas, Fase L).
- Testes: `windows/tests/navegacaoweb.test.mjs`, `windows/tests/firefoxextensao.test.mjs`, testes Rust de `web/firefox` e do host.

## Aceite

- Sintético: todos os testes do plano passam; `pre-commit-check` sem falha.
- Real (no Firefox do dono, já aberto e logado): "Conectar ao Firefox" até "Firefox conectado" em um clique no aviso; `ler_pagina` de um site logado sai da aba do dono, sem abrir outra janela; um campo de senha é recusado com explicação; um site fora da lista é recusado; um download passa pelo clique e cai em `Downloads\Lumen`.
- Fechar o Firefox muda o estado para "Firefox fechado" sem travar o Lumen.

Nenhum item é marcado como feito só por compilar; o teste real do dono fecha a caixa.
