# Lumen para Windows 0.8.7

Esta versão corrige o travamento do Codex e leva as 48 PRs integradas na `main` depois da 0.8.6. As alterações são listadas por PR:

Baixe `Lumen-Windows-0.8.7.msi` ou `Lumen-Windows-0.8.7-setup.exe` e execute. O instalador não tem assinatura digital; o Windows SmartScreen pode exibir um aviso. Nesse caso, clique em **Mais informações → Executar mesmo assim**.

## Correção
- **#300** — o Lumen não segura mais os pedidos de permissão do Codex: ele segue pela própria configuração, como com o Lumen fechado.

## Painel, Meu dia e Quadro
- **#221** — corrige contraste, títulos, rótulos e alvos de clique (WCAG) no Meu dia.
- **#222** — o painel abre em Meu dia por padrão, sincroniza a montagem sob demanda e navega para o Quadro.
- **#223** — equilibra a grade do Meu dia, com campo de tarefa na própria tela.
- **#224** — retomada direta de sessões nas pílulas, na aba Agentes e no Quadro.
- **#226** — central operacional unificada na aba Meu dia.
- **#255** — propostas e triagem do Quadro resolvidas dentro do painel grande.
- **#257** — acesso ao Meu dia pelo cabeçalho, teclado, bandeja e modo compacto.
- **#260** — busca unificada, seleção acessível, contador do GitHub e triagem interna no painel.
- **#263** — Quadro adaptativo acima da dobra, com filtros, gavetas e retomada de sessão.
- **#270** — o painel só atualiza a aba ativa.
- **#273** — datas ambíguas resolvidas na própria tela, com atalhos de teclado e o rascunho preservado.
- **#282** — triagem de tarefas em lote no Rust, com uma pilha única de Desfazer.

## Hub e ilha
- **#246** — cartões da visão geral da ilha e área de envio carregados sob demanda.
- **#264** — resumo do vigia no Hub, com passagem para a ilha e contexto entre fontes.
- **#275** — paleta de comandos (Ctrl+P / Ctrl+K) com busca local e ações rápidas.
- **#284** — busca no backend, navegação por teclado e colagem segura na área de transferência da ilha.
- **#285** — teste de microfone no Hub e estados vazios com ação.

## Lumen proativo e falas
- **#220** — "Abrir no chat" e "Menos disso" nas checagens com IA.
- **#229** — o silêncio configurado vale para todas as falas proativas.
- **#230** — retorno nos avisos do Hub e regras locais para suprimir avisos.
- **#232** — avisos segurados ("Avisar agora") e pausa automática depois de 5 dias.
- **#234** — registro local de resultados e política adaptativa determinística.
- **#237** — cobrança de conversas sem resposta e proposta de rotina no Hub.
- **#238** — um único entregador de avisos para proativo, vigia e ilha.
- **#259** — negação por oração e fechamento automático de promessas.

## Ditado e área de transferência
- **#225** — gancho de teclado único e colagem protegida quando um menu está aberto.
- **#227** — pós-processamento PT-BR normalizado em NFC e limpeza cancelável.
- **#228** — drena o áudio ao parar, aplica o ganho antes dos filtros e guarda o último trecho.
- **#231** — fila de prioridade na decodificação e prévia fora da trava de captura.
- **#233** — guarda de foco atômica e sobreposições que não roubam o foco.
- **#235** — transação coordenada na área de transferência, com restauração adiada.
- **#236** — registro local estruturado do ditado e roteiro de validação com 30 frases (nada sai do PC).
- **#244** — barra da pílula de ditado acessível, com foco sob demanda e menu na borda.
- **#254** — "Colar novamente" protegido contra foco automático e cópia segura.
- **#258** — detecta janela elevada no Windows e mantém o texto copiado.
- **#261** — reabre a captura depois de erro no fluxo de áudio e restaura o mudo em vários dispositivos.
- **#281** — correção no histórico e símbolos reconhecidos sem rede.
- **#283** — buffer em memória para nova tentativa e avisos de recuperação na pílula.

## Desempenho
- **#241** — chamadas IPC dos Ajustes limitadas à aba aberta e feitas em paralelo.
- E-mail nativo: detalhes buscados em paralelo, com pool HTTP e cache de contas e tokens.

## CI e qualidade
- **#265**, **#266**, **#267**, **#268**, **#272**, **#274**, **#286**, **#287** — workflow de release alinhado aos checks, notas compartilhadas, PowerShell estrito, filtros de caminho, Biome e testes no CI do relay, pre-commit e Clippy no pre-push, verificações Cargo do host sintético e Actions fixadas por SHA com Dependabot.
