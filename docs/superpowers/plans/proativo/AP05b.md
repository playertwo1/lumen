# AP05b · Comunicação entre canais e dispositivos

[Índice](../../../roadmap/R19-assistente-pessoal.md) · [D7 e D8](../../../questionario/2026-12-14-lumen-proativo.md) · [Plano](plano.md)

**Pontos de integração** — [proativo/broker.rs](../../../../windows/src-tauri/src/proativo/broker.rs), [chat_proprio/mod.rs](../../../../windows/src-tauri/src/chat_proprio/mod.rs), [phone_link/mod.rs](../../../../windows/src-tauri/src/phone_link/mod.rs).

**Estado** — Parcial em 16/12/2026. Núcleo puro da continuidade entre canais (um canal por aviso, só a primeira resposta válida vale, entrega incerta reconcilia) com sintético PASS, ligado ao broker: cada aviso de ilha, Toast e chat próprio escolhe o canal pelo núcleo e registra a entrega nele, com a ordem de superfícies de antes ([spec](../../specs/2026-12-15-ap05b-canais.md)). AP05b.3 parcial: a resposta é vinculada à missão e à versão do pedido (`aplicar_resposta`), com aprovação só pelo caminho de `missao.rs` e impressão vista, e o comando `proativo_responder` na ilha e no Hub. AP05b.4 parcial: permissões por canal e ação em `permissoes.json` (padrão seguro: só ilha e Hub aprovam; Windows e chat próprio só recusam; arquivo ausente ou inválido vira o padrão) e aviso de aprovação de missão registrado pelo broker, com resposta real pela ilha e pelo Hub. Em 27/12/2026 entraram o envio real por canal (ilha, chat próprio e Windows; o Hub só quando está à vista e nada mais serve), o cartão na ilha com expiração, os pedidos abertos relidos pelo Hub, a recusa pelo WhatsApp próprio com "não missão" (aprovar segue só no PC) e a versão discreta com tela compartilhada ou bloqueada. Entrega que falha volta no ciclo com o mesmo identificador, de preferência por outro canal. O clique no cartão vale para o motor de permissão, sem segundo pedido, e mostra o que vai para a ferramenta. Faltam a Segunda Mente (depende do Android), a voz e o teste real por canal. A caixa do índice continua aberta. **Decisões** — [D7, D8, D9, D16](../../../questionario/2026-12-14-lumen-proativo.md).

**Resultado** — Continuar a mesma missão em um canal permitido sem duplicar efeitos.

**Entrada** — AP05 e permissões do canal. Verificar separadamente WhatsApp próprio e Segunda Mente. Aplicar a exclusão de D9.

## Fatias

- [ ] **AP05b.1** Estender o [broker de avisos](../../../../windows/src-tauri/src/proativo/broker.rs). Aplicar pausa, silêncio e prioridade antes de escolher um único canal autorizado. Considerar ilha, Windows, voz autorizada, WhatsApp próprio e Segunda Mente. Fones conectados não concedem permissão de voz.
- [ ] **AP05b.2** Registrar a ocorrência por identificador opaco. Em falha confirmada, revalidar o aviso antes de tentar outro canal. Se a entrega for incerta, reconciliar antes de reenviar. Nenhuma troca de canal repete a ação da missão.
- [ ] **AP05b.3** Vincular a resposta à missão e ao pedido vigente. Conferir identidade, validade, risco e permissão do canal. Preservar as regras do chat próprio de 04/12. Em canal sem aprovação habilitada, encaminhar ao PC. Mostrar apenas os dados permitidos no destino, sem sincronizar conteúdo privado.
- [ ] **AP05b.4** Mapear canais disponíveis por ação. Vincular a confirmação à versão do pedido. Recusar respostas expiradas e respostas em canal sem permissão.

## Aceite AP05b

Dois dispositivos respondem ao mesmo pedido. Só a primeira resposta válida produz efeito. A tentativa posterior não executa nada nem revela dados no canal indevido.

Durante compartilhamento de tela, verificar que nenhuma informação pessoal aparece na tela compartilhada. Permitir um único aviso discreto por canal privado autorizado se a política de atenção permitir. Sem canal adequado, aguardar. Em concentração absoluta, a D16 bloqueia também o redirecionamento para o celular.

Simular reunião, saída do PC, desconexão dos fones, entrega incerta, resposta duplicada e aprovação vencida. Iniciar no PC, retomar em canal autorizado e verificar uma única execução. Com tela bloqueada, verificar que nenhum dado privado é exibido ou lido em voz alta. Registrar por canal o teste sintético e o teste real, ambos NOT_RUN.

**Reversão** — Voltar ao broker anterior preservando confirmações e pausas. Aplicar critique, polish, layout, typeset e animate conforme o [plano](plano.md).

**Evidência** — Usar a linha AP05b da [matriz de testes](validacao.md) e registrar versão, prova, resultado e pendências antes de atualizar o índice.
