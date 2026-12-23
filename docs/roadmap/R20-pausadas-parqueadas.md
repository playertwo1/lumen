# R20 — Pausadas e parqueadas

**Estado:** Pausada. **Checkpoint:** CP-R20. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** nada desta fatia começa sem decisão do dono.
**Pré-requisito:** decisão do dono para cada item.

## Pausadas (D-053)

Só voltam com decisão do dono. O detalhe de cada uma está em [`arquivadas/pausadas/`](../arquivadas/pausadas/); aqui fica só o que falta.

- **Fase 0, validar o que já existe** `decisão` — [detalhe](../arquivadas/pausadas/fase-0-validacao.md): registros de validação real dos recursos do upstream 0.6 no Windows: Spotify (0.5a), uso do plano (0.5b), resumo semanal (0.5c), inicialização com o Windows (0.6), Coucoudoro (timer, linha ditada e playlist do YouTube Music, 0.7 a 0.9), posição nos cantos e monitor (0.11), Ctrl+Alt+L (0.12), busca nas notas (0.15) e o fechamento (0.16).
- **Fase 1, recursos do Mac** `decisão` — [detalhe](../arquivadas/pausadas/fase-1-recursos-mac.md): 1.1 arrastar o personagem sobre uma janela para anexar contexto (teste manual); 1.7 "sente o PC" (1.7c, a linha sob a ilha, opção, traduções e busca; teste com carga real, bateria e zona térmica). A 1.5 e a 1.6 seguem pela J10b, em [R15](R15-chat-memoria.md).
- **Fase 2, melhorias do Windows** `decisão` — [detalhe](../arquivadas/pausadas/fase-2-melhorias-windows.md): 2.2 modo jogo (teste com jogo ou vídeo real, Alt+Tab, troca de monitor); 2.4 pílula do Git (validação real); 2.8b CI remoto (decidir provedor e autorização, mini-spec de polling); 2.9 sugestões de regras de permissão (depois de 12 aprovações do mesmo comando, propor a regra com diff e backup, gravar só com clique); 2.10 vários monitores (teste com hardware de dois monitores). A validação real da 2.1 segue pelo CP6, em [R05](R05-semana-j0-j8.md).
- **Fase 2B, paridade entre agentes** `decisão` — [detalhe](../arquivadas/pausadas/fase-2b-paridade-agentes.md): 2B.0 descoberta e fixtures (Codex, Antigravity, Hermes, CLI local, herdr, Orca e a matriz de capacidades); 2B.1 soltar arquivo e abrir terminal (só se a 2B.0 reproduzir falha); 2B.2 diff ao vivo; 2B.3 perguntas com opções; 2B.4 Permitir/Negar no Hermes; 2B.5 uso do plano Antigravity; 2B.7A herdr e 2B.7B Orca como ambientes; 2B.8 documentação, suíte e release. A validação real da 2B.6 segue pela J11, em [R06](R06-rotinas-vigias-tarefas-delegacao.md).
- **Fase 2C, pílulas e posição livre** `decisão` — [detalhe](../arquivadas/pausadas/fase-2c-pilulas-posicao.md): 2C.0 confirmar o hook do Grok Bot; 2C.1 escolher as pílulas visíveis e os padrões; 2C.2 arrastar a ilha na horizontal no topo; 2C.3 verificação e documentação.

## Ideias parqueadas

Só voltam com um caso de uso real e o escopo escolhido pelo dono. O registro completo, com o que foi rejeitado e por quê, está em [parqueado](../arquivadas/decisoes/parqueado.md).

- **Segunda Mente no Windows:** escolher o escopo (captura e relatório, somente leitura ou paridade total), ler a D-042 e listar os plugins Flutter sem suporte no Windows. `decisão`
- **Ponte Notetaker → Segunda Mente pelo Google Drive**, com a gravação de reunião (microfone e som do computador, L-SP3): decidir salvar ao parar ou perguntar a cada chamada; aviso visível, opt-in e nada enviado sem ele. `decisão`
- **Conectores externos** (n8n, PowerToys, LocalSend, KDE Connect): só com um caso de uso descrito pelo dono, depois de rever licença e custo de manter. `decisão`
- **OpenBot 01, consulta real** a um repositório público pelo cliente GitHub existente, sem chamadas em segundo plano. `decisão`
- **Conversar com o agente de código pelo ACP (L-LB6):** acompanhar e continuar uma sessão delegada pelo chat próprio ou pelo painel, com o pedido de permissão virando cartão do Lumen. Só se o teste real da J11 mostrar que falta. [Estudo](../superpowers/specs/2026-12-11-estudo-langbot.md). `decisão`

A ponte AG-UI (OpenBot) saiu com a remoção da biblioteca AG-UI (commit `3aa97b24`).

## Checkpoint CP-R20

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| Cada pausada (Fases 0, 1, 2, 2B e 2C) só volta com decisão do dono registrada | PENDENTE | |
| Segunda Mente no Windows: escopo escolhido pelo dono (captura, somente leitura ou paridade) | PENDENTE | |
| Conectores externos: caso de uso descrito pelo dono e licença revista | PENDENTE | |
| OpenBot 01, consulta real: caso de uso e escopo definidos pelo dono | PENDENTE | |
| ACP (L-LB6): teste real da J11 mostra a falta antes de começar | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
