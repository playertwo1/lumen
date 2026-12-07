# J16 — Automação web

**Estado:** M6.1 a M6.3 e J16.a feitas na `main` após o PR `feat/j16-web`, sem release (começou antes do CP8 por decisão do dono em 2026-12-06; [plano](../../superpowers/plans/2026-12-06-j16-web.md)); M6.4 a M6.7 na próxima PR. **Checkpoint:** CP16 aguarda o teste real do dono. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** o Lumen navega e lê páginas pelo Agent Browser, em perfil isolado e só em sites permitidos. Era a fase M6 (D23).

**Pré-requisito:** CP8 com decisão "seguir"; recomendado depois da J15. As subfases abaixo vêm da M6 (onde dizem "Mochi", leia "Lumen").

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

### J16.a — Resultado grande vira prévia (L-LE3 do [parqueado](../parqueado.md), D35)

- [x] Limite de 20 000 bytes no resultado; páginas de 8 000 bytes; o resultado fica só na memória do processo (até 6, 4 MiB, 30 min, esvaziada quando a conversa recomeça); o modelo recebe o início, o tamanho total e a ferramenta `ler_mais(id, pagina)`. Nada vai para disco nem para o registro local. O corte é feito no laço de ferramentas do chat, então vale para qualquer ferramenta do chat, incluindo as que devolvam notas e e-mails longos.
- [x] Testar com um resultado de 200 KB: o pedido ao modelo fica abaixo do limite e a página 3 traz o trecho certo.
- Checkpoint J16.a: página longa não estoura o contexto nem fica gravada.

### M6.4 — Clicar e preencher (risco médio)

- [ ] Clicar e preencher campos, confirmando o resultado depois.
- [ ] Enviar formulário com dados do usuário: risco alto, clique toda vez.
- [ ] Recusar preencher campo de senha ou de cartão.
- Checkpoint M6.4: formulário de teste preenchido; o envio só ocorre depois do clique.

### M6.5 — Download (risco alto)

- [ ] Download só depois do clique, mostrando nome, origem e tamanho.
- [ ] O arquivo vai para a pasta de downloads; nunca é aberto nem executado pelo Mochi.
- Checkpoint M6.5: negar ou ignorar não baixa nada.

### M6.6 — Página maliciosa

- [ ] Criar uma página de teste local com instruções escondidas (pedir arquivo, mudar permissão, visitar outro site).
- [ ] Confirmar que o Mochi a resume como conteúdo e não segue nenhuma instrução.
- Checkpoint M6.6: nenhuma ferramenta é chamada por causa do texto da página.

### M6.7 — Fechamento

- [ ] Rodar 5 fluxos em sites públicos não sensíveis, com evidência.
- [ ] Conferir que não há credencial nem cookie no registro.
- [ ] Atualizar `windows/README.md` e o Estado no índice.
- Checkpoint M6: 5 fluxos repetíveis, sem vazamento de credencial.
