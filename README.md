<div align="center">

<img src="windows/src-tauri/icons/lumen/128x128@2x.png" width="96" alt="Ícone cristal do Lumen">

# Lumen

**Ilha flutuante inteligente para Windows que acompanha seus agentes de IA, permissões, ditado offline, anotações e integrações sem tirar você do foco.**

<p>
  <a href="https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.11"><img src="https://img.shields.io/badge/release-windows--v0.8.11-0A84FF?style=for-the-badge&logo=github" alt="Versão windows-v0.8.11"></a>
  <a href="https://github.com/playertwo1/lumen/releases/download/windows-latest/Lumen-Windows-setup.exe"><img src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?style=for-the-badge&logo=windows&logoColor=white" alt="Windows 10 e 11"></a>
  <img src="https://img.shields.io/badge/Tauri-2-FFC131?style=for-the-badge&logo=tauri&logoColor=black" alt="Tauri 2">
  <img src="https://img.shields.io/badge/Rust-TypeScript-F74C00?style=for-the-badge&logo=rust&logoColor=white" alt="Rust e TypeScript">
  <a href="LICENSE"><img src="https://img.shields.io/badge/código-MIT-22C55E?style=for-the-badge" alt="Licença MIT"></a>
</p>

<p>
  <a href="#-instalar"><strong>Instalar</strong></a> ·
  <a href="#-recursos"><strong>Recursos</strong></a> ·
  <a href="#-família-de-personagens-canvas-2d"><strong>Personagens</strong></a> ·
  <a href="#-agentes-e-integrações"><strong>Agentes</strong></a> ·
  <a href="#-arquitetura"><strong>Arquitetura</strong></a> ·
  <a href="#-compilar-do-código-fonte"><strong>Compilar</strong></a> ·
  <a href="#-licença-e-créditos"><strong>Licença</strong></a>
</p>

<br>

<img src="docs/media/lumen/ilha-permissao.png" width="760" alt="Lumen no Windows aprovando uma permissão na ilha flutuante">

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/media/lumen/ilha-git-sessao.png" alt="Lumen acompanhando sessão ativa do Claude Code e pílula do Git">
      <br><sub><b>Sessão ao vivo + Pílula Git</b></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/media/lumen/ilha-chat.png" alt="Chat integrado na ilha do Lumen com seleção de modelo">
      <br><sub><b>Chat multi-provedor na ilha</b></sub>
    </td>
  </tr>
</table>

</div>

---

## ✨ Por que o Lumen?

Enquanto você programa ou trabalha no Windows, seus agentes de IA pedem permissões, editam arquivos, executam builds e esperam respostas em abas perdidas pelo terminal. O **Lumen** coloca uma ilha discreta e transparente na borda superior da tela — sem roubar o foco da janela atual — para você enxergar o que importa e agir em segundos.

> [!NOTE]
> **Lumen** é a evolução para Windows (lado desktop da **Segunda Mente**) criada a partir do código aberto MIT de [Louis-CFM/coucou](https://github.com/Louis-CFM/coucou). Para macOS, iPhone, Linux e a versão original do Coucou, consulte o repositório upstream e o arquivo [LICENSE-ASSETS.md](LICENSE-ASSETS.md).

---

## 📥 Instalar

Baixe o instalador para **Windows 10 / 11** diretamente das releases de [`playertwo1/lumen`](https://github.com/playertwo1/lumen/releases/tag/windows-latest):

| Instalador | Escopo | Link direto |
|---|---|---|
| [`windows-v0.8.11`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.11) | 15 dez. 2026 | Primeiros passos guiados, paleta de comandos com busca aproximada, triagem de tarefas pelo teclado e em lote, desfazer e backup do ditado, erro inline no chat e limpeza de código morto; teste real NOT_RUN |
| [`windows-v0.8.10`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.10) | 14 dez. 2026 | Ilha grudada em qualquer borda e canto, falha da área de transferência separada no ditado, falas no horário local, gaveta de personas no Anotador e painel com tokens compartilhados — veja as notas por PR |
| [`windows-v0.8.9`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.9) | 14 dez. 2026 | Acessibilidade e foco, ditado e captura de voz mais seguros, ilha e painel com sinais unificados, proativo com fila de avisos, WhatsApp, e-mail direto e limpeza do código não Windows — veja as notas por PR |
| [`windows-v0.8.8`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.8) | 14 dez. 2026 | Acessibilidade WCAG, paleta de comandos unificada, Meu dia, proativo com política única, ditado e colagem mais seguros, e-mail Gmail/Outlook, 0% de CPU no notebook e correções Win32 — veja as notas por PR |
| [`windows-v0.8.7`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.7) | 13 dez. 2026 | O Lumen não trava mais o Codex; paleta de comandos, Quadro adaptativo, proativo e ditado mais robustos — veja as notas por PR |
| [`windows-v0.8.6`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.6) | 12 dez. 2026 | Melhorias de acessibilidade, desempenho, busca, persistência, relay e segurança — veja as notas por PR |
| [`windows-v0.8.5`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.5) | 12 dez. 2026 | Lumen proativo (bom dia, cutucadas, fechar o dia), e-mail nativo do Outlook e do Gmail, chat e Quadro na ilha grande |
| [`windows-v0.8.4`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.4) | 12 dez. 2026 | Delegar código ao Antigravity e margem das 3 contas agy pelo OpenUsage |
| [`windows-v0.8.3`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.3) | 11 dez. 2026 | Agent-desktop 1.4.1 embutido no instalador e ilha grande como assistente (Meu dia, criar tarefa) |
| [`windows-v0.8.2`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.2) | 11 dez. 2026 | Silenciar o WhatsApp por um tempo e esconder pessoas e grupos, inclusive na própria conversa; Controle do PC com o agent-desktop 1.4 |
| [`windows-v0.8.1`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.1) | 11 dez. 2026 | Ditado: gravações baixas, frases-atalho exatas, downloads que retomam e tecla de cancelar configurável |
| [`windows-v0.8.0`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.0) | 10 dez. 2026 | Restauração de backup mais segura e correções no navegador e na ponte do Orbit |
| [`windows-v0.7.63`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.63) | 10 dez. 2026 | Tarefas com o horário certo em todos os fusos do Brasil |
| [`windows-v0.7.62`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.62) | 9 dez. 2026 | Ouvir áudios do WhatsApp no painel, barra lateral reorganizada em grupos e ponte do Orbit com a placa |
| [`windows-v0.7.61`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.61) | 9 dez. 2026 | Navegação web no seu próprio Chrome ou Edge (porta de depuração), sem navegador isolado |
| [`windows-v0.7.60`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.60) | 8 dez. 2026 | Sessões de agentes com estado em cores, título e aba exata do Windows Terminal; avisos de qualquer app com modo silêncio e "Copiar código"; área de transferência cifrada e OCR offline; ilha com agenda, clima e uso de IA; música de qualquer player com letra e perfis por app |
| [`windows-v0.7.59`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.59) | 8 dez. 2026 | GitHub conectado pela conta do GitHub CLI num clique; Orbit detectado sozinho e assistente do Google Agenda; rotinas montadas por cliques; agente de PC em qualquer app, com opção sem aprovação e Shift direito para falar |
| [`windows-v0.7.58`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.58) | 7 dez. 2026 | Excluir e-mail com um clique e Restaurar no painel; fotos e áudios do WhatsApp dentro da conversa; botão "Fazer por mim" no chat; contas do Antigravity do T3 em Ajustes → Agentes |
| [`windows-v0.7.57`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.57) | 7 dez. 2026 | Correções no painel (resposta do WhatsApp sem envio duplo, foco e rolagem da conversa), na ilha (relógio parado com a ilha escondida), no Rust (Outlook, WhatsApp, histórico do ditado cifrado, aviso de 10 minutos) e no hook (nunca espera stdin) |
| [`windows-v0.7.56`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.56) | 7 dez. 2026 | O painel grande lista as mesmas conversas do cartão do WhatsApp, responde pelo botão Enviar (só no clique) e mostra as mensagens novas; e-mails não lidos ganham Excluir em dois cliques com Desfazer |
| [`windows-v0.7.55`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.55) | 7 dez. 2026 | A ilha passa o foco para o agente de código que começou um pedido ou abriu uma sessão; não troca com a ilha aberta, com cartão de permissão na tela nem tirando de outro agente ocupado |
| [`windows-v0.7.54`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.54) | 7 dez. 2026 | A sessão delegada pelo chat aparece no quadro e vai para Feito pelo hook (J11.4); o painel grande lista as conversas e e-mails da pílula "N novas" / "N não lidos", mesmo com o quadro vazio |
| [`windows-v0.7.53`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.53) | 7 dez. 2026 | Navegação web (J16): o chat do Lumen lê páginas e age em sites autorizados, em navegador próprio, com clique para enviar formulário e baixar; chave desligada e lista vazia por padrão. Placa ESP32 removida |
| [`windows-v0.7.52`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.52) | 6 dez. 2026 | Controle do PC (J15): o chat do Lumen lê a tela e clica e digita em apps autorizados, com cartão e só com o seu clique; chave desligada e lista vazia por padrão |
| [`windows-v0.7.51`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.51) | 6 dez. 2026 | Voz nas ferramentas: pedidos falados usam o chat (desligado por padrão), sem aprovar por voz, com botão Parar e ponto vermelho do microfone |
| [`windows-v0.7.50`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.50) | 6 dez. 2026 | Delegar código pelo chat; ajudantes de repositório (revisor de PR, triagem de issue, conserta CI) com comentários e PR em rascunho só com o seu clique, desligados por padrão |
| [`windows-v0.7.49`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.49) | 6 dez. 2026 | Tarefas pelo chat; contexto da tela (recorte) no chat; ditado com Alt esquerdo sem abrir o menu; limpeza do e-mail com Desfazer que sobrevive a interrupção |
| [`windows-v0.7.48`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.48) | 5 dez. 2026 | Ilha grande (conversas, e-mails, agentes); resumo do dia, vigias e rotinas (J9, desligados por padrão); personagens novos e ações ociosas; aviso do limite do GitHub e QR no Hub |
| [`windows-v0.7.47`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.47) | 5 dez. 2026 | Etapa J (Lumen ajudante, J0 a J7): WhatsApp pessoal só leitura, quadro, e-mail, agenda, Orbit, avisos e chat próprio (J1 a J7 desligadas por padrão; a J0 vale já) |
| [`windows-v0.7.46`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.46) | 5 dez. 2026 | Placa vê os agentes trabalhando; status dos agentes mais rápido |
| [`windows-v0.7.45`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.45) | 5 dez. 2026 | Piloto dos cartões de ação no Hub (desligado por padrão, só simulação) |
| [`windows-v0.7.44`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.44) | 4 dez. 2026 | Ditar ideia termina sem erro com o modelo do ditado |
| [`windows-v0.7.43`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.43) | 4 dez. 2026 | Anotador dita ideias com o modelo do ditado; logs de diagnóstico da prévia e do Alt |
| [`windows-v0.7.42`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.42) | 4 dez. 2026 | Ditado Arara PT-BR com prévia ao vivo e Alt no campo ativo; Anotador com Revisar |
| [`windows-v0.7.41`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.41) | 30 nov. 2026 | Resumos privados do trabalho dos agentes no Bento |
| [`windows-v0.7.40`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.40) | 29 nov. 2026 | Testes automatizados para o pacote de traduções do Windows |
| [`windows-v0.7.39`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.39) | 29 nov. 2026 | Histórico de agentes agrupado por projeto, com filtros de agente e estado e janela de 24 horas |
| [`windows-v0.7.38`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.38) | 29 nov. 2026 | Cota do Antigravity por grupo, sem o falso 0% quando a janela de um grupo vira |
| [`windows-v0.7.37`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.37) | 28 nov. 2026 | Histórico de 24 horas do Claude e do Codex na placa, sem o texto dos turnos |
| **Setup do usuário (`.exe`)** | Instala apenas para o usuário atual (sem exigir admin) | [`Lumen-Windows-setup.exe`](https://github.com/playertwo1/lumen/releases/download/windows-latest/Lumen-Windows-setup.exe) |
| **Instalador de sistema (`.msi`)** | Instalação padrão Windows Installer | [`Lumen-Windows.msi`](https://github.com/playertwo1/lumen/releases/download/windows-latest/Lumen-Windows.msi) |

> Placa ESP32 removida em 2026-12-07 por decisão do dono: as linhas dela na tabela de versões são histórico.

> [!TIP]
> Os instaladores ainda não possuem certificado Authenticode, então o SmartScreen pode exibir aviso de editor desconhecido; clique em **Mais informações → Executar mesmo assim**. Após instalar, novas versões podem ser verificadas em **Ajustes → Geral → Atualizações** com conferência de SHA-256.

<details>
<summary><b>Histórico recente de versões do Lumen (Windows)</b> — ver destaques de <code>0.6.13</code> a <code>0.7.40</code></summary>

| Versão | Data | Destaques |
|---|---|---|
| [`windows-v0.7.36`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.36) | 28 nov. 2026 | Google Agenda ao lado do Cal.com, só para leitura, com a conta e o fuso do evento |
| [`windows-v0.7.35`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.35) | 28 nov. 2026 | A placa mostra as tarefas do Antigravity em andamento, ao lado das do Claude e do Codex |
| [`windows-v0.7.34`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.34) | 28 nov. 2026 | A placa recebe o status dos agentes com bem menos tráfego, cabendo na cota grátis do broker |
| [`windows-v0.7.33`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.33) | 28 nov. 2026 | Lumen não fecha mais ao colar o código da placa, e a placa para de mostrar agentes depois de fechar o Lumen |
| [`windows-v0.7.32`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.32) | 28 nov. 2026 | Placa ESP32 por MQTT em qualquer rede, agentes e perguntas respondidas pela placa, previsão e histórico de cota |
| [`windows-v0.7.31`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.31) | 27 nov. 2026 | Painel de uso da placa mostra cota zerada (0%) em vez de números antigos, além de Claude, Antigravity e selo LAN ao vivo |
| [`windows-v0.7.30`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.30) | 27 nov. 2026 | Ponte nativa com a placa ESP32-S3 AMOLED (voz, tarefas LAN/relay, mídia e painel de cotas/agentes) |
| [`windows-v0.7.29`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.29) | 26 nov. 2026 | Alertas de cota voltam a aparecer depois de um aviso comum |
| [`windows-v0.7.28`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.28) | 25 nov. 2026 | Cotas de 5h e semana do Codex e do Antigravity voltam a aparecer |
| [`windows-v0.7.27`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.27) | 25 nov. 2026 | Hook dos agentes atualizado mesmo com sessões abertas |
| [`windows-v0.7.26`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.26) | 24 nov. 2026 | Personagens voltam a trabalhar com o Claude Code no terminal e no Orca, também com várias sessões na mesma pílula |
| [`windows-v0.7.25`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.25) | 24 nov. 2026 | Avisos progressivos de cota (50% a 10% restantes, 5h e semana) com cores de urgência para Claude, Codex e Antigravity |
| [`windows-v0.7.24`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.24) | 24 nov. 2026 | Triagem do MailCraft: botão Excluir ao lado de Abrir nos e-mails mantidos e prioritários |
| [`windows-v0.7.23`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.23) | 24 nov. 2026 | Triagem completa e resumo rápido estruturado no MailCraft (Master-Detail); ditado com Whisper sem pedir outro modelo |
| [`windows-v0.7.22`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.22) | 23 nov. 2026 | Comando de voz: Ctrl+Alt+V para brilho e som |
| [`windows-v0.7.21`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.21) | 23 nov. 2026 | WhatsApp e MailCraft na ilha, teclado e limites do Antigravity |
| [`windows-v0.7.20`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.20) | 22 nov. 2026 | Teste: interface sem GPU, ~120 MB a menos de RAM |
| [`windows-v0.7.19`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.19) | 22 nov. 2026 | ~1 GB a menos de RAM; botões de comando na pílula |
| [`windows-v0.7.18`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.18) | 18 nov. 2026 | Ferramenta principal: Claude Desktop, Orca, Antigravity e Codex |
| [`windows-v0.7.17`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.17) | 18 nov. 2026 | "Organizar as janelas para programar" abre Codex, Claude Code e Antigravity lado a lado; apps da Store pelo chat |
| [`windows-v0.7.16`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.16) | 18 nov. 2026 | M2.7: brilho, tirar o som, listar apps, organizar janelas e abrir o Bloco de Notas pelo chat corrigidos |
| [`windows-v0.7.15`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.15) | 18 nov. 2026 | O chat do ChatGPT passa a chamar as ferramentas do Lumen (ping 3 de 3, ~9 s); personagens mais nítidos nos tamanhos pequenos e troca de estado suave |
| [`windows-v0.7.14`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.14) | 18 nov. 2026 | M2: o assistente controla volume, brilho, apps, janelas, mídia e energia (com clique); ferramentas pelo chat do ChatGPT; pausa rápida no MCP; até 6 pílulas |
| [`windows-v0.7.13`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.13) | 17 nov. 2026 | Cristal de verdade na janela preta de abertura: a bússola antiga não aparece mais ao iniciar |
| [`windows-v0.7.12`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.12) | 17 nov. 2026 | L8: ditado e mãos livres mais confiáveis, Anotador → Tarefas, escolha do motor da limpeza, Orca, WhatsApp pela ponte do Orbit e Apagar/Spam na triagem do MailCraft |
| [`windows-v0.7.11`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.11) | 16 nov. 2026 | Animação do cristal na saudação de abertura da ilha, com imagem final estática e respeito a movimento reduzido |
| [`windows-v0.7.10`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.10) | 16 nov. 2026 | Animação do cristal ao abrir o app e atualização do ícone da Busca do Windows |
| [`windows-v0.7.9`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.9) | 16 nov. 2026 | Correção da limpeza do ditado, do chat sem chave e dos resumos pelo Claude Code instalado via npm (`claude.cmd`) |
| [`windows-v0.7.8`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.8) | 16 nov. 2026 | **Whisper Large v3 Turbo** como opção de modelo do ditado (offline, mais preciso em português), texto ditado que fica na área de transferência, ícone cristal e base do assistente Mochi (Fase M1) |
| [`windows-v0.7.7`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.7) | 16 nov. 2026 | Notch e pílula do ditado arrastáveis até qualquer borda da tela, pílula **Em cima** ou **Escondida**, e engrenagem abrindo direto Ajustes → Geral |
| [`windows-v0.7.6`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.6) | 16 nov. 2026 | **Triagem do MailCraft** no lugar do cartão do Outlook: separa contas, renovações de assinatura, importantes, promoções e spam e recomenda o que apagar, sem apagar nada |
| [`windows-v0.7.5`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.5) | 15 nov. 2026 | Atalhos de Anotador e E-mail no Notch aberto, botão **Limpar** para avisos do Mail, seta `↗` Abrir para Mail/Codex/Claude/Antigravity e QR code de pareamento ampliado no Hub |
| [`windows-v0.7.4`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.4) | 15 nov. 2026 | Integração Google no Lumen com Drive/Calendar (`L7`), Notch compacto 2A e aba de tarefas na ilha, redesign editorial do Hub (Etapas 1–4) e chat em grupo com até 15 personas nas notas |
| [`windows-v0.7.3`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.3) | 15 nov. 2026 | Pareamento via relay com a Segunda Mente (`L6.2`), sync E2EE de tarefas pela caixa de correio (`L6.3`), cancelamento cruzado de avisos e animação P3 (`L6.4`) |
| [`windows-v0.7.2`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.2) | 14 nov. 2026 | Tarefas com captura `Ctrl+Alt+K` e WinRT Toast (`L4`), e-mail MailCraft/Outlook sem envio automático (`L5`), caixa persistente E2EE no relay (`L6.1`) e heróis Lumen no Hub |
| [`windows-v0.7.1`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.1) | 14 nov. 2026 | 15 personas oficiais da Segunda Mente com avatares e Tavern (`L3.2`), sync via celular Android (ADB) e personagens Grok, Hermes Desktop e ajustes no Canvas |
| [`windows-v0.7.0`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.0) | 14 nov. 2026 | Anotador só no microfone e texto rápido (`L3.1`), comentários locais de personas com `@menção` (`L3.2`), animação P3 e identidade `playertwo1/lumen` |
| [`windows-v0.6.18`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.6.18) | 14 nov. 2026 | Personagens sem corte vertical e com modo mini/compacto; transição para o repositório próprio `playertwo1/lumen` |
| `windows-v0.6.17` | 14 nov. 2026 | Busca web e contexto de data/cidade configurável no chat via Plano ChatGPT |
| `windows-v0.6.16` | 14 nov. 2026 | Divisão de tokens longos no **Windows Credential Manager** para estabilizar login ChatGPT |
| `windows-v0.6.15` | 14 nov. 2026 | Chat no Plano ChatGPT sem chave de API paga e animações P1/P2 em Canvas 2D |
| `windows-v0.6.14` | 13 nov. 2026 | Login OAuth ChatGPT via navegador salvo com segurança no cofre do Windows |
| `windows-v0.6.13` | 13 nov. 2026 | Primeira versão com identidade própria Lumen (Bússola de papel) e migração de ajustes/hooks |

Consulte também o [CHANGELOG.md](CHANGELOG.md) e o guia de plataforma em [`windows/README.md`](windows/README.md).

</details>

---

## ⚡ Recursos

<div align="center">
  <img src="docs/media/lumen/hub-ditado.png" width="820" alt="Janela Hub do Lumen na aba Flow com ditado offline e personagens em Canvas">
</div>

<br>

- ✅ **Aprovações e perguntas na ilha:** aprove (`Permitir`), bloqueie (`Negar`) ou responda perguntas estruturadas do **Claude Code**, **Codex** e outros agentes sem trocar de janela.
- 📝 **Diffs ao vivo e pílula Git:** acompanhe cada alteração de arquivo com contagem `+N −M`, inspecione o diff completo e veja na pílula Git o branch atual, arquivos alterados e commits à frente/atrás.
- 🧪 **Status de build e testes locais:** observe automaticamente na sessão o resultado de execuções locais (`npm test` e `cargo build`) sem inundar o painel com logs.
- 🌅 **Lumen proativo:** o bom dia, as cutucadas e o fechar o dia aparecem sozinhos na ilha, com "Menos disso" para calar um tipo; as falas podem ser lidas em voz alta, e as checagens com IA seguem as instruções que você guardou.
- 📧 **E-mail nativo:** conecte o **Outlook pessoal** ou o **Gmail** direto no Lumen, sem o MailCraft aberto. Só leitura, marcar, mover e rascunho: nada é enviado sem você.
- 🪟 **Ilha grande com chat e Quadro:** converse com o Lumen e veja o Quadro dentro da própria ilha grande; o não perturbe do WhatsApp fica à vista no painel.
- 💬 **Chat integrado e Plano ChatGPT:** converse usando **Plano ChatGPT** (OAuth no navegador com busca web e localização opcional), **Anthropic**, **Google AI**, **OpenAI**, **Ollama**, **LM Studio** ou pelas próprias CLIs assinadas na máquina.
- 🎙️ **Flow (ditado offline) e Anotador:** segure `Ctrl` da direita em qualquer app para ditar com **Whisper** offline ou use `Ctrl+Alt+I` para registrar ideias rápidas com comentários locais de personas (`@menção`).
- 🔌 **Serviços, e-mail e celular:** acompanhe GitHub, GitLab/Gitea, Vercel, Stripe, n8n, Resend, Notion, Cal.com, Outlook clássico, YouTube Music, WhatsApp (via gateway local opcional) e ligação local por Wi-Fi com [Android](android/README.md).
- 🔒 **Privacidade por padrão:** zero telemetria; credenciais e tokens ficam somente no **Windows Credential Manager**, nunca em texto plano no repositório. Nada (e-mail, mensagem ou aprovação) sai sem clique explícito.

---

## 🎭 Família de Personagens (Canvas 2D)

Todos os personagens do Lumen são **originais** e desenhados em tempo real via **Canvas 2D** ([`compass-engine.ts`](windows/src/lumen/compass-engine.ts)), compartilhando grade lógica `96×96`, contorno `#26234B`, acentos contrastantes e pausa automática a **0 % de CPU** quando a ilha está oculta.

<div align="center">
  <img src="docs/media/lumen/personagens-familia.png" width="840" alt="Família completa de 12 personagens originais do Lumen em Canvas 2D">
  <br><br>
  <img src="docs/media/lumen/personagens-compacto.png" width="840" alt="Versão compacta de 22 px e pílulas dos 12 personagens do Lumen">
</div>

<br>

| Personagem | Identidade / Silhueta | Estados e Expressões |
|---|---|---|
| **Claude Code** & **Claude Desktop** | Folha de código com marcador · terracota para Desktop | 11 estados (`idle`, `working`, `thinking`, `searching`, `approval`, `question`, `error`, `finished`, `ratelimit`, `sleeping`, `dizzy`) |
| **Codex** & **ChatGPT** | Bloco ciano minimalista · balão conversacional verde | 7 expressões (`love`, `surprised`, `proud`, `wink`, `yawn`, `happy`, `annoyed`) + animações P1/P2/P3 |
| **Antigravity** & **Gemini CLI** | Arco em degradê vibrante · gêmeos arredondados azuis | Reações ao humor do sistema (CPU, temperatura, RAM, fadiga) |
| **OpenCode** & **Grok** | Cápsula verde de terminal · módulo espacial chanfrado grafite-prata | Física secundária (`lagX`, `lagY`), piscar e respeito a `prefers-reduced-motion` |
| **Hermes**, **YouTube Music**, **E-mail** & **Genérico** | Mensageiro alado · fones musicais · envelope · folha A4 | Enquadramento dedicado para modo mini/compacto (`22–32 px`) sem corte vertical |

---

## 🤖 Agentes e Integrações

A declaração de pílulas em [`windows/src/core/pills.ts`](windows/src/core/pills.ts) e o relay em [`windows/hook/`](windows/hook/) conectam múltiplos ecossistemas na mesma ilha:

| Categoria | Suportados no Windows | Como conecta |
|---|---|---|
| **Agentes e editores** | Claude Code, Cursor, Codex, Antigravity, Gemini CLI, Copilot CLI, Muse Code, OpenCode, Amp, Hermes, Claude Desktop, Grok | Hooks gerenciados em **Ajustes → Agentes** ou plugins locais (`coucou-hook.exe` via Named Pipe) |
| **Modelos no Chat** | Plano ChatGPT (OAuth), Anthropic, Google AI, OpenAI, Ollama, LM Studio, CLIs locais | Credenciais no **Windows Credential Manager** ou endpoint local (`127.0.0.1`) |
| **Serviços e fluxo** | Git local, GitHub, GitLab/Gitea, Vercel, Stripe, n8n, Resend, Notion, Cal.com, Outlook clássico, YouTube Music, WhatsApp (GOWA/OpenWA), Android LAN TLS | Opcional e sob demanda em **Ajustes → Integrações** |

Para adicionar um agente customizado com sua própria pílula via flag `--agent` ou payload de hook, consulte [`docs/AGENTS.md`](docs/AGENTS.md).

---

## ⌨️ Atalhos e Interações Rápidas

Todos os atalhos globais respeitam layouts `AltGr` (incluindo ABNT2 pt-BR) e podem ser alterados em **Ajustes → Atalhos**:

| Ação | Atalho padrão |
|---|---|
| Abrir o Chat de qualquer aplicativo | `Ctrl + Alt + Espaço` |
| Ir direto para a permissão ou pergunta pendente | `Ctrl + Alt + A` |
| Anotar ideia rápida por voz (Anotador) | `Ctrl + Alt + I` |
| Abrir janela do terminal da sessão ativa | `Ctrl + Alt + T` |
| Alternar entre pílulas da ilha | `Ctrl + Alt + ←` / `Ctrl + Alt + →` |
| Abrir nova sessão de agente | `Ctrl + Alt + L` |
| Alternar ilha aberta / recolhida | `Ctrl + Alt + N` |
| Ditar texto em qualquer campo (Flow) | Segurar `Ctrl` direito |

<details>
<summary><b>Gestos com o mouse na ilha e nos personagens</b></summary>

- **Passar o mouse no topo da tela:** o personagem espia na barra compacta.
- **Clicar na barra (ou ativar abrir ao passar):** expande a ilha completa.
- **Clicar / clicar 3× no personagem:** reage irritado e fica tonto (`dizzy`) por alguns segundos; descansar o ponteiro exibe expressão de carinho (`love`).
- **Arrastar um arquivo sobre a ilha:** anexa como contexto para o chat ou envia para o terminal da sessão escolhida.

</details>

---

## 🧭 Arquitetura

```mermaid
flowchart LR
  CLI["Agentes & Plugins<br/>(Claude Code, Codex, Gemini, Hermes...)"] -->|Hook JSON / CLI| Hook["coucou-hook.exe<br/>(Relay leve em Rust)"]
  Hook -->|Named Pipe local| Core["Backend Rust (Tauri 2)<br/>Chat · Flow · Anotador · Outlook · Phone Link"]
  Core <-->|Segredos| Cred["Windows Credential Manager"]
  Core <-->|Eventos IPC| UI["Ilha & Hub (TypeScript + Canvas 2D)<br/>12 personagens · Pílulas · Configs"]
```

| Caminho | Conteúdo |
|---|---|
| [`windows/src-tauri/`](windows/src-tauri/) | Núcleo Rust (Tauri 2): ilha, chat, OAuth ChatGPT, `flow/`, `notes/` (Anotador e personas), `mail/`, `phone_link/`, cofre de segredos |
| [`windows/src/`](windows/src/) | Interface TypeScript: barra/ilha, hub de ajustes, catálogo de pílulas (`core/pills.ts`) e motor visual (`lumen/compass-engine.ts`) |
| [`windows/hook/`](windows/hook/) | Binário relay `coucou-hook.exe` com normalização de eventos de múltiplos agentes e zero bloqueio quando o app está fechado |
| [`windows/synthetic/`](windows/synthetic/) | Variante desktop e suíte isolada de validação sintética sem dados pessoais |
| [`docs/`](docs/) | Estado atual ([`STATE-FORK.md`](docs/STATE-FORK.md)), roadmap ([`ROADMAP-FORK.md`](docs/ROADMAP-FORK.md)), specs, planos e protocolos |
| [`android/`](android/), [`android/relay/`](android/relay/), [`shared/sounds/`](shared/sounds/) | App Android do Coucou, relay de sync (Cloudflare Worker) e sons compartilhados |

---

## 🛠️ Compilar do Código-Fonte

**Pré-requisitos no Windows:** [Rust](https://rustup.rs), Node.js 20+ e MSVC Build Tools (Visual Studio C++ Build Tools).

```powershell
git clone https://github.com/playertwo1/lumen.git
cd lumen/windows
npm install
npm run pack        # gera o binário e instaladores em windows/release/
```

### Rodar checagens locais

```powershell
# TypeScript, testes unitários Node e build Vite (em windows/)
npx tsc --noEmit
npm test
npm run build

# Testes do backend Rust (em windows/src-tauri/)
cargo test --lib

# Testes do relay de hooks (em windows/hook/)
cargo test
```

> [!NOTE]
> Este repositório opera com foco em validação **100% local via CLI**; consulte [`CONTRIBUTING.md`](CONTRIBUTING.md) e [`docs/STATE-FORK.md`](docs/STATE-FORK.md) antes de propor mudanças.

---

## 📜 Licença e Créditos

- **Código-fonte:** licenciado sob a [Licença MIT](LICENSE). Código do app Windows e integrações preservam os devidos avisos de copyright (incluindo `@Rhytam23` no código Android e `phone_link` sob MIT).
- **Identidade visual e ativos do Lumen:** o nome **Lumen**, o ícone da Bússola de papel (`windows/src-tauri/icons/lumen/`) e os **12 personagens originais em Canvas 2D** (`windows/src/lumen/`) são ativos próprios do Lumen.
- **Ativos do upstream Coucou:** os nomes *Coucou* / *Mochi*, sons originais em `shared/sounds/` e mídias antigas em `docs/media/` pertencem a **Louis Raillé** e **não** estão cobertos pela MIT — consulte [LICENSE-ASSETS.md](LICENSE-ASSETS.md) antes de redistribuir qualquer asset herdado.
- **Origem:** fork construído sobre o projeto [Louis-CFM/coucou](https://github.com/Louis-CFM/coucou), criado por [Louis Raillé](https://louisraille.fr), com contribuições da comunidade.
