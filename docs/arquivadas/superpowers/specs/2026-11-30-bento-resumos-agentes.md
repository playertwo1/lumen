> Descartada em 2026-12-07: placa removida do Lumen.

# Lumen → Bento: resumo curto no histórico de agentes

**Estado:** proposta para implementação. **Escopo inicial:** Lumen para Windows, histórico de 24 horas, Claude Code e Codex. **Destino no Bento:** Agentes → Histórico → Detalhe.

## 1. Problema e objetivo

Hoje o Bento mostra o agente, o estado e o horário, mas no detalhe diz “Nenhum resumo curto informado”. Na [versão Windows 0.7.40](https://github.com/playertwo1/lumen/blob/windows-v0.7.40/windows/src-tauri/src/esp32_bridge/agent_history.rs#L17-L23), o Lumen publica somente `id`, `provider`, `state` e `ended_at`. O [firmware atual](https://github.com/playertwo1/esp32-s3-amoled-2-16/blob/8a994ef4d31c84704795bfb397c82eda0f2db4c1/firmware/main/historico_agentes.c#L141-L150) já lê o campo opcional `summary` e [mostra o valor no detalhe](https://github.com/playertwo1/esp32-s3-amoled-2-16/blob/8a994ef4d31c84704795bfb397c82eda0f2db4c1/firmware/main/historico_agentes.c#L371-L378). Não há configuração no Bento que preencha os dados que o Lumen não envia.

Queremos bater o olho e entender algo do trabalho: “Editou 2 arquivos; executou testes” ou “Leu arquivos; fez buscas”. Não queremos repetir “Concluído” como resumo, nem prometer explicar o objetivo da tarefa quando a fonte só permite observar ações. Estender a [spec original de 24h](2026-11-28-bento-historico-24h.md) sem abrir exceção à proibição de exportar conteúdo.

## 2. Evidência por turno

1. Em [`agent_history.rs`](../../../../windows/src-tauri/src/esp32_bridge/agent_history.rs), manter a autoridade do evento terminal, a janela e o ID estável existentes. Acumular ações com evidência por turno antes de gerar o registro. Usar o JSONL local já lido pelo monitor; não exigir plugin novo, IA, chamada a provedor ou mudança no formato do arquivo de origem. Preservar limites de leitura e memória.
2. **Claude Code:** correlacionar eventos da mesma sessão e do mesmo turno usando IDs e marcadores de início/fim presentes nos formatos suportados; associar `tool_use` a `tool_result` pelo ID da chamada. Confirmar o fim pelo evento `assistant` com `stop_reason: end_turn` já aceito. Não usar o texto dos blocos de mensagem. Se só houver um fragmento da sessão e o turno não for identificável com segurança, não herdar o trabalho do turno anterior.
3. **Codex:** usar o `turn_id` quando disponível e delimitar pelo início e fim do turno no arquivo da sessão. Associar chamadas e resultados pelo ID da chamada. Se um formato não oferecer ID em cada ação, só associar por intervalo quando houver um único turno ativo inequívoco no mesmo arquivo. Preservar a classificação existente de `task_complete` (sucesso/erro segundo os campos já aceitos) e `turn_aborted`; um cancelamento não vira sucesso. Não usar mensagem final do agente.
4. Usar [`recap.rs`](../../../../windows/src-tauri/src/recap.rs) como referência para classificação de ferramentas e contadores locais. **Não juntar registros prontos do recap** por nome do agente, projeto ou horário: o modelo persistido não tem ID estável do turno e o recap encerra rascunhos por inatividade. Se faltar correlação ou evidência, deixar `summary` ausente.
5. Releituras, reinício e linhas duplicadas devem produzir o mesmo registro e o mesmo resumo para a mesma evidência. Contar por ID de chamada. Só dizer que editou um arquivo se houver resultado estruturado que confirme a edição; se houver apenas tentativa, não contar como alteração. Só dizer “testes passaram” se a execução e o resultado dos testes estiverem confirmados por dado estruturado do mesmo turno; código de saída genérico ou encerramento do agente não bastam. Para um comando de teste reconhecido e executado, com resultado inconclusivo, dizer “Executou testes; resultado não confirmado”.
6. Se for necessário ler nome de ferramenta, argumentos ou caminho para classificar uma ação ou contar arquivos distintos, usar apenas localmente e não incluir esses valores no resumo, na carga, em logs de diagnóstico ou em armazenamento novo. Renderizar apenas frases de vocabulário fixo em PT-BR e números verificados. Nunca exportar nome de repositório, caminhos, prompts, transcrições, texto livre dos agentes, raciocínio, diffs, argumentos, saídas de ferramentas, mensagens de erro brutas ou IDs de origem.

Exemplos de redação: “Editou 1 arquivo; executou 2 testes” só se o número se referir a **dois testes confirmados**, não a duas chamadas. Para duas execuções sem número de casos, preferir “Editou 1 arquivo; executou testes 2 vezes”. Sem ação observável, não fabricar detalhe. Uma falha ou interrupção mantém seu estado no cartão; só incluir no resumo ações realmente observadas antes do fim.

## 3. Contrato e tamanho

- Manter tópico cifrado retido `pc/agentes/historico-24h`, versão `v: 1`, campos obrigatórios e a semântica de `partial` para cobertura do histórico. Não mudar o protocolo, a chave, as permissões ou o formato de armazenamento do Bento. `summary` é string **opcional**, omitida quando indisponível, nunca vazia. Não preencher `project`, `duration_s` ou `failure_reason` neste PR.
- Emitir no máximo **95 bytes UTF-8** por resumo, escolha ditada pelo buffer de 96 bytes do Bento, incluindo o terminador. Preferir remover cláusulas inteiras a cortar no meio; jamais quebrar um caractere acentuado.
- O Bento rejeita o envelope todo acima de **10.240 bytes** ([checagem no firmware](https://github.com/playertwo1/esp32-s3-amoled-2-16/blob/8a994ef4d31c84704795bfb397c82eda0f2db4c1/firmware/main/historico_agentes.c#L169-L177)). O limite vale para a carga MQTT **final, já serializada e cifrada**, incluindo Base64 e metadados. Em fixture sintética com 64 registros, 20 caracteres ASCII por resumo ultrapassaram o teto só com Base64, antes do envelope externo. Não estimar pelo JSON aberto.
- Montar o conjunto completo de metadados válido; incluir resumos do mais recente para o mais antigo com desempate estável por ID. Remover resumos menos prioritários até caber. É aceitável calcular por comprimento exato usando o formato real e confirmar com o envelope final; não fazer trabalho de cifra repetido sem limite. Não descartar registros para abrir espaço para resumos. Omitir somente resumos por orçamento não torna incompleta a lista de turnos; preservar o significado atual de `partial`. Se nem o pacote de metadados couber, não publicar o pacote inválido nem substituir o snapshot retido válido por vazio; sinalizar erro operacional sem dados do usuário.
- A etapa em [`esp32_bridge/mod.rs`](../../../../windows/src-tauri/src/esp32_bridge/mod.rs#L635-L667) precisa manter a deduplicação e a cadência existentes. Verificar que incluir ou remover um resumo, mesmo com os mesmos registros, é reconhecido como alteração de conteúdo. Não reemitir animação, som ou notificação por ter preenchido um detalhe de histórico.
- Diagnóstico sem conteúdo: contar registros elegíveis, enriquecidos, sem evidência e omitidos por orçamento, além do tamanho final em bytes. Não registrar o payload, o resumo, identificadores de origem nem chaves.

Exemplo de **registro sintético**, não de um payload novo:

```json
{
  "id": "000000000000000000000001",
  "provider": "codex",
  "state": "done",
  "ended_at": 1800000000,
  "summary": "Editou 2 arquivos; executou testes"
}
```

## 4. Sequência e critérios de aceite

1. **Fixtures sanitizadas:** criar ao menos uma sequência realista por provedor, com início, chamadas/resultados e fim, e fixtures com eventos incompletos, erros e cancelamento. Cobrir duas sessões simultâneas, turnos consecutivos na mesma sessão, linhas duplicadas, início ausente e arquivo truncado. Confirmar que nenhuma ação passa para o turno vizinho e que mera intenção, leitura ou tentativa não é contada como edição.
2. **Precisão e privacidade:** provar que o resultado do test runner fica “não confirmado” na falta de evidência, que nenhum campo livre de fonte aparece no resumo nem no JSON serializado, que campos opcionais faltantes continuam compatíveis e que o resumo acentuado é UTF-8 válido no limite. Exercitar os mesmos eventos reprocessados e depois de reiniciar.
3. **Pior carga:** 64 registros, todos com resumo, acentos e casos que exigem escape JSON; medir bytes do envelope real para o Bento. A carga aceita deve caber; preservar 64 registros e priorizar resumos recentes. Testar atraso/reconexão e expirados após 24h, sem alterar ritmo de publicação ou recriar registro/alerta.
4. **Ponta a ponta com a versão atual do Bento:** com Lumen atualizado, executar uma atividade sintética no Claude Code e no Codex que faça ações distinguíveis. Confirmar no detalhe do Bento as frases esperadas e a manutenção do histórico ao reconectar. Repetir com o Lumen antigo: entradas anteriores continuam visíveis e sem resumo, sem erro de leitura. Não instalar nem flashear aparelho de uso sem autorização.
5. **Entrega:** informar versão/commit testado, comandos e resultados, proporção de registros com resumo nas fixtures, tamanho máximo medido e o que ficou sem teste de hardware. Rodar testes direcionados do bridge em Rust e `cargo fmt --check` no projeto; registrar qualquer limitação do ambiente.

## 5. Fora deste PR

Antigravity permanece no estado atual. Só acrescentar ao histórico quando houver fonte terminal verificável, sem inferir encerramento por inatividade. Resumo semântico da finalidade ou do resultado narrado pelo agente, envio de texto livre, mudança de UI, controles de privacidade novos, exportação externa e alterações no firmware ficam fora desta primeira entrega.
