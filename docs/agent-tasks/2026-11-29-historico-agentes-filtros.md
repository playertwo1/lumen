# Lumen: agrupar e filtrar o histórico local de agentes

**Prioridade:** Melhoria. Especificação para o agente implementar; não é uma correção já entregue.

**Referência:** [Session Analyzer](https://github.com/Yijia-Zhou/session-analyzer) organiza sessões por projeto. O Lumen já tem histórico local; amplie a navegação em 24 h, sem outro coletor. Exemplo: ao abrir o histórico, vejo o projeto Orbit, filtro Codex e localizo o último turno concluído.

### Implementação
1. Parta de Agent Usage/Session History e dos testes existentes em windows/tests/agent-usage.test.mjs. Separe mudanças de UI das do storage. Aproveite rótulo de projeto, provider, horários, estado e fonte já disponíveis; se faltar dado, exiba “Projeto não identificado” ou “Estado desconhecido”. Não preencha lacunas por inferência.
2. Adicione agrupamento por projeto com ordenação recente, filtros combináveis de agente/estado e ação de limpar. Preserve busca existente, teclado, estados vazios e aviso de histórico parcial. Eventos ativos/encerrados, sessões simultâneas e perda de fonte devem continuar distintos.
3. Este primeiro incremento fica no Lumen Windows. A cabana do Agent Habitat pode aproveitar o desenho depois, sem duplicar armazenamento. Não coletar prompts, transcrições, tokens ou caminhos completos para fazer os filtros; não mudar retenção, MQTT, ESP32 ou a cobertura de Antigravity.

### Aceite
- [ ] Fixture com dois projetos, dois agentes e uma sessão sem projeto comprova agrupamento, filtros combinados, reset e ordenação.
- [ ] Expiração nas 24 h, histórico parcial e provider sem histórico não viram conclusão ou zero inventado. Nenhum dado sensível novo persiste.
- [ ] Suite web e teclado passam; documentar o que foi validado no Windows.

### Entrega do agente

Antes de editar, confirme o comportamento na base atual e leia as orientações do repositório. Mantenha o escopo, apresente diff, comandos/resultados e limites da validação. Não faça merge, release ou alterações em contas reais.
