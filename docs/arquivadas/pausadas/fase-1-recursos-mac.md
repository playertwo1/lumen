> **Arquivado em 2026-12-07.** Fase pausada (D-053), guardada aqui só como referência. O que falta dela está resumido no [roadmap](../../ROADMAP-FORK.md), o único lugar com pendências; só volta com decisão do dono.

> Parte do roadmap do fork. Índice e ordem: [ROADMAP-FORK.md](../../ROADMAP-FORK.md). Regras gerais e das fases M: [AGENTS.md](../../../AGENTS.md).

**Estado após a L0 (2026-11-13): Pausada (D-053).** A etapa 1.2 permanece fechada com prova real; 1.3 e 1.4 permanecem descartadas por decisão do proprietário. Os demais testes manuais e critérios visuais/hardware seguem pendentes no [inventário L0](../etapas/l0-fechar-quase-pronto.md). Checklists e histórico foram preservados.

## Fase 1 — Recursos do Mac ainda não escolhidos

Regra: cada item abaixo começa por descoberta e aprovação de um mini-spec. A implementação não começa enquanto a interação exata estiver indefinida.

### 1.1 — Arrastar Mochi sobre uma janela para anexar contexto (M)

- [x] Ler `NotchBuddy/Sources/App/WindowContextCapture.swift`, `IslandWindowController.windowContextAtPoint` e `DesktopMochi.handleDragRelease`; localizar o fluxo Windows de arraste e contexto do Chat.
- [x] Definir em spec: janela-alvo, destino (Chat atual), feedback e comportamento quando a janela/app não puder ser identificada. Tipos de arquivo saíram do escopo: o gesto anexa metadados da janela, não arquivos.
- [x] Aprovar a spec; manter o visual existente e os limites de acesso aos arquivos.
- [x] Adicionar testes: título Unicode/longo, janela sem título, barra de endereço vazia ou com busca, contexto em turno seguinte, falha de envio mantém o contexto.
- [x] Implementar o menor fluxo Windows que anexa o contexto da janela sem ler, mover nem sobrescrever arquivos.
- [ ] Testar manualmente: Mochi do desktop sobre um navegador (URL), outro app (sem URL), área de trabalho/barra de tarefas (só reposiciona), Chat vazio e com histórico, e arraste para fora da ilha (só posiciona).
- Checkpoint: o anexo correto aparece no contexto; casos inválidos não abrem arquivo diferente nem mudam dados existentes.

### 1.2 — Arquivo solto → rascunho no Outlook clássico (M)

Concluída em 2026-11-11 e arquivada em [arquivadas/etapas/fase-1-2-rascunho-outlook.md](../etapas/fase-1-2-rascunho-outlook.md).

### 1.3 — Portfólio de cripto, somente leitura (G)

Descartada em 2026-11-11; registro em [arquivadas/etapas/fase-1-3-e-1-4-descartadas.md](../etapas/fase-1-3-e-1-4-descartadas.md).

### 1.4 — Cal.com em calendário em vez de lista (P)

Descartada em 2026-11-11; registro em [arquivadas/etapas/fase-1-3-e-1-4-descartadas.md](../etapas/fase-1-3-e-1-4-descartadas.md).

### 1.5 — Atalho: anexar a janela da frente ao Chat (P)

> **Entrou na [J10b](../etapas/ajudante/J10b-contexto-tela.md) em 2026-12-05;** o que falta desta subfase continua lá.

Mac: `IslandWindowController.performAttachFrontWindow` (⌃⌥W). No Windows o atalho `attachFrontWindow` (Ctrl+Alt+F) já existe nas configurações, mas não faz nada (`island/shortcuts.ts`).
- [x] Mini-spec: janela em foco no momento do atalho (nunca a do Coucou), mesmo contexto da 1.1 (app, título, URL), Chat aberto com o chip; sem janela identificável, som de erro e nada muda.
- [x] Aprovar a mini-spec (proprietário, 2026-11-11).
- [x] Testes: evento com contexto abre o Chat com a janela pendente; evento vazio não muda nada; o atalho deixou de ser reservado nos dois lados; `--shortcut attachFrontWindow` aceito. O envio único é o da 1.1.
- [x] Implementar reaproveitando `window_context.rs` (`front()`).
- [x] Teste manual do atalho: Ctrl+Alt+F funcionou (confirmado pelo proprietário, 2026-11-11).
- [ ] Cobertura restante: navegador, outro app e área de trabalho/sem alvo.
- Checkpoint: o atalho anexa a janela que estava em foco; sem alvo, nada muda.

**Status 1.5 (2026-11-11): parcial, código pronto —** `shortcuts::dispatch` lê a janela em foco numa thread própria assim que o atalho dispara, antes de a ilha pegar o foco, e manda `window-context` à ilha. A ilha guarda o contexto, toca o som de aprovação, faz o Mochi sorrir e abre o Chat. Se a janela em foco for o Coucou, a área de trabalho ou a barra de tarefas, o Mochi faz cara feia, toca o som de erro e nada muda. Diferença do Mac: lá, com o próprio app em frente, o atalho usa o último app externo; aqui não há contexto. No Linux, o atalho só diz que não há janela (anotado no código). README do Windows corrigido: e-mail pelo Outlook, Mochi sobre janela e este atalho; a linha antiga do Cal.com foi removida. `cargo test --lib` (619 aprovados, 6 ignorados), `npx tsc --noEmit` e `npm test` (590 aprovados) passaram. O proprietário confirmou que Ctrl+Alt+F funcionou; os alvos e casos restantes não foram especificados.

### 1.6 — Captura de área da tela e perguntar sobre ela (G)

> **Entrou na [J10b](../etapas/ajudante/J10b-contexto-tela.md) em 2026-12-05;** a correção da espera e as provas no app continuam lá.

Mac: `ScreenCapture.swift`, `CaptureCardView.swift` (⌘⇧S). Recortar parte da tela; Mochi engole a imagem; a ilha oferece colar no prompt, copiar, anotar ou perguntar no Chat. Com Flow, segurar a tecla e falar envia imagem e fala juntas.
- [x] Descoberta (2026-11-11): o recorte do sistema é `ms-screenclip:` (a imagem cai na área de transferência; Esc não cria arquivo). O Coucou gravaria o PNG em `%TEMP%\CoucouCaptures`, no máximo 20. O Chat de hoje só anexa o caminho do arquivo; nenhum provedor recebe a imagem. Proposta em `docs/superpowers/specs/2026-11-11-screen-capture-design.md`, sem aprovação e sem código.
- [x] Mini-spec aprovada (2026-11-11): `docs/superpowers/specs/2026-11-11-screen-capture-design.md`. Anotar e Flow ficam de fora.
- [x] Implementar o recorte do sistema, o card (colar, copiar, perguntar, cancelar) e o chip sem enviar a imagem.
- Checkpoint: a imagem só sai da máquina quando o usuário pergunta no Chat; cancelar não deixa arquivo para trás.

**Status 1.6 (2026-11-11): código e provas automáticas —** `capture.rs` abre `ms-screenclip:`. Só grava PNG se a área de transferência mudou e o formato PNG está lá; Esc ou outro conteúdo não cria arquivo. A pasta é `%TEMP%\CoucouCaptures`, no máximo 20. Cancelar apaga só esse PNG. O card oferece colar, copiar, perguntar e cancelar. Perguntar mostra o chip e `questionContext` não manda o arquivo, então os bytes não vão ao provedor. O atalho `captureScreen` é Ctrl+Alt+P e nasce desligado.
- *Testes:* `capture::tests` (3, inclusive ida e volta do PNG na área de transferência e a pasta com 20 arquivos) e `tests/capture.test.mjs` (2). `npx tsc --noEmit`, `npm test` (614) e `npm run build` passaram.
- *Prova ao vivo:* `ms-screenclip:` abriu a sobreposição da Ferramenta de Captura. A sequência da área de transferência ficou em 1549 e `%TEMP%\CoucouCaptures` continuou com 0 arquivos. O Esc enviado à janela não fechou a sobreposição; o processo foi encerrado para não deixar a tela presa.
- *Ainda sem prova no app:* o card, colar na janela da frente e um recorte concluído pelo usuário. Checkpoint aberto.
- *Reteste manual (2026-11-11, dev 0.6.3, Windows): FAIL —* o proprietário concluiu o recorte e confirmou que o card não apareceu. A confirmação anterior de card visível foi corrigida pelo proprietário. No monitoramento da repetição, a sequência passou de 1583 para 1584 sem PNG disponível; cerca de 60 ms depois, chegou a 1592 com PNG disponível. Cinco segundos após a primeira mudança, nenhum PNG havia sido gravado em `CoucouCaptures`. Colar/restaurar a área de transferência continuam sem prova; checkpoint aberto.
- *Correção parcial em validação (2026-11-11):* após a mudança da sequência, a leitura do PNG agora é repetida a cada 50 ms por até 2 s, pois a primeira tentativa pode ocorrer antes de o formato estar pronto ou enquanto a área de transferência está ocupada. O teste de regressão falhou com a leitura única e passou com a espera; 4 testes de captura passaram, incluindo o limite da espera sem PNG. O teste que escreve na área de transferência foi excluído desta execução para preservar o recorte atual. A repetição real ainda falhou: sequência 1594 → 1603 → 1605, nenhum PNG gravado e card ausente segundo o proprietário. Diagnóstico em andamento; checkpoint aberto.
- *Pausa solicitada (2026-11-12):* deixar a 1.6 pendente para outra hora. A instrumentação temporária mostrou `overlay_closed sequence=1605`, seguido de `changed=false png_bytes=None`; depois, a consulta nativa encontrou sequência 1616 com PNG disponível. O fechamento da sobreposição encerra a espera antes de a área de transferência publicar o resultado; a repetição da leitura de PNG não resolve esse caminho, pois ele nem chega à leitura. A instrumentação foi removida. A correção parcial e seus testes permanecem locais, sem commit. Próxima retomada: corrigir e testar essa espera antes de repetir o recorte no app. Card, colar/restaurar, ciclo IPC de 3 s da 1.7c e olhos cansados da 1.7d continuam sem prova; nenhum checkpoint fechado.

### 1.7 — Mochi sente o PC (M)

Mac: `MachineVitals.swift`, `VitalsHoverLine.swift`, `WorkStreak.swift`. CPU alta → suor, PC quente → vermelho, pouca memória → inchado, bateria baixa → cansado e depois dormindo; linha sob a ilha ao passar o mouse ("CPU 94 % · node, Chrome"); sono depois de horas seguidas com os agentes, até uma pausa de 20 min.
- [x] Descoberta: fontes no Windows para CPU, memória, bateria e temperatura. O Windows não dá a temperatura do processador sem admin. Em 2026-11-11 o proprietário dispensou o HWiNFO; a fonte passou a ser a zona térmica ACPI.
- [x] Mini-spec aprovada (2026-11-11): `docs/superpowers/specs/2026-11-11-mochi-feels-the-pc-design.md`, em 4 subfases.
- [x] 1.7a — Leitura: `vitals.rs` e o comando `vitals_read`.
- [x] 1.7b — Humores no motor (porta do `MochiMood.swift`). Conferência visual pendente, junto com a 1.7c.
- [ ] 1.7c — Linha sob a ilha, opção nas Configurações, traduções, busca.
- [x] 1.7d — Horas com os agentes (`WorkStreak`). Conferência visual dos olhos cansados pendente.
- [ ] Teste manual com carga real, bateria e a zona térmica no app (ciclo de 3 s).

**Status 1.7a (2026-11-11): código pronto —** `vitals.rs`, comando `vitals_read(top)`, sem laço no Rust: a ilha vai chamar a cada 3 s só com o Mochi na tela.
- *O que lê:* CPU (`GetSystemTimes`), carga de memória, bateria, ociosidade e os dois apps que mais gastaram CPU (só quando pedido). Temperatura da CPU pelo HWiNFO, primeiro o Gadget no registro, senão a memória compartilhada.
- *Leitor da memória compartilhada:* escrito a partir dos deslocamentos do formato, sem código de terceiros (a referência pública é GPL). Cada leitura é limitada ao tamanho da região; o texto ANSI é lido como Latin-1.
- *Testes:* 7 de unidade (delta de CPU, bateria ausente, ranking por nome, °F, escolha do sensor da CPU, Gadget com vírgula decimal e lacunas, memória com cabeçalho inválido e contagem além do fim). Mais um `#[ignore]` que leu esta máquina de verdade: CPU 10 %, memória 70 %, bateria 80 % na tomada, top Node/Python, sem temperatura (HWiNFO fechado).
- *Teste real (2026-11-11):* `cargo test --lib vitals::tests::reads_this_machine -- --ignored --nocapture` leu CPU, memória, bateria e ociosidade, mas retornou `temperature: None`. A abertura somente para leitura de `Global\\HWiNFO_SENS_SM2` falhou com `FileNotFoundException`; o processo atual não tem janela visível no inventário. Ainda não comprova a leitura de temperatura.
- *Verificação:* `cargo test --lib` e `npx tsc --noEmit` passaram.

**Status 1.7b (2026-11-11): código pronto, conferência visual pendente —** o desenho foi portado do Mac sem mudar valores.
- *`src/mochi/mood.ts`:* as partes puras: o humor, o voo das gotas, os saltos e a onda de calor.
- *`engine.ts`:* os ganchos nos mesmos pontos do Mac. CPU alta: suor, saltos de pânico, olhar assustado, piscadas nervosas, olhos menores e tremendo. PC quente: rubor e ondas de calor. Memória curta: inchado. Cansado: olhos pesados e bocejo. Bateria quase vazia: dormindo com z's.
- *Regras do Mac mantidas:* nada disso aparece enquanto ele pede algo (permissão, pergunta, erro), e os minis das pílulas nunca sentem o PC. O humor entra no `busy` do motor, para a ilha não parar a animação no meio.
- *Testes:* `tests/mood.test.mjs`, com 10 testes e relógio controlado: voo e fim das gotas, saltos, ondas, cada humor no motor, pedido vence o humor, minis, e o desenho num canvas falso (rubor, gotas e 3 ondas acrescentam ao quadro).
- *Verificação:* `npm test` (600 aprovados), `npx tsc --noEmit` e `npm run build` passaram.
- *Ligação feita na 1.7c:* leitura de PC passa a definir `moodTarget` na ilha e no desktop; os minis seguem calmos.
- Checkpoint: nada é lido com a ilha escondida; os dados ficam na máquina.
- Achado resolvido na 1.7c: `general.vitals` agora aponta para a opção traduzida do Windows.

**Status 1.7c (2026-11-11): parcial —** o mapeamento puro aplica os limiares do Mac para CPU, temperatura, memória e bateria. A ilha lê `vitals_read` a cada 3 s somente no Windows, com a opção ligada e o Mochi visível na ilha ou no desktop; ambos recebem `moodTarget`, e os minis não são alterados. A linha hover mostra no máximo duas partes e até dois processos. A opção `mochiReactsToPc` fica ligada por padrão, aparece em Geral apenas no Windows e tem textos em `extra.json` nas 13 línguas; a busca foi corrigida. Ao conectar à tomada com bateria abaixo de 20 %, Mochi fica feliz e toca `pop`.
- *Testes:* `tests/vitals.test.mjs` (7), testes Rust de Settings (39), `npm test` (607 aprovados), `npx tsc --noEmit`, `npm run build` e `node scripts/gen-strings.mjs --check` passaram. A suíte completa Rust teve 626 aprovados, 1 falha e 7 ignorados; a falha é `mail::pdf::tests::a_pdf_is_cut_into_pages_with_their_text`, que não encontrou um caminho no ambiente.
- *Simulação sintética (2026-11-11):* `node --import ./tests/setup.mjs --test tests/vitals.test.mjs tests/mood.test.mjs` (17/17) e `cargo test --lib vitals::tests` (7 passaram, 1 teste de máquina real ignorado). CPU 94 %, 91 °C, memória 98 % e bateria 14 % fora da tomada produziram `busy=0.667`, `hot=0.8`, `full=1`, `tired=1`, `asleep=false`; o resumo foi `CPU 94 % · node, Chrome · Your PC is hot`. Conectar com bateria em 19 % gerou a condição; em 20 %, não. Teste das funções puras, sem efeito visual no app.
- *Renderização sintética no Tauri dev (2026-11-11):* pelo hook dev `window.__island`, sem mockar o IPC nativo, a ilha desenhou a linha `CPU 94 % · node, Chrome · Seu PC está muito quente`; a 9 % de bateria fora da tomada, desenhou Mochi dormindo e `Bateria 9 %`. A transição sintética 19 % desconectado → conectado fez o helper retornar verdadeiro; o teste disparou o emote `happy` e `Sound.play("pop")`. O buffer estava carregado/habilitado e uma voz ficou ativa após a interação que retomou o áudio. A tela foi capturada do WebView dev; `vitals_read` real e o clique físico de hover não foram simulados por esse hook.
- *Teste manual pendente:* leitura de temperatura com o mapa real do HWiNFO e validação do ciclo normal de 3 s via IPC. O HWiNFO portátil 8.60-6120 foi baixado do espelho SAC listado pela página oficial; a assinatura REALiX é válida. O usuário confirmou UAC e ativou Shared Memory Support. Depois, com o HWiNFO 8.54-6090 iniciado em modo somente sensores, a leitura real retornou `temperature: None` e o mapa compartilhado não existia; o processo estava sem janela. Checkpoint ainda aberto.
- *Reteste (2026-11-11):* o HWiNFO64 instalado em `C:\Program Files\HWiNFO64` (v8.54-6090, pid 36564, mesma sessão do usuário) estava em execução. O `HWiNFO64.INI` tem `SensorsOnly=1` e não tem opção de memória compartilhada. `OpenFileMapping` de `Global\HWiNFO_SENS_SM2` (e variações Local/SM) retornou erro 2; a chave `HKCU\Software\HWiNFO64\VSB` não existe. O leitor do Coucou continua sem temperatura. `MSAcpi_ThermalZoneTemperature` recusou acesso sem administrador. O contador do Windows `Win32_PerfFormattedData_Counters_ThermalZoneInformation` leu sem elevação, na tomada e com bateria a 80 %: `_TZ.TZ00` foi de cerca de 41 °C em repouso a 48 °C sob carga curta de todos os núcleos e voltou a 45 °C; `_TZ.TZ01` ficou entre 34 °C e 35 °C. Fórmula: `HighPrecisionTemperature / 10 - 273,15`. Isso é zona ACPI, não o pacote da CPU, e não alcança os limiares de 80/90/95 °C. O ciclo de 3 s via IPC não foi testado. Checkpoint ainda aberto.
- *Carga de 40 s (2026-11-11):* Core Ultra X7 358H, 16 núcleos, na tomada. `_TZ.TZ00` foi de 48,1 °C a 53,1 °C; `_TZ.TZ01` ficou em 36,1 °C. Limite passivo 100, motivo de limitação 0. A frequência ficou perto de 95 % do máximo, com limite de desempenho 100 e flags 0. Solução adotada no código: a zona mais quente. Morno (0,4) a 8 °C acima da menor leitura vista com CPU abaixo de 20 %. Quente (1) quando o Windows limita a zona (`PercentPassiveLimit` < 100 ou motivo térmico). Os limiares 80/90/95 °C não entram nesta leitura.

- *Código (2026-11-11):* o HWiNFO saiu. `vitals_read` lê `Win32_PerfFormattedData_Counters_ThermalZoneInformation`; o proxy WMI precisa impersonar o chamador. Nesta máquina, `cargo test --lib vitals::tests::reads_this_machine -- --ignored --nocapture` leu 39,05 °C e 53,05 °C, limite 100 e motivo 0. `cargo test --lib`: 624 aprovados, 7 ignorados. `npx tsc --noEmit`, `npm test` (607) e `npm run build` passaram. O ciclo de 3 s pela IPC, com o app aberto, não foi exercitado. Checkpoint da 1.7c ainda aberto.
- *Prova no app (2026-11-12, Windows, Tauri dev 0.6.3):* observado o agendamento existente da ilha, com o Mochi visível e a opção ligada, por um wrapper temporário de `Bridge.vitalsRead` que chamou a implementação original, sem substituir IPC nem leituras. Nove respostas reais consecutivas: intervalos de 3001,1 a 3006,2 ms entre o fim da resposta e a próxima chamada. O período inclui mais o tempo da leitura nativa; não é um relógio fixo de início a início. CPU de 66,8 % a 99,97 %, memória de 83 % a 87 %, bateria 77 % na tomada e zonas ACPI de 45,05 °C a 59,05 °C. Opção desligada por 20,7 s: zero novas chamadas, timer nulo e humor calmo. Ilha escondida e Mochi em casa por 10 s: zero novas chamadas e timer nulo; os eventos dos agentes foram pausados somente em memória durante essa medição porque reabriam a ilha, e a pausa foi restaurada. Os estados foram acionados pelo hook dev, não por cliques nas Configurações. Observação temporária removida e instância dev encerrada, sem salvar configurações. Ciclo IPC comprovado; continuam pendentes a linha com hover físico, a reação visual à carga e a bateria real abaixo de 20 %/retorno à tomada. Checkpoint da 1.7c permanece aberto.

**Status 1.7d (2026-11-11): código e testes prontos —** `work-streak.ts` guarda só o início e o último evento, em memória. Contam `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure` e `Stop`, também com a ilha pausada, antes do retorno que esconde o evento e recusa um pedido pendente. `StatusLine` e eventos desconhecidos não contam. Vinte minutos sem evento, ou `idleSeconds >= 1200`, zeram a sequência; um `idleSeconds` ausente não zera. Duas horas → `tired = 0.7`; três horas → `tired = 1`. O cansaço da bateria e o do trabalho ficam no maior; `asleep` continua só da bateria abaixo de 10 % fora da tomada. A amostra de 3 s já existente aplica o valor. Com as reações desligadas, `shouldReadVitals` não lê e o humor volta ao calmo.
- *Testes:* `tests/work-streak.test.mjs` (3), integração em `hooks.test.mjs` e composição em `vitals.test.mjs`. `npx tsc --noEmit`, `npm test` (612) e `npm run build` passaram. Sem espera real de 2–3 h. Os olhos cansados no app não foram vistos.
- *Conferência visual (2026-11-12, Windows, Tauri dev 0.6.3):* horários simulados foram passados a `recordAgentWork` no módulo real, cobrindo três horas com intervalos menores que 20 min e evento final atual. `currentWorkTired` retornou 1; o ciclo nativo aplicou `tired=1`, com bateria real em 77 % na tomada. Com o estado de repouso forçado apenas em memória para não ser substituído pelo trabalho dos agentes, o WebView desenhou os olhos cansados (`eyeOverride="tired"`, `moodTired≈1`, `asleep=false`); captura inspecionada. Não houve espera de três horas reais. A simulação foi removida ao encerrar a instância. `node --import ./tests/setup.mjs --test tests/vitals.test.mjs tests/mood.test.mjs tests/work-streak.test.mjs`: 21 aprovados. Nenhuma implementação nova nesta validação.

**Não escolhidos (2026-11-11):** seguir o "Não perturbe" do Windows (o Mac fica quieto no Foco). Não apresentados ao proprietário, ficam pendentes de decisão: print da tela inteira com miniatura arrastável (⌘⇧2; o Windows já tem Win+PrtScn e Win+Shift+S), e no « OK Coucou » e-mail com busca de contato e anexo, e tocar uma faixa do Spotify direto (hoje abre a busca). Só do Mac, sem equivalente: Apple Music, resumos com Apple Intelligence, reconhecimento de fala da Apple, demo da App Store.

Apple Music continua fora do escopo Windows.

**Status 1.1 (2026-11-11): parcial, código pronto, teste manual pendente —** spec aprovada com URL do navegador e só para o Mochi que já está no desktop, como no Mac (`docs/superpowers/specs/2026-11-10-window-context-attach-design.md`). `window_context.rs` acha a janela de outro app sob o cursor no instante em que o Mochi é solto, de frente para trás. Ignora as janelas do Coucou, as ocultas, minimizadas, de outra área de trabalho virtual e as sobreposições click-through. A área de trabalho e a barra de tarefas encerram a busca sem contexto. Lê app e título; em Chrome/Edge/Brave/Vivaldi/Opera/Firefox, lê a URL da barra de endereço pela UI Automation (1,5 s no máximo, só leitura). `desktop.rs` devolve o Mochi à posição de antes do arraste e manda o contexto à ilha, que toca o som de aprovação, abre o Chat e mostra o título no chip existente. `chat::for_turn` deixa o contexto de janela ir em qualquer turno (o de arquivo continua só no primeiro); o contexto sai uma vez por envio bem-sucedido e fica pendente se o envio falhar. Corrigido também: `ChatContext` não aceitava `appName` vindo da página (faltava `rename_all_fields`). `cargo test --lib` (619 aprovados, 6 ignorados), `npx tsc --noEmit`, `npm test` (587 aprovados) e `npm run build` passaram. Nesta continuação, os testes automatizados de contexto/atalho passaram (3 Rust, 48 TS). No reteste, `tauri dev` abriu com Vite isolado na porta 1421, mas `focus-window` retornou `ACTION_FAILED`; não executei o arraste real nem confirmei o contexto anexado. Checkpoint não fechado.

**Status (2026-11-10): parcial —** a descoberta confirma que o recurso Mac arrasta o Mochi sobre uma janela para anexar metadados da janela. O roadmap misturava esse gesto com o fluxo separado de arquivo solto (tipos de arquivo, caminhos e cópia); a mini-spec proposta esclarece o escopo e aguarda aprovação do proprietário. Implementação não iniciada.
