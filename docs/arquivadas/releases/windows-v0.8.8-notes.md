# Lumen para Windows 0.8.8

Esta versão leva as mudanças integradas na `main` depois da tag `windows-v0.8.7`. As alterações são listadas por PR:

Baixe `Lumen-Windows-0.8.8.msi` ou `Lumen-Windows-0.8.8-setup.exe` e execute. O instalador não tem assinatura digital; o Windows SmartScreen pode exibir um aviso. Nesse caso, clique em **Mais informações → Executar mesmo assim**.

## Acessibilidade (WCAG 2.2 AA)
- **#240**, **#242**, **#243**, **#245**, **#248**, **#249**, **#251**, **#252**, **#262**, **#280**, **#293**, **#309**, **#310**, **#314** — ilha flutuante remediada, tokens do tema escuro e contraste, foco e acentos unificados, `trapFocus` com restauração de foco, rótulos acessíveis tipados, alvos de clique compartilhados, avisos ao vivo (`liveBannerSlot`), primitivos de menu, listbox, combobox, aba e região rolável, botão acompanhante com ação sob demanda e linhas da área de transferência achatadas.
- **#330** — as faixas de recuperação da pílula preservam o foco do teclado.
- **#308** — cliques nas pílulas não roubam mais o foco do aplicativo em uso.
- **#345** — alvos mínimos, rótulos contextuais e título `h3` no Meu dia.
- **#253** — erros ao salvar credenciais e ajustes aparecem em alertas acessíveis.

## Hub, paleta de comandos e Ajustes
- **#327**, **#333**, **#347** — paleta de comandos unificada (navegação, descoberta e atalho global), com alvos, abas e retomada corrigidos e índice pré-normalizado.
- **#292** — menu lateral recolhível no Hub abaixo de 720 px.
- **#298** — multiplicador de zoom do WebView2 persistido, com atalhos e controle nos Ajustes.
- **#315**, **#316**, **#331**, **#335**, **#290**, **#304**, **#302** — rascunhos salvos localmente com faixas de recuperação, checklist de primeiros passos, confirmação inline compartilhada para exclusões, estado assíncrono compartilhado com tela de recuperação de erro e textos reescritos com links para o chat.
- **#271** — recuperação de erro acionável nas integrações.

## Meu dia, painel e Quadro
- **#332**, **#340**, **#349**, **#366**, **#365**, **#313**, **#367**, **#368** — retomada inline, edição de tarefa e atalhos no Meu dia, "Precisa de você" limitado por categoria, primitivos acessíveis compartilhados, triagem compartilhada do Quadro com arrastar e soltar, atalhos, Concluir e Desfazer de movimento, e testes de meia-noite estabilizados.
- **#334** — o Kanban da ilha sincroniza em tempo real, inclui o Orbit somente leitura e persiste a triagem de e-mail.
- **#352** — contas Gmail e Outlook conectadas corrigidas e Desfazer no painel.
- **#336** — painel do GitHub na ilha corrigido, erros reais propagados e CI de organizações.

## Lumen proativo e vigia
- **#339** — política de autoridade única, com pausa automática e pré-filtragem.
- **#317**, **#306**, **#319**, **#370**, **#371** — avisos de espera reconciliados, cobranças limitadas, silenciar pelo Hub, registro de dispensas e cliques, e "Esperar mais" sem contar como dispensa.
- **#356** — entrega proativa confiável (fallback, confirmação, agendador e rotina).
- **#323** — edição do vigia no lugar e verificação manual.
- **#256**, **#305** — horizonte de busca das rotinas estendido para dias da semana e data única; origem do aviso (`source`) no roteamento do Hub.

## Ditado, voz e área de transferência
- **#337**, **#329**, **#325**, **#307**, **#320**, **#321**, **#324**, **#312** — colagem assíncrona com devolução de foco validada e guarda contra janela elevada, imagens fixadas, aplicativos ignorados e retenção na área de transferência, entregas e restauração serializadas num ator dedicado, máscara rápida com detecção de menu por UI Automation, reaberturas da captura limitadas, fila de decodificação por prioridade, telemetria com semântica corrigida e normalização NFC.
- **#357**, **#363** — voz, "OK Lumen", Ctrl+Alt+V e agente com Shift direito corrigidos; abertura de aplicativos melhorada e caminho de voz unificado.
- **#328** — Anotador com edição estruturada inline, modelos de resumo e modos de captura explícitos.

## Desempenho e 0% de CPU
- **#359** — ciclo de vida do notebook Windows e 0% de CPU em repouso.
- **#355** — partida mais rápida, memória e disco limitados, log com buffer e paridade corrigida.
- **#342**, **#277**, **#350**, **#348**, **#346**, **#250** — clientes HTTP reaproveitados, fontes da agenda em paralelo, sync com cliente e escrita agrupadas, listagem leve de notas, índices SQLite no relay e cache incremental de cota do Codex.

## Correções Win32, segurança e agentes
- **#360** — nove correções críticas de Win32, COM, UTF-8 e persistência atômica.
- **#353** — segurança, permissões, pausa rápida e agentes reforçados.
- **#364** — automação de tela do Agent Desktop mais confiável.
- **#354** — sete bugs de UI corrigidos e botão "Rodar agora" conectado nos Ajudantes.
- **#279** — `ponte.rs` e `detectar.rs` do Orbit endurecidos.

## Refatoração e limpeza
- **#341**, **#343**, **#294**, **#295**, **#296**, **#297**, **#288**, **#335**, **#361** — módulo `window_guard`, auxiliares compartilhados de relay da CLI, guardas de janela do Hub, SMTC e capacidade do chat, e remoção de código, dependências e CSS sem uso.

## CI e qualidade
- **#358**, **#291**, **#299** — testes Rust instáveis eliminados, `phone-link.yml` corrigido, relay otimizado, cache do Rust e verificação do SHA-256 do `agent-desktop.exe`, e atualização das Actions.
