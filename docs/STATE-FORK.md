# STATE do fork — ponto de retomada

**Atualizado:** 2026-12-06 · **Última release:** [`windows-v0.7.49`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.7.49) · **Etapa da vez:** [J — Lumen ajudante](roadmap/ajudante.md), na [J8 — Conferência de utilidade](roadmap/ajudante/J8-conferencia.md), com a [J9](roadmap/ajudante/J9-resumo-vigias.md) já feita e o CP9 aguardando o teste real; a [J10](roadmap/ajudante/J10-tarefas-chat.md) e a [J10b](roadmap/ajudante/J10b-contexto-tela.md) já saíram na `0.7.49`, com o CP10 e o CP10b aguardando o teste real. Teste real ainda aberto em L8, M2, M2b e OpenBot 01.

Este arquivo guarda só o estado atual, o que espera o dono e a próxima ação. O que cada etapa faz está no [ROADMAP-FORK](ROADMAP-FORK.md); o histórico deste arquivo até a reorganização está em [arquivadas/state/](arquivadas/state/state-ate-2026-11-17.md).

## Onde estamos

| Etapas | Estado |
|---|---|
| L0–L7, M0, M1 | Concluídas e arquivadas (M1 fechada em 2026-11-17 por decisão do dono, com parte do teste real dispensada; escopo pontual de triagem e resumo do MailCraft na L5 reaberto em 2026-11-23/24 e publicado na `0.7.23`/`0.7.24`, aguardando relato real) |
| L8 | Todas as subetapas implementadas e publicadas na `0.7.12`; validação real pendente, uma por vez |
| M2 | M2.1–M2.6 implementadas e publicadas na `0.7.14` (2026-11-18); a `0.7.15` corrige o ping pelo chat e a `0.7.16` as falhas do 1º relato da M2.7. No 2º relato os 10 comandos funcionaram; a `0.7.17` ajusta "organizar para programar" (Codex, Claude Code e Antigravity lado a lado), confirmado no 3º relato. Faltam os casos de borda da M2.7 |
| M2b | M2b.1–M2b.4 implementadas na `main` em 2026-11-21 (botões de comando na pílula, escolha e ordem nos Ajustes); fecha a M2b.5 com o teste real do dono. Publicada na `0.7.19` (2026-11-22); teste real pendente |
| L9, L10, L11 | Arquivadas em 2026-12-05: dispensadas pelo dono, sem prova real (D18 do [questionário de 2026-12-04](questionario/2026-12-04-lumen-ajudante.md)) |
| J | **Da vez.** Decidida em 2026-12-05 no [questionário de 2026-12-04](questionario/2026-12-04-lumen-ajudante.md); substitui M3–M10 (M3 e M7 saíram, M8 absorvida pela J9). J0–J7 publicadas na `0.7.47` (2026-12-05), com teste real pendente. J9 (J9.1 a J9.9: resumo, vigias, rotinas e guardas) feita e publicada na `0.7.48` (2026-12-06), começada antes do CP8 por decisão do dono. J10 (J10.1 a J10.8: tarefas pelo chat, promessa que vira tarefa, lápides e anexo) e J10b (contexto da tela no chat) feitas e publicadas na `0.7.49` (2026-12-06), também antes do CP8 por decisão do dono. J11 (delegar código) e J12 (J12.0 a J12.7: equipe do GitHub, ajudantes de repositório, revisor de PR, triagem de issue, conserta CI com PR em rascunho, Publicar e Autônomo) publicadas na `0.7.50` (2026-12-06), também antes do CP8 por decisão do dono; J11.4 (kanban) pendente; CP11 aguarda o teste real; POST real da J12.0 pendente do dono (token com Pull requests e Contents: escrita); o teste real da publicação (CP12) é do dono; J12 começou antes do CP8 por decisão do dono em 2026-12-06. J14 (voz nas ferramentas: J14.1 a J14.3, o pedido falado segue o chat digitado, clique para aprovar, parar e microfone visível) publicada na `0.7.51` (2026-12-06), também antes do CP8 por decisão do dono; CP14 aguarda o teste real do dono. CP8 (J8: 7 dias de uso real e conversa de conferência), CP9, CP10 e CP10b pendentes; J12–J17 só depois do registro da J8 |
| L6.5 | A fazer depois do contrato v1.1 da Segunda Mente |
| 0, 1, 2, 2B, 2C | Pausadas (D-053) |

## Próxima ação

1. **J8** ([J8 — Conferência de utilidade](roadmap/ajudante/J8-conferencia.md), J8.1–J8.4): o dono usa o Lumen ajudante por 7 dias e depois há a conversa de conferência. A J9 saiu na `0.7.48` e a J10 e a J10b na `0.7.49` (decisões do dono, furam a D20); nenhuma outra fase começa antes do registro da J8 sem o dono pedir.
2. Em paralelo, só teste real do dono: L8 e ditado/Anotador (0.7.42–0.7.44), M2 (3 casos de borda: retomar da suspensão, app ausente, troca de áudio), M2b e OpenBot 01 (D18).

## Pendências do dono (validação real)

As pendências da placa ESP32 (0.7.30–0.7.37) foram arquivadas em 2026-12-05 com a L9–L11 (D18).

- **J10, J10b e correções (0.7.49, 2026-12-06)**: instalar a `0.7.49` (instaladores sem assinatura Authenticode) e conferir: (1) CP10, roteiro na [J10](roadmap/ajudante/J10-tarefas-chat.md): "o que tenho amanhã?", "me lembra de pagar a conta sexta e de comprar pão" (cartão com 2 itens, nada gravado sem clique), "marca X como feita", o Virar tarefa numa promessa da página Avisos e o anexo de uma nota longa. (2) CP10b, roteiro na [J10b](roadmap/ajudante/J10b-contexto-tela.md): Ctrl+Alt+F num navegador, em outro app e na área de trabalho; um recorte real perguntado a cada cérebro usado, inclusive se o Claude Code lê o PNG. O Ctrl+Alt+F nasce ligado desde a Fase 1.5 (o doc da J10b dizia o contrário). (3) Alt esquerdo no Bloco de Notas (PR #51). (4) Desfazer da limpeza do e-mail depois de uma interrupção (PR #35). (5) Pílula do ditado com o microfone demorando a fechar (correção `a6152c7e`, entrou na `main` sem PR).

- **J15, computer use (primeira metade)**: J15.0 e M5.1–M5.3 na `main` sem release (só leitura: chave "Pode controlar este PC", lista de apps, adaptador do Agent Desktop e a ferramenta `ler_tela`); CP15 aguarda o teste real do dono. Com a versão instalada: em Controle do PC ligar a chave (pede confirmação), autorizar o Bloco de Notas e pedir ao chat "descreve os controles do Bloco de Notas"; fora da lista ou com a chave desligada o Lumen recusa explicando. Nada clica nem digita ainda (M5.4 a M5.8 na próxima PR). Plano em [J15](superpowers/plans/2026-12-06-j15-computer-use.md).
- **J14, voz nas ferramentas (publicada na `0.7.51`)**: PR #66; CP14 aguarda o teste real do dono. Com a 0.7.51 instalada, ligar "Pedidos falados usam o chat" na aba Voz e conferir: dizer "OK Coucou, volume vinte por cento" muda o volume como o chat digitado; um pedido de risco médio (por exemplo delegar código) mostra o cartão, o Lumen avisa "Aguardando o seu clique no cartão." (por voz com a saída de voz ligada) e dizer "sim" não aprova; o botão "Parar" da pílula e a tecla `Ctrl+Alt+V` de novo cortam a fala e cancelam a ferramenta; o ponto vermelho da pílula aparece enquanto o microfone da voz está aberto. J14.4 (20 frases, 2 vezes cada, taxa mínima proposta de 90 %) é só do dono. Roteiro na [J14](roadmap/ajudante/J14-voz.md).

- **J11, delegar código (publicada na `0.7.50`)**: com a 0.7.50 instalada, pelo chat do Lumen pedir "corrige o bug X no projeto Y" (cartão com projeto e texto, clique, sessão aberta na pasta certa com o pedido idêntico), com Claude Code e com Codex, e conferir a escolha do `auto` contra as cotas da ilha; pedir pelo celular ("1") e conferir que o texto não vem cortado; fechar a validação real da 2B.6 nos quatro CLIs. O dono manteve o risco médio com "sempre permitir" (2026-12-06). Roteiro na [J11](roadmap/ajudante/J11-delegar-codigo.md).

- **Ilha grande e J9 (0.7.48, 2026-12-06)**: a `0.7.48` já está instalada no PC do dono (build local do mesmo commit `c7980f2b`, Defender sem ameaças); falta a validação real. (1) Ilha grande: a própria ilha cresce (sem janela separada), reabrir em menos de 600 ms não a deixa pequena, abas Conversas, E-mails e Agentes; personagens novos e ações ociosas; limite do GitHub no atualizador e QR no Hub. (2) CP9 da [J9](roadmap/ajudante/J9-resumo-vigias.md): resumo do dia por 3 dias, vigia de CI com o `gh` logado, CPU com 3 vigias ligados, uma rotina real com horário, cliques de risco alto toda vez e o prazo de 120 s com o modelo real. Os testes de CI do Linux estão desligados no GitHub (decisão do dono).

- **Etapa J, J0–J7 (0.7.47, 2026-12-05)**: instalar a `0.7.47` e fazer o teste real de J0–J7 (cada fase está "código pronto; aguarda teste real"), que é também o uso da semana da J8. Para o chat próprio da J7, atualizar e recompilar a cópia da ponte usada pelo WhatsApp pessoal (`whatsapp-pj-mcp#11`, `POST /api/self-send`, já mergeado como `89dfb9f8`).

- **Piloto dos cartões de ação, OpenBot 01 (0.7.45, 2026-12-05)**: com o Lumen fechado, pôr `"actionCardsPilot": true` no `settings.json`, abrir e conferir no Hub a página **Cartões de ação** (três cartões de CI fictícios, link só para o GitHub, os três cenários simulados com Permitir uma vez/Negar e recibo, teclado e zoom) e que, com a opção em `false`, o Hub fica igual.

- **Ditar ideia (0.7.44, 2026-12-04)**: a 0.7.43 ainda falhava ao parar a ideia (a transcrição final caía no Parakeet); a 0.7.44 corrige. Instalar e conferir ditar e parar uma ideia com o Arara PT-BR sem o Parakeet, e **Tentar novamente** nas gravações que falharam.

- **Anotador com o modelo do ditado (0.7.43, 2026-12-04)**: instalar a `0.7.43` e conferir "Ditar ideia" com o Arara PT-BR sem o Parakeet baixado, e que o cartão "Modelo de voz opcional" sumiu. Se a prévia ao vivo ou o Alt falharem de novo, o `coucou.log` agora mostra o tempo de cada trecho da prévia e o tempo até soltar o Alt; os itens 1 e 3 do relato da 0.7.42 seguem sem correção, só com diagnóstico.

- **Relato do dono sobre a 0.7.42 (2026-12-04, instalada por cima da 0.7.41)**: (1) a prévia ao vivo na pílula **não apareceu**; (2) o mascote apareceu e o perfil Arara PT-BR foi escolhido, mas não pediu nenhum download, o que o dono achou estranho: o perfil usa o motor Whisper (`requires_whisper`), então pode estar reaproveitando um modelo já baixado; confirmar de onde vem o modelo; (3) o Alt insere o texto de forma irregular: na primeira vez não foi ao campo, na segunda foi; (4) imagem e arquivo na área de transferência ok. Os itens 1 e 3 estão abertos.

- **Ditado, Anotador e persistência (0.7.42, 2026-12-04)**: instalar a `0.7.42` e conferir no Windows o ditado Arara PT-BR com prévia ao vivo na pílula (e as ararinhas), o Alt inserindo no campo ativo com o clipboard restaurado (imagem ou arquivo na área de transferência não pode virar texto vazio), Revisar no Anotador (manter, arquivar, restaurar e virar tarefa só depois de confirmar) e que falha de escrita não descarta gravações nem tarefas. A release saiu sem preflight em branch; o upgrade sintético MSI/NSIS passou no workflow da tag.

- **Traduções do Windows (0.7.40)**: conferir Configurações, Ilha, erros e plurais em português no app instalado. A abertura a frio ficou sem medição.

- **Histórico local de agentes (0.7.39)**: conferir agrupamento, filtros combinados e navegação por teclado no Windows instalado.

- **Cotas do Antigravity por grupo (0.7.38)**: conferir os percentuais e horários de renovação do cartão no app instalado com uma leitura recente de `agy /usage`.

- **Google Agenda (`0.7.36`, 2026-11-28)**: instalar a `0.7.36`, conectar a conta e ver a agenda principal ao lado do Cal.com, com o fuso do evento. Conferir reconexão se o Google revogar o acesso, e uma leitura real depois do oitavo dia. O cache some ao fechar o Lumen. A F13-05 continua aberta.
- **Alertas de cota depois de um aviso comum (`0.7.29`)**: com dois alertas de cota na fila, salvar uma nota no meio do primeiro e conferir que o segundo aparece quando “Nota salva” some.
- **Cotas do Codex e do Antigravity (`0.7.28`)**: depois de atualizar, abrir a ilha e ver as pílulas Codex e Antigravity com 5h e semana preenchidos.
- **Personagens trabalhando (`0.7.26`)**: com a principal em Claude Desktop, rodar o Claude Code no Orca e ver o personagem principal trabalhando; com várias sessões ao mesmo tempo, uma terminar não pode parar o personagem. O hook já está atualizado (`0.7.27`, conferido); com a pílula do Orca ativa, a sessão aberta no Orca deve aparecer nela.
- **Avisos progressivos de cota (`0.7.25`)**: validar no app instalado os avisos de 50%, 40%, 30%, 20% e 10% restantes (5h e semana) para Claude, Codex e Antigravity, o clique no Windows Toast abrindo o card correspondente e o toggle em Configurações → Uso do plano.
- **MailCraft (triagem completa, Excluir nos prioritários, resumo rápido e master-detail) + ditado com Whisper** (`0.7.23`–`0.7.24`): conferir na versão instalada se a triagem analisa todas as mensagens (ex.: ~54), se o botão **Excluir** ao lado de **Abrir** confirma em dois cliques e move para Excluídos com **Desfazer**, se o resumo rápido cobre toda a caixa com Markdown legível e timestamp, se `⋯` / `Limpar grupo` / rascunho encadeado funcionam e se o ditado com Whisper não pede para baixar o Parakeet.
- **WhatsApp e MailCraft na ilha** (`0.7.21`): conferir faixa e mascote do WhatsApp, leitura e abertura da mensagem no MailCraft e o foco ao navegar pelo teclado e com NVDA, usando a versão instalada.
- **M2b.6 — comando de voz** (`0.7.22`): apertar Ctrl+Alt+V e falar "brilho a 20%" e depois "tirar som" no microfone; a pílula mostra o resultado. A tecla muda em Notch → Atalhos.
- **M2b — botões de comando** (`main`, desde `0.7.19`): passar o mouse na pílula, clicar o raio e testar os 12 botões (mídia, volume, brilho, janelas lado a lado, bloquear tela); conferir se a barra cabe na pílula, inclusive nas bordas esquerda e direita; esconder e reordenar em Ditado → Ajustes e reiniciar o Lumen para ver se a escolha fica.

- **L8.1–L8.6** e o Apagar/Spam da triagem do MailCraft (`0.7.12`): roteiros nos checkpoints da L8.
- **Cristal na abertura** (`0.7.10`, `0.7.11` e `0.7.13`): conferir, depois de atualizar, o ícone no Menu Iniciar, a janela de abertura e a saudação da ilha.
- **`ping` pelo chat**: na `0.7.14` o ChatGPT quase sempre recusava (ferramentas só como texto no prompt). Corrigido na `main` em 2026-11-18 (funções nativas da Responses API; 3 de 3 no teste real e no modo dev, ~9 s a ida e volta). Saiu na `0.7.15`; conferir no app instalado.
- **M2 no notebook** (`0.7.14`): volume, brilho (e se o monitor externo responde por DDC/CI), apps, janelas, mídia e energia; conferir se o notebook é "Modern Standby" e se `suspender` aparece.

## Pendências técnicas conhecidas

- L8.4 ainda sem os testes com mock de cada motor; L8.5 deixou o fluxo de hooks do Orca para depois (ver o arquivo da L8).
- Na `0.7.25`, `lumen.exe`, `lumen-hook.exe`, `Lumen-Windows-setup.exe` e `Lumen-Windows.msi` em `windows-v0.7.25` e `windows-latest` foram compilados e publicados localmente via CLI (`CARGO_PROFILE_RELEASE_LTO=thin` e `CARGO_PROFILE_RELEASE_CODEGEN_UNITS=4`); o script sintético de upgrade `scripts/test-lumen-upgrade.ps1` ainda não rodou para `0.7.25`.
- Resolvida: o exe de teste da lib saía com `0xc0000139` (sem o manifesto de Common Controls v6, que o `tauri-build` só embute no binário). Corrigido em `windows/src-tauri/src/lib.rs` (`global_asm!` em `cfg(test)`); `cargo test --lib` passa sem RUSTFLAGS e o "Windows CI" está verde no `main` (commit `3c1034a`).
