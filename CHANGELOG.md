# Changelog

## Windows 0.9.9 — 28 de dezembro de 2026 *(Lumen; validação real pendente)*

Lista em [windows-v0.9.9-notes.md](docs/arquivadas/releases/windows-v0.9.9-notes.md).

- **Radar:** leitura isolada de sites públicos, acompanhamento de trecho e comparação entre fontes.
- **Memória:** o dono escolhe de quais fontes o Lumen aprende e esquece por pessoa, assunto ou período.
- **E-mail:** aviso na ilha de e-mail novo no Gmail, mesmo com o MailCraft fechado.
- **Anotações:** Lixeira de 30 dias, com Desfazer e Ctrl+Z.
- **Ilha:** animações contínuas mais leves.
- **Celular:** conversas e memórias chegam do app do celular (sync v1.1).
- **Pró-ativo:** rotinas e missões com texto legível, e falha na janela não se repete no mesmo dia.
- **Tarefas, painel e radar:** correções de limpeza de data e horário, foco e respostas atrasadas, e botão do aviso do radar.

## Windows 0.9.8 — 28 de dezembro de 2026 *(Lumen; validação real pendente)*

Lista em [windows-v0.9.8-notes.md](docs/arquivadas/releases/windows-v0.9.8-notes.md).

- **Agentes:** Mission Control (MC03 a MC10) e nanobot na aba Agentes.
- **Anotador e celular:** busca local, importação de Markdown e sync v1.1 de preferências, personas, notas e comentários.
- **Painel:** WhatsApp com foto, mídia e transcrição; correção de "Sua atividade" no GitHub.
- **Pró-ativo:** rotina por texto, vigia de palavra-chave em grupos e avisos reconciliados com os cartões.
- **Interno:** desempenho, acessibilidade e consolidação das PRs #778 a #895.

## Windows 0.9.7 — 24 de dezembro de 2026 *(Lumen; validação real pendente)*

Lista em [windows-v0.9.7-notes.md](docs/arquivadas/releases/windows-v0.9.7-notes.md).

- **GitHub:** correção do layout de Repositórios e Triagem e data do último push, que ficaram fora da 0.9.6.
- **Consolidação da PR #771:** pró-ativo, rotinas, limpeza de e-mail, triagem e acessibilidade.

## Windows 0.9.6 — 24 de dezembro de 2026 *(Lumen; validação real pendente)*

Lista em [windows-v0.9.6-notes.md](docs/arquivadas/releases/windows-v0.9.6-notes.md).

- **GitHub:** inventário de repositórios e triagem de PRs/issues (somente leitura).
- **Vigias e Agenda:** pausa automática visível com "Religar"; Orbit sem resposta vira indisponível.
- **Falas com IA:** só quando há novidade, resposta em JSON estrito, novas tentativas aos 15 e 30 min.
- **Licenças:** lista no instalador; `espeak-ng` (GPL-3.0) removido do build.
- **Interno:** consolidação da PR #752.

## Windows 0.9.5 — 23 de dezembro de 2026 *(Lumen; validação real pendente)*

Integra as mudanças que entraram na `main` depois da tag da 0.9.4: a Esperando você com rascunhos mais seguros, as rotinas retidas em silêncio, o Controle do PC liberado com um clique, o MailCraft no notch, o Hub revisado tela a tela e a pausa global unificada. A lista está em [windows-v0.9.5-notes.md](docs/arquivadas/releases/windows-v0.9.5-notes.md). Validação real pendente com o dono (`PENDING_OWNER`).

- **Esperando você:** rascunho não enviado volta ao editor; a fila não apaga o texto digitado; "Analisar no chat" não levanta a pausa global; memória unificada entre Ilha e Hub.
- **Rotinas:** avisos recebidos em silêncio são retidos e entregues depois, em lote quando forem muitos; passos confirmados não se repetem; checkpoint retomável com cartão em "Esperando você".
- **Pró-ativo e vigia:** promessas e cobranças de WhatsApp e e-mail pessoal unificadas; acompanhamentos pós-reunião preparados depois que a nota fica pronta; sugestões de temas e cartões acionáveis no radar.
- **Controle do PC:** com a lista de apps vazia, a página leva a "Todos os aplicativos" em vez de recusar pedidos em silêncio.
- **MailCraft e ajudantes:** MailCraft no notch (Resumir, Triagem, Rascunho, Menos disso); PRs por situação com "Pedir a um agente" só no clique.
- **Quadro e Meu dia:** arrastar, triagem, filtro e edição inline unificados; a fala com proposta de tarefa abre Meu dia.
- **Voz e pílula:** esclarecimento de ambiguidade com turnos canceláveis; indicador e anel próprios do Modo Comando com contraste nos dois temas.
- **Hub:** revisão tela a tela com textos mais simples; Ditado e Voz com foco preservado; erros de Configurações mostrados nos campos.
- **Interno:** pausa global em um controlador do Rust; remoção de código sem uso; testes sem gravar no log real; ajustes de CI e pré-commit.

## Windows 0.9.1 — 20 de dezembro de 2026 *(Lumen; validação real pendente)*

Implementa integralmente as fatias **AV0 → AV3 → AV4 → AV5a → AV1 → AV2 → AV5 → AV6 → AV7.1–7.8 → AV8.1–8.10 → AV9.1–9.9 → AV10.1–10.10** do roadmap de Voz, Arara, DeskDive e Freefall para Windows. As notas estão em [windows-v0.9.1-notes.md](docs/arquivadas/releases/windows-v0.9.1-notes.md).

- **AV0 & AV3 (prévia ao vivo):** telemetria numérica sem texto/áudio/caminhos, `session_id`/`seq` monotônicos, sobreposição de 500 ms com deduplicação, preservação do texto confirmado em atraso/indisponibilidade (`Prévia atrasada` / `Prévia indisponível`), correção do re-anúncio em `tail(360)` (B2), reset de `requested` após descarte por ruído curto (B4) e instanciação dinâmica ao ligar durante fala ativa (B5a).
- **AV4 (pílula e 50 quadros das araras):** 50 PNGs originais MIT (`caninde`, `azul`, `vermelha`, `lear`, `maracana`), energia real do microfone, piscar, fala, voo durante `thinking`, movimento reduzido, fallback SVG, reposicionamento ao entrar em `listening` (B5b) e seção "Pílula durante a fala" no Hub.
- **AV5a (colagem confiável):** `ClipboardFailed` e `copy_last` com `keep_days == 0` não prometem histórico (B1); `ClipboardOccupied` não é classificado como imagem/arquivos (B6); `DeliveryEvidence::{Confirmed, Unverifiable, NotSent}`.
- **AV1 & AV2 (modelos e aceleração):** catálogo `whisper-base/small/large-v3-turbo-ggml`, preservação do `whisper-large-v3-turbo-onnx` legado, `parakeet-tdt-0.6b-v3-int8` (CC-BY-4.0 / NVIDIA) e resolução CPU/Vulkan com fallback único em `speech/accel.rs`.
- **AV5 & AV6 (onboarding, atalhos e histórico):** assistente retomável, pacotes de som, duração de tecla longa `500..=3000 ms`, conflitos de atalho, sugestões de siglas/nomes com lista de ignorados persistente, prévia multilinha de snippets e separação estrita do log de ações.
- **AV7.1–7.8 (central de componentes):** catálogo assinado em `voice_hub/`, compatibilidade local, verificação SHA-256 e proteção contra zip traversal, rollback atômico, remoção dupla idempotente e diagnóstico isolado sem autoexecução.
- **AV8.1–8.10 (conversação e modos):** roteamento em 5 destinos (`Ditar` sempre literal; provisório nunca dispara ferramenta), 5 modos de assistência, simulação sem escrita, guia sem entrada sintetizada, correção de intenção, interrupção local por voz (`para`, `espera`, `deixa que eu termino`) e retomada contextual.
- **AV9.1–9.9 (controle seguro):** binding de plano (máx. 8 passos), escopo explícito de captura/controle, verificação de segundo plano, indicador excluído da captura, verificação independente (`Inconclusive` quando sem evidência), parada centralizada e recuperação sem duplicação.
- **AV10.1–10.10 (motores intercambiáveis):** contrato versionado `automation_engines/`, `NativeEngine` padrão, homologação independente e bloqueios honestos para DeskDive (`b1b87d6`) e Freefall (`67d3757`), seleção automática, troca segura e matriz de 14 cenários.

## Windows 0.9.0 — 18 de dezembro de 2026 *(Lumen; validação real pendente)*

Integra as mudanças que entraram na `main` depois da tag da 0.8.18: rotinas e vigia com resultados em segundo plano, o histórico de conversas cifrado, o Modo Comando automático e os ajustes de acessibilidade do Hub e da ilha. A lista está em [windows-v0.9.0-notes.md](docs/arquivadas/releases/windows-v0.9.0-notes.md).

- **Rotinas:** resultados entregues pelo broker em segundo plano, com o status detalhado no Hub; passos desacompanhados ficam em "Esperando você" até a sua aprovação.
- **Vigia:** radar de monitoramento de páginas ligado ao agendador, com detector de conflitos, sobrecarga e vagas de seguimento.
- **Conversas:** armazenamento local cifrado, gaveta de histórico pesquisável, ações por mensagem e volta no tempo da conversa.
- **Flow:** Modo Comando automático para editar o texto selecionado por voz.
- **Firefox e e-mail:** ações de configuração do Firefox filtradas pelo estado de conexão; sessão do MailCraft reaproveitada na limpeza em lote.
- **Acessibilidade:** foco preservado nas vistas da ilha e do painel, progresso acessível no Hub e na ilha, e contraste do botão Letra corrigido.
- **Interno:** refatorações do Hub e remoção de código sem uso; correções de Clippy e de ciclo de vida do gravador de atalhos.

## Windows 0.8.18 — 17 de dezembro de 2026 *(Lumen; validação real pendente)*

Integra a NW-A.9 (#611), que entrou na `main` depois da tag da 0.8.17: o pacote reprodutível da extensão do Firefox, o `updates.json` para atualização automática, o workflow que assina e publica a extensão e o botão "Instalar a extensão no Firefox" no Hub. A lista está em [windows-v0.8.18-notes.md](docs/arquivadas/releases/windows-v0.8.18-notes.md).

- **Firefox (em preparação):** o Hub mostra "Instalar a extensão no Firefox" quando a extensão não está conectada. O botão abre o endereço da extensão no Firefox, e o Firefox pede a confirmação. A extensão ainda não está assinada nem publicada na Mozilla; até lá o endereço ainda não existe e o Firefox continua em preparação.
- **Pacote da extensão:** `scripts/empacotar-firefox.py` gera o `.xpi` sem variação entre execuções e o `updates.json`. Sem as chaves da Mozilla, o workflow `firefox.yml` só guarda o `.xpi` não assinado como artefato e não publica nada.
- **Interno:** passo a passo do dono para a conta e a chave da Mozilla no checklist de release.

## Windows 0.8.17 — 17 de dezembro de 2026 *(Lumen; validação real pendente)*

Integra as mudanças que entraram na `main` depois da tag da 0.8.16: a base do Firefox (host nativo, canal autenticado, extensão mínima, leitura de páginas, ação em formulários, download e a lista de sites no Hub), o ditado sem login, o cancelamento da voz do agente, a fila "Esperando você" com recuperação e as regras proativas unificadas. A lista está em [windows-v0.8.17-notes.md](docs/arquivadas/releases/windows-v0.8.17-notes.md).

- **Firefox (em preparação):** o Hub tem "Conectar ao Firefox", "Permitir os sites" e os quatro estados. A extensão ainda não está assinada nem publicada; ela chega numa versão futura, por isso o Firefox não funciona de ponta a ponta nesta versão.
- **Ditado:** sem login no motor de limpeza, o texto é colado como foi dito e a pílula mostra um aviso curto.
- **Agente por voz:** o ✕ e o Esc cancelam a gravação; em Ajustes, os botões de voz mostram só o lado ligado.
- **Esperando você:** itens expirados são recuperados, a lista tenta de novo quando a carga falha e cliques repetidos são protegidos.
- **Pró-ativo:** regras unificadas com soneca, ranking local e triagem por contexto; aprovação adiada e fila própria do chat. O pró-ativo segue em teste.
- **Interno:** refatorações do Hub e do texto sem mudança visível; testes de paridade do Android sem o motor removido.

## Windows 0.8.16 — 17 de dezembro de 2026 *(Lumen; validação real pendente)*

Integra as mudanças que entraram na `main` depois da tag da 0.8.15: o botão de voz na pílula, a trava de risco alto na web, a fila "Esperando você", a rotina por frase e o "Só planejar", as regras de e-mail em português, os vínculos entre notas, a simulação do vigia, o status do Lumen na ilha, a memória com captura e edição no Hub, a cobrança de quem não respondeu e os ajustes de acessibilidade e desempenho do Hub. A lista está em [windows-v0.8.16-notes.md](docs/arquivadas/releases/windows-v0.8.16-notes.md).

- **Agente:** botão na pílula para falar com o agente do PC e com a navegação web, sem tecla.
- **Apps e sites:** trava de risco alto na navegação web também para controles clicáveis que não são botões, como Pagar e Enviar.
- **Esperando você:** fila única do que espera a sua decisão, nos Avisos.
- **Rotinas:** composição por frase, com pré-preenchimento e desfazer; "Só planejar" na delegação e no lançador.
- **E-mail:** regras escritas em português, com inspetor de revisão antes de salvar.
- **Notas:** vínculos manuais entre notas e painel de conexões com backlinks.
- **Vigia:** simulação somente leitura de 7 dias antes de salvar; cobrança de e-mails pessoais e WhatsApp unificada na pauta e no resumo.
- **Ilha:** status de execução do Lumen; Meu dia clicável com estados explícitos.
- **Memória:** captura explícita, recall com cache e edição no Hub.
- **Acessibilidade e desempenho:** contraste por tokens no Hub, na ilha e no painel; alvos de clique maiores; Hub mais leve, com contadores e histórico da área de transferência gravado em segundo plano.

## Windows 0.8.15 — 16 de dezembro de 2026 *(Lumen; validação real pendente)*

Integra as mudanças que entraram na `main` depois da tag da 0.8.14: o atalho do agente e o acesso a apps e sites com confirmação, a navegação no Edge ou Chrome já abertos e o assistente proativo (observação de janela, modo privado, horário de silêncio, simulação e versões das rotinas). O pró-ativo segue em teste. A lista está em [windows-v0.8.15-notes.md](docs/arquivadas/releases/windows-v0.8.15-notes.md).

- **Agente:** o Shift direito volta a abrir o agente com a ilha em foco; cada recusa aparece no log e num aviso curto na ilha. Atalho programável e modo tocar, em Controle do PC.
- **Apps e sites:** "Todos os aplicativos" e "Todos os sites" pedem confirmação; senhas e áreas de administrador continuam bloqueadas.
- **Navegação web:** agir no Edge ou Chrome já abertos, com a depuração ligada no próprio navegador.
- **Proativo:** observação de janela (só programa e título, dos apps autorizados), modo privado de verdade, horário de silêncio, avisos retidos que saem ao fim do modo, permissões por canal e seleção de conta com reserva.
- **Rotinas:** simulação da proposta antes da aprovação, e versões com comparação e restauração.

## Windows 0.8.12 — 15 de dezembro de 2026 *(Lumen; validação real pendente)*

Integra as mudanças que entraram na `main` depois da tag da 0.8.11: os núcleos do assistente proativo (AP01 a AP05d, #471 a #487) e as mudanças locais de 15/12 do painel, do Orbit, do clima, do GitHub e da navegação web. A lista está em [windows-v0.8.12-notes.md](docs/arquivadas/releases/windows-v0.8.12-notes.md).

- **Quadro do painel:** Concluir e remarcar o prazo (data e hora) das pendências do Orbit direto no cartão.
- **Clima:** previsão dos próximos dias, com máxima, mínima e chance de chuva.
- **Ajudantes e GitHub:** os repositórios da conta do `gh` aparecem numa lista para escolher com um clique.
- **Navegação web:** o Lumen oferece abrir o navegador numa janela própria, só com o seu clique.
- **Proativo (AP01 a AP05d):** núcleos testados de pauta, radar, observação, missão, silêncio, memória, canais, propostas e escolha de agente; conversas na pauta e silêncio salvo entre reinícios. Sem tela nova.

## Windows 0.8.14 — 16 de dezembro de 2026 *(Lumen; validação real pendente)*

Integra as mudanças que entraram na `main` depois da tag da 0.8.13: o assistente proativo nos lotes #499 a #506. O pró-ativo segue em teste. A lista está em [windows-v0.8.14-notes.md](docs/arquivadas/releases/windows-v0.8.14-notes.md).

- **Silêncio:** na página Avisos, concentração de 30 min, 1 h ou 2 h, modo privado e pausa global, com a contagem de avisos retidos; item "Concentração 1 h" no menu ⋯ da ilha, com indicador para encerrar; avisos segurados saem agrupados quando o modo termina; prévia "Como os avisos chegariam agora".
- **Meu dia:** bloco "Pauta de hoje" no painel, com "Abrir" para ir direto à fonte (tarefa, agenda ou conversa).
- **Rotinas:** seção Missões (pausar, retomar e cancelar em dois cliques); Propostas de rotina, que se editam e se aprovam na versão vista, sem rodar nada antes da aprovação; Contas dos agentes, em automático ou conta fixa, com "Usar no pró-ativo", capacidades e conteúdo privado, tudo desligado por padrão. Cota e custo desconhecidos aparecem como desconhecidos.
- **Memória pessoal:** cifrada, com a chave guardada só no Gerenciador de Credenciais do Windows; em "O que o Lumen lembra de você" dá para esquecer um item ou tudo.
- **Vigia:** "Interesses do radar", para criar, pausar, remover, aceitar ou recusar interesses sugeridos; o que foi recusado não volta.
- **Ilha:** indicador de observação, que aparece só quando há observação ligada.

## Windows 0.8.13 — 15 de dezembro de 2026 *(Lumen; validação real pendente)*

Integra a #496 (ilha e painel grande) e a #494 (microfone), que entraram na `main` depois da tag da 0.8.12. A lista está em [windows-v0.8.13-notes.md](docs/arquivadas/releases/windows-v0.8.13-notes.md).

- **Microfone:** soluços de buffer do driver (Xrun) e troca de rota não derrubam mais a captura; antes o ditado desistia logo ao abrir em alguns microfones (ex.: SoundWire).
- **Ilha:** o menu ⋯ cabe inteiro e clicável, abrindo para cima nas bordas de baixo; o Meu dia mostra mensagens, agenda e tarefas, sem os agentes.
- **Painel / Conversas:** marcar todas como lidas no Lumen, com confirmação em dois cliques.
- **Painel / Quadro e Meu dia:** concluir um cartão do Orbit volta ao quadro atualizado; tarefas sem data aparecem no Meu dia.
- **Painel / Agentes e GitHub:** última ação resumida, cotas do OpenUsage e PRs e CI com a conta conectada.

## Windows 0.8.11 — 15 de dezembro de 2026 *(Lumen; validação real pendente)*

Integra as mudanças que entraram na `main` depois da tag da 0.8.10: os lotes F, G e H e o inventário AP00 do assistente proativo. A lista por PR está em [windows-v0.8.11-notes.md](docs/arquivadas/releases/windows-v0.8.11-notes.md).

- **Primeiros passos:** página de boas-vindas em quatro passos, retomável.
- **Paleta de comandos:** busca aproximada, ordem por uso e ações contextuais; a área de transferência também abre por ela.
- **Tarefas:** triagem pelo teclado, barra de ações em lote e captura em um passo; concluídas recolhidas por padrão na visão Todas.
- **Ditado:** desfazer, importar e exportar (CSV e JSON), confirmação antes de apagar e o erro exato do microfone.
- **Chat:** erro inline com o texto de volta no campo e nova tentativa.
- **Hub e Avisos:** troca de página corrigida e cartão de promessas dos Avisos; botão Abrir (↗) com suporte ao GitLab.
- **Desempenho:** quadros pendentes do companheiro cancelados e brilhos invisíveis do letreiro pausados.
- **Código:** remoção de código morto (Linux, Wayland, MPRIS) e de atalhos obsoletos, sem mudança de comportamento.
- **Proativo (AP00):** só documentação e testes sintéticos; nenhum comportamento novo. Ver [o inventário](docs/superpowers/plans/proativo/AP00-inventario.md).

## Windows 0.8.10 — 14 de dezembro de 2026 *(Lumen; validação real pendente)*

Integra as mudanças que entraram na `main` depois da tag da 0.8.9: o lote E (#416, com as PRs #410 a #414) e a #417. A lista por PR está em [windows-v0.8.10-notes.md](docs/arquivadas/releases/windows-v0.8.10-notes.md).

- **Ilha em qualquer borda:** a ilha pode ficar grudada embaixo, nas laterais e nos quatro cantos, com o desenho de aba saindo da borda, e o painel grande abre a partir do lugar dela.
- **Ditado:** falha da área de transferência tem fase e mensagem próprias na pílula, sem confundir com microfone indisponível; cópia e teste de microfone saem da thread principal.
- **Falas proativas:** janelas de fala calculadas no horário local do Windows, não mais fixas em UTC-3, e agendador morto removido.
- **Anotador:** o console de personas virou uma gaveta recolhível de ferramentas avançadas, com confirmação antes de restaurar as personas padrão.
- **Visual do painel:** o painel grande passa a usar os tokens compartilhados `--hub-*` e `--radius-*`, com verificação de desvio de CSS no CI.

## Windows 0.8.9 — 14 de dezembro de 2026 *(Lumen; validação real pendente)*

Integra as mudanças que entraram na `main` depois da tag da 0.8.8, em quatro lotes de PRs (#404, #406, #407 e #408) mais a #405. A lista por PR está em [windows-v0.8.9-notes.md](docs/arquivadas/releases/windows-v0.8.9-notes.md).

- **Acessibilidade:** anunciador ao vivo de canal único, rótulos de campos verificados por teste, alvos de clique compartilhados na ilha, camada inerte unificada com diálogos acessíveis e atalhos Y/N, modal compartilhado sobre o `trapFocus`, e foco preservado nos redesenhos do Hub e no Quadro.
- **Ditado e voz:** janela de estabilização após a colagem, retry só limpo depois da confirmação, captura atômica no "ditar de novo", árbitro único da sessão de captura, thread de áudio cancelada no timeout, decodificação em segundo plano e gancho de teclado protegido contra modificadores estranhos.
- **Ilha e painel:** sinais de atenção unificados com cabeçalho simplificado, painel que preserva foco e contexto de sessão, contadores na barra lateral do Hub com sessões em Agentes, e entradas da ilha e do Hub separadas em módulos.
- **Proativo e rotinas:** vigia reaproveita o heartbeat do agendador com falas serializadas, silêncio do sistema unificado no broker, ilha revelada em silêncio com fila de avisos por prioridade e confirmação de entrega, e rascunhos contextuais locais com a ferramenta `whatsapp_preparar_rascunho`.
- **WhatsApp:** a conversa não fica mais presa na última mensagem, payloads da ilha menores e renomeação de grupos agrupada.
- **E-mail:** conexão direta do Outlook pessoal e do Gmail priorizada e listagem de contas e não lidas em paralelo.
- **Desempenho:** `git_status` e `git_diff` fora da thread principal e busca da área de transferência assíncrona com metadados pré-calculados.
- **Limpeza e CI:** código de macOS, Linux e do relay APNs da raiz removido, `phone-link.yml` migrado para Windows, `roundRect` nativo e auxiliares compartilhados de validação das ações; teste do MCP simulado do MailCraft e pasta temporária por teste do proativo estabilizados.

## Windows 0.8.8 — 14 de dezembro de 2026 *(Lumen; validação real pendente)*

Integra as 90 mudanças que entraram na `main` depois da tag da 0.8.7. A lista por PR está em [windows-v0.8.8-notes.md](docs/arquivadas/releases/windows-v0.8.8-notes.md).

- **Acessibilidade (WCAG 2.2 AA):** primitivos compartilhados (menu, listbox, combobox, aba, região rolável), foco visível e cores unificadas, alvos de clique mínimos, rótulos acessíveis e avisos falados na ilha, no Hub, nos Ajustes e no painel.
- **Paleta de comandos unificada:** Ctrl+P / Ctrl+K com navegação, descoberta e atalho global; índice pré-normalizado para busca mais rápida.
- **Meu dia e Quadro:** retomada de sessão na própria tela, edição de tarefa, triagem compartilhada com arrastar e soltar, atalhos, Concluir e Desfazer de movimento, e limite de "Precisa de você" por categoria.
- **Lumen proativo com política única:** uma só autoridade para pausa automática e filtragem, registro de cliques, "Esperar mais" sem contar como dispensa, entrega confiável (fallback, confirmação, agendador e rotina) e vigia editável no lugar.
- **Ditado e colagem mais seguros:** colagem assíncrona com devolução de foco validada e proteção contra janela elevada, entregas e restauração da área de transferência serializadas num único ator, reaberturas da captura limitadas, fila de decodificação por prioridade e máscara rápida que respeita o layout do teclado.
- **E-mail Gmail/Outlook:** contas conectadas corrigidas e triagem de e-mail persistida; Desfazer no painel.
- **0% de CPU no notebook:** ciclo de vida do notebook Windows, partida mais rápida, memória e disco limitados, log com buffer e clientes HTTP reaproveitados.
- **Correções Win32, COM e persistência:** nove correções críticas (Win32, COM, UTF-8 e gravação atômica), melhor abertura de aplicativos, caminho único de voz e segurança, permissões, pausa rápida e agentes reforçados.
- **Zoom do WebView2** persistido, com atalhos e controle nos Ajustes; área de transferência com imagens fixadas, aplicativos ignorados e retenção; rascunhos do Hub salvos localmente; menu lateral recolhível no Hub abaixo de 720 px.
- **Testes e CI:** testes Rust instáveis eliminados, `phone-link.yml` corrigido, cache do Rust no CI e verificação do SHA-256 do `agent-desktop.exe`.

## Windows 0.8.7 — 13 de dezembro de 2026 *(Lumen; validação real pendente)*

- **O Lumen não trava mais o Codex:** com o Lumen aberto, cada chamada de ferramenta MCP do Codex (por exemplo o `delegate_task` do T3) ficava parada até um clique em Permitir na ilha, mesmo com o Codex em acesso total. Agora o Lumen não segura os pedidos de permissão do Codex: ele segue na hora pela própria configuração de permissões, como quando o Lumen está fechado. As sessões do Codex continuam aparecendo na ilha; Claude Code, Copilot CLI, Muse Code e OpenCode continuam com Permitir / Negar na ilha.
- **As 48 PRs integradas depois da 0.8.6:** painel e Meu dia (Quadro adaptativo, triagem em lote com Desfazer, datas ambíguas resolvidas na tela), paleta de comandos Ctrl+P / Ctrl+K no Hub, Lumen proativo (avisos segurados, cobrança de conversas sem resposta, um só entregador de avisos), ditado e área de transferência mais robustos, desempenho e CI. A lista por PR está em [windows-v0.8.7-notes.md](docs/arquivadas/releases/windows-v0.8.7-notes.md).

## Windows 0.8.6 — 12 de dezembro de 2026 *(Lumen; validação real pendente)*

Integra as 50 PRs abertas #167–#217 (exceto a #189, já integrada). A lista completa de mudanças por PR está em [windows-v0.8.6-notes.md](docs/arquivadas/releases/windows-v0.8.6-notes.md): acessibilidade, desempenho e carregamento sob demanda, busca e persistência, Outlook/MailCraft, relay, segurança e CI.

## Windows 0.8.5 — 12 de dezembro de 2026 *(Lumen; validação real pendente)*

- **Lumen proativo:** a ilha fala sozinha em três momentos, sempre com a pausa e o perfil "só avisos importantes" respeitados. O **bom dia** (#147) abre uma vez por dia com o próximo compromisso, as tarefas e quem espera resposta; as **cutucadas** (#149) avisam um compromisso em 10 minutos ou uma conversa esperando, no máximo 3 por dia, com "Menos disso"; e **fechar o dia** (#150) oferece adiar as tarefas de hoje para amanhã, com Desfazer.
- **Falas em voz alta:** a opção "Ler as falas em voz alta" (#151) diz o bom dia, as cutucadas e o fechar o dia pela voz escolhida, das 7h às 22h. Vem desligada.
- **Checagens com IA:** você guarda até 5 instruções ("me avise só se houver algo de cliente ou do banco"), com hora e teto, e a assinatura só é usada no horário, com corte de cota (#152). O modelo recebe um retrato do dia só de leitura e nunca cria nem muda instruções. Ele só é chamado de novo quando o retrato mudou e a resposta vem em JSON (#162); uma falha é tentada de novo depois de 15 e 30 minutos (#163); e o bom dia ganha **Reconectar** quando uma conta não respondeu (#164).
- **Chat:** o prompt leva dia da semana, hora local e fuso (#146), e as respostas saem curtas por padrão, em poucas linhas, salvo quando você pede mais (#165).
- **E-mail nativo:** "Contas conectadas" no seletor de E-mail lê o **Outlook pessoal** pela Microsoft Graph (#155), com os filtros de não lidas, sinalizadas e hoje aplicados no servidor e o ID do aplicativo gravado só depois do login (#159), e o **Gmail** nas contas conectadas, com o login Google que já existe (#158). Nada é enviado: só leitura, marcar, mover e rascunho.
- **Ilha grande:** o topo ficou mais compacto, com os contadores nas próprias abas (#153). O chat do Lumen e a aba Quadro agora ficam dentro dela (#156).
- **Cinco melhorias na ilha grande (#160):** texto maior e selecionável; a pasta do agente abre na última escolhida; o calendário ficou mais legível; o não perturbe do WhatsApp ganhou uma barra sempre à vista e a lista de conversas silenciadas; e a aba Agentes mostra a nova sessão em tamanho grande.
- **Correção:** o painel GitHub reconhece a conta conectada pelo GitHub CLI (#157).

## Windows 0.8.4 — 12 de dezembro de 2026 *(Lumen; validação real pendente)*

- **Delegar ao Antigravity:** "corrige o bug X no projeto Y com o Antigravity" abre o `agy` na pasta certa com o pedido, depois do clique, como o Claude Code e o Codex. A sessão aparece no quadro e vai para Feito pelo hook do Antigravity. O "auto" continua escolhendo só entre Claude Code e Codex.
- **Margem das 3 contas agy:** o cartão mostra, pela cota do OpenUsage, qual conta agy tem mais margem e quais estão sem. O `agy` abre na conta logada nele; para usar outra conta, delegue pelo T3 ou troque com `agy login`.

## Windows 0.8.3 — 11 de dezembro de 2026 *(Lumen; validação real pendente)*

- **Agent-desktop embutido:** o instalador traz o agent-desktop 1.4.1 (Apache-2.0, conferido por SHA-256), e o Controle do PC usa essa cópia primeiro. Não é mais preciso instalar o agent-desktop pelo npm; quem já tem outro no PATH continua funcionando.
- **Ilha como assistente (PR #142):** aba Meu dia com agenda, tarefas (concluir e adiar) e Pergunte ao Lumen; "Criar tarefa" nas conversas e e-mails, que só grava no segundo clique; caixa de entrada com "Quem mais escreveu" e rascunhos prontos.

## Windows 0.8.2 — 11 de dezembro de 2026 *(Lumen; validação real pendente)*

Silenciar o WhatsApp (spec em `docs/superpowers/specs/2026-12-11-whatsapp-silenciar.md`) e o agent-desktop 1.4 no Controle do PC (PR #134, spec em `docs/superpowers/specs/2026-12-11-agent-desktop-1-4.md`).

- **Silenciar o WhatsApp por um tempo:** 1 hora, 8 horas, até amanhã às 8h ou até reativar. Enquanto vale, a ilha não mostra pílula, som nem o Mochi reagindo; as mensagens ficam guardadas e a pílula volta sozinha quando o prazo acaba.
- **Silenciar pessoas e grupos:** escolha pelo nome entre as conversas recentes e as mensagens delas somem. A lista "Silenciados" tem "Reativar" em cada uma.
- **Na própria conversa:** "Silenciar conversa" e "Silenciar WhatsApp" no cartão da ilha e na conversa aberta no painel, além de Ajustes → WhatsApp.
- **Controle do PC com o agent-desktop 1.4:** quando um gesto é recusado mas pode ter chegado ao app, o Lumen não digita de novo; com a 1.4.1 ele tenta digitar sem tomar o teclado; texto que não chega ao campo para o passo, e janelas com controles demais ganham uma mensagem clara. Quem continua na 1.3 segue como antes.

## Windows 0.8.1 — 11 de dezembro de 2026 *(Lumen; validação real pendente)*

Ditado PT-BR inspirado na Arara 0.7.0 (spec em `docs/superpowers/specs/2026-12-10-arara-070-ditado-pt-br.md`), mais as PRs #112 e #113.

- **Gravações baixas:** nova opção "Melhorar gravações baixas" em Ditado → Microfone, desligada por padrão. Eleva voz baixa até +20 dB sem saturar e sem mexer em silêncio.
- **Frases-atalho exatas:** cada trecho pode disparar "Dentro do ditado" (como antes) ou "Só quando for a frase inteira". Colisões e gatilhos vazios são recusados sem perder a lista.
- **Downloads de modelos que retomam:** um download interrompido continua de onde parou, confere o SHA-256 antes de valer, explica o erro em português e oferece cancelar e copiar o diagnóstico.
- **Cancelar e área de transferência:** a tecla de cancelar o ditado pode ser outra além de Esc, nada é colado depois de cancelar, e a opção "Manter o texto ditado copiado" deixa o texto na área de transferência.
- **Robustez:** um erro numa thread não derruba mais notas, ditado ou a área de trabalho (mutex envenenado, #112).

## Windows 0.8.0 — 10 de dezembro de 2026 *(Lumen; validação real pendente)*

- **Restauração de backup:** se um arquivo falhar, os que já tinham sido trocados voltam ao que eram; sem cópia de segurança completa, a restauração nem começa.
- **Navegador:** com a porta do seu navegador fechada, o Lumen não abre mais um Chrome do Agent Browser e mostra a mensagem certa quando o tempo acaba.
- **Ponte do Orbit:** uma rota maliciosa não sai mais de `/api/device/`, e uma ação já feita não se repete quando a resposta falha.

## Windows 0.7.63 — 10 de dezembro de 2026 *(Lumen; validação real pendente)*

- **Fusos do Brasil nas tarefas:** o Lumen reconhece os 16 fusos do país. Antes, Campo Grande, Eirunepé, Maceió, Araguaína e Santarém viravam São Paulo, com até 2 horas de diferença.

## Windows 0.7.62 — 9 de dezembro de 2026 *(Lumen; validação real pendente)*

- **Ouvir áudios do WhatsApp:** os áudios recebidos ganham um player dentro da conversa, e fotos e figurinhas aparecem na bolha (só em memória).
- **Aba Conversas completa:** lista com até 100 conversas, busca por nome, não lidas e "Gerar resposta" (você edita e clica em Enviar).
- **Barra lateral reorganizada:** as telas ficam agrupadas por função (Meu dia, E-mail, Voz e ditado, Automação, Agentes e conexões, Ilha), com a tela ativa em destaque.
- **Grupos que abrem e fecham:** clique no título para recolher ou abrir; o Lumen lembra da sua escolha. O Quadro de conversas não corta mais a última coluna.
- **Abre no Quadro de conversas:** os títulos das telas agora são os mesmos da barra lateral, e textos herdados do Mac sumiram de Geral.
- **Telas mais rápidas:** Agentes, Chat, Integrações, Celular, Geral, Abas ativas e Atalhos não esperam mais o Orca para aparecer.
- **Navegação web mais segura:** o endereço é conferido de novo depois de ler ou antes de baixar, para um redirecionamento não trazer conteúdo de um site fora da lista.
- **Ponte do Orbit com a placa:** a placa lê o Orbit fora de casa pelo relay; liga só com as quatro chaves salvas em Ajustes.

## Windows 0.7.61 — 9 de dezembro de 2026 *(Lumen; validação real pendente)*

- **Navegação web no seu navegador:** o Lumen deixa o navegador isolado e passa a usar o seu Chrome ou Edge, aberto com a porta de depuração (9222). Cada leitura abre uma aba nova e fecha só ela. Ajustes → Navegação web mostra se o navegador está pronto e o comando para abri-lo. Domínios permitidos, clique para enviar e baixar e a recusa de senha e cartão continuam.

## Windows 0.7.60 — 8 de dezembro de 2026 *(Lumen; validação real pendente)*

Reúne as PRs #114 a #120.

- **Sessões de agentes:** o cartão some ao recusar ou apertar Esc no terminal, o estado aparece em cores, a conversa mostra o título e o Windows Terminal abre na aba exata.
- **Avisos do Windows:** notificações de qualquer app na ilha, modo silêncio com resumo e botão "Copiar código".
- **Área de transferência:** histórico cifrado que ignora gerenciadores de senha, e "Copiar texto da tela" (OCR offline).
- **Robustez:** os auxiliares fecham junto com o Lumen, a atualização retoma e confere o SHA-256, e as configurações têm backup e restauração.
- **Ilha com informações:** agenda (próximo compromisso, "Entrar" na reunião, mês), clima (liga ao escolher a cidade) e uso de IA do dia.
- **Música:** qualquer player, com letra opcional, perfis por app e Ctrl+Alt para clicar através da ilha.

## Windows 0.7.59 — 8 de dezembro de 2026 *(Lumen; validação real pendente)*

Reúne as PRs #106, #107, #108 e #109.

- **GitHub:** conecta com a conta do GitHub CLI num clique, sem colar token.
- **Orbit e Google Agenda:** o Orbit é detectado sozinho e um assistente guia a conexão do Google Agenda.
- **Rotinas:** montadas por cliques, com dias da semana e "uma vez", modelos prontos; o JSON fica só em "Avançado", somente leitura.
- **Agente de PC:** funciona em qualquer app, com opção sem aprovação (bloqueios de senha, UAC e administrador continuam); segure Shift direito e fale para chamar o agente, Esc para parar.

## Windows 0.7.58 — 7 de dezembro de 2026 *(Lumen; validação real pendente)*

Reúne as PRs #101, #102, #103 e #104.

- **Painel, e-mail:** Excluir apaga com um clique; o aviso "Movido para Excluídos." tem o botão Restaurar; quando o MailCraft está só em leitura, o aviso oferece "Reiniciar MailCraft com controle".
- **Painel, WhatsApp:** fotos e áudios aparecem dentro da conversa (só pela ponte pessoal, só em memória, sem gravar em disco).
- **Chat:** botão "Fazer por mim" (No PC / Na web): lê o estado na ilha e abre o Hub para ligar e autorizar o app ou o site, sempre com clique.
- **Antigravity:** as contas do T3 Code aparecem em Ajustes → Agentes → Antigravity, com ganchos por conta e sessões "Antigravity · conta".

## Windows 0.7.57 — 7 de dezembro de 2026 *(Lumen; validação real pendente)*

Reúne as PRs #96, #97, #98 e #99.

- **Painel:** a resposta do WhatsApp não envia duas vezes com clique duplo; o campo de resposta não perde o foco; a conversa não pula para o fim sozinha; o texto de e-mail não fica guardado com o painel fechado.
- **Ilha:** o relógio para com a ilha escondida; as notas não fecham antes da hora; o Hub não acumula escutas.
- **Rust:** o e-mail do Outlook não trava com caixa cheia; o WhatsApp não congela quando o cofre de senhas demora; o Outlook não é lido a cada minuto com a ilha recolhida; o histórico do ditado é guardado cifrado (DPAPI); o ditado avisa ao chegar a 10 minutos; menos trabalho em segundo plano (modelos de voz, pastas privadas, downloads).
- **Hook:** nunca espera um stdin aberto, ganhou um teste que prova isso, e os eventos são mais leves.
- **Limpeza interna:** código duplicado unificado, sem mudança visível.

## Windows 0.7.56 — 7 de dezembro de 2026 *(Lumen; validação real pendente)*

Reúne a PR #91.

- **Conversas, resposta e Excluir no painel grande:** a aba Conversas lista as mesmas conversas do cartão pequeno do WhatsApp (lidas ou não), com aviso quando o WhatsApp está desconectado. Dá para responder pelo painel com o botão Enviar, que só envia no clique, e a conversa aberta mostra as mensagens novas e a resposta enviada. Os e-mails não lidos da caixa ganham Excluir em dois cliques, com Desfazer.

## Windows 0.7.55 — 7 de dezembro de 2026 *(Lumen; validação real pendente)*

Reúne a PR #89.

- **A ilha mostra o agente que começou a trabalhar:** quando um agente de código (Antigravity, Claude Code, Codex…) começa um pedido ou abre uma sessão, a ilha passa o foco para ele. Não troca com a ilha aberta, com um cartão de permissão na tela, nem tirando o foco de outro agente ocupado.

## Windows 0.7.54 — 7 de dezembro de 2026 *(Lumen)*

Reúne a J11.4 (PR #82) e o painel das não lidas (PR #83). A #84 e a reestruturação do roadmap só mudam documentação.

- **J11.4, sessão delegada no quadro:** a sessão que o chat delega aparece no kanban e vai para Feito pelo hook, sem você mexer.
- **Painel das não lidas:** quando a pílula mostra "WhatsApp · N novas" ou "E-mail · N não lidos", o painel grande lista as mesmas conversas e e-mails, mesmo com o quadro vazio.

## Windows 0.7.53 — 7 de dezembro de 2026 *(Lumen; validação real pendente: CP16 e CP17)*

Reúne a J16, navegação web (PRs #75 e #76), a J17, conferência (PR #78), e a remoção da placa ESP32 (PR #79). A #77 só atualiza documentação.

- **Página "Navegação web" (J16):** nova página em Ajustes. A chave começa desligada e a lista de sites começa vazia. O Lumen usa um perfil próprio do navegador, separado do seu, e o Agent Browser precisa estar instalado. Site fora da lista é recusado.
- **Ler páginas (`ler_pagina`):** o chat do Lumen lê páginas de sites autorizados. Páginas grandes viram uma prévia, e `ler_mais` traz o resto.
- **Agir na página (`agir_na_pagina`):** risco médio. Clica e digita só com o seu clique no cartão. Recusa campo de senha e de cartão.
- **Formulário e download (`enviar_formulario`, `baixar_arquivo`):** risco alto, com clique toda vez. O download vai para Downloads\Lumen, nunca é aberto, e executáveis são recusados.
- **J17, conferência:** só testes e documentação. O README ganhou seções de permissões, pausa rápida, problemas comuns e desinstalar.
- **Placa ESP32 (Bento) removida:** a página da placa saiu dos Ajustes. Na primeira abertura, o app apaga sozinho as senhas da placa no Credential Manager e as opções esp32 do settings.json. Nada muda para quem não usava a placa.

## Windows 0.7.52 — 6 de dezembro de 2026 *(Lumen; validação real pendente: CP15)*

Reúne a J15, controle do PC (PRs #72 e #73; a #71 só atualiza documentação).

- **Página "Controle do PC" (J15):** nova página em Ajustes. A chave "Pode controlar este PC" começa desligada e pede uma confirmação ao ligar. A lista de aplicativos autorizados começa vazia. Fora da lista, o Lumen recusa e explica.
- **Agent Desktop:** o controle usa o Agent Desktop, que precisa estar instalado. A página mostra se ele está instalado ou ausente, e nada é tentado quando ausente.
- **Ler a tela (`ler_tela`):** o chat do Lumen lê janelas e controles de aplicativos autorizados. Campo de senha nunca é lido. O registro guarda só a contagem, não o texto lido.
- **Clicar e digitar (`agir_na_tela`):** risco médio. O cartão mostra todos os passos e o texto inteiro, e só age com o seu clique. "Sempre permitir" vale, como nas outras ferramentas de risco médio.
- **Acessibilidade primeiro:** o Lumen tenta a acessibilidade do Windows antes de usar o mouse e o teclado reais, e diz qual via usou.
- **Só o efeito confirmado conta:** depois de agir, o Lumen lê a tela de novo. Só "efeito confirmado" vale como sucesso. "Ação enviada", "elemento não encontrado" e "timeout" não valem.
- **Bloqueios de segurança:** recusa campo de senha, diálogo de credenciais, UAC e janela de administrador. Também recusa digitar os segredos do próprio Lumen em qualquer campo.
- **Uma sequência por vez:** até 8 passos, com parada entre passos. Um segundo pedido enquanto a primeira roda é recusado. Um passo que falha encerra a sequência.
- **Só no chat do Lumen:** nada disso existe para agentes externos nem para rotinas.

## Windows 0.7.51 — 6 de dezembro de 2026 *(Lumen; validação real pendente: CP14)*

Reúne a mudança já na main (PR #66; a #68 só ajusta testes e a #67 e a #69 são só documentação).

- **Voz nas ferramentas (J14, PR #66):** nova preferência "Pedidos falados usam o chat", na aba Voz, desligada por padrão. Ligada, o que você diz depois de "OK Coucou" segue o mesmo caminho do chat digitado, com as mesmas ferramentas, permissões e cartões. A tecla de comando também manda ao chat a frase que as regras não entendem. Desligada, a voz funciona como antes.
- **Nenhuma aprovação por voz:** com um cartão aberto, dizer "sim" não aprova nem cancela. O Lumen avisa "Aguardando o seu clique no cartão.", uma vez por cartão, na pílula e por voz quando a saída de voz está ligada.
- **Parar:** o balão da voz ganha o botão Parar, e Ctrl+Alt+V apertado de novo faz o mesmo. Os dois cortam a fala e cancelam a ferramenta em execução.
- **Microfone à vista:** um ponto vermelho aparece na pílula enquanto o microfone do "OK Coucou" está aberto. Vale mesmo com a preferência desligada, sempre que o "OK Coucou" estiver ligado.
- **Sem gravar áudio:** nenhum áudio é guardado; as amostras só existem em memória até a transcrição.

## Windows 0.7.50 — 6 de dezembro de 2026 *(Lumen; validação real pendente: CP11 e CP12)*

Reúne as mudanças já na main (PRs #56, #58, #59, #60, #61 e #64; a #62 só avalia a memória em documento e a #63 só ajusta testes).

- **Delegar código pelo chat (J11, PR #56):** o chat do Lumen ganha a ferramenta delegar_codigo, de risco médio, que abre uma sessão do Claude Code ou do Codex numa pasta. O projeto precisa estar na lista das sessões; fora dela, o pedido é recusado. No modo automático, o Lumen escolhe o agente pela folga da cota (5 horas e semana) e, se não conseguir ler, usa o Claude Code. O cartão mostra o agente, o projeto e o texto inteiro, e a primeira vez pede um clique. Pedidos que começam com -, /, ! ou # são recusados. O registro guarda só a ferramenta, o agente e o resultado, nunca o pedido nem a pasta. Só existe no chat do Lumen, não nos agentes externos nem nas rotinas. O quadro Em andamento/Feito ainda não existe.
- **Ajudantes de repositório (J12, PRs #58, #59, #60, #61 e #64):** nova página Ajudantes de repositório no Hub. Para cada repositório (dono/nome), você liga o revisor de PR, a triagem de issue, o conserta CI e o nível Autônomo. Tudo vem desligado por padrão e nada roda sozinho ao abrir o app. Cada ajudante trabalha numa cópia própria (worktree) fora do seu repositório, sem Bash, sem shell e sem as credenciais do git; ela precisa estar associada a uma pasta da lista das sessões, senão o repositório não roda. Não há isolamento de rede pelo sistema operacional. O vigia, a cada 5 minutos e só com ajudante ligado, procura PRs e issues abertos nos últimos 3 dias, sem rascunho e sem bot. As propostas aparecem na aba Agentes da ilha grande, com Descartar.
- **Comentários publicados com o seu clique (J12.6):** o cartão de comentário ganha Publicar. É um envio só, sem nova tentativa, e o recibo com o link só vem depois de ler o comentário de volta no GitHub; se a leitura falhar, fica indeterminado, sem link. Todo texto termina com "Escrito pelo assistente do Lumen." Com o Autônomo ligado, o comentário sai sozinho, até 10 por repositório por dia; o 11º vira cartão com clique. Nunca há merge, push na main, aprovação, fechamento, exclusão de branch nem e-mail.
- **Correção de CI e PR em rascunho (J12.5, PR #64):** quando a main falha num repositório com o conserta CI ligado, o ajudante roda uma vez por execução e deixa um cartão Correção de CI com o texto e o diff. O botão Abrir PR em rascunho é de risco alto, pede clique toda vez e nunca vale como Sempre permitir nem no Autônomo. A prévia mostra repositório, branch nova, arquivos e título. O Lumen cria a branch lumen/conserta-ci-<número> pela API do GitHub, só criação (nunca main, master, a branch padrão nem uma já existente), abre o PR em rascunho e o lê de volta para o recibo. Falha no meio vira indeterminado, sem nova tentativa.
- **Token do GitHub:** o token github-pr-token precisa de Pull requests e Contents com leitura e escrita. Sem a escrita em Contents, o cartão avisa que nada foi criado.

## Windows 0.7.49 — 6 de dezembro de 2026 *(Lumen; validação real pendente: CP10, CP10b e Alt esquerdo no Bloco de Notas)*

Reúne as mudanças já na main (PRs #35, #51, #52 e #54 e a correção da pílula do ditado).

- **Tarefas pelo chat (J10, PR #52):** o chat do Lumen ganha ferramentas para buscar tarefas, propor várias de uma vez (cartão com até 10 itens; data ambígua marca só aquele item) e concluir tarefa pelo mesmo caminho do botão da lista. O resultado mostrado vem da leitura da tarefa depois da ação. Na página Avisos, uma promessa vira tarefa com o botão Virar tarefa (a frase da conversa não vai para o título). Lápides de tarefas com 90 dias ou mais são limpas sozinhas. O botão de clipe do chat anexa uma tarefa, nota ou outro item como dado, cortado em 4.000 caracteres. Essas ferramentas só existem no chat do Lumen, não nos agentes externos nem nas rotinas.
- **Contexto da tela no chat (J10b, PR #54):** no recorte da tela (Ctrl+Alt+P, desligado por padrão), a captura espera até 2 s pela imagem depois que o recorte fecha, e a imagem segue com a pergunta, uma vez só. Claude, ChatGPT e serviços compatíveis com OpenAI recebem a imagem; o Claude Code lê da pasta de capturas, sem web no turno. Gemini, Codex, Antigravity, Cursor, Copilot e servidor local não recebem imagem: o chip fica só com o nome e o modelo é avisado de que a imagem não pôde ser lida.
- **Ditado com Alt esquerdo (PR #51):** com o Alt esquerdo como tecla de ditado, o Windows não abre mais o menu do aplicativo (as dicas de tecla do Bloco de Notas) e o Ctrl+V que vem logo depois não é mais engolido. O Alt direito e as outras teclas ficam como estavam.
- **Pílula do ditado não trava (a6152c7e):** ao soltar a tecla, se o microfone demorar a fechar (driver com falhas seguidas de áudio), o ditado espera no máximo 1 s e segue; o dispositivo termina de fechar sozinho. Antes a pílula podia ficar presa por mais de um minuto e as teclas seguintes iam para a fila.
- **Limpeza do e-mail com Desfazer (PR #35):** a limpeza em lote grava cada movimento no diário local antes de movê-lo, sem guardar assunto nem remetente. Se a gravação falhar, ela para antes do próximo e-mail; se a resposta do MailCraft se perder ou o app fechar no meio, o Desfazer continua disponível ao reabrir. Arquivar continua exigindo o seu clique, não há nova tentativa automática, e o Desfazer só usa a Entrada da mesma conta. Não recupera lotes que a versão anterior não chegou a gravar.

## Windows 0.7.48 — 5 de dezembro de 2026 *(Lumen; validação real pendente; J9 iniciada antes do CP8 por decisão do dono, o CP9 aguarda o teste real)*

Reúne as mudanças já na main (PRs #42, #33, #43, #44, #45 e #46).

- **Limite de consultas do GitHub no atualizador (PR #42):** quando a API do GitHub limita as consultas (60 por hora por computador), o atualizador diz "O GitHub limitou as consultas deste computador. Tente de novo depois das HH:MM." e não consulta de novo até essa hora. Antes aparecia como erro genérico.
- **QR do WhatsApp pessoal no Hub (PR #42):** o QR de pareamento da ponte pessoal aparece no Hub (WhatsApp pessoal) e se renova sozinho.
- **Ilha grande (PRs #43 e #46):** clicar no personagem com a ilha aberta faz a própria ilha crescer a partir do topo da tela (cerca de 70% da largura), sem janela separada. Abas: **Conversas** (WhatsApp, com resposta sugerida e **Aprovar**, que só cria o rascunho e abre o Approval Gate), **E-mails** (corpo do e-mail, **Resumir caixa** e **Fazer triagem** dentro da ilha, **Excluir** em dois cliques com **Desfazer**, **Responder** em rascunho) e **Agentes** (Trabalhando, Aguardando, Terminou, atividade e cartão de permissão com **Aprovar**/**Negar** só com clique). Esc ou clique no personagem fecha. Respeita movimento reduzido.
- **Resumo do dia, vigias e rotinas (J9, PRs #44 e #45):** resumo diário com contagens às 08:00; vigias sem modelo (mensagem de uma pessoa, e-mail de um remetente, CI pelo `gh` do dono, tarefa que vence hoje, cota baixa); aviso 30 min antes de compromisso; rotinas aprovadas pelo dono (por pedido, por horário com data de fim ou por vigia), com guardas no laço (5 resultados iguais, 30 rodadas, sem repetir a mesma chamada, prazo de 120 s por turno). Tudo desligado por padrão; passo de risco alto pede clique sempre.
- **Personagens novos (PR #33):** Claude e Claude Desktop com corpo terracota e olhos retangulares, Codex como nuvem clara e Antigravity azul com faixa colorida e partículas. O teclado fica maior e aparece o gabinete em Trabalhando, e há ✓ em Concluído. Surgem ações ociosas (pensamento, cochilo, compilar e outras) que respeitam movimento reduzido; entre uma ação e outra a ilha não gasta quadros.

## Windows 0.7.47 — 5 de dezembro de 2026 *(Lumen; etapa J inteira, J1 a J7 desligadas por padrão, validação real pendente)*

Reúne a etapa J (Lumen ajudante, J0 a J7). A J0 (correções do upstream) vale assim que instala; J1 a J7 ficam desligadas até o dono ligar. Tudo aguarda o teste real dele (semana de uso da J8).

- **Segurança do pipe e menos CPU (J0):** correções do upstream no Lumen: o canal local entre o hook e o app fica mais fechado e o app gasta menos CPU em repouso.
- **WhatsApp pessoal, só leitura (J1):** segunda ponte no número pessoal, com leitura das conversas, cópia local cifrada (chave no Credential Manager) e transcrição de áudios por voz. Para outras pessoas nada sai sem o seu clique; a única exceção é o chat consigo mesmo da J7.
- **Rascunhos e quadro (J2):** um quadro mostra quem precisa de resposta e guarda rascunhos de resposta; nada sai sem o seu clique.
- **E-mail em cartões (J3):** o e-mail entra no mesmo quadro, em cartões, com limpeza da caixa em lote só depois de você aprovar.
- **Agenda (J4):** agenda unificada, eventos achados nas conversas e plano do dia.
- **Orbit em mão dupla (J5):** o Orbit aparece no quadro, no resumo e na agenda, e o Lumen também escreve nele.
- **Avisos proativos (J6):** aviso de conversa esperando resposta, cobrança de promessas e sugestões.
- **Chat "Mensagem para você mesmo" (J7):** você conversa com o Lumen pelo seu próprio WhatsApp, recebe avisos e faz pedidos; ações com risco pedem aprovação por número e há PIN com bloqueio. Precisa da ponte com a rota `POST /api/self-send` (playertwo1/whatsapp-pj-mcp#11); sem ela, o chat próprio não funciona.

## Windows 0.7.46 — 5 de dezembro de 2026 *(Lumen; validação real pendente)*

- **Placa vê os agentes que estão trabalhando:** o status mandado à placa ESP32 tem no máximo 4 sessões por provedor, e as que esperavam resposta (até 2 h) vinham na frente das que estavam rodando, então a placa não via o trabalho em andamento. Agora espera ou erro com mais de 2 min fica atrás de quem está trabalhando.
- **Status dos agentes mais rápido:** a varredura dos registros do Claude Code deixou de consultar o disco uma vez a mais por arquivo; com milhares de arquivos, a resposta passava do tempo que a placa espera pela Wi-Fi e ela mostrava "PC desligado".

## Windows 0.7.45 — 5 de dezembro de 2026 *(Lumen; piloto desligado por padrão, validação real pendente)*

- **Piloto dos cartões de ação (OpenBot 01):** uma página **Cartões de ação** no Hub, que só aparece com `"actionCardsPilot": true` no `settings.json`. Ela mostra cartões de CI em leitura vindos de dados fictícios (repositório, workflow, job, SHA curto, conclusão, hora, fonte e link limitado ao GitHub) e uma ação **simulada** com selo Simulação, **Permitir uma vez** e **Negar**, e recibo. Nada é executado no GitHub e não há chamada de rede. Desligado, o Hub fica igual ao da 0.7.44.

## Windows 0.7.44 — 4 de dezembro de 2026 *(Lumen; validação real pendente)*

- **Ditar ideia termina sem erro:** na 0.7.43 a escuta usava o modelo do ditado, mas ao parar a transcrição final ainda caía no modelo legado e falhava com "Baixe primeiro o modelo de voz". Toda ideia cria um `system.wav` vazio, e o Lumen o tomava por chamada. Agora a nota diz que é uma ideia: a transcrição final usa o modelo do ditado, ignora o áudio do sistema e não depende do modelo legado. Gravações que já falharam podem usar **Tentar novamente**.

## Windows 0.7.43 — 4 de dezembro de 2026 *(Lumen; validação real pendente)*

- **Anotador: ditar ideia com o modelo do ditado:** no Windows, "Ditar ideia" passa a usar o modelo de ditado escolhido (Arara PT-BR ou Whisper) em vez de exigir um modelo separado, e o cartão de download extra some quando o Whisper já está baixado.
- **Diagnóstico do ditado:** o log local registra, só com números, o tempo de cada trecho da prévia ao vivo e o tempo até soltar o Alt e restaurar o clipboard. O primeiro trecho da prévia, que carrega o modelo, não conta mais para o limite de 1,8 s que desligava a prévia.

## Windows 0.7.42 — 4 de dezembro de 2026 *(Lumen; validação real pendente)*

- **Ditado com Arara PT-BR e prévia ao vivo:** novo perfil local Arara PT-BR para o ditado no Windows. A pílula mostra a prévia do texto enquanto você fala, com ararinhas selecionáveis, e a prévia usa o perfil do ditado sem trocar de motor.
- **Ditado no campo ativo:** ao soltar o Alt, o texto é inserido no campo ativo e o clipboard é restaurado. Imagem ou arquivos na área de transferência não são mais tomados por vazio.
- **Anotador com Revisar:** é possível manter, arquivar e restaurar notas e transformar uma nota em tarefa só depois de confirmar (etapas A0 e A1).
- **Gravações e tarefas preservadas:** falhas de escrita não descartam mais gravações nem tarefas.
- **Testes:** o teste e2e MQTT do agente espera por condição e aprova/nega em ordem; baseline sintético do Anotador com 100, 1.000 e 5.000 notas.

## Windows 0.7.41 — 30 de novembro de 2026 *(Lumen; validação real pendente)*

- **Resumos privados do trabalho no Bento:** o histórico de turnos encerrados do Claude e do Codex inclui resumos curtos derivados de ações confirmadas. O Lumen limita o tamanho da mensagem cifrada e omite resumos quando necessário para manter o histórico dentro desse limite. Prompts, caminhos e identificadores brutos ficam fora dos resumos.

## Windows 0.7.40 — 29 de novembro de 2026 *(Lumen; sem mudança visível; validação real pendente)*

- **Testes para o pacote de traduções do Windows:** o build do Lumen no Windows já embutia só o pt-BR (mais o inglês dos plurais) no pacote de textos da interface. A projeção virou uma função própria com teste, que garante todas as chaves, plurais e variáveis, a precedência do `extra.json` e os arquivos originais intactos. No mesmo commit e na mesma configuração, o pacote `i18n` mede 133,99 kB (42,27 kB gzip) contra 1.206,18 kB (432,73 kB gzip) sem a projeção; os demais pacotes não mudam. O build fora do Windows segue com os 14 idiomas, e o Rust e a bandeja nativa não mudam. Não foram medidos o instalador nem a abertura a frio.

## Windows 0.7.39 — 29 de novembro de 2026 *(Lumen; validação real pendente)*

- **Histórico de agentes por projeto:** em Estatística, as sessões recentes do Codex aparecem agrupadas por projeto, do mais recente ao mais antigo, com filtros de agente e de estado (em andamento, concluído, com erro, interrompido ou desconhecido, sempre a partir dos marcadores de turno e do `turn_id`), janela de 24 horas ou tudo e o botão Limpar filtros. A busca, a abertura por clique e o aviso de histórico parcial continuam. Quando falta o projeto, o estado ou o horário, o Lumen mostra "não identificado" ou "desconhecido" em vez de inventar. Claude, Antigravity e Hermes seguem sem histórico local e aparecem assim nos filtros. Nada novo é gravado em disco e nenhum texto de prompt, caminho completo ou token é lido para isso.

## Windows 0.7.38 — 29 de novembro de 2026 *(Lumen; validação real pendente)*

- **Cota do Antigravity por grupo:** o cartão mostra cada grupo de modelos que o `agy /usage` devolve, com 5 h e semana, percentual usado e próximo reset de cada um. A pílula continua compacta, com o maior consumo válido, e o reset exibido é o do mesmo grupo. Quando a janela de um grupo vira sem leitura nova, ela aparece como "Aguardando atualização" e não esconde nem zera os outros grupos (antes o indicador caía para 0%). Fração fora de 0 a 1 é "Indisponível", e uma resposta bem formada sem bucket utilizável mostra "Não se aplica" ou "Indisponível". Falha da CLI ou resposta inválida mantém a leitura anterior e a idade dela. Só o Windows: a placa ESP32, o Claude e o Codex não mudam.

## Windows 0.7.37 — 28 de novembro de 2026 *(Lumen; validação real pendente)*

- **Histórico de 24 horas na placa:** o Lumen publica, cifrado, os encerramentos de turno do Claude e do Codex das últimas 24 horas. Não envia texto, caminho nem identificador bruto. O Antigravity continua só no status ao vivo. Se a leitura local não cobrir a janela inteira, o snapshot avisa.

## Windows 0.7.36 — 28 de novembro de 2026 *(Lumen; validação real pendente)*

- **Google Agenda só para leitura:** a agenda principal aparece ao lado do Cal.com, com a conta, o fuso do evento e os estados não conectado, reconectar, sem conexão e sem eventos. Sem rede, a última agenda desta execução continua visível. Não cria, não convida e não envia a agenda para a placa.

## Windows 0.7.35 — 28 de novembro de 2026 *(Lumen; validação real pendente)*

- **Antigravity na placa:** a placa passa a mostrar quantas tarefas o Antigravity tem em andamento, com o número verde ao lado da bateria, como já fazia com o Claude e o Codex.

## Windows 0.7.34 — 28 de novembro de 2026 *(Lumen; validação real pendente)*

- **Menos tráfego MQTT com a placa:** o status dos agentes deixa de ser reenviado a cada segundo quando nada importante mudou, cabendo na cota grátis do broker sem fazer os agentes sumirem da placa.

## Windows 0.7.33 — 28 de novembro de 2026 *(Lumen; validação real pendente)*

- **Lumen não fecha mais ao parear a placa por MQTT:** na 0.7.32, colar o código da placa (e todo início depois disso) fechava o app. O cliente MQTT agora sobe no runtime do app.
- **Placa para de mostrar agentes depois de fechar o Lumen:** ao fechar, o status vazio, a presença e a desconexão passam a ser enviados de fato ao broker.

## Windows 0.7.32 — 28 de novembro de 2026 *(Lumen; validação real pendente)*

- **Placa ESP32 por MQTT (L10):** o Lumen conversa com a placa e com a Segunda Mente por um broker MQTT na nuvem, com TLS e conteúdo cifrado (AES-GCM), em casa e fora. O pareamento é feito colando o código da placa em Integrações → Placa ESP32-S3. Tarefas sincronizam por tópicos retidos, a mídia é controlada pelo MQTT e `/v1/voice` exige bearer HMAC da chave da sala.
- **Saem o código de 6 dígitos e a ponte pelo relay:** o pareamento de 6 dígitos, as rotas HTTP antigas (`/v1/tasks/sync`, `/v1/media`) e a sala de bridge do relay Cloudflare foram removidos; a placa precisa estar com o firmware MQTT.
- **Agentes e cotas na placa (L11):** monitor de Claude Code e Codex (`/api/agent-status` v2), perguntas e permissões seguras até a placa ou o celular responderem com HMAC v2 (silêncio nunca aprova), previsão de ritmo da cota com histórico de 8 dias, Max Tracker de 400 dias (`/api/max-tracker`) e publicação de tudo pelo MQTT.
- **Hooks com consentimento:** "Responder agentes pela placa" em Integrações → Placa, desligado por padrão, mostra o que será escrito antes de instalar os hooks do Claude Code e do Codex, com backup e remoção limpa.

## Windows 0.7.31 — 27 de novembro de 2026 *(Lumen; validação real pendente)*

- **Uso zerado na placa ESP32:** quando a janela de cota do Codex, Claude ou Antigravity já zerou, o painel "Uso" da placa passa a mostrar 0% e tempo zerado (`—`) em vez de porcentagens antigas e "zera em 0min".
- **Cotas dos três agentes na placa:** o Lumen coleta e envia para a placa o uso do Claude (OAuth e uso do plano da ilha) e do Antigravity (incluindo busca do `agy.exe` em `LocalAppData` e maior cota entre grupos).
- **Conexão e ajustes da placa:** o indicador LAN/Relay fica verde com atualização ao vivo nos ajustes e os campos Sala e URL do Relay são preservados ao reabrir a janela.

## Windows 0.7.30 — 27 de novembro de 2026 *(Lumen; validação real pendente)*

- **Ponte nativa com a placa ESP32-S3 AMOLED (L9):** pareamento por código de 6 dígitos com chave no Credential Manager e revogação imediata, ponte de voz local (`POST /v1/voice` com STT local e TTS WAV 22050 Hz), sincronização bidirecional idempotente de tarefas sem duplicação ligada à outbox da Segunda Mente (`POST /v1/tasks/sync` na LAN e sala cifrada AES-256-GCM no relay Cloudflare), controle nativo de mídia e volume (`POST /v1/media`) e painel integrado de cotas e aprovação de agentes (`/api/tokens` e `/api/agents`), dispensando `lumen_bridge` e `tokenserver` em Python.

## Windows 0.7.29 — 26 de novembro de 2026 *(Lumen; validação real pendente)*

- **Alertas de cota não ficam presos:** quando um aviso comum, como “Nota salva”, interrompia um alerta de cota, o próximo alerta da fila não aparecia mais, mesmo com a ilha livre. Agora a fila retoma quando o aviso expira, na ordem em que os alertas chegaram.

## Windows 0.7.28 — 25 de novembro de 2026 *(Lumen; validação real pendente)*

- **Cotas do Codex e do Antigravity voltam a aparecer:** o Lumen passa a encontrar as CLIs `codex` e `agy` instaladas depois que ele abriu, lendo o PATH atual do usuário e da máquina. Antes as janelas de 5h e da semana ficavam sem números, e os avisos de cota desses dois não disparavam.

## Windows 0.7.27 — 25 de novembro de 2026 *(Lumen; validação real pendente)*

- **Hook sempre atualizado:** o Lumen troca o hook dos agentes pela versão nova mesmo com sessões de Claude, Codex ou Grok abertas. Antes, a cópia falhava em silêncio enquanto houvesse uma sessão aberta e o hook antigo continuava em uso (sem, por exemplo, a detecção do Orca da 0.7.26).

## Windows 0.7.26 — 24 de novembro de 2026 *(Lumen; validação real pendente)*

- **Personagens voltam a trabalhar com o Claude Code no terminal e no Orca:** sessões do Claude Code sem pílula própria (por exemplo, as abertas pelo Orca) passam a animar a pílula principal quando ela é Claude Desktop ou Orca, em vez de serem descartadas. O hook reconhece os painéis do Orca e, com a pílula do Orca ativa, a sessão aparece nela.
- **Várias sessões na mesma pílula:** quando uma sessão termina e outra ainda trabalha na mesma pílula (comum com o Orca), o personagem continua trabalhando e só vai para concluído quando a última termina.

## Windows 0.7.25 — 24 de novembro de 2026 *(Lumen; validação real pendente)*

- **Avisos progressivos de cota (Claude, Codex e Antigravity):** quando as janelas de **5h** ou **semanal** chegam a **50%, 40%, 30%, 20% e 10% restantes**, o Lumen exibe um banner na ilha com cores e sons de urgência crescentes até perto de zero e dispara notificação nativa no Windows (com clique para abrir o card do provedor). Inclui polling em segundo plano (3 min) e atualização ao final do turno para Codex e Antigravity, além de opção nas Configurações para silenciar.

## Windows 0.7.24 — 24 de novembro de 2026 *(Lumen; validação real pendente)*

- **Triagem do MailCraft:** mensagens mantidas (incluindo os grupos prioritários) passam a exibir o botão **Excluir** diretamente ao lado de **Abrir**, com confirmação em dois cliques (**Excluir?**), envio para Excluídos e **Desfazer** com foco restaurado, removendo a duplicação no menu **⋯**.

## Windows 0.7.23 — 24 de novembro de 2026 *(Lumen; validação real pendente)*

- **Triagem completa no MailCraft:** leitura em lote via uma única conexão, classificação pela IA em lotes de até 25 mensagens (teto de 200 por chamada) com recuperação de JSON truncado e cache compartilhado entre Triagem e Resumo rápido.
- **Resumo rápido e layout Master-Detail:** o resumo agora renderiza títulos, listas e negrito em Markdown seguro com horário de geração; a página traz barra compacta de conexão no topo, filtros com "todas" e grupos recolhíveis de Promoções/Spam com "Limpar grupo (N)", menu secundário "⋯" por linha e rascunho de resposta (`replyToId`) sem envio automático.
- **Ditado com Whisper:** a barra lateral, a página Ditado e o botão de ditar respeitam o modelo Whisper selecionado quando já estiver baixado, sem pedir para baixar outro modelo.

## Windows 0.7.22 — 23 de novembro de 2026

- Comando de voz por atalho: aperte Ctrl+Alt+V e fale "brilho a 20%" para ajustar o brilho, ou "tirar som" e "volta o som" para silenciar e reativar o áudio. A fala é transcrita no computador, sem IA e sem internet, e passa pelas mesmas permissões dos botões de comando. A tecla muda em Notch → Atalhos.
- Enquanto escuta, a pílula mostra "Estou ouvindo…" e os pontinhos acompanham o microfone.

## Windows 0.7.21 — 23 de novembro de 2026

- WhatsApp ganhou personagem próprio e uma faixa que abre a lista de conversas. A faixa exige conexão ativa, e o cartão permite marcar mensagens como lidas no Lumen.
- MailCraft mostra remetente e assunto em linhas separadas, com lista e prévia roláveis. Abra a mensagem completa no MailCraft pelo cartão.
- Os cartões ganharam foco de teclado mais previsível, melhor leitura e transições curtas que respeitam movimento reduzido. Busca e prévia de e-mail permitem nova tentativa, e o WhatsApp preserva o texto digitado quando a conexão cai.
- A ilha acompanha os limites de cinco horas e semanal do Antigravity. A pílula desativada do Claude Code permanece oculta quando chegam eventos de hook.

## Windows 0.7.20 — 22 de novembro de 2026 *(Lumen; versão de teste, validação real pendente)*

- **Interface sem GPU (teste)** — o WebView2 do Lumen passa a desenhar pelo processador (`--disable-gpu`). Medido em repouso: o WebView2 foi de 429 MB para 310 MB (o processo de GPU, de 169 MB para 21 MB). Ainda não foi conferido no uso real se Mochi, ilha e pílula (janelas transparentes) continuam fluidos; se não, a 0.7.21 desfaz a flag.

## Windows 0.7.19 — 22 de novembro de 2026 *(Lumen; validação real pendente)*

- **~1 GB a menos de memória** — o Lumen carregava o modelo de ditado (Whisper, cerca de 1 GB) toda vez que abria. Agora ele só carrega quando você segura a tecla do ditado e é liberado depois de 2 min sem uso. Medido: o processo do Lumen caiu de ~1.060 MB para 18 MB com o app aberto e parado. O primeiro ditado depois de um tempo parado leva 2 a 4 s a mais.
- **Botões de comando na pílula (M2b)** — passe o mouse na pílula e clique no raio: mídia, volume, brilho, janelas lado a lado e bloquear a tela, com um clique e sem abrir o chat. Esconda e reordene os botões em Ditado → Ajustes.
- **Movimento reduzido** — com "Efeitos de animação" desligado no Windows, o Mochi, a ilha, a pílula e as telas do Lumen animam menos.

## Windows 0.7.18 — 18 de novembro de 2026 *(Lumen; validação real pendente)*

- **Ferramenta principal** — a lista agora oferece Claude Desktop, Orca, Antigravity e Codex. Claude Code e Cursor saíram da lista e continuam nas abas ativas.
- **Novo padrão** — a ferramenta principal padrão é o Claude Desktop; quem tinha Claude Code ou Cursor como principal passa para ele.

## Windows 0.7.17 — 18 de novembro de 2026 *(Lumen; validação real pendente)*

- **Organizar as janelas para programar** — o pedido agora abre Codex, Claude Code e Antigravity e põe os três lado a lado, em colunas iguais. Antes o modelo escolhia os apps por conta própria (VS Code e Firefox).
- **Lado a lado com três janelas** — a ferramenta de janelas encaixa 2 ou 3 janelas; o desfazer volta todas.
- **Apps da Store pelo chat** — Codex, Claude, Calculadora e outros apps da Store sem atalho no Menu Iniciar agora são encontrados e abertos. O Codex aparece no Windows como "ChatGPT"; "codex" e "claude code" funcionam como apelidos.
- **Mais passos por resposta** — o limite de ferramentas por pedido subiu de 4 para 8, para pedidos com várias etapas.

## Windows 0.7.16 — 18 de novembro de 2026 *(Lumen; validação real pendente)*

- **Brilho volta a funcionar** — "brilho 60%" falhava com `0x8004101e` (acesso negado) porque o Lumen pedia o método de brilho à tela em vez da classe do WMI.
- **Pedidos ao chat não travam mais no limite de passos** — tirar o som, listar aplicativos e organizar ou desfazer janelas falhavam com "Limite máximo de execução de ferramentas": o ChatGPT mandava um campo a mais, a ferramenta recusava e ele repetia o erro. Agora o campo a mais é ignorado; um campo que falta continua recusado.
- **Abrir o Bloco de Notas** — no Windows 11 ele é app da Store e não tem atalho no Menu Iniciar; agora o Lumen o encontra pelo executável do sistema.

## Windows 0.7.15 — 18 de novembro de 2026 *(Lumen; validação real pendente)*

- **O chat do ChatGPT agora chama as ferramentas do Lumen** — na 0.7.14 o modelo recebia as ferramentas só como texto e recusava quase sempre ("não consegui executar"), além de levar cerca de 1 minuto. Agora elas vão como funções nativas da API: o `ping` foi chamado 3 vezes em 3 no teste real, com a volta completa em cerca de 9 s. Os outros provedores seguem como estavam.
- **Personagens mais nítidos nos tamanhos pequenos** — contorno e sombra legíveis na barra de 24 px, na mini pílula e no mini grid; o tamanho normal não muda.
- **Troca de estado suave** — a pose anterior some aos poucos, olhar e inclinação chegam suaves e o destaque novo entra com estouro; com movimento reduzido a troca continua imediata.

## Windows 0.7.14 — 18 de novembro de 2026 *(Lumen; validação real pendente)*

- **O assistente controla o Windows (Fase M2)** — pelo chat, o Lumen agora muda o volume e tira o som, ajusta o brilho (tela do notebook, ou monitor externo que responda por DDC/CI), lista e abre aplicativos do Menu Iniciar, organiza janelas (mover, minimizar, duas lado a lado e desfazer) e toca, pausa ou troca a faixa do player ativo. Tudo por APIs do Windows, sem PowerShell montado a partir do pedido, e cada ação confere o resultado e relata a falha como falha.
- **Energia só com clique** — bloquear a tela pede confirmação na primeira vez (com "sempre permitir"); suspender, reiniciar e desligar pedem toda vez, avisam que o Lumen não sabe se há trabalho não salvo e nunca forçam o fechamento dos apps.
- **Ferramentas pelo chat do ChatGPT** — o modelo do plano ChatGPT respondia que a ferramenta "não estava disponível" em vez de chamá-la; a instrução agora deixa claro como usar as ferramentas do Lumen.
- **Pausa rápida também no MCP** — com a pausa ligada, as ferramentas pedidas pelo Claude Code ou pelo Codex também ficam bloqueadas.
- **Até 6 pílulas ao lado da principal** — o limite era 4, e com as vagas ocupadas o WhatsApp ficava sem pílula.

## Windows 0.7.13 — 17 de novembro de 2026 *(Lumen; validação real pendente)*

- **Bússola antiga fora da abertura** — no Windows o app empacotado trocava a saudação da ilha por `src/lumen/greeting.ts`, que ainda desenhava a bússola; a correção da 0.7.11 tinha ido para o arquivo do Coucou, que nunca entra nesse build. Agora a janela preta de abertura mostra o cristal (animação uma vez, depois a imagem estática; só a imagem com movimento reduzido) e um teste impede a volta da bússola.

## Windows 0.7.12 — 17 de novembro de 2026 *(Lumen; validação real pendente)*

- **Ditado mais confiável** — se o Windows perder o "soltou a tecla", o próximo toque recomeça em vez de ficar preso; áudio curto, fala baixa ou modelo não carregado agora aparecem na pílula, e o `coucou.log` registra teclas e resultados (sem o texto ditado).
- **Mãos livres pelo toque duplo** — segurar a tecla no segundo toque não encerra mais o modo sozinho; a janela do toque duplo passou para 0,5 s.
- **Anotador → Tarefas** — cada item de ação da nota tem "Virar tarefa": cria uma tarefa simples, só com o título, sem duplicar.
- **Quem faz a limpeza** — em Estilos, escolha Claude, ChatGPT / Codex, Antigravity / Gemini ou o mesmo provedor do Chat; em falha, o texto é colado como foi ouvido.
- **Orca** — aparece em Agentes e, com o app aberto, seus terminais aparecem em Abas ativas com "Abrir terminal".
- **WhatsApp pela ponte do Orbit** — opção para ler as conversas pela ponte `whatsapp-pj-mcp` do Orbit, sem segundo aparelho vinculado; o Lumen não envia nada por ela.
- **Triagem do MailCraft** — botões Apagar e Spam com confirmação (vão para Excluídos/Spam, nunca apagam de vez) e botão para reiniciar o MailCraft com o canal de controle.

## Windows 0.7.11 — 16 de novembro de 2026 *(Lumen; validação real pendente)*

- **Cristal na abertura da ilha** — a saudação de inicialização agora mostra a animação do cristal uma vez e termina na imagem estática; com movimento reduzido, começa direto na imagem final.

## Windows 0.7.10 — 16 de novembro de 2026 *(Lumen; validação real pendente)*

- **Abertura com o cristal** — a animação de formação do cristal violeta aparece ao abrir a janela do Lumen; com movimento reduzido, aparece a imagem final estática.
- **Ícone atualizado na Busca do Windows** — o app avisa o Shell para recarregar o ícone do atalho Lumen; isso também atualiza a imagem da abertura transitória do Windows.

## Windows 0.7.9 — 16 de novembro de 2026 *(Lumen; validação real pendente)*

- **Limpeza do ditado pelo Claude corrigida** — com o Claude Code instalado pelo npm (`claude.cmd`) e sem chave da API, a revisão do texto ditado falhava com "batch file arguments are invalid", porque o Windows não aceita um argumento com quebra de linha num arquivo `.cmd`, e o texto saía sem revisão. As instruções agora vão num arquivo temporário (`--system-prompt-file`), apagado assim que a resposta chega.
- **Chat e resumos pelo Claude Code** — a mesma correção vale para o chat sem chave da API e para os resumos das notas de chamada, que usam o mesmo caminho.

## Windows 0.7.8 — 16 de novembro de 2026 *(Lumen; validação real pendente)*

- **Whisper Large v3 Turbo no ditado** — em Ajustes → Reconhecimento dá para baixar o Whisper Large v3 Turbo (cerca de 1 GB, uma vez) para ditar offline com mais precisão em português. Roda neste computador, sem enviar a voz, com o idioma do app.
- **O texto ditado fica copiado** — depois de ditar, o texto é colado no campo em que você está digitando (uma conversa, por exemplo) e também fica na área de transferência, então Ctrl+V cola de novo. Antes, o Lumen devolvia o que estava copiado antes.
- **Ícone cristal** — o Lumen ganhou o ícone de cristal no app, na bandeja e nos instaladores.
- **Base do assistente Mochi (Fase M1)** — registro de ferramentas (só a ferramenta de teste `ping`), permissões por risco que negam tudo quando a configuração falta ou está corrompida, cartão Permitir/Negar na ilha, registro local redigido das ferramentas usadas, servidor MCP local e pausa rápida no chat. Nenhuma ferramenta real ainda.

## Windows 0.7.7 — 16 de novembro de 2026 *(Lumen; validação real pendente)*

- **Arraste o notch até qualquer borda** — segure a ilha (fora do Mochi e dos botões) e arraste: ao soltar, ela gruda na borda mais próxima da tela (em cima, embaixo, esquerda ou direita), no ponto em que foi solta, e o lugar fica salvo. Nunca fica solta no meio da tela. Os lugares fixos (topo central e os quatro cantos) continuam em Ajustes → Posição. Só no Windows.
- **Pílula do ditado arrastável, em cima ou escondida** — a pílula também gruda na borda mais próxima ao soltar, e a Posição da pílula ganhou **Em cima** e **Escondida** (o ditado continua funcionando sem pílula na tela).
- **Engrenagem abre direto os Ajustes** — a engrenagem da ilha abre **Ajustes → Geral** no Hub, sem passar pelo painel rápido intermediário.

## Windows 0.7.6 — 16 de novembro de 2026 *(Lumen; validação real pendente)*

- **Triagem do MailCraft no lugar do cartão do Outlook** — a Visão geral do E-mail troca o cartão "Outlook clássico (triagem)" por **Triagem do MailCraft**: o botão **Fazer triagem** lê as 20 mensagens mais recentes e separa **Contas a pagar** (conta de luz, boleto, fatura), **Renovações de assinatura**, **Importantes**, **Promoções**, **Spam** e **Outros**, com o motivo de cada uma.
- **Recomendação do que apagar, sem apagar nada** — cada e-mail recebe *Manter*, *Ler* ou *Recomendo apagar*; conta, renovação e importante nunca recebem "apagar". O Lumen não apaga nem envia: você decide no MailCraft. Botões **Importante** e **Marcar lida** agem direto na mensagem.
- **Suas regras primeiro, IA depois** — VIPs, palavras proibidas e regras valem antes da IA do chat; se a IA não responder, a triagem usa palavras-chave e avisa na tela. Com o Outlook clássico como provedor, o cartão antigo continua.

## Windows 0.7.5 — 15 de novembro de 2026 *(Lumen; validação real pendente)*

- **Atalhos no cabeçalho do Notch Aberto** — dois novos botões somente icônicos ao lado de `Nova tarefa` para abrir o **Anotador** (`notes`) e **E-mail → Visão geral** (`mailOverview`) direto no Hub.
- **Limpar avisos de não lidos do Mail e polimento do detalhe** — botão **Limpar** na lista e no detalhe do Mail (`mailUnreadDismissedAt` local) para silenciar a notificação acumulada (`Mail · N não lidos`) sem alterar as mensagens no servidor, além de ajuste vertical no detalhe do e-mail.
- **Botão `↗` ("Abrir") contextual para apps em foco** — comando `open_focus_target` trazendo à frente ou abrindo **MailCraft / Outlook**, **Codex**, **Claude Code**, **Claude Desktop** e **Antigravity**, com *tooltip* dinâmico.
- **Pareamento QR ampliado em Celular Android** — cartão de pareamento em largura total acima do workbench com QR code responsivo ampliado em `hub.css` e `settings.css`.

## Windows 0.7.4 — 15 de novembro de 2026 *(Lumen; validação real pendente)*

- **Google no Lumen (`L7.1`, `L7.2`, `L7.3` e animação P3)** — login OAuth PKCE no navegador com credenciais no Windows Credential Manager, backup semanal + restauração íntegra (`SHA-256` e snapshot prévio) na pasta `Segunda Mente/Lumen-PC` do Google Drive, leitura e criação confirmada de eventos no Google Calendar (`attendees` vazio e `sendUpdates=none`) e gesto `triggerCloudBackup` no `CompassEngine`.
- **Notch compacto 2A e aba rápida de tarefas na ilha** — pílula contextual no modo compacto (`2A`), aba icônica de tarefas no notch aberto e ajuste dinâmico de altura da ilha.
- **Redesign editorial do Hub (Etapas 1 a 4) e MailCraft** — nova direção visual em Tarefas, Notas, E-mail, Celular, ChatGPT e Ajustes, seletor de agendamento (`schedule-picker.ts`) e exibição de erro real de conexão no card do MailCraft.
- **Personas vivas nas notas e motores OAuth/CLI nos resumos** — suporte a chat em grupo com até 15 personas da Segunda Mente, respostas abertas e uso de ChatGPT/Codex OAuth e Antigravity/Gemini CLI nos resumos do Anotador.

## Windows 0.7.3 — 15 de novembro de 2026 *(Lumen; validação real pendente)*

- **Pareamento via relay com a Segunda Mente (`L6.2`)** — geração de QR/código efêmero no Lumen e troca segura de chaves + segredo do relay com o Android.
- **Sync de tarefas E2EE pela caixa de correio (`L6.3`)** — envio e recebimento de snapshots/deltas criptografados no relay DO SQLite mesmo quando o outro aparelho está offline.
- **Cancelamento cruzado de avisos e reagendamento (`L6.4`)** — concluir, adiar, reagendar (T05) ou excluir uma tarefa fecha o WinRT Toast ativo no Windows e evita re-disparo indevido de avisos.
- **Animação P3 de sincronização de tarefas** — gesto no `CompassEngine` indicando visualmente quando a tarefa foi salva apenas neste PC (âmbar suave) ou sincronizada com a Segunda Mente (convergência luminosa verde/teal).

## Windows 0.7.2 — 14 de novembro de 2026 *(Lumen; validação real pendente)*

- **Tarefas no Lumen (`L4`)** — painel de tarefas no Hub (`Atrasadas`, `Hoje`, `Próximas`, `Sem data`, `Concluídas`), captura global com `Ctrl+Alt+K` (voz/texto), atalhos de dia/hora, notificações nativas WinRT Toast (`Adiar +10m`, `Concluir`, `Abrir`) e animações P3 no `CompassEngine`. Validação sintética passou; uso real no notebook pendente.
- **E-mail pessoal com MailCraft e Outlook (`L5`)** — MailCraft como cliente principal (leitura, resumo seguro com isolamento `<mail_data untrusted="true">` via `chat::complete_oneshot` e preparo de rascunho sem jamais enviar), suporte secundário ao Outlook clássico (`backend: "outlook"`) e animação P3 da carta pousando na mão. Validação sintética passou; uso real com MailCraft pendente.
- **Caixa de correio persistente E2EE no relay (`L6.1`) e heróis do Hub** — fila persistente em Durable Objects SQLite no `android/relay/` com contrato inicial da Segunda Mente (`L6`) e cartões de apresentação do Hub atualizados com o elenco e capturas do Lumen.

## Windows 0.7.1 — 14 de novembro de 2026 *(Lumen; validação real pendente)*

- **15 personas oficiais da Segunda Mente** — catálogo oficial com avatares vetoriais no Canvas, diretrizes de comentários e compatibilidade com importação nos formatos YAML e Tavern Card.
- **Sincronização de personas via celular (ADB)** — sincronize o acervo de personas diretamente do aparelho Android conectado por depuração USB e restaure as personas padrão do Lumen com um clique.
- **Novos companheiros Grok e Hermes Desktop** — suporte aos novos personagens no Canvas, variantes compactas para a ilha e melhorias visuais no Antigravity e Genérico.

## Windows 0.7.0 — 14 de novembro de 2026 *(Lumen; validação real pendente)*

- **Anotador de pensamentos e ideias (`L3.1`)** — captura de voz apenas pelo microfone (`notes_start`/`notes_idea`, sem gravar áudio do sistema) e criação rápida de notas em texto (`notes_create_text`), resumidas pelo provedor ativo no chat (`chatgpt` OAuth, Anthropic, compatíveis, CLI ou servidor local).
- **Comentários das personas nas notas (`L3.2`)** — importação manual de personas (formato QwenPaw em 3 partes e `CharacterModel`), roteamento por afinidade/LLM, fios de resposta com `@menção`, limite de turnos e trava contra duplicação (`commentHash`, `characterId` e guardião em memória).
- **Animação P3** — ao criar uma nota (`"note-created"`), o companheiro no Canvas rabisca em um minicarderno em modo completo ou compacto, respeitando `prefers-reduced-motion`.
- **Repositório próprio `playertwo1/lumen`** — além do atualizador (`update.rs`), os links de novidades (“Todas as mudanças”) e o rodapé do resumo semanal passam a apontar para [playertwo1/lumen](https://github.com/playertwo1/lumen).

## Windows 0.6.18 — 14 de novembro de 2026 *(Lumen; validação real pendente)*

- **Personagens sem corte vertical e versão mini/compacta (`L1.4`)** — os personagens Canvas não são mais cortados no alto da ilha e ganham uma versão reduzida para a ilha compacta.
- **Repositório próprio** — o Lumen sai do fork e passa a ser publicado em [playertwo1/lumen](https://github.com/playertwo1/lumen). O atualizador procura as próximas versões lá; esta versão também sai no fork antigo, para que os apps instalados a encontrem.

## Windows 0.6.17 — 14 de novembro de 2026 *(Lumen; validação real pendente)*

- **Chat com internet e localização** — o Plano ChatGPT passa a pedir a busca web do provedor, para perguntas atuais como o clima de amanhã; se o plano recusar a ferramenta, o chat repete a pergunta sem web. O prompt também leva a data de hoje e, se você quiser, a cidade salva em Configurações → Chat → Sua localização (opcional, apagável ali mesmo). Testes sintéticos passaram; teste com conta real pendente.

## Windows 0.6.16 — 14 de novembro de 2026 *(Lumen; validação real em avaliação)*

- **Login com ChatGPT corrigido** — o Credential Manager do Windows recusa valores acima de 2560 bytes e os tokens OAuth passavam disso, então a conexão falhava com “Não foi possível gravar no cofre do sistema”. Valores longos agora são divididos em partes e remontados na leitura; valores curtos e credenciais já salvas não mudam.

## Windows 0.6.15 — 14 de novembro de 2026 *(Lumen; validação real em avaliação)*

- **Chat com o login do ChatGPT (`L2.2`)** — seletor `Plano ChatGPT` no chat lista modelos do plano, transmite respostas em streaming (`store: false`) e renova tokens OAuth de forma serializada, sem chave de API paga e mantendo `openai` independente. Testes sintéticos com mocks passaram; validação em conta real do proprietário pendente.
- **Animações P1 e P2 dos personagens Canvas (`L1.4d-3` e `L1.4d-4`)** — estados animados, expressões e partículas, humor do PC (`PC Memória` com pente horizontal de RAM), modo `working` com monitor e teclado, coreografia mini e respeito a `prefers-reduced-motion`. Aprovadas visualmente na página de conferência; validação no app instalado pendente.

## Windows 0.6.14 — 13 de novembro de 2026 *(Lumen; login real em avaliação)*

- **Entrar com ChatGPT** — conecte e gerencie contas pelo navegador; os tokens ficam no cofre do sistema. O chat usará essa conexão na próxima etapa (L2.2). Testes sintéticos passaram; login real ainda aguarda avaliação do proprietário.

## Windows 0.6.13 — 13 de novembro de 2026 *(Lumen, primeira versão; avaliação do proprietário pendente)*

- **Identidade Lumen para Windows** — Bússola de papel original, ícone e sons sintetizados; configurações e atualizações em pt-BR.
- **Migração preservada** — mantém settings, hooks e identidade de notificações existentes; upgrade MSI/NSIS com dados sintéticos passou no Windows CI antes da publicação. A avaliação real pelo proprietário está pendente.

## 0.6.0 — November 12, 2026

- **Start a Claude Code session from the notch** *(GitHub build)* — the terminal tab in the island's header, or ⌃⌥N: pick the project (the folders your sessions ran in, or any folder), type or dictate what Claude should do, and your terminal opens there with Claude Code and your words. Terminal, iTerm2, Ghostty, kitty, WezTerm and Alacritty; the prompt is never written into a command line
- **Drop a file on a session** *(GitHub build)* — drag a file over the notch (a ⌘⇧2 thumbnail, a capture, anything from Finder) and let go on one of the sessions listed on the right of the drop card: its terminal comes forward and the file lands in its prompt, as if dropped on the terminal itself
- **Screenshot of the whole screen, copied** *(GitHub build)* — ⌘⇧2 takes the whole screen the pointer is on, with the Mac's shutter sound. The picture is on the clipboard right away, so ⌘V pastes it into a chat (⌃V in Claude Code's terminal), and a thumbnail shows in the bottom right corner like macOS's own: drag it into a chat, a folder or a mail, click it to open it in Preview, swipe it to the right to put it away. It leaves by itself after a few seconds, and stays while the pointer is on it. Both screenshot shortcuts, the whole screen and a zone (⌘⇧S), now have their own Screenshots box at the top of Settings → Shortcuts, to change or turn each off (GitHub build; not in the App Store build)
- **Approve Antigravity commands from the notch** *(GitHub build, optional)* — turn on Settings → Antigravity → **Approve commands from the notch**, and a shell command that none of your Antigravity rules covers waits for you on the approval card, as with Claude Code: **Allow**, **Deny**, or **Reply in terminal** for Antigravity's own prompt (and its *Always allow*). Commands your rules allow or deny are left to Antigravity, and with no answer in 2 min, or Coucou closed, Antigravity asks in its terminal as before. Coucou can't see Antigravity's mode, so in Auto mode the notch also asks about commands Antigravity would have run on its own. Install the Antigravity hooks once more, then restart Antigravity: its command hook now waits up to 2 min (#934 by @Brendon20011007)
- **Android phone link** — Coucou for Android can now pair with your Mac, the way it already does with Windows and Linux (Settings → Android phone, off by default). Scan the QR code on the same Wi-Fi, see your agent sessions, and allow or deny a permission request from the phone; Allow still needs the phone's fingerprint or screen lock. Optional switches show session details, let the phone answer Claude Code's questions and show your plan usage. Coucou listens on your local network only while the switch is on, the certificate and the pairing code stay in the Keychain, and nothing runs while it is off (GitHub build; not in the App Store build)
- **Coucoudoro** — a work and rest timer in the notch: start, pause and stop from its card, lengths in Settings (#1055 by @PeachyCad)
- **Flow: one press starts hands-free** — a new setting: a short press of the dictation key starts hands-free, a hold stays push-to-talk (#1063 by @Brezinben, on Windows and Linux too)
- **Flow on your Claude plan** — with Claude's subscription switch on, clean-up, prompt mode and translation go through your own Claude Code, no API key (#971 by @NikitaBulichev)
- **Flow hears better on macOS 26** — the Mac's newer speech model when its languages are installed (#968 by @lovyestar); the history keeps what was heard beside the rewrite, with its own copy button (#952 by @lovyestar)
- **Mochi gets sleepy** after long hours with the agents, and fresh again after a break (#970 by @lovyestar)
- **Voice speed** — a Speed slider for Coucou's voice (#967 by @BilliamsFluster)
- **App Store build: a review, once in a while** — after a good moment (a few finished sessions on the Mac, a few decisions sent from the iPhone), never in the first days and once per version, Apple's own review request; macOS and iOS show it at most three times a year

Fixes:

- **Open terminal, ↗, Spotify and Music bring their app forward again on macOS 14+** (#678 by @orrrrli)
- **No approval card for Codex requests its own automatic reviewer handles** (#767 by @Danielweng0902)
- **The step ticker keeps moving after 20 steps** (#722 by @Arochell)
- **Claude plan gauge**: a stale session no longer moves the numbers back (#672), labels fit on one line in every language (#673), a shorter Russian reset label (#674), by @orrrrli
- **The finished card goes away when a new prompt comes** (#587 by @rollecode) and **the GitHub week strip is graded against its own week** (#611 by @rollecode)
- **Open terminal for external agents** such as Hermes reaches the right app (#991 by @liztim17); **T3 Code** is recognised as a terminal (#1030 by @rafahenrique-prime)
- **Mochi reads the memory pressure** as soon as he comes back on screen (#795 by @orrrrli)
- **iPhone link**: the relay is sturdier (#1035) and no longer retries a bad device token forever (#1036), by @hasnain-amir

## Windows 0.6.12 — 13 de novembro de 2026 *(fork playertwo1; avaliação preparada, ainda não publicada)*

- **Resultados locais de testes e builds** — mostra se `npm test` ou `cargo build` passaram no diretório da chamada. Os testes sintéticos passaram; o comportamento dos hooks com agentes reais aguarda avaliação do proprietário.

## Windows 0.6.6 — November 13, 2026 *(playertwo1 fork; evaluation release)*

- **Full-screen island behavior** — the island hides when a visible foreground app covers its monitor and reappears for a pending permission or question. Synthetic tests pass; games, video, Alt+Tab and physical monitor behavior remain under owner evaluation.

## Windows 0.6.5 — November 12, 2026 *(playertwo1 fork; evaluation release)*

- **Permission notifications** — when the island is hidden, a quiet Windows toast opens the matching permission card for review or denies only that request. Synthetic tests pass; real Windows toast activation remains under owner evaluation.

## Windows 0.6.4 — November 12, 2026 *(playertwo1 fork)*

- **Local Git pill** — see the active project's branch, changed files, local ahead/behind counts and a text diff; Coucou reads the repository without changing it

## Windows and Linux 0.6.3 — November 9, 2026 *(playertwo1 fork)*

- **OAuth status and terminal login for AI coding tools** — Settings → Chat shows whether Claude Code, Codex CLI and Gemini / Antigravity CLI are connected via OAuth, with their active account or auth mode and a direct button to start sign-in from your terminal
- **Google OAuth / Gemini API key switcher** — switch Gemini CLI and Antigravity between personal Google OAuth and API key in Settings → Chat with a single click

## Windows and Linux 0.6.2 — November 9, 2026 *(playertwo1 fork)*

- **Coucoudoro keeps your day** — each finished work phase is logged with the project you were on; the card shows today's focus per project, and after a phase asks for one line (type it or use the mic) that is kept with it. With the YouTube Music pill on, the music plays when work starts and pauses when rest does
- **Note an idea by voice** *(Ctrl+Alt+I)* — your voice alone, no call: speak, press again, and the note is saved with its date and time
- **Quiet while the Notetaker records** — Mochi listens along, and only requests for you (permissions, questions) still make a sound
- **Search your notes** — by word or by person, in titles, summaries, to-dos and what was said

## Windows and Linux 0.6.1 — November 9, 2026 *(playertwo1 fork)*

- **Coucoudoro timer** — a work and rest pill on the island, with its own card
- **Dictate in the chat and in New session** — a mic button beside the field starts Flow's hands-free dictation; a second click pastes
- **The island in a corner** *(Windows)* — Settings → Display → Position: the top centre, or any corner of the screen (the bottom ones sit above the taskbar)
- **YouTube Music pill** *(Windows)* — what plays, with play, pause, next and previous, read from the system media controls; install YouTube Music as an app from Chrome or Edge (a plain browser tab is not told apart from other videos)
- **New session shortcut** — Ctrl+Alt+L opens the New Claude Code session view
- **Updates come from this fork's GitHub releases**

## Windows and Linux 0.6.0 — Unreleased

- **Start a Claude Code session from the island** — the terminal tab in the island's header: pick the project (the folders your sessions ran in, or any folder), say what Claude should do, and your terminal opens there with Claude Code and your words. Windows Terminal or PowerShell on Windows; your own terminal on Linux. The prompt is never written into a command line
- **Drop a file on a session** — drag a file over the island and let go on one of the sessions listed on the right of the drop card: its window comes forward and the file's path lands in its prompt
- **Approve Antigravity commands from the island** *(optional)* — the Mac's setting comes to Windows and Linux: turn on Settings → Agents → Antigravity → **Approve commands from the notch**, and a shell command that none of your Antigravity rules covers waits for you on the approval card: **Allow**, **Deny**, or **Reply in terminal** for Antigravity's own prompt. Commands your rules allow or deny are left to Antigravity, and with no answer in 2 min, or Coucou closed, Antigravity asks in its terminal as before. Reinstall the Antigravity hooks once, then restart Antigravity: its command hook now waits up to 2 min
- **Relay settings for testers** — the *Away from home Wi-Fi* block in Settings → Android phone stays hidden until a relay is ready for everyone, but now shows when Coucou starts with `COUCOU_RELAY_SETTINGS=1` (or when a relay is already on), so the Android relay link can be tested; how in [docs/RELAY_DEPLOY.md](docs/RELAY_DEPLOY.md)
- **Approve OpenCode from the island** — OpenCode's permission requests get Allow and Deny on the island; with no click, OpenCode asks as usual (#442 by @ValentinoMartz)
- **A card answered in the terminal goes away** — allow or deny in the terminal (or Claude's app) and the island's card closes by itself (#740 by @arnavaggarwal-dev)
- **Flow: one press starts hands-free** (#1063 by @Brezinben)
- **Flow: hide the pill until you dictate** *(optional, off by default)* — Flow → Settings → **Hide the pill until I dictate**: the pill shows only while you dictate, record a call or get a message, and the dictation key still works (by @Rhytam23)
- **« OK Coucou » with a Brazilian or a Spanish accent** (#828 by @afpruivo, #791 by @alexisrja)
- **Cal.com bookings in detail** — month, day, then the booking (#1006 by @lazarevtill); **notes exported where you choose** *(Windows)* (#1007 by @lazarevtill)
- **WhatsApp's ↗ opens WhatsApp Desktop** at the open chat, else WhatsApp Web (#1070 by @Joshuabarradas234)
- **PDFs in the Google AI and OpenAI chats** — their text goes along; and the island leaves the drop card when a drag goes out (#1038 by @Ohualtex)
- **Open terminal selects the session's herdr pane** (#1062 by @Brezinben)
- **NixOS** — a Nix flake to build and run Coucou (#954 by @DurianTheWAV)

Fixes:

- **Less memory** from the windows nobody is looking at *(Windows)* (#1022 by @CODEX-cpp)
- **The island and its overlays stay off the taskbar and Alt+Tab** *(Windows)*, the upload bar moves with Mochi, and a background task's notification no longer shows as the session's prompt (#726, #731, #735 by @arnavaggarwal-dev)
- **Settings → General follows changes made from the island**, and a failed drop's note no longer reopens a folded island (#695, #696 by @mahach666)
- **Instant page switches in Settings** *(Linux)* (#906 by @RomainBrocheton)
- **The finished card goes away when a new prompt comes** (#587) and **the GitHub week strip is graded against its own week** (#611), by @rollecode

## Android 0.5.0 — November 13, 2026

- **Coucou for Android 0.5.0**, by @Rhytam23 (versionCode 5)
  - **A steadier link through your own relay** — the connection no longer drops after a quiet moment (from #554 by @rollecode), and the phone reconnects at once when the computer comes back instead of waiting on a dead connection (from #1041 by @lazarevtill). The relay settings are still hidden on Windows and Linux, so this is for testers for now (see Windows and Linux 0.6.0)
  - **Swipe the island up to put it away** — it goes back into the camera hole and stays there while the same thing goes on (the same agent working, the same request); anything new brings it back down. TalkBack has a *Dismiss the island* action for it
  - **Nothing is lost with the swipe** — a finish, an error, a usage limit or a question becomes a quiet notification, and a permission request keeps its own notification with Deny and Allow
  - **Hide the island in Do Not Disturb** *(optional, off by default)* — Settings → **Hide the island in Do Not Disturb**: while the phone is in Do Not Disturb, nothing drops from the top of the screen; requests still arrive as notifications, which Android handles by its own Do Not Disturb rules
  - **The island fits again** when the phone is rotated or the screen resolution or font size changes while it is open
  - **Six more languages** — German, Japanese, Korean, Traditional Chinese and Thai (from #1043 to #1047 by @Ohualtex) and Italian (from #974 by @roccordx); the app now has 16 translations

## Android 0.4.0 — November 3, 2026

- **The island sits in the middle again** when the screen resolution is set below the panel's (#900 by @pfTheTrial)
- **Coucou for Android 0.4.0** — works with a Mac as well as with Windows and Linux: pair it the same way (Settings → Android phone on the Mac, then scan the QR code). The app itself does not change for this; the Mac speaks the same link as the PC. Needs the Mac release that carries the Android phone link

## Windows and Linux 0.5.9 — November 3, 2026

- **The island never disappears** — once closed, a small island stays at the top of the screen, as on a Mac without a notch: Mochi in it (he blinks and looks around), or the time, the date, your Claude usage or what's playing (Settings → General → Closed island shows). Hovering it brings the compact island, and it always wakes up again
- **✕ folds the open island** — at the top right, as on the Mac, with the Mac's icons in the header; the Claude plan card fills its card again
- **Dictation keeps your language** — it no longer starts in English and switches mid-sentence when you speak right away
- **Your own dictation key** — Left Ctrl, Left Alt and Left Shift join the list, or record a shortcut of your own (Alt + Shift + F, F9…). On Windows its letter no longer reaches the app in front, and a held Alt or Win opens no menu
- **Silence while you speak** *(Windows)* — videos, music and calls go quiet while Coucou listens to you, then come back (Flow → Settings → Microphone)
- **The Coucou window comes alive on Windows** — the particles and the little Mochis of each page now show, on the deep black, and follow your voice while you dictate; thin scrollbars without arrows, one box for the settings search
- **A forgotten call stops by itself** — the Notetaker stops recording after 15 minutes with nobody speaking, or after 4 hours
- **Lighter on the processor** — the island no longer follows a cursor that is far from it, and the closed island polls nothing
- **Claude API models** — the model picker lists your account's models and keeps your choice (#1000 by @lazarevtill)
- **Flow keeps your edits** — a dictionary, snippet, style or history change that can't be saved says so and lets you retry (#1003 by @lazarevtill)

## 0.5.8 — October 31, 2026

Fixes by @Ohualtex.

- **Approval comes back after a question** — answering a question now brings back the approval that was waiting behind it (#993 by @Ohualtex, #851)
- **Questions stay put** — a new permission request or switching pills no longer sends a waiting question back to the terminal; opening the island shows it again (#994 by @Ohualtex, #852)
- **Desktop Mochi stays visible** — Mochi no longer disappears from the desktop when you switch apps (#992 by @Ohualtex, #921)
- **Dropped files no longer overwrite each other** — a second file with the same name is kept beside the first, and the copies Coucou keeps are cleaned up after 7 days (#986 by @Ohualtex, #856)
- **No misplaced Writing Tools button** — the island's text fields no longer show the macOS Writing Tools button near the notch (#997 by @Ohualtex, #936)

## Windows and Linux 0.5.8 — October 31, 2026

Fourteen fixes and features by @Ohualtex.

- **Permission requests wait their turn** — up to 5 requests now queue in the island instead of the second one going back to the terminal (#984 by @Ohualtex, #870)
- **Claude Desktop cards** *(Windows)* — permission requests and questions from Claude Desktop sessions are answered from the island (#441 by @Ohualtex, #328); **Claude Desktop pill on Linux**: Anthropic's Linux app gets its pill, and ↗ opens it (#975 by @Ohualtex, #941)
- **Plan usage in the compact island** — a new option shows your Claude plan percentage next to the agent dots; click it for the details (#979 by @Ohualtex, #889)
- **Alerts from every pill** — a new option: when another pill finishes or hits an error, the island shows it for a moment, then your pill comes back (#976 by @Ohualtex, #942)
- **Flow pill in a corner** — bottom-left and bottom-right join bottom, left and right in Flow settings, out of the way of a centred dock (#980 by @Ohualtex, #958)
- **"Open terminal" brings the window forward** *(Windows)* — Coucou raises the session's terminal or editor instead of falling back to VS Code (#704 by @Ohualtex, #604)
- **The dictation pill stays out of sight when dictation is off** *(Windows)* — it is parked off-screen at launch and draws nothing while hidden (#699 by @Ohualtex, #698, #711); the idle Flow pill lets clicks through until the pointer is on it (#981 by @Ohualtex, #929)
- **The island sits under a taskbar at the top** *(Windows)* — it starts below a top taskbar, on every display, instead of covering it (#989 by @Ohualtex, #956)
- **Uninstalling keeps your status line** *(Windows)* — the status line Coucou stands in for is saved outside the folder the uninstaller removes, and an existing copy is moved there at launch (#995 by @Ohualtex, #855)
- **Apps opened from Coucou keep your own display settings** *(Linux)* — browsers, editors and apps no longer inherit Coucou's GDK and GStreamer overrides (#977 by @Ohualtex, #859)
- **Gitea and Forgejo Actions CI** — the default branch's CI shows the latest Actions run when the instance reports no commit statuses (#988 by @Ohualtex, #891)
- **The sidebar follows the language** — changing the language now relabels the Coucou window's sidebar and the dictation status too (#705 by @Ohualtex)

## 0.5.7 — October 31, 2026

GitHub build: the App Store build is unchanged.

- **Mail in the notch** — the Mail pill searches every Apple Mail inbox from its magnifier: free words, `from:anne`, `subject:"May quote"`, and quick filters (All, Unread, Important, Today). Click a message to read it in the notch, which grows under the Mail card; Open, Reply (Mail's own window: nothing leaves from Coucou), Mark as read, Important, Junk, and in ⋯ Always important (VIP) or Always ignore this sender. The unread badge is just the number. Coucou no longer slows Mail down: it reads messages in small batches, never with whole-mailbox searches, and waits for Mail to settle after it opens
- **Mail sorted for you** — a Mail section in the Coucou window: Overview, Rules, Banned words, VIP. **Sort new messages automatically** (off by default) looks only at what arrives after you turn it on, each message once: VIPs are flagged, banned words (whole words) send to Junk, then the first rule that matches marks as important or read, sends to Junk or moves to a folder. A journal lists every action with its reason and **Undo**. Coucou never deletes a message
- **Your mail in the chat** — turn on **Mail** next to the model and the chat's AI sees your 40 newest messages and can answer with a plan: sort, reply drafts, sends, or a mail merge that gives each recipient their page of a PDF. The plan shows as a card; nothing happens before **Send me a test** or **Run**, which waits 5 seconds (Cancel). Works with every chat provider, key or subscription
- **Search the settings** — a field at the top of the Coucou window's sidebar finds any setting as you type, whatever the accents; a click opens the page, scrolls to the box and makes it glow. Enter opens the first result
- **Coucou in a corner of the screen** — Settings → General → Display → Position, or drag Mochi to a corner and let go: a magnet shows where he'll land. At rest, a small rounded tile with Mochi alone; hover it and the other pills come out one after the other. Open, Mochi sits in the corner with the other pills' Mochis on a quarter circle around him; click one and they swap places. Drop him at the top centre to bring him back to the notch

## Windows and Linux 0.5.7 — October 31, 2026

- **Mail with classic Outlook** *(Windows)* — the Mail pill reads the classic Outlook already open on your PC through its own COM objects: no sign-in, no app to register at Microsoft, no admin consent, and Coucou never starts Outlook. Search and filters, reading and actions, the Mail section with automatic sorting, rules, banned words, VIPs and a journal with Undo, and the chat's Mail switch with plans that run only after Run, as on the Mac. Outlook's scripts use unique temporary files that are always removed, and a script that hangs is stopped and reaped (#1004 by @Ohualtex). The new Outlook for Windows has no COM objects and Linux has no Outlook, so the pill is for classic Outlook only
- **Search the settings** — a field under the brand in the Coucou window's sidebar finds any setting as you type; Enter opens the first result, Esc clears it, and the box found glows (#1002 by @Ohualtex)

## 0.5.6 — October 30, 2026

- **Chat on your own AI subscription** — Settings → Chat → Your AI subscriptions: one switch per provider. On, the chat goes through the provider's official terminal tool, signed in with your own account: Claude Code (Claude plan), Antigravity CLI or Gemini CLI (Google AI plan), Codex CLI (ChatGPT plan), and two new choices in the chat, Cursor CLI and GitHub Copilot CLI. Off, the API key as before. Replaces 0.5.5's hidden rule (empty the key and Claude Code answers): each row says whether the tool is installed, how to install it and how to sign in, and the chat's model chip names the tool that answers. Every run is read-only (plan or ask modes, no shell, no edits), loads none of your hooks, MCP servers or extensions where the tool lets Coucou turn them off, saves no session, and searches the web for the chat only; a dropped file is read with no web. Coucou reads no credential. GitHub build: the App Store build is sandboxed and still needs a key
- **The tools are found where you installed them** — nvm, fnm, Volta, Bun, pnpm, Homebrew or the tools' own installers, and else through your login shell (a Claude Code installed with npm under nvm was not found before)
- **Korean** (#880 by @lovyestar) **and Japanese**: 16 languages

## Windows and Linux 0.5.6 — October 30, 2026

- **Chat on your own AI subscription** — the same switches as on the Mac in Settings → Chat (Claude Code, Antigravity CLI or Gemini CLI, Codex CLI, Cursor CLI, Copilot CLI), read-only runs, and the phone's chat takes the same path. Through npm's `.cmd` shims on Windows the prompt goes in on stdin. Without a key and with Claude's switch off, the chat asks for a key instead of answering through Claude Code anyway; Flow's clean-up and the notes of a call still use Claude Code when no key is saved
- **Korean** (#880 by @lovyestar) **and Japanese**: 14 languages

## 0.5.5 — October 29, 2026

- **Chat on your Claude plan, no API key** — with no Anthropic key saved, the chat is answered by your own Claude Code (`claude -p`), signed in with your account. Each run loads none of your settings or hooks, no MCP server, saves no session, and may only search the web or, with no web at all, read the file you dropped (copied alone into a folder of its own). GitHub build: the App Store build is sandboxed and still needs a key. Saving a key switches back to the API
- **Each session apart behind its pill** — two terminals or two VS Code windows stay one pill, but each session keeps its own name, steps and finish; a session waiting for you takes a place in the grid beside the pill, and the open card lists the sessions (#878 by @NikitaBulichev, #429)
- **Questions from several sessions wait side by side** instead of sending each other back to the terminal, and every waiting question reaches the iPhone (#877, #874 by @NikitaBulichev)
- **Sessions named after their title** — Claude Code's own title when you never used /rename, so two sessions in one repository no longer both read its folder (#876 by @NikitaBulichev)
- **Claude Code on a remote machine** — the relay runs on a Linux server reached over SSH, follows `COUCOU_SOCKET`, and counts VS Code Remote sessions as VS Code; setup in [docs/REMOTE.md](docs/REMOTE.md) (#875 by @NikitaBulichev)

## Windows and Linux 0.5.5 — October 29, 2026

- **Chat on your Claude plan, no API key** — with no Anthropic key saved, the chat, Flow's clean-up and the notes of a call run through your own Claude Code (`claude -p`), signed in with your account. Each run loads none of your settings or hooks, no MCP server, saves no session, and may only search the web or, with no web at all, read the file you dropped. « OK Coucou » still needs the key. Saving a key switches everything back to the API (#903 by @RomainBrocheton)

## 0.5.4 — October 29, 2026

Reliability: bugs reported by @romainb82 and others, fixed by the community.

- **The hook server never gives up** — one failed connection no longer stops Coucou from hearing Claude Code until the next launch (#872 by @seongj-un, #853)
- **Your own hooks are safe** — installing or removing Coucou's hooks only touches Coucou's own entries, never a hook of yours whose path mentions "coucou" (#944 by @rahul05ranjan, #854)
- **No crash without a microphone** (#950 by @gabbe-swe, #949)
- **"Hide after" is used** — the delay set in Settings now hides the compact island (#780 by @Ohualtex, #675)
- **Nothing drawn over the real notch while hidden** (#789 by @orrrrli); a third-party agent's finished card no longer says "Claude Code finished" (#865 by @Ohualtex, #593)
- **Service pills tell the truth** — n8n no longer replays an old run as new at launch, and keeps each run's real time (#948, #861); Stripe no longer adds different currencies together (#938, #860); GitHub counts the stars of all your repositories, past the first 100 (#939, #862); Kraken keeps tickers such as XTZ and ZRX whole (#926, #863). All by @Ohualtex
- **WhatsApp statuses aren't chats** — a contact's WhatsApp Status and channel posts no longer show up as a conversation in the WhatsApp pill (#901, same fix as #910)

## Windows and Linux 0.5.4 — October 29, 2026

Reliability: 25 community fixes, shared with the Mac where they apply.

- **The hook relay never gives up** — a failed pipe connection no longer stops Coucou from hearing Claude Code (#872 by @seongj-un, #853); the pipe no longer crashes under many connections (mio 1.2.4, #911 by @afpruivo)
- **Windows: an approval card goes once the terminal has taken over** (#890 by @afpruivo, #857); the hooks go where `CLAUDE_CONFIG_DIR` points (#810 by @afpruivo)
- **Settings saved at the same moment no longer collide** (#888 by @Ohualtex, #858)
- **The Flow pill's buttons take clicks** and the pill keeps its edge (#760 by @arnavaggarwal-dev, #759); on Linux its toolbar folds even when the leave event is lost (#946 by @dougkusanagi, #584)
- **Windows: the Settings window opens even when creating it at startup failed** (#807 by @afpruivo, #775); the last edit stays on the ticker after Claude Code finishes (#846 by @afpruivo, #840); the chat field keeps the focus after an answer (#931 by @ce017); no coloured bar under Mochi at 150 % scale (#867 by @PythonTilk)
- **WhatsApp groups show their names** instead of "Group <id>" (#907 by @arnavaggarwal-dev)
- **OpenCode 2 sessions finish properly in the island** (#808 by @afpruivo, #717)
- **Service pills tell the truth** — n8n, Stripe and GitHub, as on the Mac (#948, #938, #939 by @Ohualtex)
- **Linux: 24-bit microphones work for Flow and notes** (#785 by @eduardo-qts); on Arch, the desktop entry uses the portal's app id (#947 by @rahul05ranjan, #804); the build has no warnings left (#893 by @ZouaouiB)

## Windows and Linux 0.5.3 — October 22, 2026

WhatsApp comes to Windows and Linux, as on the Mac.

- **WhatsApp in the island** *(experimental)* — your incoming WhatsApp messages in a green pill, one row per conversation with initials, name, the last message and the unread count; photos, voice messages and documents show as a label. Click a conversation to read its last ten messages and reply: Enter sends, Shift+Enter starts a new line, Esc goes back. Mochi smiles at a new message. Groups stay quiet unless you're mentioned, chats you ignore never show, and read receipts go only when you open a conversation or reply. Off by default: Settings → Integrations → WhatsApp
- **Install WhatsApp in one click** — Coucou downloads GOWA, the open-source gateway, from its GitHub page, checks it against the SHA-256 GOWA publishes, starts it on this computer only and shows the QR code to scan; **Update** fetches GOWA's latest version, and your own GOWA or OpenWA goes under **Advanced**. Messages stay in memory, are never logged or saved, and are forgotten when Coucou quits. Use it on your own account only: WhatsApp may restrict accounts that abuse it
- **Statuses aren't chats** — a contact's WhatsApp Status and channel posts no longer show up as a conversation in the pill (#910 by @afpruivo, reported by @orphic07 in #901)
- **Mochi stays whole on another monitor** — moving the island or Mochi on the desktop to a screen with another scale no longer cuts him off or blurs him; the mini Mochis and the wardrobe follow too (#892 by @ZouaouiB, tested on two monitors by @afpruivo; fixes #344)

## Android 0.3.0 — October 22, 2026

- **Coucou for Android 0.3.0**, by @Rhytam23 — a bigger release (versionCode 3). It works with Coucou 0.5.0 or later on Windows and Linux; the weekly recap needs Coucou 0.5.2 on Windows or Linux.
  - **Clearer link** — Home names the likely cause when the computer is out of reach (computer closed, other network, phone link off); predictive back; the ongoing notification is updated only when its text changes.
  - **Permission requests** — choose the vibration (default, short, off) and whether a request wakes the screen (off by default). Allow still needs your fingerprint or screen lock, and approvals are never muted or hidden.
  - **Look** — a light theme (System, Light, Dark) and the phone's own colours on Android 12 and later; Reduce motion, TalkBack in words, large text and 48 dp touch targets.
  - **Nine more languages** — French, Spanish, Brazilian Portuguese, Simplified Chinese, Hindi, Bengali, Russian, Indonesian and Arabic (right to left), with a language picker.
  - **Quick actions** — launcher shortcuts (Chat, Recent decisions, Pair again), a Team widget, and Share to Coucou (the text lands in the chat box and is never sent).
  - **Weekly recap and history** — last week's counts on Home (optional, off by default, behind its own switch on the computer), search and export of recent decisions as text, and a per-agent mute for finished, failed and limit notices (requests and questions are never muted).
  - Fixes #629: the *Away from home Wi-Fi* section only shows when the pairing carries a relay (#682 by @Rhytam23)

## 0.5.3 — October 22, 2026

Mochi tells you a new version waits, and after the update he shows you what it brings.

- **Mochi turns blue when a new version waits** *(macOS, GitHub build)* — once you agreed to look for updates, a newer Coucou turns Mochi blue with a little up arrow whenever he has nothing else to tell you, in the notch and in the menu bar, and opening the notch shows **Update now** first (it is also the first line of the menu). Later hides it for a day. Approvals and questions always come first
- **What's new, after the update** — once Coucou updated itself, the notch shows what the new version brings (with an icon each, in your language), then *Your Coucou so far*: agent sessions, time with your agents, lines written, approvals from the notch, words dictated and time saved with Flow, calls transcribed. All of it is counted on your Mac and never leaves it
- **Buy Mochi a coffee** — Coucou stays free and open source; if it saves you time, the last step of What's new has a coffee for Mochi (Stripe, the same page as Coucou's website)

## Windows and Linux 0.5.2 — October 22, 2026

- **Mochi turns blue when a new version waits** — once you agreed to look for updates, a newer version turns Mochi blue with a little up arrow, in the island and in the tray, and opening the island shows **Update now** first. Later hides it for a day. Approvals and questions always come first
- **What's new, after the update** — the island shows once what the new version brings, then *Your Coucou so far* (counted on your computer, never sent) and **Buy Mochi a coffee**
- **GitLab and Gitea** — two new pills like GitHub's: open merge and pull requests, reviews asked of you, the default branch's CI and your activity, for gitlab.com or your own instance; tokens stay in the system's credential store (#831 by @Andrey89711, from #591 and #585)
- **Weekly recap on Coucou for Android** — Settings → Android phone → *Show my weekly recap on the phone*: last week's counts only, off by default (#682 by @Rhytam23)

## 0.5.2 — October 20, 2026

New versions now come to you: Mochi says it in the notch and one click installs it. Plus four new languages and a round of community work.

- **New version in the notch** *(macOS, GitHub build)* — Coucou asks once whether it may look at its releases on GitHub; then, a few times a day, Mochi tells you when a new Coucou is out: **Update now**, What's new, Later. The click downloads it from GitHub, checks it is Coucou at the announced version, signed with its developer's Developer ID and notarized by Apple, swaps the app and restarts. Also in the menu bar and in Settings → General → Updates (Check now). Nothing is checked before you say yes, and nothing about you is sent
- **Four new languages** — German and Turkish (by @Ohualtex), Thai (by @XBalanceZ) and Traditional Chinese (by @shawn-t516): 14 languages in Settings → General → Language
- **Homebrew** — `brew tap louis-cfm/coucou https://github.com/Louis-CFM/coucou`, then `brew install --cask coucou` (#340 by @espensgr)
- **Plan approval from the notch** — when Claude Code has a plan ready, the card offers the terminal's own choices: Auto mode, Manual, or Change plan, which brings the terminal forward to type the change (#703 by @orrrrli)
- **The pill's name** — a Claude Code session's pill is named after its `/rename` title, else the folder it started in (no longer the subfolder it moved into), and with several sessions it follows the one that is working (#761 by @orrrrli)
- **Quiet when you're watching** — a turn that ends while its terminal is in front only takes a badge: no sound, no reveal (#719 by @orrrrli)
- **Alerts from every pill** — Settings → General → Behavior → *Open for every pill's alerts*: another pill that finishes or fails opens the notch for a moment, then the pill you had comes back (#683, asked by @Arochell). Off by default
- **Claude Desktop chats** *(GitHub build, experimental)* — Mochi jumps when a regular chat reply is ready in the Claude app, while you're elsewhere (#686, idea by @GreGCerisier). Settings → Agents → Claude Desktop chats, off by default; it uses Accessibility and reads nothing of the chat
- **Antigravity questions** — when Antigravity asks you something, its pill says so with a sound (#709 by @Ohualtex, #690)
- **Conductor** — Claude Code sessions run from Conductor land on the Claude Code pill, and Open terminal brings Conductor forward (#793, asked by @victorlohezic)
- DeepSeek, Qwen and Moonshot chats work again: streaming sent the wrong key (#803 and #730 by @itgoodojo, fix from #667 by @pedrozampiroli)

## Windows and Linux 0.5.1 — October 20, 2026

- **New version in the island** — Coucou asks once whether it may look at its releases on GitHub, then tells you when a new one is out. On Windows, **Update now** downloads the installer that matches how you installed Coucou (setup.exe or MSI), checks its SHA-256 against the one GitHub publishes, installs it and comes back by itself; the portable exe and Linux get the release page. Settings → General → Updates and the tray menu too (#812, plan by @afpruivo)
- **German and Turkish** (by @Ohualtex): 12 languages
- **Optional clock** in the middle of the compact island, for the place a Mac has its notch: Settings → General → Show clock in the island (#788 by @eduardo-qts)
- **Antigravity questions** — the pill turns to a question with a sound and the island shows up (#709 by @Ohualtex)
- **Linux**: the Coucou window no longer keeps a core busy once closed, on KDE and other desktops whose webview doesn't report it hidden (#792, reported by @Michael-1103)
- The island's error view shows the real error and who stopped

## 0.5.1 — October 18, 2026

- **WhatsApp in one click** *(macOS, GitHub build)* — no more GitHub, zip or Terminal: Settings → Integrations → WhatsApp → **Install WhatsApp**. Coucou downloads GOWA, the open-source gateway, for your Mac (about 15 MB, once), checks it against the SHA-256 GOWA publishes, starts it, and shows the QR code to scan. It starts and stops with Coucou, and **Update** fetches GOWA's latest version. Your own gateway (GOWA by hand, OpenWA, another address) moves under **Advanced**
- GOWA started by Coucou no longer fetches its own web dashboard from GitHub at each start (Coucou is the interface)

## 0.5.0 — October 18, 2026

WhatsApp in the notch, Mochi who feels your Mac, a screen capture for Claude, and dictation that writes prompts or translates. All of it free and open source.

- **WhatsApp in the notch** *(macOS, GitHub build, experimental)* — your incoming WhatsApp messages in a new green pill, one row per conversation with initials, name, the last message and the unread count; photos, voice messages and documents show as a label. Click a conversation to see its last ten messages and reply: Return sends, Shift-Return starts a new line, Esc goes back. Mochi smiles at a new message (with a sound if sounds are on). Groups stay quiet unless you're mentioned, chats you ignore never show, and read receipts go only when you open a conversation or reply. It goes through an unofficial gateway that runs on your Mac ([GOWA](https://github.com/aldinokemal/go-whatsapp-web-multidevice), or [OpenWA](https://github.com/rmyndharis/OpenWA)), which Coucou can start and stop for you; scan its QR code right in Settings → Integrations → WhatsApp. Nothing leaves your Mac: messages stay in memory, are never logged or saved, and are forgotten when Coucou quits. Use it on your own account only: WhatsApp may restrict accounts that abuse it. Off by default; see [WhatsApp (experimental)](README.md#whatsapp-experimental)
- **Mochi feels your Mac** — under full processor load he panics (hops, trembling eyes, sweat), he flushes when the Mac is warm, puffs up when memory is short, gets heavy eyelids under 20 % battery and falls asleep under 10 %; plugging in wakes him. Point at Mochi to see why ("CPU 94 % · node, Google Chrome"). Read only while Mochi is on screen. Settings → General → Mochi and your Mac
- **Screen capture for Claude** *(macOS, GitHub build)* — ⌃⌥X: select part of the screen, Mochi swallows the image, then Paste (⌘V, or ⌃V in a terminal where Claude Code takes images), Copy, Annotate (arrows, boxes, pen) or Ask Claude. With a capture on the island, holding the Flow key pastes the image, then your words
- **Flow: prompt mode and translation** *(macOS, GitHub build)* — what you say can become a structured prompt for an agent (goal, context, steps, constraints), or be pasted in another language: about 70 languages and regional variants. One Claude call with your key; if it's late, your words are pasted as heard. Coucou → Flow → Settings
- **Notetaker** — the other person's voice coming back through your speakers is no longer written as yours, one voice is no longer split into two persons, and Claude fixes misheard words and keeps the names it learns for your next calls. Any line can be edited or given to another person
- **iPhone** — a request you open from a notification now says whether it expired or was already answered on your Mac
- The island's error view shows the real error and who stopped (Claude Code, an agent or n8n), with buttons that work; no false "your words are copied" after dictating into Electron apps; the Coucou window's sidebar is centred

## Windows and Linux 0.5.0 — October 15, 2026

Windows and Linux catch up with the Mac's 0.3.0 and 0.4.0: the Coucou window, Flow dictation, the Notetaker and « OK Coucou ». All of it free and open source.

- **Coucou, the app** — Coucou now has its own window and sits in the taskbar. On the left, **Flow** (Dictation, Notetaker, Statistics, Dictionary, Snippets, Styles, Settings), then **Notch** (General, Active pills, Agents, Chat, OK Coucou, Integrations, Android phone, Shortcuts): the settings you had, in the same place as on the Mac, with the little Mochis walking around each page. It opens when you launch Coucou yourself, not when it starts with your computer (Flow → Settings → App)
- **Flow dictation** — hold a key anywhere (right Ctrl by default, or right Alt, right Shift, Ctrl + Win / Ctrl + Super), speak, let go: your words are pasted where you type. Two quick taps keep it listening hands-free until the next tap; Esc cancels; the pill's toolbar pastes the last dictation again. Clipboard history managers leave the dictation out and the clipboard gets back what it held. Off by default. On Linux it works on X11 and on Wayland: there the desktop holds the key for Coucou through its shortcuts portal (Ctrl+Alt+V unless you pick others) and the first paste asks once to let Coucou type for you
- **Offline speech recognition, on your computer** — dictation, the Notetaker and « OK Coucou » run locally through [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx), on the CPU: accurate and offline. Nothing is downloaded until you click Download (checked against its SHA-256)
- **The pill** — the same see-through pill as on the Mac, at the bottom of the screen or on its left or right edge: hover it for the toolbar (dictate, record a call, open Coucou), Mochi and nine dots that follow your voice while you speak, messages in a bubble next to it
- **Your words, your way** — Dictionary, Snippets, Styles per app (an optional clean-up by Claude with your own key) and Statistics, as on the Mac. The history stays on your computer, kept as long as you choose
- **Notetaker** — click Record a call: Coucou records your microphone and what the computer plays (WASAPI loopback on Windows, the PulseAudio or PipeWire monitor on Linux; no bot joins the call), shows the words live, then writes the transcript person by person — you, Person 2, Person 3… which you can rename — with a summary, key points and to-dos by Claude with your key. Copy it as Markdown or export it. The audio is deleted once the transcript is written; tell the people in the call that you record
- **« OK Coucou »** — say it, then ask anything: add or swap pills, play, pause or search on Spotify, how much you made on Stripe today, what your agents are doing, the weather or the news (web search), open an app, prepare an email that opens in your mail app for you to send. Claude is the brain, with your own key; only the words after « OK Coucou » leave the computer, never audio. Coucou answers in the pill and out loud, with the system's voice or ElevenLabs with your key. Off by default: Notch → OK Coucou
- **Spotify on Windows** — the Spotify pill and card, read from the system media controls, and Mochi dances to it (#493 by @alexisrja)
- The island's size follows the webview's zoom, so it no longer comes up cut on scaled displays (#467 by @Ohualtex); pill labels leave room for Mochi (#522 by @Ohualtex); the Claude Desktop pill opens the Microsoft Store app through its link (#417 by @Ohualtex); the Claude Code pill has the same name everywhere (#409 by @Ohualtex); the OpenCode plugin works with OpenCode 2 (#530 by @Ohualtex)

## 0.4.0 — October 14, 2026

Coucou becomes a real app: a window in the Dock, dictation everywhere on the Mac, and notes of your calls. All of it free and open source.

- **Coucou, the app** *(macOS, GitHub build)* — Coucou now has its own window and sits in the Dock. Open it and everything is in one place: on the left, **Flow** (Dictation, Notetaker, Statistics, Dictionary, Snippets, Styles, Settings), then **Notch** (General, Active pills, Agents, Chat, Integrations, Voice, Shortcuts), the same settings as before. The window opens when you launch Coucou yourself, not when it starts with your Mac; ⌘, opens the settings, and the Dock icon can be turned off in Settings → App. Each page has its own colour and a band of little Mochis that walk around, wave, hop and react when you poke them, over a deep black with particles that drift away from the pointer
- **Flow dictation** *(macOS, GitHub build)* — hold a key anywhere on the Mac (right ⌥ by default, or fn, right ⌘ or right ⌃), speak, let go: your words are pasted where you type, like Wispr Flow. Two quick taps keep it listening hands-free until the next tap; Esc cancels; ⌃⌘V pastes the last dictation again. ⌘V follows your keyboard layout, clipboard managers leave the dictation out, and the clipboard gets back what it held. When no text field has the focus, the words are kept on the clipboard and a message says so. Off by default; it needs the Accessibility permission to see the key and paste
- **The pill** — a small see-through pill rests at the bottom of the screen while Flow dictation is on. Hover it and it opens into a toolbar: Mochi, dictate hands-free, record a call, open the Coucou window, each with its tip. When you speak, Mochi and nine dots rise and fall with the low and high notes of your voice. Put it at the bottom, on the left or on the right of the screen: on the sides it stands up and everything in it is stacked. Messages (a dictation kept on the clipboard, a microphone that is off) show in a bubble next to it, with a button to act
- **Your words, your way** — **Dictionary**: names Coucou always spells right, and replacements (« cloud code » → « Claude Code »). **Snippets**: say a short phrase, the whole text is pasted, untouched. **Styles**: an optional clean-up by Claude with your own key (no « um », no repeats, your corrections applied), as said, natural or polished, per app. **Statistics**: words, time saved, speed, words per day and the apps you dictate in. Your history stays on your Mac, kept as long as you choose
- **Offline dictation** *(macOS, GitHub build)* — dictation runs locally on your Mac using the Mac's own speech recognition.
- **Notetaker** *(macOS, GitHub build)* — click Record a call: Coucou records your microphone and what the Mac plays (no bot joins the call), shows the words live, then writes the transcript person by person — you, Person 2, Person 3… which you can rename — with a summary, key points and the to-dos, by Claude with your key or by Apple Intelligence on your Mac. Copy it as Markdown or export it. The pill turns red with the time and a button to stop. Notes stay on your Mac and the audio is deleted once the transcript is written; tell the people in the call that you record

## Android 0.2.0 — October 13, 2026

- **Home-screen widgets** — nine to pick from, each with a real preview in the widget picker: Mochi at a glance, Mochi's mood, Approvals waiting, Finished today, Plan usage, a one-line status with four buttons, all your agents, Mochi big (Mochi, plan usage and six buttons), and the agents summary, now on the same card. The colour follows your most urgent agent: orange when something waits for you, blue while it works, green when it's done, grey when the computer isn't there. Plan usage has its own colours (teal, yellow from 75 %, red from 90 %, with the time it resets). Read-only: the buttons only open a screen of the app, and a request is always decided in the app, behind your fingerprint. No background refresh: they redraw when something changes, plus once at midnight so Finished today starts again at zero, and that count stays on the phone (#620 by @Rhytam23)
- Working notes that were not meant to ship are gone from `android/` (#618 by @Rhytam23)

## Android 0.1.0 — October 11, 2026

- **Coucou for Android**, by @Rhytam23 — your agents, Allow and Deny with your fingerprint or screen lock (even on a locked phone), answers to Claude's questions, chat through the computer's own keys, plan usage and services, an optional island over other apps, a widget, a quick-settings tile and an ongoing notification. It pairs with Coucou 0.4.0 or later on Windows or Linux. Android 11 or later, English only; a signed APK on the [release page](https://github.com/Louis-CFM/coucou/releases/tag/android-v0.1.0) (#501 by @Rhytam23)

## Windows and Linux 0.4.0 — October 11, 2026

- **Your Android phone** — Settings → Android phone: the link for [Coucou for Android](android/README.md), an opt-in server on your local network, off by default (nothing listens until you turn it on), paired with a QR code and a pinned certificate. "Pair again" disconnects every phone, a command too long to show in full can only be allowed on the computer, and each extra (session details, answers, chat through your own keys, file changes, plan usage, services) has its own switch (#500 by @Rhytam23)
- **Plan usage**: Settings and the README say that the Claude gauge needs the Claude Code command-line tool, not the Claude desktop app (#479 by @Rhytam23)
- Newer versions of the GitHub actions in the build workflows (#499 by @Rhytam23)

## 0.3.0 — October 11, 2026

- **« OK Coucou »: talk to Mochi** *(macOS, GitHub build)* — say « OK Coucou » and ask anything, in English or French. Claude is Coucou's brain, with your own Anthropic API key: add or swap pills, play music, ask how much you made on Stripe today, your GitHub stars, your Vercel deploys, what your agents are doing, search the web, open an app. It keeps the thread, asks back when something is missing, and listens again for your answer. Speech recognition runs on your Mac; your words and the data Coucou reads to answer go to Anthropic, never audio. Turn it on in Settings → Voice
- **Emails by voice** — « send an email to Enzo to tell him the image is ready »: Coucou finds the address in your contacts, writes the email, opens it in the notch, and you drop an attachment on the notch if you want one. Nothing is sent until you click Send
- **Mochi lives the conversation** — he listens (his eyes follow your voice), thinks, talks back, and winks when he's done. The answer shows under the notch: click it to read it in full. You can open the island while he talks
- **His voice** — the Mac's voices with Woman / Man and pitch, the best installed voice picked automatically (Premium voices recommended), or ElevenLabs with your own key
- **Smoother and lighter** — animations at the display's full rate, a hidden island that really rests, and less background work everywhere (pollers, logs, Mochi on the desktop)

## Windows and Linux 0.3.0 — October 9, 2026

The first Linux release since 0.1.1, so on Linux it also brings everything in Windows and Linux 0.2.0 below.

- **Open on hover**: the island opens when the pointer reaches it and folds again shortly after it leaves; a click inside keeps it open — Settings → General, off by default
- **Your own sounds**: put a file named like one of Mochi's sounds (`finish.wav`, `approval.mp3`, `greet.m4a`…) in the sounds folder to replace it — Settings → General → Open sounds folder, Reload sounds
- **A colour of your own for each Mochi**: click a pill's colour dot in Settings (#320 by @shakibbinkabir)
- **Mochi to the desktop from the keyboard**: `Ctrl+Alt+D` sends him out and brings him home, like ⌃⌥D on the Mac
- **Keyboard in the open island**: `Ctrl+↑` / `Ctrl+↓` move through the GitHub lists and `Ctrl+O` opens the row; `Ctrl+E` opens the latest diff
- **Spotify pill** *(Linux)*: the track, play/pause and next on the pill; the cover, progress with seek, shuffle, repeat and volume on the card, read from Spotify over MPRIS — and Mochi dances to it, in the island and on the desktop
- **Global shortcuts on Wayland** *(Linux)*: registered with the desktop through the GlobalShortcuts portal (KDE Plasma 6, GNOME 48+, Hyprland, COSMIC…); where there is none, the commands to bind by hand stay in Settings → Shortcuts
- **Open terminal brings the terminal forward** *(Linux)*: on X11 and KDE Plasma (Wayland too), and the right tab in kitty; GNOME on Wayland still opens the folder in VS Code
- Antigravity runs its tools again: Coucou answers "ask", so Antigravity keeps its own prompt and nothing is allowed on its own (#317 by @kobaltgit)

## Windows and Linux 0.2.0 — October 8, 2026

The Windows and Linux app catches up with the Mac, from 0.1.1 to 0.2.1 — everything except Apple Music and the iPhone, which depend on macOS and iCloud.

- **Agents**: Codex, GitHub Copilot CLI and Muse Code sessions with Allow / Deny in the island; Gemini CLI, Antigravity, Cursor Agent, OpenCode, Amp and Hermes sessions on their own pills; Claude Code sessions from the Claude app on Windows. Install them all from Settings → Agents, which shows the diff and takes a dated backup before writing — one hardened writer for every agent's config (#278 by @Totopo27, #298 by @kobaltgit, #231 by @BeyondBirthday07)
- **Questions**: answer Claude Code's multiple-choice questions from the island; answers are checked against the questions asked, and a question answered in the terminal takes the card down (#216 by @PythonTilk)
- **The permission card** comes up for every agent, brings its pill forward, can be folded without answering, and never decides on its own
- **Chat**: Anthropic, Google AI, OpenAI and OpenRouter, switchable by clicking the model name; local models through Ollama, LM Studio or any OpenAI-compatible server, streamed, thinking hidden; Markdown answers with a copy button; full answers; your first name in the greeting; `COUCOU_ANTHROPIC_BASE_URL` for a gateway, https only (#161 by @4rchila, #166 by @AlphaIsYour, #173 by @AinzDerErste, #206 by @Totopo27)
- **Plan usage**: Claude's 5-hour and weekly limits and Codex's, in the island header (#171 by @AinzDerErste)
- **Live diff**: each file Claude edits shows in the ticker with its +N −M, and a click opens the diff; the finished card shows Claude's final message
- **GitHub**: your pull requests with their CI, reviews waiting for you, the CI of your default branches, alerts when CI turns red or green, and your contribution grid
- **Mochi**: the wardrobe and seasonal outfits, the new greeting and its sound, and Mochi on the desktop (Windows, X11 and layer-shell compositors)
- **Keyboard shortcuts** from anywhere, changeable in Settings → Shortcuts; the defaults never type an AltGr character on French, German, Spanish, Italian or Portuguese keyboards
- **Weekly recap** on Monday mornings, shareable as an image; history stays on your computer
- **Pills**: declare the tools you use and pick your main one; hook-based pills no longer ask for a key; "Open terminal" brings the session's own window forward on Windows
- **10 languages**: English, 中文, हिन्दी, Español, العربية, Français, বাংলা, Português (Brasil), Русский, Bahasa Indonesia — Settings → General → Language (#228; picker from #226 by @alexisrja)
- **File drop** works from every Explorer view, and Cancel works (#240 by @KauaDc, #126); only files a real drop delivered can be read
- **Linux**: auto-close on KDE/Wayland and GNOME (#160 by @4rchila, #136), the island at the top on GNOME (#149 by @betodoescher), pinned to its display on Hyprland and Sway with a display picker (#227 by @chuxclay), GNOME large text no longer cuts the island (#122), an Arch Linux PKGBUILD (#299 by @FabioLukas123, #230)
- The step ticker no longer stops at a session's 20th step (#265 by @PythonTilk), ticker steps keep their own line (from #203 by @shakibbinkabir), `tauri dev` no longer crashes on EBUSY (#202 by @Andrev-91)

## 0.2.3 — October 8, 2026

- **Terminal sessions**: Claude Code sessions started in Warp, Terminal, iTerm, Ghostty, cmux or Orca show in the notch, and "Open terminal" brings back the app the session runs in. Answering their questions and permissions from the notch is opt-in — Settings → Agents (#282 by @guerraOrzc, #238 by @mateuslamaral)
- **Spotify pill**: what's playing in Spotify, with play/pause and skip (#246 by @JhoanG956)
- **A colour of your own for each Mochi**: click a pill's colour dot in Settings → Active pills (#320 by @shakibbinkabir)
- **Dictate in the chat** *(GitHub build)*: click the mic and talk in any of your languages — Coucou listens in your Mac's languages and keyboard layouts and keeps the one you spoke; right-click the mic to pick a language. On-device when the Mac supports it (#116 by @xynlaze234)
- **Open on hover**: the island opens when the pointer reaches the notch and closes when it leaves — Settings → General → Behavior, off by default (asked by felix11zx)
- **Your own sounds**: drop a file named after one of Mochi's sounds in the sounds folder to replace it — Settings → General → Sound (#116)
- Antigravity runs its tools again: Coucou answers "ask", so Antigravity keeps its own prompt and nothing is allowed on its own (#317 by @kobaltgit)

## 0.2.2 — October 8, 2026

- **Choose Mochi's screen**: the screen with the notch, the main screen, a specific display, or "Follow the mouse" — Settings → General → Display. The island moves right away and finds its place again when screens are plugged in or out; Mochi's gaze is right on any display arrangement (#236 by @steeven-th)
- **Claude Desktop pill**: Claude Code sessions started from the Claude app's Code tab get their own pill instead of being ignored; their permission prompts stay in the Claude app (#191 by @samuelmtz2000)
- **Codex plan usage**: a Codex pill next to the Claude one shows your Codex limits and free resets, read from the Codex CLI — Settings → Agents → Plan usage *(GitHub build)* (#244 by @Ace3Z)
- **Questions** show in full, with each option's description (#249 by @Mehdi-fsn)
- A pending permission can be folded away with Escape in the notch or the toggle shortcut, without answering it; Escape typed in another app never hides it (#290 by @jhannesreimann)
- Pills that run on hooks (Claude Code, Cursor, Codex, Gemini CLI, Antigravity, Copilot CLI, Muse Code, OpenCode, Amp, Hermes) say whether their hooks are installed instead of asking for a key (#183 by @TheodoreRiant)
- The chat keeps Claude's whole answer — web-search answers were cut after the first block (#67 by @RAMZI0TO99)
- `~/.claude/settings.json` is never rewritten from scratch when it can't be read, the backup must succeed before anything is written, and nothing is written if the file changed since the preview (#243 by @Fabian-2026)
- The auto-close delay set in Settings is respected (#25 by @Kamasoutra); reopening Coucou brings the island back (#270 by @AndersonPGS)
- Fixed a crash an hour after a file edit (#286 by @i87ce)
- Lighter when hidden: the island checks the pointer 8 times a second instead of 60 while it is hidden and the pointer is away from it

## 0.2.1 — October 7, 2026

- **Hermes Agent** (Nous Research, open-source): sessions appear in the notch — live tool steps, the final response when done, and the platform (Telegram, Discord…) when running via the gateway. Install from Settings → Agents → Hermes: it writes a small Python plugin to `~/.hermes/plugins/coucou/` and enables it in `~/.hermes/config.yaml`, with the same preview, backup and confirmation flow as other agents *(macOS, GitHub build)* (#288)
- Hermes approval requests show a "⏳ Approval pending in Hermes" step in the notch. Approving directly from the notch isn't supported yet — current Hermes versions (0.15.x) don't expose the transport API. The Approvals toggle in Settings will activate automatically once Hermes adds it (#288)
- Coucou never blocks Hermes: if the app is closed or unreachable, Hermes continues normally and handles approvals itself (#288)

## 0.2.0 — October 6, 2026

- GitHub Copilot CLI and Muse Code sessions show up in the notch: see every step live and approve or deny permissions right from the island. Install from Settings → Agents → Copilot CLI / Muse Code, which shows what will change in your config and backs it up before writing *(GitHub build)* (#263)
- OpenCode sessions appear in the notch via a small JavaScript plugin: install it from Settings → Agents → OpenCode. Same installer flow — preview, backup, confirm. OpenCode never blocks on the plugin (fire-and-forget), so Coucou never slows it down *(macOS, GitHub build)* (#263)
- Amp sessions appear in the notch the same way, via a TypeScript plugin: Settings → Agents → Amp *(macOS, GitHub build)* (#263)
- Weekly recap: on Monday morning, the first time an agent starts working or your Mac wakes, Coucou shows a card for the past week — time spent, sessions, files and lines changed, commands run, permissions and questions, plus your top agent, top project, busiest day and longest session. Open it any time from the menu bar with "Weekly recap" (#264)
- Share your week as a 1080 × 1920 image with Mochi: copy it, save it or share it from the notch. A privacy toggle lets you hide project names before sharing (#264)
- Everything stays on your Mac: the recap reads from a local history file (12-week rolling window) that never leaves your machine. Clear it any time in Settings → General → Weekly recap (#264)
- Coucou now speaks English, 中文, हिन्दी, Español, العربية, Français, বাংলা, Português, Русский and Bahasa Indonesia. Pick your language in Settings → General → Language, independent of your system locale. Translations welcome — open a pull request (#268)

## 0.1.9 — October 6, 2026

- Services up close on the iPhone: tap a service and your Mac fetches live data from its API — Vercel, GitHub, Stripe, Resend, Cal.com, n8n and Notion. The keys never leave the Mac; the detail is written to your iCloud encrypted (#251)
- Act from the iPhone: Vercel (redeploy, promote to production, cancel a build), GitHub (re-run failed jobs, approve, squash and merge), n8n (activate, deactivate, retry a failed run). Each action runs only if it was offered on an item in the last detail the Mac published for that service, is used once, and must be less than 5 minutes old. Nothing that moves money or sends an email (#251)
- The Live Activity starts 20 seconds after the Mac locks, not immediately, so a quick lock and unlock doesn't spend one of iOS's hourly starts. It starts right away when an agent is waiting for a permission or has a question (#251)
- After unlocking, the Live Activity waits 30 seconds before ending, in case the Mac locks again — useful on a laptop that goes to sleep the moment you put it down (#251)
- If the iPhone has no update token yet (iOS held back the start), and an approval or question is waiting, the Mac starts the activity again once for that specific request (#251)
- Cal.com upcoming bookings work again: the API v2 expects `afterStart` / `beforeEnd`, not `start` / `end`, so the bookings page was empty (#251)

## 0.1.8 — October 5, 2026

- Coucou on iPhone: turn on Settings → General → iPhone (off by default) and your agent sessions show up live in the Coucou iPhone app and its widgets, through your own private iCloud. Project names, commands and questions are encrypted with your iCloud keys; turning it off deletes them (#209, #211, #212, #213)
- Allow or deny a permission from the iPhone: a notification with the command, Deny right from it, Allow behind Face ID. Your Mac only applies a decision meant for the exact request it is waiting on, and the request expires after 2 minutes. The iPhone keeps a history of your decisions (#220)
- Lock your Mac while an agent works and Mochi moves to your iPhone's Lock Screen and Dynamic Island, then comes back to the notch when you unlock. Turn it on under Settings → General → iPhone. It goes through a small relay that only sees the agent's name and state (#221)
- Mochi, the pills and the diff engine now live in a shared package used by both apps; nothing changes in the notch (#210)
- The iPhone sees more of what your Mac sees: every service Mochi (GitHub, Stripe, Vercel, Resend, Cal.com, n8n, Notion) with its latest items, and the last turn of each session with its commands and diffs, all encrypted with your iCloud keys. No API key ever leaves the Mac (#224)
- Send the next instruction to Claude Code from the iPhone (GitHub build, off by default): your Mac picks it up within 15 seconds and continues the session in its own folder (#224)
- Answer Claude's questions from the iPhone: your Mac applies an answer only if it matches the question still waiting (#241)
- The Live Activity counts the time since Mochi left, and shows Allow and Deny while a command waits for you (#232, #241)
- A new coucou sound for Mochi's greeting (#241)

## 0.1.7 — October 4, 2026

- Keyboard shortcuts from anywhere: ⌃⌥Space opens the chat, ⌃⌥A jumps to a waiting permission or question, ⌃⌥T brings your terminal forward, ⌃⌥] and ⌃⌥[ switch pills, ⌃⌥M mutes Mochi, ⌃⌥D sends him to the desktop and back, ⌃⌥G opens the wardrobe, and ⌃⌥W attaches the front window to the chat (GitHub build) (#205)
- In the open island: ⌘← ⌘→ and ⌘1–9 switch pills, ⌘↑ ⌘↓ and ⌘O move through a card's list, ⌘E opens the diff, ⌘↩ sends, ⌘K starts a new chat, ⌘P pins the island (#205)
- Every global shortcut can be changed or turned off in Settings → Shortcuts, which also flags combinations another app already uses. They need no Accessibility permission (#205)
- ⌘⇧N now opens and closes the island (#205)

## 0.1.6 — October 4, 2026

- Mochi on the desktop: drag him out of the notch and drop him anywhere on your desktop. He hangs out there, follows your cursor with his eyes, wears his outfit and dances to your music (#198)
- When Claude needs you, he flies back to the notch with the permission or the question, then returns to his spot once you answer. He does a happy jump when a task finishes (#198)
- Click him to poke him, right-click for the wardrobe, drop him on a window to attach it to the chat (GitHub build), and drop him on the notch or double-click him to bring him home (#198)
- He falls asleep when nothing is going on, and remembers his spot between launches (#198)

## 0.1.5 — October 4, 2026

- Dress Mochi up: right-click him to open the wardrobe and pick a party hat, beanie, crown, witch hat, Santa hat, bunny ears, bow, sunglasses, round glasses, scarf or pumpkin, all drawn in code (#195)
- Auto mode dresses Mochi for the seasons on his own (#195)
- Outfits follow his head in 3D, glasses stay on his eyes, soft parts react when you tap or move him, and outfits come and go with a transition. Only the main Mochi wears them (#195)
- A new launch greeting: Mochi drops into the island, bounces, slides to the side and waves hello with a quick little hand, then comes back, with a new soft whisper of a sound (#196)
- Mochi's body is no longer clipped at two corners during the greeting (#196)

## 0.1.4 — October 3, 2026

- See what Claude is editing, live: each file edit shows up in the session ticker with its +N −M lines, and a click opens the diff right in the notch (#177)
- When Claude finishes, the session card shows its final message instead of the last step, without the shimmer (#177, #179)
- GitHub pill: your open pull requests with their CI status, the pull requests waiting for your review, and the CI of the default branch of your recent repos. Click a row for the list, then an item to open it on github.com (#181)
- GitHub alerts: a badge and a sound when the CI of one of your pull requests turns red or green, when a default branch breaks, or when someone requests your review. Fast CI runs are caught too, and the card refreshes when you open it (#181, #185)
- Your GitHub contribution grid: the last 7 days in the GitHub card header, click it for the past 23 weeks, and click a day for its count (#187)
- The GitHub token needs read access to pull requests and CI: a classic token with the repo scope, or a fine-grained token with read access to Pull requests, Commit statuses and Actions (#181)
- The finished view no longer overflows the card (#179)

## 0.1.3 — October 3, 2026

- Answer Claude's questions from the notch: when Claude Code asks a multiple-choice question, pick an option or type your own answer right in the island, and Reply in terminal hands it back. Update your hooks in Settings to turn it on (#165) — thanks @Vega8991 for the idea (#94)
- Claude plan usage (GitHub build): turn on Settings → Agents → Plan usage to see your 5-hour and weekly limits in a small pill in the notch header, and click it for the details and reset times. Pro and Max plans; your current status line keeps working (#159)
- Chat with local models through Ollama or LM Studio, no API key needed: connect them in Settings → Chat → Local models. Answers stream in, and thinking blocks stay hidden (#156)
- Markdown in chat answers: bold, lists, headings, quotes, and code blocks with a copy button. Links open only when they are web links (#156)
- Apple Music (GitHub build): see what is playing in the notch, play, pause and skip on hover, and Mochi dances along (#144, #153)
- Settings are now organized in a sidebar (#153)
- The chat greets you by your own first name (#154)

## 0.1.2 — October 2, 2026

- Codex support (GitHub build): sessions show up live on the Codex pill, and permission requests get Allow and Deny in the notch. Install from Settings → Codex Hooks, then trust the hooks once with /hooks in Codex (#130) — thanks @lacatu5
- Cursor: Claude Code started in Cursor's terminal shows up on the Cursor pill, and you can answer its permission requests from the notch (#120).
- Pick your main coding tool in Settings → Active pills: VS Code, Cursor, Codex or Antigravity (Codex and Antigravity: GitHub build). It stays on and no longer takes one of the 4 slots (#120).
- The permission card stays in the notch until you answer it: the mouse no longer folds it, and reopening the island shows the request again (#117).
- The permission card also shows when the island is already open, and the pill you were on comes back once you answer (#120).

## 0.1.1 — October 2, 2026

- Declare the tools you use in Settings: Gemini CLI, Antigravity, Anthropic, Google AI and OpenAI pills join the existing ones (Cursor and Codex pills are coming soon), and you pick the main pill.
- Chat now supports Google AI (Gemini) and OpenAI in addition to Anthropic; switch provider and model by clicking the model name in the chat view, on macOS.
- Linux version: the Tauri app now builds for Linux too (AppImage, .deb, .rpm), with the island as a layer-shell overlay on Wayland and Claude Code hooks over a private Unix socket (#21) — thanks @Davy133
- Compact island on screens without a notch (#22) — thanks @Kamasoutra
- Only web links (http/https) open from the notch; other kinds of links from Claude or integrations are ignored (#16) — thanks @Cris1670
- Hook socket limited to your own user account, with size and time limits; logs no longer keep commands, n8n data or full URLs, and stay under 1 MB (#16) — thanks @Cris1670 and @Vignesh-Thangamariappan
- The island always reopens after folding, and Settings opens below it, resizable — thanks @rouderz
- Choose the Claude model for the chat in Settings; the list comes from your Anthropic account, and Claude Sonnet 4.6 stays the default — thanks @rouderz
- Windows build artifacts are now downloadable from a manual CI run — thanks @MysJofR
- Any agent can talk to Mochi: tag a hook payload with `coucou_agent` (e.g. `nb-hook --agent my-agent`) and it gets its own pill in the island (#7, #9) — thanks @lacatu5
- Gemini CLI and Antigravity (agy) hook support on macOS: install from Settings and their sessions show up in the island — thanks @corefusiion

## 0.1.0 — September 27, 2026

- First release: Mochi lives in your notch, breathing, blinking, with eyes that follow your cursor
- Claude Code sessions: live steps, approve permissions, answer questions, jump to the terminal
- Chat with Claude from the notch
- Drop a file on the notch to ask a question about it or send it by email
- Drag Mochi onto any window to attach it as context
- Integrations: Stripe, n8n, GitHub, Vercel, Resend, Notion, Cal.com
- 28 handcrafted sounds
- Hides when idle, peeks out when you hover
