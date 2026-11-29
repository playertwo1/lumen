# Antigravity no Lumen Windows: cota por grupo sem falso 0%

## Problema

O indicador de uso do Antigravity resume vários grupos de modelos em um número por janela. Além de ocultar qual grupo está consumindo cota, pode mostrar **0% usado** na virada da janela de um grupo enquanto outro ainda tem consumo. O percentual é consumo de cota, não contagem de tokens por tarefa.

### Diagnóstico no Lumen Windows 0.7.37

1. [`agy_plan.rs:67–95`](https://github.com/playertwo1/lumen/blob/windows-v0.7.37/windows/src-tauri/src/agy_plan.rs#L67-L95): `limits_only` lê os grupos de `agy /usage`, mas devolve cada grupo apenas com os seus buckets. O nome fica de fora.
2. [`plan.ts:139–156`](https://github.com/playertwo1/lumen/blob/windows-v0.7.37/windows/src/core/plan.ts#L139-L156): `parseAgyPlan` mantém apenas o maior percentual bruto por janela e descarta os demais candidatos.
3. [`plan.ts:160–166`](https://github.com/playertwo1/lumen/blob/windows-v0.7.37/windows/src/core/plan.ts#L160-L166): depois disso, `effectivePct` zera o candidato expirado. Os demais grupos já não estão no estado, então não podem assumir o indicador.

### Reprodução determinística (sem conta ou rede)

Passe o objeto abaixo para `parseAgyPlan` às 00:00 UTC e consulte `dominantPct` no mesmo objeto às 00:00 e às 00:02, sem buscar outro snapshot. Não inclua uma janela semanal nesta fixture, para não esconder o defeito com outro percentual.

```json
{"groups":[
  {"buckets":[{"window":"5h","remaining_fraction":0.1,"reset_time":"2026-11-29T00:01:00Z"}]},
  {"buckets":[{"window":"5h","remaining_fraction":0.4,"reset_time":"2026-11-29T00:30:00Z"}]}
]}
```

| Hora UTC | Gemini (primeiro grupo) | Claude/GPT (segundo grupo) | Atual | Esperado |
| --- | --- | --- | --- | --- |
| 00:00 | 90% usado | 60% usado | 90% | 90% |
| 00:02 | Janela virou; aguarda leitura | 60% usado | **0%** | **60%** |

A sequência **90 → 0**, com 60% ainda válido no segundo grupo, foi reproduzida com o redutor de Windows e dados sintéticos. Não houve teste no aplicativo instalado.

## Comportamento desejado

- Na visualização de uso existente, mostrar os grupos que a CLI realmente retornou, com percentual usado e próximo reset individual para cada janela válida (5 h e semanal). Não criar uma linha por modelo quando vários compartilham a mesma cota. Sem nome, usar rótulo neutro, como “Grupo 1”, sem adivinhar o modelo.
- Conservar os buckets no estado entre renderizações. **Primeiro** determinar o estado de cada bucket no relógio atual, **depois** reduzir os válidos ao máximo para manter o indicador compacto. O percentual resumido e o reset exibido devem pertencer ao mesmo bucket; em empate, usar uma regra determinística.
- Bucket que passou do reset sem uma leitura nova: “Aguardando atualização”, sem inventar o próximo reset. Bucket desabilitado: fora do máximo, indicar “Não se aplica” quando relevante. Ausente/inválido: “Indisponível”, não 0%. Se nenhum bucket válido restar, mostrar estado neutro, sem cor de saldo cheio ou alerta. Um 0% confirmado pela CLI continua sendo exibido como 0%.
- Respeitar atualização já existente, pausa e limite de chamadas. Atualização falha não deve fazer dados antigos parecerem recentes. Não precisa de um novo coletor ou de um loop adicional de consultas.
- Somente Windows. Sem mudanças em firmware, MQTT, cache ou redutor do bridge ESP32; sem mudança de comportamento de Claude/Codex; sem coletar prompts, caminhos, credenciais, logs de sessão ou tokens por tarefa.

Fonte de semântica dos grupos: [Google Antigravity CLI /usage](https://antigravity.google/docs/cli/commands/usage). Veja o [plano de implementação e aceite](../plans/2026-11-28-antigravity-cota-por-grupo.md).
