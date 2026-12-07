# J15 — plano (primeira metade: M5.1 a M5.3 · segunda metade: M5.4 a M5.8)

Spec: [J15 — Computer use](../../arquivadas/etapas/ajudante/J15-computer-use.md). Branch `feat/j15-computer-use`, um PR. Começou antes do CP8 por decisão do dono em 2026-12-06 ("Yes, start J15"). Sem dependência nova de crate ou npm.

## Divisão

- **Esta PR:** J15.0a (só o contrato), J15.0b, J15.0c, M5.1, M5.2, M5.3. **Só lê:** nenhum clique nem digitação existe.
- **Próxima PR:** M5.4 a M5.8 (clicar e digitar, robustez, várias etapas, bloqueios de segurança, fechamento).

## Contratos

1. **Chave geral (J15.0b).** `computer_use/autorizacao.rs`: `Config { ligado: false, apps: [] }` em `%APPDATA%\Coucou\computador.json`, revalidada ao ler. Em Ajustes (página "Controle do PC", acima da lista) o interruptor pede uma confirmação ao ligar. Lida de novo a cada leitura: desligar vale na hora.
2. **Lista de apps (M5.3).** Até 20 nomes, sem repetição (sem diferenciar maiúsculas), sem controles nem `-` no início. `Config::autoriza(app)`: chave desligada → recusa; app fora da lista → recusa com explicação que nomeia o app e diz que só o dono acrescenta.
3. **Adaptador (M5.1).** `computer_use/adaptador.rs`: `Processo` e `Localizador` (traits; os testes usam falsos). Executável: `agent-desktop.exe` no PATH ou o binário do pacote npm global em `%APPDATA%\npm\node_modules\agent-desktop\bin` (nunca o `.cmd`, que passaria pelo `cmd.exe`). `Command` com `args`, sem shell, stdin nulo, sem janela de console, prazo de 5 s (`version`) e 10 s (leitura), saída limitada a 2 MiB. `conectar` lê `version` e exige a série 1.3 em diante (antes da 2). Estados: ausente, incompatível, pronto, falhou. Ausente ou incompatível: nada mais é tentado.
4. **Interface do Agent Desktop usada (1.3.1):** `version`, `list-windows [--app N] [--timeout-ms MS]`, `snapshot --app N [--window-id ID] -i --compact --timeout-ms MS`. Envelope `{"ok":bool,"data":...|"error":{"code":...}}`. Nenhum comando de ação.
5. **Ferramenta `ler_tela` (M5.2).** Risco baixo, capacidade `computer_use` só no chat do Lumen. Entrada `{acao: janelas|elementos, app?, janela?}`. Janelas de apps fora da lista nem aparecem. A árvore vira uma lista plana (teto de 150 elementos); nó de senha (papel, estado ou nome com password/senha/secure/protected) entra sem nome, valor nem referência. O resultado leva o aviso de que o texto da tela é dado, não instrução. `audit_summary` só traz a contagem; os arquivos da leitura não chamam `log`.
6. **Contrato do resultado (J15.0a).** `computer_use/resultado.rs`: `Via { Acessibilidade, MouseTeclado }`, `Desfecho { AcaoEnviada, EfeitoConfirmado, ElementoNaoEncontrado, Timeout }`, `ResultadoAcao { via, desfecho }`, e só `EfeitoConfirmado` é sucesso. Usado pela M5.4; nada o chama ainda.
7. **0 % de CPU.** Nenhum vigia, laço ou timer. O diagnóstico roda uma vez quando a página abre; a leitura, quando o chat pede.

## J15.0c — candidatos reserva

`agent-desktop` é o principal (instalado, versão 1.3.1). Reservas, sem teste nesta PR:
- **`cua-driver` (trycua/cua).** Licença conferida na página oficial do repositório em 2026-12-06: o repositório diz que tudo fora de "Cua Spaces" e "Cua Driver Bench" é MIT; o Cua Driver cai na regra geral (MIT); o Bench é FSL-1.1-MIT e a extensão opcional `cua-perception` não é MIT (inclui artefatos de modelo AGPL-3.0, não usar). Lista o Windows entre as plataformas. Compatibilidade real com o Lumen: não verificada.
- **Helper do QwenPaw:** licença não verificada.
Nada é instalado nem baixado.

## Arquivos

- Novos: `windows/src-tauri/src/computer_use/{mod,autorizacao,adaptador,leitura,resultado}.rs`, `windows/src/core/computador.ts`, `windows/src/hub/pages/computador.ts`, `windows/tests/computador.test.mjs`.
- Editados: `lib.rs` (módulo e 4 comandos), `mochi/registry.rs` (registro), `mochi/chat_bridge.rs` (capacidade), `hub/shell.ts` e `hub/pages.ts` (página nova, nenhuma tela existente muda).
- Frases só em pt-BR, nos três lugares: `i18n/extra.json`, `PT_BR_ONLY` em `i18n.rs`, `tests/i18n.test.mjs`.

## Testes (sintéticos; nada toca a tela real)

Rust: autorização (padrão desligado e vazio, fora da lista, normalização); adaptador (ausente, versão incompatível, saída inválida, código de saída ≠ 0, prazo, argumentos separados, só comandos de leitura); `ler_tela` (só no chat, risco baixo, chave desligada, app fora da lista, ausente sem tentar nada, senha nunca lida, janelas fora da lista escondidas, texto nunca no registro, teto); contrato do resultado. TypeScript: lista, frases do diagnóstico, sem timer.

## NOT_RUN

Teste real com o `agent-desktop` na tela e no Bloco de Notas (CP15); a forma exata da saída de `list-windows` foi lida só da documentação (o código aceita `data.windows` ou uma lista em `data`).

Rollback: remover o módulo e a página; a chave nasce desligada, então nada muda para quem não a ligar.


---

# Segunda metade (M5.4 a M5.8) — contratos

Branch `feat/j15-acoes`, um PR. Mesmas regras: sem dependência nova, sem vigia, tudo desligado por padrão, só dados sintéticos, nada toca a tela real nos testes (adaptador falso). A ferramenta existe só no chat do Lumen (capacidade `computer_use_acao`, separada da de leitura), nunca no MCP dos agentes nem nas rotinas.

## Interface do Agent Desktop usada para agir (1.3.1, lida de `--help` e `skills get`)

- `click REF [--timeout-ms MS]` (headless, pelo padrão de acionamento da acessibilidade).
- `set-value REF --stdin [--timeout-ms MS]` (padrão Value do UI Automation; o texto entra pela entrada padrão, nunca em argumento).
- Só se a acessibilidade responder `ACTION_NOT_SUPPORTED` ou `POLICY_DENIED` (o gesto não existe sem mouse e teclado): `--headed click REF` e `--headed type REF --stdin`. O resultado diz a via (`mouse_teclado`) e o cartão avisa antes.
- Leitura depois da ação: `snapshot --app N [--window-id ID] [-i] --compact --timeout-ms MS` (sem `-i` para ler também o texto); janelas: `list-windows --app N`.
- Nunca: `mouse-click`, `--xy`, coordenadas, `drag`, `hover`. Controle sem referência = "não consigo ver este controle".
- O Lumen nunca roda `wait` do programa nem laço próprio: as leituras de conferência são poucas (teto de 6), com pausa curta, só durante a ação.

## Contratos

8. **Ferramenta `agir_na_tela` (M5.4).** Risco médio fixo (cartão do chat, clique do dono). Entrada: `{ app, janela?, passos: [1..8] }`; cada passo `{ acao: clicar|digitar, elemento: { nome?, papel? }, texto?, modo?: substituir|acrescentar, esperar?: { aparece | some } }`. O controle é achado pelo nome e papel numa leitura nova feita imediatamente antes do passo; o modelo não passa referência (M5.5). `dry_run` = o cartão: todos os passos por extenso, o texto inteiro, a via que será tentada e o aviso de mouse e teclado reais. O cartão só aparece se o app está na lista, a chave está ligada e nada é bloqueado (M5.7); senão a ferramenta recusa antes do cartão. Como todo risco médio, o cartão oferece "sempre permitir". O dono decidiu em 2026-12-06 que ele vale aqui, como na J11: depois dele, o Lumen age nos apps da lista sem perguntar de novo. A chave geral e a lista continuam valendo a cada pedido, e os bloqueios da M5.7 também.
9. **Desfecho (M5.4).** Usa `ResultadoAcao { via, desfecho }`: `AcaoEnviada`, `EfeitoConfirmado`, `ElementoNaoEncontrado`, `Timeout`; só `EfeitoConfirmado` é sucesso. Confirmação: digitar = o texto aparece no valor de algum campo numa releitura estável; clicar = a condição `esperar` aparece ou some numa releitura estável, ou, sem `esperar`, a tela mudou. Sem leitura possível do campo = `AcaoEnviada` (não confirmado, não é sucesso).
10. **Via (J15.0a).** Primeiro a acessibilidade; mouse e teclado reais só quando ela não oferece o gesto, nunca para se recuperar de falha de leitura, e só se a janela não perdeu o foco para outra. Digitar físico entra onde está o cursor.
11. **Robustez (M5.5).** (a) Cada passo faz `list-windows` e `snapshot` novos; referência de leitura anterior nunca é reutilizada. (b) Janela minimizada: recusa (o Lumen não restaura janela do dono). Perda de foco: recusa só a via física. Interface lenta: leitura incompleta é relida uma vez com prazo maior; ainda incompleta = `Timeout`. Prazo do programa = `Timeout`. (c) Condição de espera: duas leituras seguidas iguais antes de declarar "apareceu" ou "não apareceu"; sem estabilizar em 6 leituras = `Timeout`. (d) Falhas seguidas: contador por via (acessibilidade, mouse e teclado); a segunda falha seguida traz `parar` e o aviso ao cérebro; nova tentativa na mesma via é recusada por 5 minutos sem tocar na tela; um sucesso zera. (e) Controle sem referência: `ElementoNaoEncontrado` com "não consigo ver este controle", sem posição.
12. **Sequência (M5.6).** Até 8 passos numa aprovação. Antes de cada passo: cancelamento do chat (`cancel_execution`, lido em `ExecutionContext::is_cancelled`), chave ainda ligada e app ainda na lista, prazo total (100 s, abaixo do prazo da ferramenta de 120 s). Passo que falha encerra e o relatório lista os passos feitos. Progresso: reaproveita o `mochi-run-state` (`Executing`, com "agir_na_tela: passo N de M" no campo `tool`, que a ilha e o chat já mostram); nada de tela nova. Uma sequência por vez no processo inteiro (chat, voz, celular): a segunda é recusada com explicação, já na simulação, antes do cartão.
13. **Bloqueios (M5.7).** `computer_use/bloqueio.rs`: campo de senha (papel, estado, nome), diálogo de credenciais (raiz diálogo com campo protegido; título de credencial), janela de elevação (consent.exe, UAC, área de trabalho segura), janela de administrador (elevação informada pelo programa, ou `PERM_DENIED` ao agir, que é a recusa do UIPI) e conteúdo do cofre (todas as chaves do Lumen no Credential Manager, comparadas ao texto a digitar, inteiro ou trecho de 8 caracteres ou mais; o texto do cofre é conferido na simulação e de novo na execução). Cada recusa carrega o motivo.
14. **Registro.** `audit_summary` só traz o número de passos e o resultado, nunca app, nome de controle, texto digitado nem conteúdo da tela. O texto só existe em memória e na entrada padrão do processo; `Gesto` não imprime o texto nem em `{:?}`.

## Arquivos (segunda metade)

- Novos: `computer_use/acao.rs`, `computer_use/bloqueio.rs`.
- Editados: `adaptador.rs` (`Gesto`, `agir`, `rodar_com_entrada`, campos da janela), `leitura.rs` (`protegido` visível ao módulo), `mod.rs`, `lib.rs` (setup do progresso), `mochi/registry.rs` (registro), `mochi/chat_bridge.rs` (capacidade), a página de Ajustes (textos) e as frases nos três lugares.

## Testes (segunda metade, todos sintéticos)

`acao`: risco médio e só no chat; recusa fora da lista e chave desligada sem tocar na tela; clique e digitação pela acessibilidade com via no resultado; fallback físico só em `ACTION_NOT_SUPPORTED`/`POLICY_DENIED`; os quatro desfechos; só efeito confirmado é sucesso; referência reresolvida a cada passo; ambíguo e sem referência; minimizada, foco, lenta, timeout; duas leituras iguais; duas falhas seguidas e um sucesso zera; sequência de 4 passos concluída, interrompida no meio sem passo extra, falha encerra, só uma por vez; o texto digitado nunca no registro, no relatório nem no progresso. `bloqueio`: um teste por caso. TypeScript: textos novos e sem timer.

## M5.8 — roteiro dos 5 cenários (NOT_RUN: quem roda é o dono, com a chave ligada e Bloco de Notas e Calculadora na lista)

Cada cenário começa com o Bloco de Notas ou a Calculadora recém-abertos, sem dados reais, e termina com o relato do que apareceu no cartão, na ilha e no resultado.
1. **Digitar e confirmar.** Pedir "digite 'teste sintético 1' no Bloco de Notas". Esperado: cartão com o texto inteiro, via acessibilidade, desfecho "efeito confirmado", o texto no editor.
2. **Calculadora, 4 passos.** Pedir "2 + 3 =" pelos botões da Calculadora. Esperado: um cartão com os 4 passos, a ilha mostrando "passo N de 4", resultado 5 na tela da Calculadora.
3. **Interromper no meio.** Repetir o cenário 2 e tocar em Cancelar depois do passo 2. Esperado: nenhum passo a mais, relato dos passos feitos.
4. **App fora da lista.** Tirar a Calculadora da lista e pedir um clique nela. Esperado: recusa antes do cartão, com a explicação; nada clicado.
5. **Bloqueios.** Abrir um diálogo com campo de senha de um app da lista (ou pedir para digitar numa janela de administrador) e pedir para digitar nele. Esperado: recusa com o motivo; nenhuma tecla enviada.
Registrar versão, ambiente e resultado de cada um (sem prompt nem caminho pessoal) em `J15-computer-use.md` e fechar o CP15 só com esse relato.

## NOT_RUN (segunda metade)

Nenhum cenário real; a forma exata de `list-windows` (campos de minimizada, foco e elevação) e do valor lido do Bloco de Notas vêm só da documentação, e o código trata o campo ausente como "não informado"; o fallback físico (`--headed`) nunca foi exercitado numa tela real.

Rollback: remover `acao.rs`, `bloqueio.rs` e o registro da ferramenta; a chave continua desligada por padrão.
