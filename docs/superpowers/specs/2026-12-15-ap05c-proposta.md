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

- `simular(&Rascunho)` é pura: gatilho, frequência, ferramentas, destinos, permissões, resultado esperado e destinos sem permissão.
- `impressao` é o SHA-256 canônico do conteúdo (mesmo `canonico` e `ring` de `rotinas/modelo.rs`). Exclui `versao` e `aprovada_impressao`.
- `aprovar` exige a impressão vista e um rascunho válido. Qualquer `alterar` limpa a aprovação.

## Biblioteca

- `comparar`: frequência, permissões, destinos, ferramentas e resultado (o último campo é extra em relação ao plano).
- `parar_antes_de_agir`: muda referência ou ferramenta de passo, destino, ferramenta ou permissão. Frequência sozinha não para. Quem chama propõe correção, simula de novo e pede aprovação.
- `restaurar`: volta a versão com a interseção das permissões atuais, sem aprovação, como nova versão.
- `rotina_semelhante`: mesmo gatilho e mesmos destinos.

## Limites

- Sem captura de acessibilidade real: a coleta recebe eventos já prontos.
- Sem editor de rotinas e sem criação por frase real. A forma mínima é o contrato que a O6 deve produzir.
- Sem E/S, UI, timer, executor nem chamada de ferramenta.
- Teste real no Windows e validação sintética em app: NOT_RUN.

## Testes

Unitários em `proposta.rs`, com `cargo test --lib proativo::proposta`: as doze nomeadas no plano AP05c. Resultado local: 12 passed, 0 failed.

## Reversão

- Desligar as sugestões e a demonstração preserva as rotinas existentes.
- Restaurar uma versão não desfaz efeitos externos já realizados.
