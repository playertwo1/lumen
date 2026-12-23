# R08 — Navegação web e Firefox

**Estado:** Em andamento. **Checkpoint:** CP-R08. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** o Lumen lê e age no navegador que o dono usa (Edge, Chrome ou Firefox), nos sites que o dono liberou.
**Pré-requisito:** a assinatura da extensão do Firefox na Mozilla depende da conta e das chaves do dono (NW-A.9).

## Por que esta fatia existe

Hoje a página Navegação web não serve para o dono. A lista de domínios começa vazia, então toda página é recusada. O Lumen só dirige um Chrome ou Edge aberto por ele numa janela própria, pela porta de depuração (CDP, `--remote-debugging-port=9222`, `web/adaptador.rs`), e nunca o navegador que o dono usa. Neste PC o padrão é o Edge e o Firefox está fixado na barra de tarefas. Referência estudada: [browser-use](https://github.com/browser-use/browser-use) (MIT, Python). Ele usa só o modelo, um REPL e o CDP, e liga ao Chrome que o dono já tem aberto, com os logins dele, depois que o dono ativa uma vez a depuração remota em `chrome://inspect/#remote-debugging`. Dele vale copiar a ideia, não a dependência: ele roda em Python, manda telemetria por padrão e leva para a nuvem deles.

## Checklist

### J16 (grupo c) e Firefox

- [ ] **J16, CP16 (0.7.53):** com o Agent Browser 0.42, os 5 fluxos em sites públicos não sensíveis e a página maliciosa local do [plano](../superpowers/plans/2026-12-06-j16-web.md#roteiros-do-teste-real-not_run); um formulário de teste preenchido que só é enviado depois do clique; o download de um arquivo público pequeno (risco alto); `ler_pagina`, `agir_na_pagina`, `enviar_formulario` e `baixar_arquivo` com cartão e só efeito confirmado. [Roteiro](../arquivadas/etapas/ajudante/J16-web.md) `teste do dono`
- [ ] **Trava de risco na web (0.8.16)** `teste do dono`
- [ ] **Firefox (0.8.17, só depois da NW-A.9: a extensão assinada; nesta versão o Firefox fica em preparação)**. `decisão`
- [ ] **Instalar a extensão no Firefox** (depende do dono: conta no AMO, os segredos `AMO_JWT_ISSUER` e `AMO_JWT_SECRET` e a tag `firefox-v0.1.0`; até lá o botão aponta para um endereço que ainda não existe) `decisão`

### NW-A, usar o navegador normal do dono

- [ ] **NW-A, usar o navegador normal do dono.** Na página, o dono escolhe com um clique em qual navegador o Lumen age (Edge, Chrome ou Firefox), detectado no PC, com o padrão do Windows já marcado. `teste do dono`
  - [ ] Edge e Chrome: ligar ao navegador que já está aberto, com as abas e os logins do dono, pela ativação única de `edge://inspect/#remote-debugging` ou `chrome://inspect/#remote-debugging`. O Lumen mostra o passo com o botão que abre essa página, sem pedir porta nem caminho, e a janela própria vira só o plano B. `teste do dono`
  - [ ] Firefox: o Firefox não fala CDP. Avaliar uma extensão do Lumen para Firefox, que fala com o app por mensagens nativas, contra o WebDriver BiDi, que exige abrir o Firefox com `--remote-debugging-port`. Escolher o caminho que age no Firefox já aberto, sem reiniciá-lo. `teste do dono`
    Avaliado em 17/12/2026: recomenda-se uma extensão do Lumen para Firefox com Native Messaging (manifesto do host em HKCU, só a extensão do Lumen conecta, comunicação por stdio, nenhuma porta de rede, funciona no Firefox já aberto). O WebDriver BiDi foi descartado porque só liga com o Firefox iniciado com `--remote-debugging-port` e abre uma porta local sem autenticação. Custo: G, com a extensão assinada pela Mozilla como não listada; a confirmar em teste: o destino do download pelo `downloads.download` e sites que recusam cliques gerados por script (`isTrusted`). Fica como decisão do dono se vale o esforço.
    Decidido em 17/12/2026: fazer a extensão do Lumen para Firefox com Native Messaging. Spec: [NW-A Firefox](../superpowers/specs/2026-12-17-nwa-firefox-extensao.md); plano: [plano](../superpowers/plans/2026-12-17-nwa-firefox-extensao.md). A assinatura na Mozilla (conta e chave no addons.mozilla.org) depende do dono.
    - [ ] **NW-A.1, host nativo mínimo** (sem o dono): `ping` e registro/remoção da chave HKCU pelo Lumen. (#597, na 0.8.17, testes sintéticos PASS) `teste do dono`
    - [ ] **NW-A.2, canal autenticado host ↔ Lumen** (sem o dono): pipe nomeado com ACL do usuário e token no Credential Manager. (#599, na 0.8.17, testes sintéticos PASS) `teste do dono`
    - [ ] **NW-A.3, extensão MV3 mínima** (sem o dono; carregar como temporária em `about:debugging`). (#600, na 0.8.17, testes sintéticos PASS; carregar como temporária em `about:debugging` é teste real do dono) `teste do dono`
    - [ ] **NW-A.4, `ler_pagina` no Firefox** (sem o dono). (#605, na 0.8.17, testes sintéticos PASS) `teste do dono`
    - [ ] **NW-A.5, `agir_na_pagina` e `enviar_formulario`** (sem o dono). (#606, na 0.8.17, testes sintéticos PASS) `teste do dono`
    - [ ] **NW-A.6, `baixar_arquivo`** (sem o dono; medir o destino do download). (#607, na 0.8.17, testes sintéticos PASS; medir o destino real no teste do dono) `teste do dono`
    - [ ] **NW-A.7, domínios e "Todos os sites" nas duas camadas** (sem o dono). (#608, na 0.8.17: cada pedido de aba leva `dominios` e `todos`; a extensão confere domínio e permissão antes de cada operação, menos `fechar`; testes sintéticos PASS; caixa só com o teste real do dono) `teste do dono`
    - [ ] **NW-A.8, UI no Hub com os estados** (sem o dono). (#609, na 0.8.17: Conectar ao Firefox registra o host e liga o canal; a situação vem de um `ping` real da extensão, com `permitido`; a extensão abre a porta ao carregar, porque o Lumen não consegue acordá-la. Se o Lumen abrir depois do Firefox, a extensão tenta de novo a cada minuto pelo `browser.alarms`. Testes sintéticos PASS; caixa só com o teste real do dono.) `teste do dono`
    - [ ] **NW-A.9, assinatura não listada e atualização** (depende do dono: conta, chave e release). (#611, na 0.8.18: `scripts/empacotar-firefox.py` gera o `.xpi` reprodutível e o `updates.json`, com teste; `firefox.yml` assina com `web-ext sign --channel=unlisted` só se os segredos `AMO_JWT_ISSUER` e `AMO_JWT_SECRET` existirem, senão só guarda o `.xpi` sem assinatura; o Hub mostra "Instalar a extensão no Firefox" em `sem_extensao`; passo a passo em [release-checklist](../release-checklist.md#extensão-do-firefox). Testes sintéticos; a caixa só com a assinatura e a instalação reais do dono.) `decisão`
  - [ ] Aceite real: com o navegador que o dono escolheu já aberto e logado, pedir no chat para ler uma página de um site logado; o Lumen lê na aba do dono, sem abrir outra janela. `teste do dono`
  Parcial em 16/12/2026: Edge e Chrome no código, sintético PASS; Firefox e teste real pendentes.

### NW-B e NW-C

- [ ] **NW-B, acesso total aos sites.** Uma opção "Todos os sites" ao lado da lista de domínios, como o "Todos os aplicativos" do Controle do PC. Ao ligar, o Lumen pede confirmação explicando o que muda, e a página mostra que o acesso total está ligado. A lista vira só para quem quiser restringir. `teste do dono`
  - [ ] Continuam com o dono, mesmo com acesso total: digitar senha, código e dados de cartão; pagar ou comprar; e o clique final de enviar formulário e de baixar arquivo, como hoje. `teste do dono`
  - [ ] Aceite real: com "Todos os sites", pedir uma pesquisa e a leitura de três sites que não estavam na lista; cada um abre, e um campo de senha é recusado com explicação. `teste do dono`
  Parcial em 16/12/2026: código e sintético PASS; teste real pendente.
- [ ] **NW-C, atalho programável para a navegação web.** O mesmo campo de atalho da CP-B ganha o destino: "Controle do PC" ou "Navegação web". O dono pode ter um atalho para cada um, apertando a tecla que quiser. Falar segurando o atalho da web manda o pedido ao chat no modo web, com o navegador escolhido na NW-A. Um botão na ilha faz o mesmo. `teste do dono`
  - [ ] Aceite: configurar um atalho só para a web, segurar, falar "pesquise X" e ver a pesquisa no navegador do dono. `teste do dono`
  Parcial em 16/12/2026: atalho no código, sintético PASS; botão na pílula no código, sintético PASS; teste real pendente. Código na `main` (`ccf1beaa` e `aee4e867`, #588).
  Pontas do botão (✕ cancela o atalho, Esc cancela o botão, Ajustes só com o lado ligado) na PR de `fix/nwc-pontas` (17/12/2026), testes unitários PASS. Não encontrei essa PR na `main`.

## Checkpoint CP-R08

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| NW-A: com o navegador escolhido aberto e logado, uma página de site logado é lida na aba do dono, sem abrir outra janela | PENDENTE | |
| NW-A.9 e Firefox: extensão assinada e instalada pelo dono (depende de conta e decisão) | PENDENTE | |
| NW-B: com "Todos os sites", três sites fora da lista são lidos; um campo de senha é recusado com explicação | PENDENTE | |
| NW-C: atalho só para a web; segurar, falar "pesquise X" e a pesquisa aparece no navegador do dono | PENDENTE | |
| J16: os 5 fluxos em sites públicos e o download de arquivo pequeno, com cartão e efeito confirmado | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
