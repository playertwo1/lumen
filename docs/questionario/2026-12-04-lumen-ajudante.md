# Lumen ajudante — nova fase (WhatsApp pessoal, rotinas, autonomia)
Status: concluído, confirmado pelo dono em 2026-12-05 · Início: 2026-12-04 · Sessões: 2026-12-04, 2026-12-05
Objetivo: uma nova fase no roadmap do Lumen que o transforma num ajudante pessoal que toma a iniciativa. A primeira entrega é um assistente das mensagens (WhatsApp pessoal e e-mail juntos) que lê, resume, lembra, cobra, limpa a caixa e sugere o que o dono nem pensaria (D28); inspirado no que foi estudado (Grok Bot, Dots, Claude Duet, Muse, OpenBot, Rakazo, OpenMausBot, Comma e o upstream Coucou).
Por quê: "uso mais o WhatsApp no dia a dia, quero que leia minhas conversas, me ajude a organizar, fazer resumos, planejar, conversar com clientes como fazemos com o Orbit hoje, só que esse é o meu pessoal". E, do pedido inicial: "quero tornar ele como um grande ajudante meu aqui". E, depois do pré-mortem: "não pode ser só uma ferramenta reativa, mas pró-ativa".
Sucesso: depois da etapa 2 da D33 (assistente de mensagens + chat próprio), numa semana de uso real, o dono aprova rascunhos e age em avisos quase todo dia (D26).
Fora de escopo: computador na nuvem ou servidor 24 h (D19); mensagem a outras pessoas sem clique (D3); Autônomo fora dos repositórios ligados e qualquer merge, push na main, aprovação de PR ou fechar issue (D7); turno da noite (D8); grupos não ligados (D12); M3 Obsidian, M7 Android, LiteLLM e Langfuse (D6); placa ESP32 L9–L11 (D18); aprender tarefa por demonstração e compras.
Combinado: umas 20 a 25 perguntas, talvez em duas sessões · ritmo normal · o dono aceita rever decisões antigas (canais externos, agendamento, proatividade, "nada enviado sozinho")

## Contexto
- O Lumen já lê WhatsApp na ilha por GOWA, OpenWA ou pela ponte do Orbit; o envio é recusado de propósito e as mensagens ficam só em memória — fonte: `docs/superpowers/specs/2026-11-17-l8-6-ponte-orbit.md`
- A ponte do Orbit é o projeto local `whatsapp-pj-mcp` (Go + whatsmeow, derivado de `adelaidasofia/whatsapp-mcp`, MIT), com Approval Gate: `send_message` e `send_reply_quote` só criam rascunho, o envio exige aprovação humana numa Approval UI — fonte: README do projeto local `whatsapp-pj-mcp`
- O Orbit PJ é um CRM local-first (Deno + SQLite, painel web, MCP com 32 ferramentas, app Android) com fila por SLA, sugestão de resposta "sem envio automático" e caixa única de revisão de IA — fonte: README do projeto local `orbit-pj`
- Todas as vias de WhatsApp usadas (whatsmeow, GOWA, OpenWA) são não oficiais (aparelho vinculado). A via oficial (WhatsApp Business Cloud API) exige número comercial registrado na API — fonte: conhecimento geral, não verificado nesta sessão
- O upstream Coucou usa o chat "Mensagem para você mesmo" como canal dos Mochis: `/start <código>`, escolhas numeradas, frases como "pausa até segunda"; só lê mensagens do próprio dono nesse chat — fonte: `upstream/main:docs/INTEGRATIONS.md` (commit `5434c4a2`)
- Regras atuais que esta fase pode rever: "Nada enviado sozinho", "IA propõe, usuário confirma", "Conteúdo do trabalho: dados de clientes não entram", agendamento por cron e canais externos excluídos em 2026-11-09 — fonte: `AGENTS.md`, `docs/roadmap/parqueado.md`
- Decisões anteriores das fases M: celular aprova tudo, risco alto com biometria (D8, D9); cérebro por assinatura/CLI, sem chave paga (D3) — fonte: `docs/questionario/2026-11-09-mochi-assistant-roadmap.md`
- Estudos que alimentam a fase: caixa única de decisões (Duet, OpenBot 01), resumo do dia e rotinas com gatilho, data de fim, histórico e expiração (Duet, Rakazo, OpenBot), vigias sem modelo que acordam o assistente (Comma), delegar ao Claude Code/Codex com as ferramentas do Lumen por MCP (Dots, OpenMausBot), computer use por acessibilidade sem tomar o mouse (OpenMausBot), nível Autônomo (upstream 0.9.0) — fonte: estudos desta conversa, 2026-12-04

## Decisões
### D1 - Como o Lumen se liga ao WhatsApp pessoal
- Pergunta: segunda ponte para o número pessoal, WhatsApp dentro do Lumen, ou o Orbit cuidando das duas contas?
- Decisão: uma segunda instância da ponte `whatsapp-pj-mcp` (porta e pasta próprias), vinculada ao número pessoal; o Lumen lê por ela e cria rascunhos pelo Approval Gate dela.
- Por quê: reaproveita código já testado (leitura, histórico, mídia, aprovação).
- Descartado: embutir whatsmeow/GOWA no Lumen (refaz o que a ponte já tem); Orbit com as duas contas (mistura vida pessoal com o CRM de trabalho).

### D2 - Conversas de clientes no WhatsApp pessoal (revisa a regra "Conteúdo do trabalho" do AGENTS.md)
- Pergunta: quando um cliente escrever no WhatsApp pessoal, o Lumen ajuda igual, manda para o Orbit ou ignora contatos marcados?
- Decisão: ajuda igual (lê, resume, rascunha), com o conteúdo só local e no provedor do cérebro; nunca no repositório, nos logs, nos docs nem no sync.
- Por quê: é o uso real do dono; clientes também falam no número pessoal.
- Descartado: mandar para o Orbit (cliente no pessoal ficaria fora do resumo); ignorar contatos marcados (lista para manter).
- Mão única: o texto de cliente enviado ao provedor do cérebro não volta.
- Revisar se: algum cliente exigir sigilo por contrato, ou o provedor do cérebro mudar a política de uso de dados.

### D3 - O que o Lumen envia no WhatsApp sem clique (revisa "Nada enviado sozinho" só para o chat do próprio dono)
- Pergunta: nada sem clique, só para você mesmo, rotina para contatos liberados, ou o que ele julgar seguro? (mostrada sem recomendação; a recomendação dada depois foi a mesma escolha)
- Decisão: resumos e avisos vão sozinhos para o chat "Mensagem para você mesmo"; qualquer mensagem para outra pessoa é sempre rascunho que o dono aprova.
- Por quê: o WhatsApp vira o painel do ajudante sem o risco de falar em nome do dono nem de aumentar o risco de bloqueio.
- Descartado: nada sem clique (perde o painel); rotina para contatos liberados e "o que ele julgar seguro" (o modelo falando em nome do dono, risco de bloqueio).
- Mão única: mensagem enviada não volta.
- Revisar se: o dono pedir respostas de rotina automáticas para contatos específicos depois de usar os rascunhos por um tempo.

### D4 - Pedidos e aprovações pelo chat "Mensagem para você mesmo" (revisa D9 de 2026-11-09 para o WhatsApp)
- Pergunta: pedidos e risco baixo/médio; só pedidos; tudo, inclusive risco alto; ou só recebe? Depois, confirmação mostrando que quem estiver com o WhatsApp aberto aprovaria ações destrutivas.
- Decisão: pelo chat o dono faz pedidos e aprova qualquer risco. Baixo e médio com a resposta numerada ("1" = permitir); risco alto exige "1" mais um PIN de 4 dígitos.
- Por quê: tudo de um lugar só, com uma barreira contra quem só vê o chat aberto.
- Descartado: alto fora do WhatsApp (recomendação inicial, mantinha a digital da D9); só pedidos; só recebe; alto sem PIN (rejeitado na confirmação).
- Ressalva: escolha do usuário apesar de o PIN ficar no histórico da conversa (proteção fraca contra quem tem acesso ao celular ou ao WhatsApp Web).
- Detalhe (Claude, padrão — vete se errado): o PIN fica no Credential Manager só como hash; 3 PINs errados seguidos bloqueiam aprovações de risco alto pelo WhatsApp até o dono desbloquear no PC; o Lumen só aceita mensagens escritas pela conta do dono nesse chat e nunca relê como pedido o que ele mesmo enviou.

### D5 - Lugar da nova fase no roadmap (revisa D12 de 2026-11-09, ordem M1 → M10)
- Pergunta: passa à frente das M, reescreve as M em torno dela, ou em paralelo?
- Decisão: reescrever M3–M10 numa sequência nova, com a fase nova no centro.
- Por quê: um roadmap coerente com a visão de ajudante, em vez de remendar a fila antiga.
- Descartado: passar à frente das M mantendo a fila (recomendação inicial); alternar em paralelo (quebra "uma etapa por vez").

### D6 - Fases M antigas que continuam na sequência nova
- Pergunta: quais fases M continuam (M3 Obsidian, M5+M6 computer use e web, M9 memória, M7 Android)? A M4 (voz) e a M10 (release) ficam de qualquer forma.
- Decisão: continuam M5+M6 (computer use e web, no fim da sequência) e M9 só a memória. Saem dos planos: M3 Obsidian e M7 Android. LiteLLM e Langfuse (resto da M9) também saem.
- Por quê: palavras do dono: "2 e 3 mantém, 1 e 4 vamos retirar dos planos". O celular fica coberto pelo WhatsApp (D4) e pela Segunda Mente.
- Descartado: manter M3 (recomendada); manter M7.
- Nota (Claude): as fases retiradas vão para `docs/roadmap/parqueado.md` com o motivo, sem apagar o histórico; a ideia L-SP1 (citação verificada), que dependia da M3, vai junto.

### D7 - Nível Autônomo nos repositórios (revisa "Nada enviado sozinho" para GitHub)
- Pergunta: em quais repositórios o Autônomo pode publicar review e responder issue sozinho (só os que o dono ligar, só os privados, todos)?
- Decisão: o Autônomo publica review e responde issue sozinho e avisa depois, só nos repositórios que o dono ligar um por um; nos outros, tudo vira rascunho com clique.
- Por quê: o dono quer o nível Autônomo (pedido explícito); repositório público e privado têm riscos diferentes.
- Descartado: só os privados (o lumen ficaria manual); todos (comentário errado em público com o nome do dono).
- Detalhe (Claude, padrão — vete se errado): mesmo no Autônomo, nunca faz merge, push na main, aprovação de PR, fechar issue, apagar branch nem enviar e-mail; o agente trabalha numa worktree sem rede e quem publica é o Lumen com o `gh` do dono; cada comentário publicado leva uma linha curta dizendo que foi escrito pelo assistente; tudo publicado aparece no quadro como "Feito" com link para desfazer à mão (apagar o comentário).
- Mão única: comentário público pode ser lido e copiado antes de apagado.
- Revisar se: um comentário errado sair num repositório público.

### D8 - Ajudantes de repositório
- Pergunta: quais entram (revisor de PR, triagem de issue, conserta CI, turno da noite)?
- Decisão: entram o revisor de PR, a triagem de issue e o conserta CI. O turno da noite vai para o parqueado.
- Por quê: cobrem os PRs dos subagentes, as issues do lumen público e o CI das releases.
- Descartado: turno da noite (gasta cota de madrugada e compete com a do dia).

### D9 - Quem faz o trabalho dos ajudantes
- Pergunta: escolhe pela cota, sempre Claude Code, sempre Codex, ou escolho por ajudante?
- Decisão: a cada tarefa o Lumen escolhe Claude Code ou Codex pelo saldo de 5h e da semana que já lê, sempre pelo CLI oficial.
- Por quê: não estoura uma assinatura só; o dono já equilibra as cotas assim.
- Descartado: um agente fixo (concorre com a cota de programar ou para quando acaba); escolha por ajudante (mais um ajuste).

### D10 - Iniciativa: resumo do dia e vigias (revisa a exclusão de agendamento de 2026-11-09)
- Pergunta: resumo do dia + vigias, rotinas livres com horário, ou só o resumo do dia?
- Decisão: um resumo por dia no horário que o dono escolher, mais vigias sem modelo (WhatsApp, e-mail, CI, tarefa vencendo) que só acordam o assistente quando algo muda.
- Por quê: o ajudante procura o dono quando precisa, sem gastar cota à toa.
- Descartado: rotinas livres com horário (mais coisa para acompanhar e mais cota); só o resumo (cliente urgente só aparece no dia seguinte).
- Detalhe (Claude, padrão — vete se errado): a regra "0 % de CPU com a ilha escondida" passa a valer "com a ilha escondida e nenhum vigia ligado"; os vigias rodam no Rust, com intervalo mínimo de 1 minuto, sem chamar modelo; das regras do OpenBot e do Rakazo entram: vigia desligado depois de 10 falhas seguidas, janela perdida é pulada (não recuperada) e histórico local de cada execução.

### D11 - Primeira ajuda do WhatsApp
- Pergunta: depois de 40 mensagens em 12 conversas, o que vem primeiro: quem precisa de resposta, tarefas e compromissos, ou resumo geral?
- Decisão: primeiro "quem precisa de resposta": lista das conversas que esperam o dono, cada uma com resumo de uma linha e rascunho de resposta pronto para aprovar.
- Por quê: resolve o "o que eu respondo agora".
- Descartado (para depois, não fora): tarefas e compromissos tirados das conversas vêm na entrega seguinte; resumo geral sozinho não diz o que fazer.

### D12 - Quais conversas o Lumen lê
- Pergunta: tudo; individuais e grupos que eu ligar; só o que eu ligar; ou tudo menos os bloqueados? (mostrada sem recomendação; a recomendação dada depois foi a mesma escolha)
- Decisão: todas as conversas individuais, e só os grupos que o dono ligar.
- Por quê: corta o barulho e o custo dos grupos sem deixar de fora quem escreve no individual.
- Descartado: tudo (grupos grandes gastam cota e mandam texto de muita gente ao provedor); só o que eu ligar (gente nova fica de fora); tudo menos bloqueados (o esquecido vai ao provedor).
- Mão única: texto de terceiros enviado ao provedor do cérebro não volta.
- Revisar se: o dono quiser tirar uma conversa individual específica (fica previsto um "não ler esta conversa").

### D13 - Cérebro das conversas do WhatsApp
- Pergunta: pela cota, como os ajudantes; sempre Claude; ou sempre ChatGPT?
- Decisão: pela cota, como os ajudantes (D9): Claude ou ChatGPT/Codex conforme o saldo, pelo login ou CLI oficial.
- Por quê: não estoura uma assinatura só.
- Descartado: sempre Claude (concorre com a cota de programar); sempre ChatGPT (para quando a cota acaba).
- Mão única: as duas empresas recebem o texto das conversas lidas (D12).

### D14 - Áudios do WhatsApp
- Pergunta: transcrever no PC, só quando eu pedir, ou ignorar áudios?
- Decisão: cada áudio que chega numa conversa lida é transcrito no PC com o modelo do ditado; só o texto vai ao cérebro.
- Por quê: o áudio entra no resumo sem sair do PC, e o motor já existe.
- Descartado: só quando pedir (o resumo não saberia o que o áudio diz); ignorar (conversa por voz fica de fora).

### D15 - Outras peças da fase
- Pergunta: quais entram além do WhatsApp, resumo do dia, vigias e ajudantes de repositório?
- Decisão: entram as quatro: quadro do que espera você (Em andamento / Precisa de você / Feito hoje), delegar código ao Claude Code/Codex com as ferramentas do Lumen por MCP, correções do upstream (`2a6893d3` pipe e ACLs, `f23a0155` CPU da janela, `ffad4367` clique na pílula abre a janela) e tarefas pelo chat (L-MB2 e L-MB3, sempre com cartão).
- Por quê: o quadro junta o que hoje aparece em cantos diferentes; delegar código é o Dots; as correções são pequenas e de segurança; sem tarefas no chat, "o que tenho amanhã?" não funciona.
- Descartado: nenhuma ficou de fora.

### D16 - Ordem da sequência nova
- Pergunta: aprovar a ordem proposta, repositórios mais cedo, ou quadro antes do WhatsApp?
- Decisão: 0 correções do upstream → 1 WhatsApp pessoal (ponte, quem precisa de resposta, rascunho, áudios) → 2 quadro do que espera você → 3 chat "Mensagem para você mesmo" (avisos, pedidos, PIN) → 4 resumo do dia e vigias → 5 tarefas pelo chat e compromissos das conversas → 6 delegar código → 7 ajudantes de repositório e Autônomo → 8 memória → 9 voz nas ferramentas → 10 computer use e web → 11 release. Uma etapa por vez.
- Por quê: WhatsApp primeiro, como o dono pediu; cada etapa usa a anterior.
- Descartado: repositórios mais cedo (WhatsApp ficaria só leitura e rascunho por mais tempo); quadro antes do WhatsApp (atrasa o WhatsApp).
- Nota (Claude): na etapa 1, enquanto o quadro não existe, o rascunho é aprovado num cartão simples do Lumen que passa a morar no quadro na etapa 2; o Approval Gate da ponte continua sendo a última barreira antes do envio.

### D17 - Pendências abertas antes da fase nova
- Pergunta: começa já com validação em paralelo, arquiva o que não vai testar, ou fecha tudo antes?
- Decisão: arquivar formalmente as validações que o dono não vai fazer (registradas como "dispensadas pelo dono, sem prova real") e começar a fase nova com o STATE limpo. Quais ficam: D18.
- Por quê: STATE curto, sem fila de testes que não vão acontecer.
- Descartado: começar com tudo pendente (recomendação inicial); fechar tudo antes (o WhatsApp esperaria semanas).

### D18 - Validações que continuam
- Pergunta: quais o dono ainda vai testar de verdade (ditado e Anotador, controle do Windows, placa ESP32, cartões de ação)?
- Decisão: continuam abertas para teste real: ditado e Anotador (L8 e 0.7.42–0.7.44), controle do Windows (M2 e M2b) e cartões de ação (OpenBot 01). A placa ESP32 (L9, L10, L11) é arquivada como "dispensada pelo dono, sem prova real", e a L10/L11 param onde estão.
- Por quê: escolha do dono.
- Descartado: manter a placa aberta.
- Nota (Claude): o código da placa fica no app como está; arquivar não remove nada, só tira da fila.

### D19 - Com o PC desligado
- Pergunta: o dono perguntou se Grok Bot, Dots, Duet e Muse entraram (resposta: sim, mapeados nas etapas 1–4, 6, 7 e 10; ficaram fora "aprender por demonstração" e compras). Depois: só trabalha com o PC ligado, repositórios na nuvem, ou servidor próprio sempre ligado?
- Decisão: o Lumen só trabalha com o PC ligado. Ao ligar, lê o que chegou (a ponte recupera o histórico) e pula as janelas que passaram da hora.
- Por quê: sem servidor nem custo; o WhatsApp recupera as mensagens ao voltar.
- Descartado: ajudantes de repositório no GitHub Actions (login do agente guardado no GitHub); servidor próprio 24 h (conversas e logins fora do notebook, custo, etapa grande nova).

### D20 - Ritmo entre etapas (revisa o item 1 de "Como executar uma etapa" do AGENTS.md)
- Pergunta: no máximo 1 etapa sem teste, só depois do meu teste, ou segue publicando?
- Decisão: cada etapa é publicada e a próxima começa em seguida; o dono testa quando der. Os checkpoints reais continuam abertos até o relato, mas não seguram a etapa seguinte.
- Por quê: o mais rápido.
- Descartado: no máximo 1 etapa sem teste (recomendação); só depois do teste real.
- Ressalva: escolha do usuário apesar de a fila de testes reais voltar a crescer (foi o que levou ao arquivamento da D17/D18).

### D21 - Quem implementa (Claude, padrão — vete se errado)
- Pergunta: não feita
- Decisão: segue a preferência já registrada do dono: os PRs da fork são feitos por subagentes (Sonnet, esforço médio) e o Claude audita, testa e faz o merge. Uma branch e um PR por subetapa, spec e plano curtos em `docs/superpowers/` antes de cada etapa com UX nova, release Windows ao fim de cada etapa.
- Por quê: memória "Subagentes fazem, eu audito" e o fluxo do `AGENTS.md`.
- Descartado: nenhuma alternativa sensata.

### D22 - Iniciativas pró-ativas (revisa a rejeição de "observação passiva e sugestões pró-ativas" de 2026-11-11, em `docs/roadmap/parqueado.md`)
- Pergunta: depois do pré-mortem o dono disse "não pode ser só uma ferramenta reativa, mas pró-ativa". Quais iniciativas: conversa esperando, cobrar promessas, antes do compromisso, sugerir sozinho?
- Decisão: as quatro. (1) Conversa esperando: alguém sem resposta há mais tempo que o limite → aviso com rascunho pronto. (2) Cobrar promessas: "você disse que mandava X até sexta" → lembra no dia, com contexto. (3) Antes do compromisso: 30 min antes de um evento da agenda, manda o contexto (últimas conversas com a pessoa, tarefas e pendências ligadas). (4) Sugerir sozinho: propõe por conta própria ("isso virou tarefa, crio?", "você faz isso toda semana, vira rotina?"). Chegam no chat "Mensagem para você mesmo" e na ilha.
- Por quê: "não pode ser só uma ferramenta reativa, mas pró-ativa"; é o que faz o Lumen parecer o Duet.
- Descartado: nenhuma ficou de fora.
- Nota (Claude): (1) entra na etapa 3 junto com os avisos no chat próprio; (2) e (4) na etapa 5 junto com tarefas e compromissos; (3) na etapa 4 junto com o resumo do dia. Sugestões nunca gravam nada sozinhas: viram cartão no quadro.

### D23 - Detalhes resolvidos depois da revisão independente (Claude, padrão — vete o que estiver errado)
- Pergunta: não feita (lacunas apontadas por um subagente que leu só este arquivo)
- Decisão:
  - **Aviso ao chat próprio x Approval Gate (D1, D3):** a 2ª ponte ganha uma rota que só envia para o próprio número do dono; qualquer outro destino continua no `send_message` com aprovação. Isso é mudança no repositório `whatsapp-pj-mcp`, não no Lumen.
  - **O que o Lumen escreveu x o que o dono digitou (D4):** o Lumen guarda o id de cada mensagem que envia e ignora esses ids; toda mensagem dele começa com um marcador fixo (ex.: "◆ Lumen").
  - **"Quem precisa de resposta" (D11):** a última mensagem da conversa é da outra pessoa e não é só "ok", "obrigado", emoji ou figurinha (o modelo classifica só esse último caso). "Conversa esperando" (D22) usa limite padrão de 4 h, ajustável por conversa.
  - **Rascunho não aprovado:** some quando chega mensagem nova naquela conversa (fica desatualizado) ou depois de 24 h.
  - **Risco baixo/médio/alto (D4):** é o nível fixo de cada ferramenta no registro da M1 (`windows/src-tauri/src/mochi/registry.rs`), nunca decidido pelo modelo. Mandar mensagem a terceiros é alto; aviso ao chat próprio é baixo.
  - **PIN (D4):** pedido a cada ação de risco alto; criado e trocado só no PC.
  - **Worktree "sem rede" (D7):** o agente só alcança o provedor do modelo; sem `git push`, `gh`, `curl` nem outra rede dentro da worktree. Quem publica é o Lumen.
  - **Volta do PC desligado (D19):** lê no máximo as últimas 48 h e 50 mensagens por conversa antes de mandar ao cérebro; o resto entra como "e mais N mensagens".
  - **Mídia (D12, D14):** imagem, vídeo, documento e figurinha não vão ao cérebro nesta fase; aparecem como "[imagem]" etc. Áudios acima de 5 min entram em fila e são transcritos um por vez.
  - **Cota baixa (D9, D13):** abaixo de 10 % nas duas assinaturas, vigias e ajudantes param e o Lumen avisa uma vez; o dono pode mandar rodar mesmo assim.
  - **Vigia de e-mail (D10):** usa a leitura que o MailCraft já faz da conta pessoal; nunca envia.
  - **Autônomo (D7):** liga e desliga por repositório na tela de ajudantes; no máximo 10 comentários publicados por repositório por dia; o "avisa depois" vai no chat próprio e no quadro.
  - **Mapa das fases M antigas:** M4 → etapa 9; M5 e M6 → etapa 10; M8 (sequências de ferramentas) → dentro da etapa 4, como rotina com gatilho; M9 (só memória) → etapa 8; M10 → etapa 11.
  - **"Etapa publicada" (D20):** release Windows `windows-vX.Y.Z` com o checklist de release; merge sem release não conta.
  - **D2 e D13 juntos:** "provedor do cérebro" quer dizer os dois provedores escolhidos pela cota (Anthropic e OpenAI).
- Por quê: são detalhes técnicos reversíveis que decorrem das decisões do dono.
- Descartado: nenhuma alternativa sensata para cada item; os números (4 h, 24 h, 48 h, 50, 5 min, 10 %, 10 comentários) são padrões ajustáveis.

### D24 - O que o Lumen guarda das conversas em disco (revisa "mensagens só em memória" da L8.6)
- Pergunta: só o que ele tira (cifrado), tudo cifrado, ou nada em disco?
- Decisão: guarda tudo cifrado: as mensagens das conversas lidas (D12), as transcrições dos áudios, e o que ele tira delas (promessas, pendências, rascunhos, resumos). Chave no Credential Manager.
- Por quê: busca e contexto completos sem depender da ponte; o pró-ativo sobrevive a reiniciar.
- Descartado: só o que tira (recomendação; a conversa inteira ficaria só na ponte); nada em disco (o pró-ativo esqueceria ao reiniciar).
- Nota (Claude): isso resolve a contradição entre D2 ("nunca em logs") e o quadro/histórico: conteúdo de conversa só nesse armazenamento cifrado; logs, registro de ferramentas e histórico de execuções guardam só ids, horários e resultado. Apagar uma conversa da lista de lidas apaga a cópia dela.
- Mão única: uma cópia inteira das conversas num segundo lugar do disco.
- Revisar se: o notebook for compartilhado ou levado para manutenção, ou a chave do Credential Manager se perder (a cópia fica ilegível).

### D25 - Dose dos avisos pró-ativos
- Pergunta: horário de silêncio + agrupar, tudo na hora com silêncio, ou limite por dia?
- Decisão: nada entre 22h e 7h (ajustável); avisos não urgentes agrupados num só a cada 2 h; só "compromisso em 30 min" e "conversa esperando" passam na hora (fora do silêncio).
- Por quê: pouco ruído, para o dono não silenciar o ajudante.
- Descartado: tudo na hora (dias movimentados viram muitas mensagens); limite por dia (algo útil ficaria só no quadro).

### D26 - Como saber cedo se está ajudando
- Pergunta: conferir após a etapa 3, números no app, ou sem conferência?
- Decisão: depois da etapa 3 (WhatsApp, quadro e chat próprio publicados), uma semana de uso real e uma conversa de conferência: o dono aprovou rascunhos e agiu em avisos quase todo dia? Se não, ajustar antes da etapa 4. É a única pausa no ritmo da D20.
- Por quê: o maior risco é o Lumen não ficar útil; corrigir o rumo cedo.
- Descartado: números no app (mais código, número não diz se ajudou); sem conferência (chegar na etapa 11 sem saber se a 1 serviu).

### D27 - Pró-ativo já na etapa 1 (revisa a nota da D22 e a etapa 1 da D16)
- Pergunta: ao fechar, o dono pediu para reler a última mensagem ("não pode ser só uma ferramenta reativa, mas pró-ativa"). Pró-ativo já na etapa 1, pró-ativo como centro reorganizando a sequência, ou era outra mensagem?
- Decisão: a etapa 1 do WhatsApp já te procura: além de "quem precisa de resposta" com rascunho, avisa "conversa esperando" e cobra promessas tiradas das conversas, desde o primeiro uso. Antes de o chat próprio existir (etapa 3), os avisos chegam na ilha e no Windows Toast, com a dose da D25.
- Por quê: o caráter pró-ativo tem que aparecer no primeiro uso.
- Descartado: reorganizar toda a sequência em torno do pró-ativo (refaria a D16); manter o pró-ativo só nas etapas 3–5.
- Nota (Claude): com isso, a etapa 1 já precisa do armazenamento cifrado da D24. "Antes do compromisso" continua na etapa 4 (precisa do resumo e da agenda) e "sugerir sozinho" na etapa 5 (precisa das tarefas pelo chat). Criar tarefa a partir de promessa continua na etapa 5; na etapa 1 a promessa só gera lembrete.
- Ressalva: a etapa 1 fica maior e demora mais a sair (risco "valor chega tarde").

### D28 - Objetivo da primeira entrega (revisa a etapa 1 da D16 e a D27)
- Pergunta: o dono disse: "eu preciso de uma ferramenta primeiro… tem vezes que eu fico com 30 conversas e perco totalmente o que eu tenho que fazer ou não. Então me ajudar a lembrar, a fazer um resumo e me cobrar, ser um assistente meu… também e-mail, olhar, verificar meus e-mails, limpar minha caixa… ser proativo, pensar também em coisas que eu nem pensaria". Confirmação do objetivo reescrito.
- Decisão: a primeira entrega é um assistente das mensagens: WhatsApp e e-mail juntos, que lê, resume, lembra, cobra, limpa a caixa de e-mail e sugere coisas que o dono nem pensaria. Repositórios, delegar código e computer use vêm depois.
- Por quê: "tem vezes que eu fico com 30 conversas e perco totalmente o que eu tenho que fazer".
- Descartado: e-mail numa etapa separada logo depois do WhatsApp (duas caixas separadas por um tempo).
- Nota (Claude): com isso, "sugerir sozinho" (D22-4) sai da etapa 5 e entra na etapa 1, limitado a WhatsApp e e-mail; a etapa 5 continua com tarefas pelo chat. A mensagem do dono cortou no fim ("me t…"); o objetivo foi confirmado assim mesmo.

### D29 - Limpar a caixa de e-mail
- Pergunta: propõe em lote e eu aprovo, arquiva sozinho e apagar com clique, ou arquiva e apaga sozinho?
- Decisão: o Lumen agrupa o que pode sair ("37 promoções e newsletters: arquivar?") e um clique limpa o grupo, com Desfazer. Nada é arquivado ou apagado sem esse clique. Respostas de e-mail continuam como rascunho do MailCraft, nunca enviadas pelo Lumen.
- Por quê: limpa muito com pouco esforço, sem surpresa.
- Descartado: arquivar sozinho (e-mail importante mal classificado some da entrada); arquivar e apagar sozinho (risco de perder e-mail na lixeira).
- Nota (Claude): reaproveita a triagem e o Excluir com Desfazer que o MailCraft já tem (0.7.23–0.7.24); a conta continua só a pessoal.

### D30 - Kanban: um quadro só (revisa o formato do quadro da D15)
- Pergunta: o dono pediu "um kanban também para saber o que devo fazer e o que não". Um quadro só, dois quadros, ou kanban só de tarefas?
- Decisão: um quadro só, com colunas Precisa de você (rascunhos e aprovações) / A fazer / Esperando alguém / Feito, e "Não vou fazer" para descartar. Tarefas, promessas das conversas e e-mails viram cartões.
- Por quê: um lugar para olhar.
- Descartado: dois quadros (dois lugares para olhar); kanban só de tarefas (aprovações ficariam fora do quadro).
- Nota (Claude): o quadro entra na primeira entrega (D28), já que é onde o dono vê o que fazer; a etapa 2 da D16 deixa de existir como etapa separada.

### D31 - Junção com o Orbit: mão dupla (revisa o descarte da D1, "Orbit cuidando das duas contas")
- Pergunta: o dono disse "acho que pode juntar também com o Orbit, já que misturo muita coisa no meu celular pessoal com o de trabalho". Lumen lê o Orbit, mão dupla, ou só no resumo do dia?
- Decisão: mão dupla. O Lumen lê pendências, prazos, agenda e conversas PJ do Orbit e os mostra no mesmo quadro, resumo e agenda; e também cria e conclui pendências no Orbit pelo MCP dele, com o registro de auditoria do Orbit.
- Por quê: o dono mistura trabalho e pessoal; quer tudo de um lugar.
- Descartado: só leitura (recomendação; responder e agir no trabalho ficaria no Orbit); só no resumo do dia (trabalho fora do kanban).
- Ressalva: escolha do usuário apesar de dois apps escreverem no mesmo dado (chance de conflito).
- Nota (Claude): as contas continuam separadas (D1): o número PJ segue na ponte do Orbit e o pessoal na 2ª ponte. Mandar mensagem a cliente PJ continua passando pelo Approval Gate do Orbit. Escrita no Orbit é risco médio (clique na primeira vez, D4/M1). Isso exige mudança no repositório `orbit-pj` só se o MCP dele não tiver as ferramentas de pendência; conferir no planejamento.

### D32 - Agenda na primeira entrega
- Pergunta: o dono pediu "uma agenda". O que ela faz na primeira entrega: agenda unificada, eventos das conversas, planejar o dia, bloqueios sozinho?
- Decisão: entram a agenda unificada (Google Agenda + agenda do Orbit + Cal.com, dia e semana), eventos propostos a partir de WhatsApp e e-mail (um clique cria; data ambígua nunca é gravada) e planejar o dia (encaixa as tarefas do kanban nos horários livres e propõe; o dono ajusta e aceita). Bloqueios criados sozinho vão para depois.
- Por quê: ver o dia inteiro e não perder compromisso combinado nas conversas.
- Descartado (para depois): bloqueios de tempo criados sozinho (a agenda mudaria sem pedido).

### D33 - Sequência revista depois de D28–D32 (revisa a D16; Claude, padrão — vete se errado)
- Pergunta: não feita (consequência de D27, D28, D30, D31 e D32)
- Decisão: 0 correções do upstream → **1 assistente de mensagens**, em subetapas publicadas uma a uma: 1a 2ª ponte, leitura do WhatsApp pessoal, áudios e armazenamento cifrado; 1b "quem precisa de resposta" com rascunho e o kanban (D30); 1c e-mail na mesma lista e limpeza em lote (D29); 1d agenda unificada, eventos das conversas e planejar o dia (D32); 1e Orbit em mão dupla (D31); 1f pró-ativo: conversa esperando, cobrar promessas e sugestões (D22, D27) → 2 chat "Mensagem para você mesmo" (avisos, pedidos, PIN) → **conferência de utilidade (D26)** → 3 resumo do dia, vigias e "antes do compromisso" → 4 tarefas pelo chat → 5 delegar código → 6 ajudantes de repositório e Autônomo → 7 memória → 8 voz nas ferramentas → 9 computer use e web → 10 release.
- Por quê: a primeira entrega cresceu muito; quebrada em subetapas, cada uma sai como release e o dono já usa a 1a/1b enquanto o resto é feito (risco "valor chega tarde").
- Descartado: uma etapa 1 única e grande (demoraria semanas para sair a primeira versão).
- Nota: a conferência de utilidade (D26) passa a ser depois da etapa 2 (assistente de mensagens + chat próprio), que equivale ao "depois da etapa 3" original.

### D34 - Taxa de quadros dos canvases (revisa a J0.2, 2026-12-05)
- Fato novo: o dono tem uma tela de 120 Hz e quer "aproveitar tudo da tela".
- Pergunta: pedido direto do dono depois do roadmap: "quero o canvases quando trazer para frente para rodar em 120 fps".
- Decisão: com a janela em foco, os canvases desenham na taxa da tela (até 120 Hz); atrás de outras janelas, 10 fps; escondida, 0. Do commit `f23a0155` do upstream entram só o limite de fundo e a divisão do passo das molas.
- Por quê: aproveitar a tela de 120 Hz.
- Descartado: os 30 fps em foco do upstream.
- Ressalva: em foco a CPU sobe em relação aos 30 fps; a J0 mede e registra.
- Revisão (2026-12-25): o dono pediu para reduzir o consumo do Hub. Em foco, a taxa da tela vale durante o uso e por 3 s depois do último gesto; parado, cerca de 30 fps; com a sessão do Windows bloqueada, 0.

### D35 - Itens parqueados trazidos para a etapa J (2026-12-05)
- Pergunta: depois de ver tudo o que estava parqueado, com recomendação item a item, o dono respondeu "Pode trazer" (os 12 recomendados).
- Decisão: L-MB1 → J10.7; L-MB5 → J10.8; L-SP1 → J2.7 (citando mensagens, não notas); L-SP2 → J1.8; L-SP4 → J4.6; resto da L-LE1 → J9.8; L-LE3 → J16.a; L-LE4 → J7.7; L-LE5 → J13.2; Fases 1.5 e 1.6 → J10b (fase nova); validação real da Fase 2.1 → J6.7; Fase 2.8 → J9.9; validação real da 2B.6 → J11.6.
- Por quê: cada item serve a uma fase J que já toca o mesmo código ou o mesmo uso; as fases 1.5, 1.6, 2.1, 2.8 e 2B.6 tinham código pronto e só faltava a prova real.
- Continuam parqueados: os outros itens, como L-LE2, L-SP3 e a ponte Notetaker.

## Suposições (confirmar)
- A rota de envio só para o próprio número (D23) pode ser feita no `whatsapp-pj-mcp` sem afetar a instância do Orbit — se estiver errado: a etapa 1 precisa de uma cópia separada da ponte em vez de uma segunda instância.
- O registro de ferramentas da M1 aceita ferramentas de WhatsApp e de repositório com o mesmo modelo de risco — se estiver errado: a etapa 2 ganha uma subetapa de ajuste do registro.

## Riscos
- (dono) "Não conseguimos transformar em uma ferramenta útil que me ajude." — sinal de alerta: depois da etapa 1, o dono não abre a lista "quem precisa de resposta" no dia a dia, ou responde direto no celular ignorando os rascunhos.
- (Claude) 12 etapas em sequência: o valor chega tarde se as primeiras demorarem — sinal de alerta: etapa 1 sem release em 2 semanas.
- (Claude) Bloqueio do número pessoal pelo WhatsApp por uso de aparelho vinculado não oficial — sinal de alerta: aviso de "conta em risco" ou desconexão repetida da ponte.
- (Claude) Conversas pessoais e de clientes indo para dois provedores (D2, D12, D13) — sinal de alerta: algum cliente pedir sigilo, ou mudança na política de dados de um provedor.
- (Claude) Ajudantes de repositório e vigias consumindo a cota que o dono usa para programar — sinal de alerta: aviso de cota abaixo de 20 % causado por ajudante.
- (Claude) Comentário errado publicado pelo Autônomo num repositório público — sinal de alerta: o dono apagar ou corrigir um comentário do assistente.
- (Claude) Fila de testes reais voltando a crescer com o ritmo da D20 — sinal de alerta: mais de 3 etapas publicadas sem relato.
- (Claude) PIN do risco alto visível no histórico do chat (D4) — sinal de alerta: o celular ou o WhatsApp Web acessível a outra pessoa.

## Em aberto
- Confirmar na documentação oficial do WhatsApp se a via oficial (Cloud API) serve a um número pessoal · bloqueia: não · decidir quando: se a ponte não oficial der aviso de conta em risco · depende de: pesquisa
- Registrar os estudos (OpenBot atualizado, Grok Bot, Dots, Duet, Muse, Rakazo, OpenMausBot, Comma, upstream) em `docs/arquivadas/pesquisas/` para auditoria · bloqueia: não · decidir quando: junto com o roadmap · depende de: Claude

## Próximos passos
- [x] Roadmap em fases montado: [etapa J — Lumen ajudante](../arquivadas/etapas/ajudante.md), J0–J17 (2026-12-05, branch `docs/fase-ajudante`).
- [x] `AGENTS.md` revisto (D2, D3, D4, D7, D10, D20, D22, D24) e o que saiu movido para o parqueado e para `docs/arquivadas/etapas/` (D6, D8, D18).
- [x] Estudos registrados em [arquivadas/pesquisas/2026-12-05-ajudantes-pessoais.md](../arquivadas/pesquisas/2026-12-05-ajudantes-pessoais.md).
- [ ] Começar a J0.
