# J13.2 e J13.2b: avaliação de memória por significado

Estudo de 2026-12-06. Somente documentação e pesquisa: nada foi instalado, nenhum serviço rodou e nenhum código mudou. A decisão é do dono (J13.3).

Contexto: [J13 — Memória](../../arquivadas/etapas/ajudante/J13-memoria.md), condicional ao CP8. Regras da fase: tudo local, opcional e desligado por padrão; memória é contexto, não permissão; sem chave de API paga obrigatória e sem modelo local ([AGENTS.md](../../../AGENTS.md)).

## Como a busca funciona hoje (o que a memória precisaria superar)

- **Tarefas:** `tarefas_buscar` (`windows/src-tauri/src/tasks/ferramentas.rs`) faz filtro por substring sobre o texto, normalizado por `fold_pt` (sem caixa e sem acento), mais o filtro `quando` (hoje, semana, atrasadas...). Limite de 20 resultados. Não casa por significado ("reunião" não acha "encontro").
- **Notas:** não há busca pronta. A varredura textual ingênua só existe como baseline de medição; a busca real é a A2 do [Anotador](../../arquivadas/etapas/anotador-inbox-busca.md), ainda em proposta. A A6 investiga busca semântica.
- **Conversas da J1 (WhatsApp pessoal):** o armazenamento cifrado (`whatsapp/store.rs`, AES-256-GCM, chave no Credential Manager) expõe leitura por conversa e contagens. Não há busca de texto sobre ele.

Consequência: antes de qualquer memória por significado, uma busca textual simples sobre o que já existe pode resolver parte das perguntas. A J13.1 mede isso.

## Tabela comparativa

Legenda: "Fonte" indica onde a informação foi confirmada. "não verificado" = não apareceu na fonte oficial consultada.

| Critério | Mem0 | Graphiti | Consolidação sem dependência nova | Memória do Leon | Aprendizado local (PR #22) |
|---|---|---|---|---|---|
| Licença | Apache 2.0 (README) | Apache 2.0 (README) | Do próprio Lumen (MIT herdado) | MIT (README) | Do próprio Lumen |
| O que fica rodando | Biblioteca Python/Node embutida; o servidor próprio é Docker Compose (serviços não listados no README) | Biblioteca Python (`graphiti-core`) mais um banco de grafos à parte (Neo4j 5.26, FalkorDB, Neptune ou Relate embutido, Python 3.11+) | Nada novo: código Rust do Lumen e o armazenamento já existente | Aplicação Node.js 24+ inteira (`pnpm start`, interface em localhost); não é biblioteca | Worker local limitado do Lumen, só com o opt-in ligado |
| RAM/CPU em repouso | não verificado (biblioteca: sem processo próprio; servidor Docker: não medido) | não verificado; um banco de grafos é um serviço residente (embutido: roda no processo hospedeiro) | Zero fora das chamadas; consolidação sob demanda | não verificado; é um runtime Node completo | Zero com a flag desligada; proposta exige 0 % de CPU com ilha escondida |
| Onde ficam os dados | Biblioteca: Qdrant local, padrão `/tmp/qdrant` (doc de OSS); servidor: volumes do Docker. Em claro, a menos que se cifre | No banco de grafos escolhido; em claro, a menos que se cifre | Armazenamento cifrado do Lumen (J1, AES-256-GCM, chave no Credential Manager) | Arquivos locais por perfil (README: "isolated per profile"); detalhes de formato não verificados | Armazenamento local do Lumen com escrita atômica; evidência redigida por até 30 dias, sem sync |
| Funciona sem serviço externo | Biblioteca: sim, no armazenamento; extração e embeddings exigem um provedor de modelo (padrão OpenAI) | Precisa do banco de grafos (Relate é embutido); extração exige provedor de modelo | Sim | Roda local; o provedor do modelo é escolhido pelo usuário (README: modelos "locais e remotos") | Sim: MVP determinístico, offline, sem chamada de modelo |
| Exige chave paga ou modelo local | Padrão: OpenAI (`gpt-5-mini` e `text-embedding-3-small`), isto é, chave paga. Sem isso, outro provedor ou modelo local. Fere a regra do fork | Padrão: OpenAI para LLM e embeddings. A doc avisa que modelos pequenos/locais podem falhar na saída estruturada. Fere a regra do fork | Não: usa o cérebro já conectado por assinatura, e só quando o dono pede | O README não diz se um modelo é obrigatório; a extração usaria o provedor configurado. não verificado | Não (MVP sem modelo) |
| Custo de extração por conversa | Pelo menos 1 chamada de LLM por `add()`; número exato não verificado | Várias chamadas de LLM por episódio (entidades, fatos, datas); número exato não verificado | Escolha do dono: extrair só em "lembra disso" (zero custo automático) ou ao fim da conversa (1 chamada) | Extração em segundo plano depois de cada conversa (descrição do estudo L-LE5, não confirmada no README); gasta a assinatura | Nenhum: detecção por regra sobre eventos estruturados |
| Telemetria | não verificado | Anônima e ativa por padrão via PostHog; desliga com `GRAPHITI_TELEMETRY_ENABLED=false` (README). Conflita com "sem telemetria" se esquecida | Nenhuma | Não citada no README; o estudo L-LE5 registra `telemetry_enabled: true` no `config.sample.yml`, não confirmado aqui | Nenhuma |
| Encaixe com "memória é contexto, não permissão" | Neutro: devolve fatos; o Lumen teria de garantir que nunca entram como autorização | Idem; fatos e datas temporais, só contexto | Total: o desenho já separa "o que o dono pediu" de "sugestões", sem efeito até aprovar | Bom na ideia (`OWNER.md` legível e editável; correção que rejeita substituição velha); `OWNER.md` e QMD não apareceram no README: não verificado | Bom: "habilidade é orientação, não permissão"; o dono ativa, edita e apaga |
| Esforço no Lumen | G: dependência Python/Node, empacotamento, Docker ou Qdrant, provedor de modelo, cifragem | G: banco de grafos, Python, provedor de modelo, telemetria a desligar | M: índice de fatos sobre o armazenamento cifrado, criar/corroborar/refinar/corrigir, tela de Ajustes | M: não se integra o Leon; copia-se o desenho (camadas, arquivo editável, regra de correção). Busca via QMD é externa ao Lumen | M: motor de padrões e aba Aprendizados; resolve habilidades por projeto, não memória de fatos |

Fontes: [Mem0](https://github.com/mem0ai/mem0) (README, licença Apache 2.0; padrões OpenAI), [documentação OSS do Mem0](https://docs.mem0.ai/open-source/overview) (Qdrant local padrão), [Graphiti](https://github.com/getzep/graphiti) (README: Apache 2.0, bancos de grafos, OpenAI padrão, telemetria PostHog), [Leon](https://github.com/leon-ai/leon) (README: MIT, Node 24+, camadas de memória por perfil).

### Nota sobre a consolidação sem dependência nova

Operações, com uma regra simples por cima do armazenamento cifrado:

- **Criar:** um fato novo entra como sugestão (nunca direto como verdade).
- **Corroborar:** o mesmo fato visto de novo em outra conversa aumenta a confiança, sem duplicar.
- **Refinar:** um fato mais específico substitui a forma vaga, mantendo a origem.
- **Corrigir:** uma correção explícita do dono vence, e uma informação antiga nunca sobrescreve uma mais nova (a regra que o Leon descreve).

A [separação de preferências explícitas e observações editáveis](2026-12-05-estudo-secondbrain-memoria.md) entra aqui como padrão de UX, sem criar outra fila ou outro índice.

### Nota sobre o PR #22 (J13.2b)

O [PR #22](https://github.com/playertwo1/lumen/pull/22) (branch `dot/openbot-02-aprendizado-local`, só documentação) propõe aprendizado de **procedimentos** por projeto: duas sessões distintas com correção explícita e resultado confirmado, evidência redigida por até 30 dias, ativação só pelo dono, apagar limpa tudo. Responde a "qual jeito de trabalhar repetir", não a "o que eu combinei com X". Por isso é complementar, e não substitui uma memória de fatos. Depende da etapa 01 (cartões de ação) validada.

## O que ficou não verificado

- RAM/CPU em repouso de Mem0, Graphiti e Leon (nada foi instalado ou medido).
- Quantas chamadas de LLM por conversa em Mem0 e Graphiti.
- Telemetria do Mem0; telemetria do Leon (o README não cita).
- `OWNER.md`, QMD e a extração em segundo plano do Leon: não aparecem no README; vêm do estudo L-LE5 do [parqueado](../../arquivadas/decisoes/parqueado.md).
- Quais serviços o servidor Docker do Mem0 sobe; se o Mem0 roda totalmente offline com modelo local (a doc de OSS consultada não cita Ollama).
- Se o Leon exige um modelo para rodar.
- O texto dos arquivos `LICENSE` em si: a licença foi lida no README de cada repositório.

## Recomendação (curta)

**Nenhum agora; se a J13.1 provar a necessidade, começar pela consolidação sem dependência nova, com extração só quando o dono pedir ("lembra disso"), copiando o desenho do Leon (camadas, arquivo legível e editável, correção que vence a informação velha).**

Por quê:
- Mem0 e Graphiti, no padrão, exigem chave paga da OpenAI e, o Graphiti, um banco de grafos e telemetria ativa. Isso fere a regra do fork e o "0 % de CPU em repouso". Trazem esforço G.
- O Leon é uma aplicação inteira, não uma biblioteca; o que serve é o desenho, não o código.
- O armazenamento cifrado da J1 já existe e cabe a consolidação (esforço M), sem serviço novo.
- O PR #22 é complementar (procedimentos), não resolve perguntas sobre conversas.
- A busca atual é textual simples e pode ainda não ter sido esgotada; uma busca melhor sobre o que existe pode bastar.

**A decisão é do dono (J13.3).** A **J13.1** (10 perguntas reais em que a busca falhou) também é do dono e vem antes de qualquer integração; sem 10 falhas reais, a J13 termina em N/A.
