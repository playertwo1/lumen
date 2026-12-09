# Ponte do Orbit com a placa pelo relay (2026-12-09)

Contexto: a placa do Orbit (repositório `orbit-placa`) lia o Orbit direto pela rede local e caía em "Desatualizado" sempre que o IP do PC mudava ou a placa estava em outra rede. O dono cancelou a migração para MQTT e escolheu o relay da Cloudflare (`assistente-relay`, rotas `/v1/orbit/<sala>`), com o Lumen fazendo a ponte.

### P1 - Dados do Orbit no relay, sem cifra (exceção à D2, D24 e D31 e à regra "Conteúdo do trabalho" do AGENTS.md)
- Pergunta: a ponte manda o resumo, as tarefas, a agenda, a revisão e as mensagens do Orbit à Cloudflare. Cifrar de ponta a ponta ou abrir uma exceção na regra?
- Decisão: exceção. A ponte envia ao relay, sem cifra, as mesmas respostas da API `/api/device` que a placa já recebe na rede local. Elas ficam no Durable Object da conta Cloudflare do dono, atrás da chave do relay.
- Por quê: o dono quer a solução mais simples; a cifra exigiria mudar a placa, o Worker e a paginação.
- Descartado: cifrar com AES-GCM (recomendação de Claude, por serem dados de clientes).
- Mão única: o que for ao relay deixa de ser só local.
- Continua valendo: nada do Orbit em código, docs, fixtures, logs ou no sync com a Segunda Mente. O log da ponte guarda só códigos e contagens.
- Revisar se: algum cliente exigir sigilo por contrato, ou o relay passar a ser compartilhado.

### P2 - O Lumen volta a falar com a placa, só por esta ponte (revê em parte a D18)
- Decisão: a ponte entra no Lumen e só liga quando as quatro chaves dela estão no Credential Manager. Nada do código antigo da placa (MQTT, pareamento, status de agentes) volta.
- Intervalos: a fila de ações da placa é lida a cada 2 s (o Worker segura a placa por até 7 s esperando a resposta), e os dados do Orbit são enviados a cada 15 s. É uma exceção ao mínimo de 1 minuto dos vigias, pedida pelo dono.
- Escrita no Orbit: a ponte só repete as ações que a própria placa pediu, pela API de aparelho do Orbit (o mesmo caminho da rede local, com uma credencial de aparelho). O Lumen não cria ações por ela; as escritas do próprio Lumen continuam só pelo MCP (D31).
- Revisar se: o consumo de CPU ou rede com a ilha escondida incomodar.
