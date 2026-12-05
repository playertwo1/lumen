# Equipe GitHub do Lúmen: Coucou + OpenBot

**Alcance:** a conta GitHub conectada, não uma lista fixa, com destino explícito em cada publicação. É possível escolher projetos próprios e projetos autorizados com permissão compatível. Nesta etapa não há texto de clientes nem acesso a integrações não selecionadas.

- Coucou: [líder](https://github.com/Louis-CFM/coucou/blob/main/brain/src/lead.ts), [propostas dos especialistas](https://github.com/Louis-CFM/coucou/blob/main/brain/src/agents.ts) e [caderno](https://github.com/Louis-CFM/coucou/pull/1273).
- OpenBot: [prévia e aprovação](https://github.com/CopilotKit/OpenBot/blob/main/docs/approvals.md), [aprendizado](https://github.com/CopilotKit/OpenBot/blob/main/docs/automatic-learning.md) e [eventos](https://github.com/CopilotKit/OpenBot/blob/main/api/asyncapi.yaml). Reaproveitar as ideias, não outro backend ou serviço em nuvem.

## Fluxo desejado

O dono dá uma missão e escolhe projetos. O líder divide o trabalho por repositório; triador correlaciona specs e implementações, revisor avalia evidências, e implementador propõe alteração isolada e testada. O time devolve um resumo, **uma proposta de escrita por destino**, com diff, branch, título e corpo. O usuário permite ou nega; o backend publica o rascunho e devolve link ou estado incerto. As correções autorizadas podem virar sugestões de habilidades por projeto; ativação é manual.

## V1 incluída nesta PR

Pílula GitHub → **Nova PR em rascunho** → selecionar repositório dentre os acessíveis com o token dedicado, uma branch de origem **já publicada** no mesmo repositório, título e descrição. O destino é a branch padrão informada pelo GitHub. Veja todos os campos antes de pedir autorização; a ilha exibe uma decisão de alto risco, sem **Sempre permitir**, com destino, título e SHA. Sem decisão positiva (ou com pausa) não há POST. A UI mostra a PR criada a partir do recibo verificado e diferencia conflito de commit de sucesso normal. Se a API responder de forma incerta, conferir em GitHub antes de repetir. Nenhum push, comentário, merge, fechamento ou alteração de configuração.

Use em Ajustes → Integrações → GitHub um token **fine-grained dedicado**, limitado aos repositórios em que você aceita abrir PR, com **Pull requests: leitura e escrita** e **Contents: leitura** para verificar a branch. Não substituir o token de consulta. Campos e token não são enviados a nenhum modelo pelo fluxo. Páginas, título ou corpo são dados, nunca gatilhos. A consulta não lista repos sem push porque o piloto só aceita PR entre branches do mesmo repo. Repositórios fora do token não são visíveis; isso não é um limite fixo do Lúmen.

## Próximos marcos

1. Reaproveitar os cartões do [OpenBot #21](https://github.com/playertwo1/lumen/pull/21) e ligar a proposta do agente ao formulário e ao recibo acima; nunca conceder ao modelo o token ou a permissão de escrita. Cada proposta identifica repositório, branch e commit, não o último repositório selecionado. Não mudar as specs #21–#24 em paralelo.
2. Montar no Hub a equipe por projeto (líder, triagem, revisão, implementação), primeiro sob comando manual, usando hooks e integrações já existentes. Para vários projetos, limitar concorrência e isolar diretórios; uma branch por trabalho, sem editar uma branch em uso por outro agente. Nunca pedir exploração ofensiva; revisão de bugs e CI usa análise defensiva.
3. Reusar [#22](https://github.com/playertwo1/lumen/pull/22) para aprendizado local, opt-in, com sugestão/versão aprovadas por projeto; [#23](https://github.com/playertwo1/lumen/pull/23) para a fila de decisões e [#24](https://github.com/playertwo1/lumen/pull/24) apenas se um agente externo precisar emitir estados.
4. Só depois avaliar geração de branch/PR inteiramente no fluxo, agendamento e cota por provedor. Não existe escrita autônoma neste plano; nenhuma etapa permite merge automático.
