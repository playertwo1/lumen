# AP05c · Rotina por frase, demonstração ou repetição (núcleo puro)

[Plano AP05c](../plans/proativo/AP05c.md) · [Modelo J9](../../../windows/src-tauri/src/rotinas/modelo.rs) · Código: `windows/src-tauri/src/proativo/proposta.rs`

## Tipos

- `Entrada`: Frase(String), Demonstracao(Vec<EventoAcess>), Repeticao(Vec<EventoAcess>).
- `EventoAcess`: app, tipo (Clique, Digitar, Abrir, Teclar), referencia (id estável do controle), valor (dado digitado).
- `Rascunho`: versao, gatilho, frequencia, ferramentas (`app:Tipo`), destinos (apps), permissoes (`acessibilidade:app`), resultado_esperado, passos, parametros, aprovada_impressao.
- `PassoRascunho`: ferramenta, referencia, valor = Parametro | Literal (só tecla fixa) | Nenhum.

## Entrada e validação

- Frase: forma mínima `verbo app/referencia [valor]`, uma cláusula por `;`. Texto livre é recusado (ver Limites).
- Demonstração e repetição exigem `coleta_ativa`. A frase não precisa de coleta.
- App fora de `apps_autorizados` vira `AppNaoAutorizado`, antes de montar.
- `montar` só transforma. `validar(&Rascunho)` é o único validador das três entradas: referência ausente ou que não é id estável vira `FaltaReferenciaSegura("passo n")`; digitação sem texto, tecla ausente, texto sem parâmetro e mais de 20 passos viram `OperacaoNaoRepresentavel` com o passo.
- Valor digitado vira `{parametro_n}`. O literal não entra no rascunho, na impressão nem no histórico.
- Clique sem referência não tem fallback por coordenadas.

## Coleta (`ColetaDemo`)

- `iniciar` e `terminar` marcam início e fim. `terminar` entrega os eventos e esvazia a coleta.
- `registrar`: pausa global, revogação ou modo privado interrompem a coleta e descartam o que já foi coletado. Evento em modo privado nunca é guardado.
- `historico` guarda só tipo, app e referência.

## Simulação e aprovação

- `simular(&Rascunho)` é pura: versão, gatilho, frequência, ferramentas, destinos, permissões, resultado esperado, destinos sem permissão e, por passo, o resultado esperado em pt-BR (sem valor digitado) e `pede_confirmacao`. Sem classe de risco por passo, todo passo marca `pede_confirmacao` (o executor pede clique a cada vez para risco alto).
- Comando de leitura `proativo_proposta_simular` (só a janela do Hub, mesma versão vista): devolve a simulação e não grava, não aprova e não roda nada.
- `impressao` é o SHA-256 canônico do conteúdo (mesmo `canonico` e `ring` de `rotinas/modelo.rs`). Exclui `versao` e `aprovada_impressao`.
- `aprovar` exige a impressão vista e um rascunho válido. Qualquer `alterar` limpa a aprovação.

## Biblioteca

- `comparar`: frequência, permissões, destinos, ferramentas e resultado (o último campo é extra em relação ao plano).
- `parar_antes_de_agir`: muda referência ou ferramenta de passo, destino, ferramenta ou permissão. Frequência sozinha não para. Quem chama propõe correção, simula de novo e pede aprovação.
- `restaurar`: volta a versão com a interseção das permissões atuais, sem aprovação, como nova versão.
- `rotina_semelhante`: mesmo gatilho e mesmos destinos.

## Editor no Hub (`proativo/proposta_hub.rs`)

- Guarda em memória as propostas (`Propostas`). Nada vai ao disco e nada roda: não há timer, executor nem chamada de ferramenta.
- `propor` recebe a entrada, passa por `para_rascunho` e guarda a proposta com id `pr-n`. Nenhuma entrada real chama `propor` ainda; a captura (AP05c.2) e a frase (AP05c.1) entram depois.
- `FichaProposta`: versão, simulação (`Simulacao`), passos com o nome do parâmetro ou a tecla fixa, frequências do editor, aprovação, impressão e erro do validador. Não sai valor digitado.
- `editar`: só frequência (entre as duas opções do núcleo) e referência de um passo. Sobe a versão e tira a aprovação. Um rascunho inválido fica guardado com o erro do validador; quem valida é `validar`.
- `aprovar`: exige a versão e a impressão vistas e um rascunho válido. Marca a versão no núcleo; não ativa rotina.
- `recusar`: tira a proposta da lista, exigindo a versão vista.
- Comandos: `proativo_propostas`, `proativo_proposta_editar`, `proativo_proposta_aprovar`, `proativo_proposta_recusar`; só a janela do Hub (`window_guard::only_hub`).
- Hub: seção "Propostas de rotina" em `windows/src/hub/pages/propostas.ts`, montada na página de Rotinas antes da seção Missões (que não mudou). Núcleo de tela em `windows/src/core/propostas.ts`.

## Versões, comparação e restauração (AP05c.4, parcial)

- Histórico: cada proposta guarda as versões anteriores no mesmo estado do editor (campo `historico` de `Proposta`, com `serde(default)`: um estado sem o campo carrega sem histórico). A versão atual conta no limite de 20 por proposta; passou disso, sai a mais antiga. `editar` e `restaurar` gravam a versão anterior antes de mudar.
- `comparar(antiga, nova) -> Diferencas`: frequência, ferramentas, destinos, permissões, passos (adicionados, removidos e alterados, pela posição) e resultado esperado. `linhas` traz uma frase curta em pt-BR por diferença, com as referências dos controles e nunca o valor digitado.
- Mudança de controle, destino, ferramenta ou permissão: `alterar` tira a aprovação e a impressão nova precisa de aprovação de novo. Nada é executado; a diferença aparece em "Comparar com a atual".
- `restaurar` (núcleo): cria versão nova, sem aprovação, com as permissões da versão antiga intersectadas com as atuais, e passa pelo `validar`. No Hub, as permissões atuais são as da versão vista, porque ainda não existe permissão real de acessibilidade para checar; quando existir, entra no mesmo ponto.
- Comandos, só a janela do Hub (`window_guard::only_hub`): `proativo_proposta_versoes` (anteriores, da mais nova), `proativo_proposta_comparar` (versão antiga contra a atual que a tela mostra) e `proativo_proposta_restaurar` (devolve as fichas). Versão fora do histórico ou que a tela não mostra é recusada.
- Hub: botão "Versões" em cada proposta. Lista as anteriores com "Comparar com a atual" e "Restaurar"; restaurar pede confirmação na própria seção, e só o segundo clique manda o Rust criar a versão nova.

## Limites

- Sem captura de acessibilidade real: a coleta recebe eventos já prontos.
- Sem criação por frase real: a lista do editor começa vazia. A forma mínima é o contrato que a O6 deve produzir.
- A lista não é gravada: uma proposta some ao reiniciar o app. O histórico vale enquanto a proposta vive.
- Restaurar revalida as permissões da versão vista, não uma permissão real de acessibilidade (ainda inexistente).
- Sem E/S de disco, timer, executor nem chamada de ferramenta no núcleo.
- Teste real no Windows e validação sintética em app: NOT_RUN.

## Testes

Unitários em `proposta.rs`, com `cargo test --lib proativo::proposta`: as doze nomeadas no plano AP05c, mais as de comparação. Testes do editor em `proposta_hub.rs` (históricos, versões, comparação e restauração incluídos) e `tests/propostas.test.mjs` (`npm test`). Resultado local do AP05c.4: 34 passed no Rust (`proativo::proposta`: 20 do núcleo e 14 do editor), 29 passed no TS (`tests/propostas.test.mjs`), 0 failed.

## Reversão

- Desligar as sugestões e a demonstração preserva as rotinas existentes.
- Restaurar uma versão não desfaz efeitos externos já realizados.
