<div align="center">

<img src="windows/src-tauri/icons/lumen/128x128@2x.png" width="96" alt="Ícone cristal do Lumen">

# Lumen

**Assistente pessoal local para Windows — no espírito de Grok Bot, Muse, Dot e Claude Duet — com acesso ao seu e-mail, calendário, mensagens, navegador, agentes e ao seu computador para ajudar na sua vida.**

<p>
  <a href="https://github.com/playertwo1/lumen/releases/tag/windows-v0.9.9"><img src="https://img.shields.io/badge/release-windows--v0.9.9-0A84FF?style=for-the-badge&logo=github" alt="Versão windows-v0.9.9"></a>
  <a href="https://github.com/playertwo1/lumen/releases/download/windows-latest/Lumen-Windows-setup.exe"><img src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?style=for-the-badge&logo=windows&logoColor=white" alt="Windows 10 e 11"></a>
  <img src="https://img.shields.io/badge/Tauri-2-FFC131?style=for-the-badge&logo=tauri&logoColor=black" alt="Tauri 2">
  <img src="https://img.shields.io/badge/Rust-TypeScript-F74C00?style=for-the-badge&logo=rust&logoColor=white" alt="Rust e TypeScript">
  <a href="LICENSE"><img src="https://img.shields.io/badge/código-MIT-22C55E?style=for-the-badge" alt="Licença MIT"></a>
</p>

<p>
  <a href="#-o-objetivo-do-lumen"><strong>Objetivo</strong></a> ·
  <a href="#-o-que-o-lumen-faz-por-você"><strong>Recursos</strong></a> ·
  <a href="#-instalar"><strong>Instalar</strong></a> ·
  <a href="#-família-de-personagens-canvas-2d"><strong>Personagens</strong></a> ·
  <a href="#-ferramentas-cérebros-e-integrações"><strong>Integrações</strong></a> ·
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


## 🚀 Novidades da Versão 0.9.1 (20 de dezembro de 2026)

Entrega integral do roadmap de **Voz, Arara, DeskDive e Freefall (AV0–AV10.10)** no Windows:

- **Prévia ao vivo progressiva (AV0 & AV3):** telemetria numérica sem texto/áudio/caminhos, `session_id`/`seq` monotônicos, sobreposição de 500 ms com deduplicação, preservação do texto confirmado em atraso ou falha (`Prévia atrasada` / `Prévia indisponível`), correção do re-anúncio em `tail(360)` (B2), reset após ruído curto (B4) e ativação dinâmica durante a fala (B5a).
- **Pílula animada com as 5 araras (AV4):** 50 quadros originais PNG MIT (`caninde`, `azul`, `vermelha`, `lear`, `maracana`) do [Arara-voice](https://github.com/davimatosms/Arara-voice), energia real do microfone, piscar, fala, voo durante `thinking`, fallback SVG, movimento reduzido, reposicionamento ao ouvir (B5b) e seção **Pílula durante a fala** no Hub.
- **Colagem confiável (AV5a):** `ClipboardFailed` e `copy_last` com histórico desligado (`keep_days = 0`) não prometem salvamento em histórico (B1); `ClipboardOccupied` separado de imagem/arquivos (B6); `DeliveryEvidence::{Confirmed, Unverifiable, NotSent}`.
- **Modelos, aceleração, onboarding e histórico (AV1, AV2, AV5, AV6):** catálogo `whisper-base/small/large-v3-turbo-ggml`, preservação do `whisper-large-v3-turbo-onnx` legado, `parakeet-tdt-0.6b-v3-int8` (`CC-BY-4.0`, NVIDIA), resolução CPU/Vulkan com fallback único em CPU, assistente retomável, sons, conflitos de atalho, sugestões de dicionário com lista de ignorados persistente e prévia multilinha de trechos.
- **Central de Componentes (AV7.1–7.8):** catálogo assinado em `voice_hub/`, compatibilidade local, verificação SHA-256 + proteção contra zip traversal, rollback atômico, remoção dupla idempotente e diagnóstico isolado sem autoexecução.
- **Conversação, modos e interrupção por voz (AV8.1–8.10):** 5 destinos (`Ditar` sempre literal; provisório nunca dispara ferramenta), 5 modos de assistência (`Automático`, `Mostrar`, `Simular`, `Executar`, `Segundo plano`), simulação sem escrita, guia visual sem input sintetizado, correção de intenção, interrupção local por voz (`para`, `espera`, `deixa que eu termino`) e retomada contextual.
- **Controle seguro e motores intercambiáveis (AV9.1–9.9 & AV10.1–10.10):** binding de plano (máx. 8 passos), escopo explícito de captura/controle, verificação de segundo plano, indicador excluído da captura, verificação independente, parada centralizada, recuperação sem duplicação, contrato versionado `automation_engines/`, `NativeEngine` padrão e avaliação honesta com bloqueios explícitos para DeskDive (`b1b87d6`) e Freefall (`67d3757`).

### Destaques anteriores (Dezembro / 2026)

- **Extensão do Lumen para Firefox (NW-A):** Host nativo, canal autenticado e extensão mínima para navegação web segura.
- **Fila 'Esperando você' & Ações Preparadas:** Modelo unificado de ações preparadas com recuperação de expiração, novas tentativas e proteção contra cliques.
- **Gerenciamento de Memória & Hub:** Conexão de captura explícita de memória, recall com cache e edição direta no Hub, além de inspetor de rotinas mestre-detalhe.
- **Chat, Mochi e Aprovação Diferida:** Loop de aprovação diferida, fila de auto-chat e perguntas pendentes estruturadas.
- **Vigia Unificado:** Cobrança unificada de e-mails pessoais e WhatsApp na pauta e resumo, com simulação de 7 dias antes de salvar.
- **Ditado Offline Resiliente:** Motores de limpeza testados, downloads resilientes de modelos e avisos de autenticação (Arara 0.7.0 / L8.4).
- **Melhorias na Ilha Flutuante & Hub:** Status de execução na ilha, Meu dia interativo com estados de tarefas, pílula de status compartilhada e atalhos refinados.
- **Normalizador de Erros e Correções de Acessibilidade:** Tratamento uniforme de erros em português no frontend e escopo de atalhos de caracteres restrito ao foco com modificadores Ctrl.

## ✨ O objetivo do Lumen

O objetivo do **Lumen** é criar o **melhor assistente pessoal local para Windows** — na linha de **Grok Bot**, **Muse**, **Dot** e **Claude Duet**, mas rodando direto na sua máquina e sob o seu controle.

Em vez de ser mais um chat preso numa aba do navegador, o Lumen se conecta às ferramentas que você já usa no dia a dia — **e-mail**, **calendário**, **tarefas**, **notas**, **mensagens**, **navegador**, **controles do computador** e **agentes de IA** — para ajudar de verdade na sua vida pessoal e no seu trabalho. Tudo fica acessível numa ilha discreta na borda da tela (que expande num painel completo quando você precisa), sem roubar seu foco e com **0 % de CPU** quando escondida.

### Pilares do projeto

- **Local-first e privado:** roda no seu computador, sem telemetria e sem nuvem intermediária obrigatória. Credenciais ficam apenas no **Windows Credential Manager**, e conversas ou histórico sensíveis são cifrados localmente.
- **Conectado às suas ferramentas reais:** acessa seu e-mail, agenda, arquivos, apps autorizados do Windows, navegador, mensagens e agentes usando as assinaturas e contas que você já tem (sem exigir chave de API paga).
- **IA propõe, você confirma:** o assistente prepara resumos, rascunhos, eventos, tarefas e ações — mas **nada é enviado para outras pessoas** e nenhuma ação de risco médio ou alto executa sem o seu clique explícito no cartão de confirmação.
- **Proativo sem virar ruído:** avisa o que importa (bom dia, cutucadas, fechar o dia, vigias locais e rotinas) e aprende a calar o que você não quer ver.

> [!NOTE]
> **Lumen** é o lado desktop para Windows da **Segunda Mente**, construído sobre o código aberto MIT de [Louis-CFM/coucou](https://github.com/Louis-CFM/coucou). Para macOS, iPhone, Linux e a versão original do Coucou, consulte o repositório upstream e o arquivo [LICENSE-ASSETS.md](LICENSE-ASSETS.md).

---

## ⚡ O que o Lumen faz por você

<div align="center">
  <img src="docs/media/lumen/hub-ditado.png" width="820" alt="Janela Hub do Lumen na aba Flow com ditado offline e personagens em Canvas">
</div>

<br>

### 📧 E-mail e Calendário
- **E-mail nativo:** conecte **Outlook pessoal** (Microsoft Graph) ou **Gmail** direto no Lumen — além do suporte a MailCraft e Outlook clássico — para resumir a caixa, triar mensagens, excluir em lote com *Desfazer* e preparar rascunhos sem nunca enviar sozinho.
- **Agenda e plano do dia:** integre **Google Agenda** e **Cal.com** para acompanhar compromissos na ilha, montar seu plano do dia e transformar conversas ou notas em eventos e tarefas com confirmação.

### 🖥️ Controle do seu computador e da web
- **Windows nativo:** ajuste volume, brilho, mídia, janelas lado a lado, aplicativos e energia pelo chat, por voz ou pelos botões rápidos da ilha.
- **Controle do PC (acessibilidade):** com o **Agent Desktop** embutido, o assistente lê a interface, clica e digita apenas nos aplicativos que você autorizar, sempre com cartão de aprovação e pausa rápida.
- **Navegação web no seu navegador:** lê páginas e age em sites autorizados usando o seu próprio Chrome ou Edge, exigindo clique explícito antes de enviar formulários ou baixar arquivos.
- **Contexto da tela e utilitários locais:** recorte sob demanda da tela (`Ctrl+Alt+F`) para perguntar ao assistente, área de transferência cifrada, OCR offline, avisos unificados do Windows e player universal de mídia com letra.

### 🌅 Assistente proativo, rotinas e mensagens
- **Lumen proativo:** recebe você com o *bom dia* na ilha, envia cutucadas úteis ao longo do dia, ajuda a *fechar o dia* e pode ler as falas em voz alta — sempre com botão *"Menos disso"* para ajustar o ritmo.
- **Vigias e rotinas:** vigias locais monitoram eventos sem gastar modelo à toa, e rotinas automatizam tarefas recorrentes nos horários definidos por você.
- **WhatsApp pessoal e acesso pelo celular:** leitura cifrada local de conversas e áudios no painel (com silenciamento por tempo, pessoa ou grupo) e chat *"Mensagem para você mesmo"* para pedir coisas ao Lumen e aprovar ações (com PIN em risco alto) mesmo longe do PC.

### 🎙️ Voz, ditado offline, tarefas e Anotador
- **Flow (ditado offline):** segure `Ctrl` direito em qualquer aplicativo do Windows para ditar texto com **Whisper / Arara PT-BR** rodando localmente, com prévia progressiva, pílula animada com as **5 araras** (50 quadros originais MIT), colagem confiável sem perder a área de transferência, onboarding retomável, sugestões de dicionário e catálogo de modelos (`base`, `small`, `large-v3-turbo`, ONNX legado preservado e `Parakeet` opcional).
- **Voz e automação segura:** roteamento explícito entre **Ditar**, **Editar seleção**, **Anotador**, **Pedir ao Lumen** e **Navegar**, com 5 modos de assistência, interrupção local por voz, verificação independente pós-ação, central de componentes assinada e motores intercambiáveis (Lumen Nativo padrão; DeskDive e Freefall avaliados de forma isolada).
- **Tarefas, Quadro e Anotador:** capture ideias (`Ctrl+Alt+I`) e tarefas (`Ctrl+Alt+K`) por voz ou texto, organize pendências no Quadro (Kanban), revise notas com personas (`@menção`) e sincronize com criptografia ponta a ponta (E2EE) com a **Segunda Mente** no Android.

### 🤖 Orquestração de agentes de IA e código
- **Aprovações, delegação e diffs na ilha:** acompanhe **Claude Code**, **Codex**, **Antigravity**, **Gemini CLI**, **Hermes**, **Grok**, **Cursor** e outros agentes; aprove ou negue permissões sem trocar de janela, delegue tarefas pelo chat, veja diffs ao vivo, status de build/testes, pílula Git, ajudantes de repositório (PRs, issues e CI) e cotas dos seus planos.

### 💬 Chat multi-provedor e segurança por padrão
- **Use o cérebro que preferir:** converse pelo **Plano ChatGPT** (OAuth no navegador, com busca web e localização opcional), **Anthropic**, **Google AI**, **OpenAI**, **Ollama**, **LM Studio** ou pelas próprias CLIs assinadas na máquina.
- **Ferramentas declaradas, nunca shell solto:** toda ferramenta tem nível de risco fixo (baixo, médio ou alto), verificação pós-ação, registro local redigido e botão de pausa rápida.

---

## 📥 Instalar

Baixe o instalador para **Windows 10 / 11** diretamente das releases de [`playertwo1/lumen`](https://github.com/playertwo1/lumen/releases/tag/windows-latest):

| Instalador | Escopo | Link direto |
|---|---|---|
| [`windows-v0.9.9`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.9.9) | 28 dez. 2026 | Radar de sites públicos, Memória sob seu controle, aviso de e-mail novo no Gmail, Lixeira nas anotações e sincronização de conversas e memórias com o celular. Validação real pendente com o dono. |
| [`windows-v0.9.8`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.9.8) | 28 dez. 2026 | Mission Control, nanobot na aba Agentes, busca no Anotador e sincronização v1.1 com o celular. Validação real pendente com o dono. |
| [`windows-v0.9.7`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.9.7) | 24 dez. 2026 | Correção do layout da aba GitHub e consolidação de melhorias de pró-ativo, rotinas, e-mail e acessibilidade. Validação real pendente com o dono. |
| [`windows-v0.9.6`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.9.6) | 24 dez. 2026 | Aba GitHub com repositórios e triagem de PRs/issues (só leitura), licenças no instalador e correções em vigias, Agenda e falas. Validação real pendente com o dono. |
| [`windows-v0.9.5`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.9.5) | 23 dez. 2026 | Esperando você com rascunhos mais seguros, rotinas retidas em silêncio, Controle do PC com um clique, MailCraft no notch e Hub revisado. Validação real pendente com o dono. |
| [`windows-v0.9.1`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.9.1) | 20 dez. 2026 | Voz, Arara, DeskDive e Freefall (AV0–AV10.10): telemetria de prévia, transcrição progressiva com sobreposição de 500 ms, pílula animada com os 50 quadros das 5 araras (MIT), entrega confiável (fixes B1–B6), catálogo AV1/AV2, onboarding/sugestões AV5/AV6, central de componentes AV7, conversação/modos AV8, controle seguro AV9 e motores intercambiáveis AV10 (Lumen Nativo padrão). |
| [`windows-v0.9.0`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.9.0) | 18 dez. 2026 | Rotinas com resultado em segundo plano, vigia com radar de páginas, histórico de conversas cifrado com busca, Modo Comando automático e ajustes de acessibilidade no Hub e na ilha. Pró-ativo segue em teste. |
| [`windows-v0.8.18`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.18) | 17 dez. 2026 | Botão "Instalar a extensão no Firefox" no Hub (a extensão ainda não está publicada, então o Firefox segue em preparação), pacote reprodutível da extensão com `updates.json` e workflow de assinatura pronto para as chaves da Mozilla. Pró-ativo segue em teste. |
| [`windows-v0.8.17`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.17) | 17 dez. 2026 | Base do Firefox em preparação (a extensão chega numa versão futura), ditado sem login com aviso, ✕ e Esc cancelam a voz do agente, "Esperando você" com recuperação e proteção contra clique repetido, e regras proativas com soneca. Pró-ativo segue em teste. |
| [`windows-v0.8.16`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.16) | 17 dez. 2026 | Botão de voz na pílula para o agente do PC e a navegação web, trava de risco alto em controles como Pagar e Enviar, fila "Esperando você", rotinas por frase e "Só planejar", regras de e-mail em português, vínculos entre notas, simulação de 7 dias do vigia, status do Lumen na ilha e memória editável no Hub. Pró-ativo segue em teste. |
| [`windows-v0.8.15`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.15) | 16 dez. 2026 | Atalho do agente com modo tocar e Shift direito de volta, Todos os aplicativos e Todos os sites com confirmação, Edge ou Chrome já abertos, observação de janela, modo privado e horário de silêncio, simulação e versões das rotinas. Pró-ativo segue em teste. |
| [`windows-v0.8.14`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.14) | 16 dez. 2026 | Silêncio com concentração, modo privado e pausa na página Avisos, Pauta de hoje no Meu dia, Missões e propostas de rotina, contas dos agentes, memória pessoal cifrada, interesses do radar e indicador de observação na ilha. Pró-ativo segue em teste. |
| [`windows-v0.8.13`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.13) | 15 dez. 2026 | Microfone estável com Xrun, menu da ilha inteiro e clicável, Meu dia sem agentes, marcar conversas como lidas, concluir no Quadro, cotas do OpenUsage e aba GitHub. |
| [`windows-v0.8.12`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.12) | 15 dez. 2026 | Concluir e remarcar pendências do Orbit no Quadro, previsão do clima em dias, repositórios do GitHub com um clique, navegador próprio do Lumen e núcleos do assistente proativo (AP01 a AP05d). |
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

## 🔌 Ferramentas, Cérebros e Integrações

O catálogo de ferramentas declaradas do assistente, as pílulas em [`windows/src/core/pills.ts`](windows/src/core/pills.ts) e o relay em [`windows/hook/`](windows/hook/) conectam suas ferramentas pessoais e de trabalho no mesmo lugar:

| Categoria | Suportados no Windows | Como conecta |
|---|---|---|
| **E-mail e Calendário** | Outlook pessoal (Microsoft Graph), Gmail, MailCraft, Outlook clássico, Google Agenda, Cal.com | OAuth no navegador ou integração local em **Ajustes**; nada é enviado sem clique |
| **Computador e Navegador** | Volume, brilho, janelas, aplicativos, mídia universal (SMTC + letra), energia, **Agent Desktop** (acessibilidade em apps autorizados), Chrome/Edge (sites autorizados), OCR offline e área de transferência cifrada | APIs nativas do Windows, `agent-desktop` embutido e porta de depuração local do navegador (opt-in) |
| **Comunicação, Rotina e Sync** | WhatsApp pessoal (armazenamento local cifrado + chat próprio), Tarefas/Quadro, Anotador & Personas, Lumen proativo (vigias e rotinas), **Segunda Mente** (Android) e Orbit | Local cifrado, LAN TLS ou Relay E2EE configuráveis em **Ajustes** |
| **Cérebros (Modelos no Chat)** | Plano ChatGPT (OAuth), Anthropic, Google AI, OpenAI, Ollama, LM Studio e CLIs locais assinadas | Credenciais no **Windows Credential Manager** ou endpoint local (`127.0.0.1`) |
| **Agentes de código e dev** | Claude Code, Codex, Antigravity, Gemini CLI, Grok, Hermes, Cursor, Copilot CLI, Muse Code, OpenCode, Amp, Claude Desktop · Git local, GitHub, GitLab/Gitea, Vercel, Stripe, n8n, Resend, Notion | Hooks gerenciados em **Ajustes → Agentes** (`coucou-hook.exe` via Named Pipe) e conectores sob demanda |

Para adicionar um agente customizado com sua própria pílula via flag `--agent` ou payload de hook, consulte [`docs/AGENTS.md`](docs/AGENTS.md).

---

## ⌨️ Atalhos e Interações Rápidas

Todos os atalhos globais respeitam layouts `AltGr` (incluindo ABNT2 pt-BR) e podem ser alterados em **Ajustes → Atalhos**:

| Ação | Atalho padrão |
|---|---|
| Abrir o Chat do assistente de qualquer aplicativo | `Ctrl + Alt + Espaço` |
| Capturar tarefa rápida | `Ctrl + Alt + K` |
| Anotar ideia rápida por voz (Anotador) | `Ctrl + Alt + I` |
| Capturar recorte/contexto da tela para o chat | `Ctrl + Alt + F` |
| Comando rápido por voz | `Ctrl + Alt + V` |
| Ditar texto em qualquer campo (Flow offline) | Segurar `Ctrl` direito |
| Ir direto para a permissão ou pergunta pendente | `Ctrl + Alt + A` |
| Abrir janela do terminal da sessão ativa | `Ctrl + Alt + T` |
| Alternar entre pílulas da ilha | `Ctrl + Alt + ←` / `Ctrl + Alt + →` |
| Abrir nova sessão de agente | `Ctrl + Alt + L` |
| Alternar ilha aberta / recolhida | `Ctrl + Alt + N` |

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
  Tools["E-mail · Calendário · WhatsApp<br/>Windows / Agent Desktop · Chrome/Edge"] <-->|APIs locais / OAuth / MCP| Core["Núcleo Rust (Tauri 2)<br/>Chat · Ferramentas & Risco · Proativo & Vigias<br/>Flow · Anotador · Tarefas · Phone Link"]
  CLI["Agentes de Código & Plugins<br/>(Claude Code, Codex, Antigravity, Hermes...)"] -->|Hook JSON| Hook["coucou-hook.exe<br/>(Relay em Rust)"]
  Hook -->|Named Pipe local| Core
  Core <-->|Segredos & Dados| Cred["Windows Credential Manager<br/>+ Armazenamento Local Cifrado"]
  Core <-->|Eventos IPC| UI["Ilha Flutuante, Painel & Hub<br/>(TypeScript + Canvas 2D)"]
```

| Caminho | Conteúdo |
|---|---|
| [`windows/src-tauri/`](windows/src-tauri/) | Núcleo Rust (Tauri 2): chat e cérebros, catálogo de ferramentas e aprovação (`mochi/`), controle do PC (`computer_use/`), navegação web (`web/`), e-mail (`mail/`), agenda (`agenda/`), WhatsApp e chat próprio (`whatsapp/`, `chat_proprio/`), proativo/vigias/rotinas (`proativo/`, `vigia/`, `rotinas/`), tarefas (`tasks/`), Anotador (`notes/`), ditado offline (`flow/`), `phone_link/` e cofre de segredos |
| [`windows/src/`](windows/src/) | Interface TypeScript: ilha flutuante, painel grande (Meu dia, Conversas, E-mails, Quadro, Agentes), hub de ajustes, catálogo de pílulas (`core/pills.ts`) e motor visual (`lumen/compass-engine.ts`) |
| [`windows/hook/`](windows/hook/) | Binário relay `coucou-hook.exe` com normalização de eventos de múltiplos agentes e zero bloqueio quando o app está fechado |
| [`windows/synthetic/`](windows/synthetic/) | Variante desktop e suíte isolada de validação sintética sem dados pessoais |
| [`docs/`](docs/) | Estado atual ([`STATE-FORK.md`](docs/STATE-FORK.md)), roadmap ([`ROADMAP.md`](docs/ROADMAP.md)), specs, planos e protocolos |
| [`android/`](android/), [`android/relay/`](android/relay/), [`shared/sounds/`](shared/sounds/) | App Android do Coucou, relay de sync E2EE (Cloudflare Worker) e sons compartilhados |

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

- **Ditado em português brasileiro** — O perfil Arara do Flow se inspira no [Arara Voice](https://github.com/davimatosms/Arara-voice), Copyright (c) 2026 davimatosms, [MIT](docs/superpowers/specs/voz-lumen/imagens/ARARA-LICENSE.txt). As capturas e os sprites nas [referências visuais](docs/superpowers/specs/voz-lumen/README.md) vêm desse projeto. Consulte os [créditos de arte, motores e modelos](https://github.com/davimatosms/Arara-voice/blob/74555e2a3e969959b2b14c43f93e2188cf02e465/THIRD_PARTY_NOTICES.md). A paridade completa está planejada.
- **Controle por voz** — O [DeskDive](https://github.com/lymvista/DeskDive), Copyright (c) 2026 DeskDive contributors, é referência para pausa por intervenção física, revisão local e verificação de ações. O projeto oferece [MIT](https://github.com/lymvista/DeskDive/blob/4cff13664fd46baa64ab74f3576700c4dee70ab7/LICENSE-MIT) ou [Apache-2.0](https://github.com/lymvista/DeskDive/blob/4cff13664fd46baa64ab74f3576700c4dee70ab7/LICENSE-APACHE) e mantém um [NOTICE](https://github.com/lymvista/DeskDive/blob/4cff13664fd46baa64ab74f3576700c4dee70ab7/NOTICE). Esta proposta não incorpora seu executável.

- **Código-fonte:** licenciado sob a [Licença MIT](LICENSE). Código do app Windows e integrações preservam os devidos avisos de copyright (incluindo `@Rhytam23` no código Android e `phone_link` sob MIT).
- **Identidade visual e ativos do Lumen:** o nome **Lumen**, o ícone cristal (`windows/src-tauri/icons/lumen/`) e os **12 personagens originais em Canvas 2D** (`windows/src/lumen/`) são ativos próprios do Lumen.
- **Ativos do upstream Coucou:** os nomes *Coucou* / *Mochi*, sons originais em `shared/sounds/` e mídias antigas em `docs/media/` pertencem a **Louis Raillé** e **não** estão cobertos pela MIT — consulte [LICENSE-ASSETS.md](LICENSE-ASSETS.md) antes de redistribuir qualquer asset herdado.
- **Origem:** fork construído sobre o projeto [Louis-CFM/coucou](https://github.com/Louis-CFM/coucou), criado por [Louis Raillé](https://louisraille.fr), com contribuições da comunidade.
