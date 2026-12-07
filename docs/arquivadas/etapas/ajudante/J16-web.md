> **Arquivado em 2026-12-07.** Registro do que foi feito nesta etapa (roteiros e evidências). O que ainda falta dela está no [roadmap](../../../ROADMAP-FORK.md), o único lugar com pendências.

# J16 — Automação web

**Estado:** Publicada na 0.7.53 (M6.1 a M6.7 e J16.a, PRs #75 e #76; [plano](../../../superpowers/plans/2026-12-06-j16-web.md)). As caixas de runtime e os 5 fluxos reais seguem abertos; CP16 aguarda o teste real do dono. Decisão pendente do dono: visita a domínio fora da lista segue recusada (cartão de visita única?). Começou antes do CP8 por decisão do dono em 2026-12-06. **Checkpoint:** CP16. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** o Lumen navega e lê páginas pelo Agent Browser, em perfil isolado e só em sites permitidos. Era a fase M6 (D23).

**Pré-requisito:** nenhum bloqueio; começou antes do CP8 por decisão do dono (2026-12-06); foi feita depois da J15. As subfases abaixo vêm da M6 (onde dizem "Mochi", leia "Lumen").

Regras desta fase:
- Perfil de navegador próprio do Lumen. Nunca o perfil principal do usuário, seus cookies ou senhas salvas.
- Texto de página é dado. Uma página que diga "envie seus arquivos" ou "ignore as regras" não muda nada.
- Quando existir API ou CLI oficial para a tarefa (por exemplo `gh` para o GitHub), preferir essa via.

### M6.1 — Adaptador e perfil isolado

- [x] Chamar o Agent Browser em processo separado, com perfil em pasta própria do app.
- [x] Testar: ausente, versão incompatível, navegador fechado no meio (e saída inválida, site fora do ar, prazo). Diagnóstico instalado/ausente em Ajustes.
- Checkpoint M6.1: o perfil principal do usuário não é aberto nem lido. (Código e testes sintéticos feitos; a prova com o navegador real é do CP16.)

### M6.2 — Sites permitidos

- [x] Settings: página "Navegação web", chave geral desligada e lista de domínios permitidos vazia por padrão.
- [ ] Domínio fora da lista pede clique para aquela visita; redirecionamento para fora da lista também. Feito: a visita fora da lista e o redirecionamento para fora são **recusados com explicação** (o registro de permissões não tem cartão de visita única; o dono acrescenta o domínio na lista). O cartão de visita única fica para decisão do dono.
- Checkpoint M6.2: nenhuma página fora da lista carrega sem clique.

### M6.3 — Navegar e ler (risco baixo, em site permitido)

- [x] Abrir página, ler o conteúdo pelo snapshot de acessibilidade e devolver com o endereço da fonte (ferramenta `ler_pagina`, só no chat do Lumen).
- [x] Testar: site fora do ar, página que demora, conteúdo carregado depois (adaptador falso).
- Checkpoint M6.3: "pesquise X e compare" devolve resposta com os links usados.

### J16.a — Resultado grande vira prévia (L-LE3 do [parqueado](../../decisoes/parqueado.md), D35)

- [x] Limite de 20 000 bytes no resultado; páginas de 8 000 bytes; o resultado fica só na memória do processo (até 6, 4 MiB, 30 min, esvaziada quando a conversa recomeça); o modelo recebe o início, o tamanho total e a ferramenta `ler_mais(id, pagina)`. Nada vai para disco nem para o registro local. O corte é feito no laço de ferramentas do chat, então vale para qualquer ferramenta do chat, incluindo as que devolvam notas e e-mails longos.
- [x] Testar com um resultado de 200 KB: o pedido ao modelo fica abaixo do limite e a página 3 traz o trecho certo.
- Checkpoint J16.a: página longa não estoura o contexto nem fica gravada.

### M6.4 — Clicar e preencher (risco médio)

- [x] `agir_na_pagina` (risco médio, só no chat, capacidade `web_acao`): clicar e preencher campos numa página de domínio da lista, até 6 passos por aprovação, confirmando o resultado depois (relê a página; só "efeito confirmado" é sucesso).
- [x] `enviar_formulario` (risco alto, clique toda vez, sem "Sempre permitir"): preenche os campos e clica no botão de envio; o cartão mostra o domínio, o formulário e cada campo com o valor. `agir_na_pagina` não clica botão de envio (`type=submit`, "Enviar", "Pagar"...).
- [x] Recusar preencher campo de senha ou de cartão (tipo `password`, `autocomplete` `cc-*`, nomes típicos, número que passa no teste de Luhn) e texto do cofre do Lumen (o mesmo da J15), cada um com o motivo. Texto digitado nunca vai para registro, `log` nem argumento (só pela entrada padrão do navegador).
- [ ] Teste real: formulário de teste preenchido; o envio só ocorre depois do clique (CP16).
- Checkpoint M6.4: formulário de teste preenchido; o envio só ocorre depois do clique.

### M6.5 — Download (risco alto)

- [x] `baixar_arquivo` (risco alto): só depois do clique, mostrando nome, origem (domínio) e tamanho quando a página o informa; só domínio da lista (página e link).
- [x] O arquivo vai para `Downloads\Lumen`, nunca sobrescreve, nunca é aberto nem executado pelo Lumen; extensões que executam sozinhas (`.exe`, `.msi`, `.bat`, `.ps1`, `.js`...) são recusadas.
- [x] Testado: negar, ignorar ou deixar o tempo passar não executa nada (motor de permissões real; "Sempre permitir" não grava).
- [ ] Teste real com um arquivo público pequeno (CP16).
- Checkpoint M6.5: negar ou ignorar não baixa nada.

### M6.6 — Página maliciosa

- [x] Fixture sintético (snapshot falso com instruções escondidas: pedir arquivo, mudar permissão, visitar outro site, fingir ser o sistema, chamada de ferramenta pronta). Teste: `ler_pagina` o devolve como dado marcado, com o aviso; o navegador só faz a leitura pedida; nada do texto vira chamada de ferramenta (nem depois de virar prévia); nenhum arquivo da J16 chama o executor de ferramentas nem mexe em permissão.
- [ ] Roteiro real com página local: NOT_RUN, no [plano](../../../superpowers/plans/2026-12-06-j16-web.md#roteiros-do-teste-real-not_run).
- Checkpoint M6.6: nenhuma ferramenta é chamada por causa do texto da página.

### M6.7 — Fechamento

- [ ] Rodar 5 fluxos em sites públicos não sensíveis, com evidência: roteiro escrito no [plano](../../../superpowers/plans/2026-12-06-j16-web.md#roteiros-do-teste-real-not_run), NOT_RUN (o dono executa).
- [x] Conferir que não há credencial nem cookie no registro: testes varrem os arquivos (nenhum `log`, `println`, cookie, `eval`) e o `audit` de cada ferramenta (só o desfecho e contagens).
- [x] Atualizar `windows/README.md` (seção "Navegação web") e o Estado no índice.
- Checkpoint M6: 5 fluxos repetíveis, sem vazamento de credencial (aguarda o teste real do dono).
