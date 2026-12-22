# Voz no Lumen para Windows

[Voltar às doze fatias no roadmap](../../../ROADMAP-FORK.md#voz-arara-e-deskdive) · Proposta de 18/12/2026 · Sem alteração de runtime

**Ditar** escreve no cursor. **Pedir ao Lumen** usa ferramentas para cumprir um pedido. **Navegar** usa a sessão web autorizada. O destino aparece antes de captar áudio e permanece fixo até encerrar. Se a pessoa ditar “apague esta nota”, o texto deve sair literalmente. Uma fala parcial nunca é uma instrução.

## Pílula integrada ao Lumen 0.9.0

A [AV4](AV4.md) define a transição da própria cápsula. O [estudo visual](pilula.html) mostra a sequência. A prancha de primeiro uso representa as etapas do assistente dentro do Hub. O painel de controle representa estados sucessivos do cartão já existente. As revisões dos dois projetos externos foram reconferidas e permanecem as mesmas.

[Auditoria e dependências](auditoria.md)

[Segunda revisão Impeccable](revisao-2.md) · [Prompt para Claude Code](PROMPT-CLAUDE.md)

## Evidência de código

Base de comparação [Lumen 1d115bac](https://github.com/playertwo1/lumen/tree/1d115bac/windows), [Arara 74555e2](https://github.com/davimatosms/Arara-voice/tree/74555e2a3e969959b2b14c43f93e2188cf02e465) e [DeskDive 4cff136](https://github.com/lymvista/DeskDive/tree/4cff13664fd46baa64ab74f3576700c4dee70ab7). As revisões são da árvore consultada, sem presumir que cada recurso já esteja numa release.

| Fluxo | Comportamento observado no código | Decisão de projeto |
|---|---|---|
| Captura e pintura | [Flow](../../../../windows/src-tauri/src/flow/mod.rs) condiciona a prévia à preferência e à borda. [Processamento](../../../../windows/src-tauri/src/flow/live_preview.rs) pode desativá-la. [Cartão](../../../../windows/src/pill/live-preview.ts) já distingue os dois trechos e anuncia confirmações. | AV0 mede em que ponto o texto some. AV3 separa falha de reconhecimento, supressão intencional e falha visual. AV4 exibe uma única superfície por vez. |
| Segmentação | [Motor Arara](https://github.com/davimatosms/Arara-voice/blob/74555e2a3e969959b2b14c43f93e2188cf02e465/core/src/main/java/br/arara/core/DefaultDictationEngine.java) usa pausa de 600 ms, rodada a cada 2,4 s de fala nova, janela de até 12 s e sobreposição de 500 ms. | Comparar com a janela de 5 s do Lumen em gravações idênticas. Medir acentos, palavras perdidas e repetidas. Ajustar a cadência para o orçamento da AV3, sem copiar constantes por padrão. |
| Pesos | [Speech](../../../../windows/src-tauri/src/speech/mod.rs) associa arara_pt_br a um perfil. [WhisperTranscriber.Preview](https://github.com/davimatosms/Arara-voice/blob/74555e2a3e969959b2b14c43f93e2188cf02e465/core/src/main/java/br/arara/core/WhisperTranscriber.java) separa o motor leve e reutiliza Parakeet no Rápido. | AV1–3 identificam o cache existente. Um único escritor por arquivo parcial. A prévia cede ao final. Memória insuficiente desliga o segundo motor com aviso. |
| Personalização | [Interface Arara](https://github.com/davimatosms/Arara-voice/tree/74555e2a3e969959b2b14c43f93e2188cf02e465/app/src/main/java/br/arara/app) reúne HomePage, Onboarding, RecordingPopup, LiveText, Mascot e NotPastedPopup. [Flow](../../../../windows/src/core/flow.ts) já oferece histórico, dicionário e snippets. | AV4–6 ampliam a página de ditado do Hub e preservam estilos, atalhos e IDs da ilha. Não portar Swing, integração de Dock ou atalhos de Linux. |
| Atualização | [UpdateChecker](https://github.com/davimatosms/Arara-voice/blob/74555e2a3e969959b2b14c43f93e2188cf02e465/core/src/main/java/br/arara/core/UpdateChecker.java) usa manifesto do site, release e SHA-256. O instalador atualiza o Arara independente. | AV7 adiciona uma etapa de manutenção que baixa automaticamente a fonte da nova tag em ambiente isolado, sem executá-la, compara com a última revisão e prepara o pacote para revisão. O cliente recebe apenas artefatos compatíveis pelo canal autorizado. |
| Pedido falado | [Atalho de agente](../../../../windows/src-tauri/src/flow/agente.rs) já entrega a fala ao chat PC ou web. [Comando curto](../../../../windows/src-tauri/src/voice/command.rs) usa regras locais. | AV8 mantém os dois caminhos, resolve ambiguidades e usa as permissões existentes. Ditado é local. No modo agente, identificar o provedor configurado antes de enviar o pedido. |
| Controle | [Ações do Lumen](../../../../windows/src-tauri/src/computer_use/acao.rs) já releem controles e limitam passos. [DeskDive](https://github.com/lymvista/DeskDive/tree/4cff13664fd46baa64ab74f3576700c4dee70ab7/src/control) invalida cenas antigas, permite intervenção e revalida a revisão. | AV9 prioriza API, depois acessibilidade e por último visão autorizada para entender a cena. Sem alvo verificável, parar. Não importar permissões, telemetria, credenciais ou controle remoto. |

## Referências visuais

[Galeria navegável com 54 imagens](galeria.html) · [Índice com links diretos](telas/README.md)

As referências de telas atualizadas prevalecem sobre as pranchas conceituais abaixo em cor, navegação e localização das ações. O assistente reutiliza as etapas 2 a 4 do onboarding. Histórico é uma região de Ditado. Diagnóstico, modelos, sons e aparência são detalhes de Ajustes do ditado. A barra lateral mostra apenas uma seleção das rotas existentes. Não remover outras páginas. Cada imagem representa um estado, sem exigir uma rota nova.

Estudos para discussão. O painel inicial mostra o estado após habilitar a opção Rápido. Os cartões de controle representam momentos sucessivos de uma só sessão.

![Primeiro uso no Hub](imagens/inicio.png)

![Cinza enquanto fala e branco após confirmar](imagens/previa.png)

![Pouso, piscar, fala e seis quadros de voo para cada ave](imagens/movimento.png)

![Pedido, clique local, pausa física e verificação](imagens/controle.png)

### Originais do Arara

![Tela inicial original](imagens/janela-inicio.png)

![Cinco temas originais em modo escuro e claro](imagens/temas.png)

Capturas originais de docs/midia e quadros de app/src/main/resources/br/arara/app/araras do Arara, Copyright (c) 2026 davimatosms. [Licença MIT integral](imagens/ARARA-LICENSE.txt) e [notas de autoria](https://github.com/davimatosms/Arara-voice/blob/74555e2a3e969959b2b14c43f93e2188cf02e465/THIRD_PARTY_NOTICES.md). As pranchas de prévia e movimento usam esses quadros. A nota de arte nomeia a canindé e as capturas. Conferir a cobertura das variantes antes de distribuí-las no binário. DeskDive é referência de comportamento, sem código ou mídia incluídos.

## Ampliação de 20/12/2026

[Decisões e fontes](motores.md) · [Pacotes](AV7.md) · [Conversa](AV8.md) · [Controle](AV9.md) · [Motores](AV10.md). A ordem segue o roadmap. As 28 novas referências usam a mesma canindé creditada acima.

## Aceite integrado

Somar ao roteiro abaixo a [matriz por motor e modo](motores.md#matriz-de-aceite). Registrar também incompatibilidades, interrupção real e retorno ao nativo após remoção.

Antes de implementar cada fatia, registrar plano de arquivos, interfaces, testes e reversão. Manter uma só fila no roadmap. Para cada mudança Windows executar tsc, testes, lint, formatação, build e synthetic:build conforme AGENTS.md. Para Rust executar cargo test --lib, fmt e Clippy. Registrar a versão instalada, configuração, resultado PASS, FAIL ou NOT_RUN e motivo por cenário. Separar sintético de uso real.

1. Instalação limpa e atualização de perfil com Turbo já presente. Executar o assistente e reiniciar offline. Comparar os três Whisper, Rápido e falha de Vulkan. Nenhum dado deve ser removido.
2. Ditar “A reunião mudou”, fazer uma pausa e acrescentar “para sexta”. Observar troca de cor, texto sem repetição e colagem única. Repetir com fala baixa, monitor secundário e janela de destino trocada. Validar também Anotador e histórico desligado.
3. Repetir nas cinco aves, nos dois temas e sem movimento. Conferir o voo durante a transcrição, saída por Esc e repouso sem animação oculta.
4. Simular release nova e falha de integridade. Depois conferir uma atualização compatível publicada de verdade. Uma simulação não encerra este segundo teste.
5. Ditar um pedido como texto, repetir no modo agente dentro do Hub e em editor autorizado. Intervir com o mouse, mudar a janela durante a confirmação e cancelar. Verificar que o agente não escreve no destino errado nem envia nada.
6. Reverter o pacote ou desativar os novos recursos, voltar ao Flow anterior e conferir preferências, pesos, histórico e atalhos. Documentar limitações sem anexar conteúdo pessoal.

Para regressões, usar como referências [testes do motor Arara](https://github.com/davimatosms/Arara-voice/tree/74555e2a3e969959b2b14c43f93e2188cf02e465/core/src/test/java/br/arara/core), [controle DeskDive](https://github.com/lymvista/DeskDive/blob/4cff13664fd46baa64ab74f3576700c4dee70ab7/tests/control_suite.rs) e [evidência do resultado](https://github.com/lymvista/DeskDive/blob/4cff13664fd46baa64ab74f3576700c4dee70ab7/tests/verify_suite.rs). Cobrir especialmente cancelamento durante inferência, duas tentativas de colagem, troca de modelo, aprovação obsoleta e janela sem mudança verificável.
