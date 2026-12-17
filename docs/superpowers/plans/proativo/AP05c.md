# AP05c · Criação e evolução de automações

[Índice](../../../ROADMAP-FORK.md#assistente-pessoal-proativo-no-windows) · [D10 da entrevista](../../../questionario/2026-12-14-lumen-proativo.md) · [Plano](plano.md)

**Pontos de integração** — [rotinas/modelo.rs](../../../../windows/src-tauri/src/rotinas/modelo.rs), [rotinas/executor.rs](../../../../windows/src-tauri/src/rotinas/executor.rs), [mochi/registry.rs](../../../../windows/src-tauri/src/mochi/registry.rs). Conferir também o [editor de rotinas](../../../../windows/src/hub/pages/rotinas.ts).

**Estado** — Parcial em 15/12/2026: núcleo puro da proposta de rotina (três entradas, mesmo validador, sem literais digitados, aprovação ligada à versão) com sintético PASS. Editor no Hub (AP05c.1 parcial): a seção "Propostas de rotina" lista as propostas, edita frequência e referência de cada passo pelo validador, mostra o erro do validador, aprova só a versão vista e recusa; comandos com guarda do Hub, sintético PASS ([spec](../../specs/2026-12-15-ap05c-proposta.md)). A lista começa vazia: nenhuma captura ou frase real a alimenta ainda. Simulação (AP05c.3 parcial em 16/12/2026): `simular` puro mostra gatilho, frequência, ferramentas, destinos, permissões, resultado esperado de cada passo e os passos que pedem confirmação a cada vez; o botão "Simular" do Hub só lê, com o comando `proativo_proposta_simular` e a guarda do Hub; sintético PASS, teste real NOT_RUN. Nenhum passo tem classe de risco hoje, então todos pedem confirmação. Versões, comparação e restauração (AP05c.4 parcial em 16/12/2026): cada proposta guarda até 20 versões (a atual conta), `comparar` mostra frequência, passos, ferramentas, destinos e permissões em pt-BR sem valor digitado, e restaurar cria versão nova sem aprovação, com as permissões revalidadas. Comandos só do Hub (`proativo_proposta_versoes`, `proativo_proposta_comparar`, `proativo_proposta_restaurar`) e o botão "Versões" na seção; sintético PASS, teste real NOT_RUN. Falta a permissão real de acessibilidade para revalidar de verdade. Faltam captura de acessibilidade real e criação por frase. A caixa do índice continua aberta. **Decisões** — [D3, D10, D17](../../../questionario/2026-12-14-lumen-proativo.md).

**Resultado** — Transformar frase, demonstração ou repetição em rotina simulável e versionada.

**Entrada** — AP03–05, AP05a para reconhecimento de padrões e O6 após CP9 para entrada por frase.

## Fatias

- [ ] **AP05c.1** Reutilizar o [modelo da J9](../../../../windows/src-tauri/src/rotinas/modelo.rs), a criação por frase O6 após CP9 e o editor existente. Converter pedido ou padrão recorrente autorizado em rascunho. Mostrar a rotina semelhante antes de propor outra.
- [ ] **AP05c.2** Oferecer “Ensinar rotina” com início e fim explícitos. Registrar apenas eventos de acessibilidade nos apps autorizados. Substituir valores digitados por parâmetros a preencher. Se faltar uma referência segura, pedir esclarecimento. Pausa, revogação e modo privado interrompem a coleta.
- [ ] **AP05c.3** Simular sem efeitos reais. Mostrar gatilho, frequência, ferramentas, destinos, permissões e resultado esperado. Vincular a aprovação à versão exata. Manter as confirmações obrigatórias a cada execução no [executor](../../../../windows/src-tauri/src/rotinas/executor.rs).
- [ ] **AP05c.4** Na biblioteca, comparar versões, frequência, permissões e resultados redigidos. Se mudar um controle ou destino, parar antes de agir e propor correção. Exibir diferenças, simular de novo e pedir aprovação. Restaurar uma versão exige revalidar as permissões atuais.
- [ ] **AP05c.5** Comparar as três entradas usando o mesmo objetivo. Para uma operação não representável, apontar o passo faltante. Nunca aproximar por coordenadas.

## Aceite AP05c

As três entradas passam pelo mesmo validador e chegam a rascunhos sem execução. Mudança de alvo revoga aprovação. Voltar a uma versão antiga não restaura permissões revogadas.

Demonstrar uma sequência sintética com dados digitados e confirmar que eles não aparecem no rascunho ou histórico. Verificar que rejeitar uma sugestão, simular ou alterar uma rotina não dispara ações. Trocar um botão de lugar e depois remover sua referência. Não clicar por aproximação. Restaurar uma versão após revogação e confirmar que o acesso continua bloqueado.

**Reversão** — Desligar as sugestões e a demonstração preservando as rotinas existentes. Restaurar uma versão não desfaz efeitos externos já realizados. Testes sintéticos e validação no Windows ainda NOT_RUN. Aplicar critique, polish, layout, typeset e animate conforme o [plano](plano.md).

**Evidência** — Usar a linha AP05c da [matriz de testes](validacao.md) e registrar versão, prova, resultado e pendências antes de atualizar o índice.
