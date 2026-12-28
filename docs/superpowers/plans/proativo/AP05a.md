# AP05a · Memória pessoal e privacidade

[Índice](../../../roadmap/R19-assistente-pessoal.md) · [D5](../../../questionario/2026-12-14-lumen-proativo.md) · [Plano](plano.md)

**Pontos de integração** — [proativo/politica.rs](../../../../windows/src-tauri/src/proativo/politica.rs), [whatsapp/pessoal.rs](../../../../windows/src-tauri/src/whatsapp/pessoal.rs).

**Estado** — Parcial em 15/12/2026: núcleo puro da memória (consentimento, origem, correção explícita, esquecimento que sobrevive a reindexação e consolidação) com sintético PASS, e armazenamento cifrado (AES-256-GCM do `ring`, arquivo `memoria.lumen`, chave no Credential Manager pelo `secrets`) com sintético PASS, e painel no Hub (página Avisos, seção "O que o Lumen aprendeu": origem, tipo, motivo e data; esquecer por item; esquecer tudo com confirmação em dois cliques; bloqueio sem botão) com sintético PASS ([spec](../../specs/2026-12-15-ap05a-memoria.md)). Em 16/12/2026, parcial: consolidação diária ligada ao ciclo do app (`proativo::after_cycle`, uma vez por dia local, sem timer novo; cofre bloqueado não roda e não tenta de novo até reiniciar; o último dia fica no Estado cifrado) e gancho de invalidação (contador de geração que sobe a cada esquecimento; nenhum resumo ou cache existe hoje, então nenhum leitor o usa) com sintético PASS ([spec](../../specs/2026-12-15-ap05a-memoria.md#ciclo-diário-e-invalidação)). Em 16/12/2026, AP05a.4 parcial: com o modo privado ligado, a observação de janela encerra e apaga a última leitura (desligar não a reativa; só `LigarManual`), a memória não aprende nem restaura nem corrige, cada período privado entra no estado cifrado como `[início, fim]` (só instantes) e impede importação retroativa, e os avisos retidos gerados no privado saem da fila ao desligar, sem serem liberados; com PASS sintético ([spec](../../specs/2026-12-15-ap05a-memoria.md#modo-privado-ap05a4)). Em 28/12/2026: o dono escolhe de quais fontes o Lumen pode aprender (fonte desligada não ensina, não gera cartão e o que foi inferido dela não vai para os prompts; pedido explícito sempre vale), pode esquecer por pessoa, assunto ou período, sem diferenciar maiúsculas nem acento, e um evento único relevante (horário de silêncio definido pelo dono) pede confirmação sem esperar três dias; com sintético PASS. A memória não entra no backup, por regra do `backup.rs`; por isso `restaurar` segue só nos testes. Faltam o teste real no Credential Manager, a visão no app real (NOT_RUN), a conferência do privado no app instalado (NOT_RUN), e os caches reais quando existirem. As caixas do índice e das fatias continuam abertas. **Decisões** — [D2, D5, D6](../../../questionario/2026-12-14-lumen-proativo.md).

**Resultado** — Permitir aprendizado rastreável, correção e esquecimento por fonte.

**Entrada** — AP05 e inventário de dados da AP00. Conferir as restrições do questionário de 04/12 antes de definir armazenamento.

## Fatias

- [ ] **AP05a.1** Inventariar a memória local existente e os limites de D2, D24 e D31 do questionário de 04/12. Separar permissão para consultar uma fonte da permissão para aprender com ela. Associar origem, categoria, data, validade e grau de certeza a cada memória.
- [ ] **AP05a.2** Distinguir fatos declarados de padrões inferidos. Consolidar registros temporários, diários e permanentes conforme a política escolhida. Uma correção explícita prevalece sobre uma inferência. Aplicar D6. Lembrar pedidos explícitos, avaliar recorrência e relevância contextual, inclusive de um único evento. Pedir confirmação antes de tornar permanente qualquer informação sensível ou ambígua. Consolidar diariamente, reduzir o peso de dados antigos e mostrar aprendizados recentes no painel.
- [ ] **AP05a.3** Mostrar no painel a origem e o motivo de uso. Permitir corrigir ou esquecer por item, pessoa, período e assunto. Invalidar referências em resumos, índices e caches sem excluir os documentos originais.
- [ ] **AP05a.4** Suspender observação e aprendizado no modo privado, inclusive em filas pendentes. Impedir importação retroativa do período privado. Não reativar a observação sem a sessão manual da D2.
- [ ] **AP05a.5** Revalidar o interesse sugerido na AP02 com dados sintéticos. Distinguir acesso para consulta de acesso para aprendizado. Provar a restauração sem reintroduzir itens esquecidos.

## Aceite AP05a

Uma exclusão sobrevive a reinício, reindexação e consolidação diária. A fonte original permanece intacta. Sem consentimento para aprender, não gerar memória derivada.

Testar com relógio falso um pedido explícito, um padrão em dias distintos e um fato relevante isolado. Reprocessar o mesmo evento sem contar como repetição. Uma inferência recorrente não substitui uma correção explícita. Sem confirmação, um dado sensível ou ambíguo não entra na memória permanente. Conferir a origem e o tipo de cada aprendizado no painel após a consolidação diária.

Usar dados sintéticos. Bloquear aprendizado de fonte permitida apenas para leitura. Corrigir uma preferência e conferir a próxima sugestão. Esquecer uma pessoa, reiniciar e reconstruir o índice. Nenhum resumo antigo pode restaurar o dado esquecido. Testar expiração e conflito de memórias. Confirmar ausência de conteúdo privado nos registros e na sincronização.

Dados sensíveis permitidos ficam cifrados localmente, com chave no Credential Manager. Sem integração externa nesta fatia.

**Reversão** — Desativar o aprendizado e preservar as exclusões. Testes sintéticos e Windows real ainda NOT_RUN.

Aplicar critique, polish, layout, typeset e animate ao painel conforme o [plano](plano.md).

**Evidência** — Usar a linha AP05a da [matriz de testes](validacao.md) e registrar versão, prova, resultado e pendências antes de atualizar o índice.
