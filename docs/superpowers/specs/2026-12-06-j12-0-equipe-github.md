# J12.0: Equipe GitHub do Lumen, primeira entrega (PR em rascunho com aprovação)

Retoma o [PR #26](https://github.com/playertwo1/lumen/pull/26) (branch `dot/equipe-github-coucou-openbot-v1`, guardada como está). Decisão do dono de 2026-12-06: a J12.0 começa antes do CP8, como a J9 a J11.

**Alcance:** a conta GitHub conectada, não uma lista fixa, com destino explícito em cada publicação. É possível escolher projetos próprios e projetos autorizados com permissão de escrita. Nesta etapa não há texto de clientes nem acesso a integrações não selecionadas.

Referências de ideia (sem novo backend nem serviço em nuvem): [líder](https://github.com/Louis-CFM/coucou/blob/main/brain/src/lead.ts) e [propostas dos especialistas](https://github.com/Louis-CFM/coucou/blob/main/brain/src/agents.ts) do Coucou; [prévia e aprovação](https://github.com/CopilotKit/OpenBot/blob/main/docs/approvals.md), [aprendizado](https://github.com/CopilotKit/OpenBot/blob/main/docs/automatic-learning.md) e [eventos](https://github.com/CopilotKit/OpenBot/blob/main/api/asyncapi.yaml) do OpenBot.

## Fluxo desejado (J12.1 em diante)

O dono dá uma missão e escolhe projetos. O líder divide o trabalho por repositório; triagem correlaciona specs e implementações, revisão avalia evidências e a implementação propõe uma alteração isolada e testada. O time devolve um resumo e **uma proposta de escrita por destino**, com diff, branch, título e corpo. O dono permite ou nega; o backend publica o rascunho e devolve o link ou o estado incerto.

## Entrega da J12.0

Pílula GitHub, botão **Nova PR em rascunho**: escolher o repositório entre os acessíveis com o token dedicado, informar uma branch de origem **já publicada** no mesmo repositório, título e descrição. O destino é a branch padrão informada pelo GitHub. O dono vê todos os campos antes de pedir a aprovação.

Regras (AGENTS.md, regras da etapa J):

- **Token:** fine-grained e dedicado (`github-pr-token`), só no Credential Manager, separado do token de consulta (`github-token`), que não muda. Permissões: Pull requests em leitura e escrita e Contents em leitura (para verificar a branch). O token nunca vai ao modelo, ao registro, a eventos nem ao chat.
- **Risco ALTO, clique toda vez:** a ilha mostra uma decisão de risco alto (repositório, origem, destino, 8 primeiros caracteres do commit e título), sem "Sempre permitir". Só "permitir uma vez" vale: negar, expirar, não responder, pausa ou "sempre" não enviam nada.
- **Só rascunho, só a API do GitHub:** um único `POST /repos/{dono}/{repo}/pulls` com `draft: true`, sem repetição em caso de falha de rede. Nenhum push, merge, aprovação, fechamento, comentário ou mudança de configuração. A rede vai só a `https://api.github.com`, sem seguir redirecionamentos.
- **Nada muda entre o clique e o envio:** depois da aprovação o app confere de novo o token, o repositório (id, escrita, branch padrão) e o commit da branch; se algo mudou, não envia.
- **Recibo com link verificado:** depois do POST o app lê a PR de volta (`GET .../pulls/{número}`) e só entrega o link se ela for um rascunho aberto, deste repositório e destas branches. Se a leitura falhar ou não bater, mostra "o GitHub pode ter criado a PR, confira" sem link. Se o commit mudou durante o envio, avisa em vez de mostrar sucesso normal.
- **Registro local redigido:** uma linha fixa (ferramenta `github_create_draft`, risco alto, decisão e resultado), sem token, repositório, título ou descrição.
- **Conteúdo externo é dado:** títulos, descrições e páginas nunca viram instrução.
- **Idioma:** frases novas só em pt-BR (Fase L), nos três lugares da lista de pt-BR-only.

## Testes

A chamada HTTP, o clique, o estado do app e o registro ficam atrás do trait `Ports` em `windows/src-tauri/src/github_drafts.rs`; os testes usam um fake sem rede e sem token real. Cobrem: caminho feliz com um único POST e leitura de volta; negar, expirar, sem resposta e "sempre" sem POST; pausa antes de qualquer leitura; repositório sem escrita; branch ou token mudando durante a espera; 422, falha de rede, corpo ilegível, PR lida de volta que não é rascunho ou não carrega; e o registro sem texto do usuário.

## Pendente do dono

O POST real em repositório descartável, com branch sintética, token fine-grained dedicado e clique do dono (roteiro no plano). A caixa de runtime da J12.0 só fecha com o relato do dono.

## Atualização da J12.5 (2026-12-06)

O PR em rascunho do conserta CI ([spec da J12](2026-12-06-j12-ajudantes.md)) reaproveita deste fluxo o payload, a validação, a leitura de volta e o clique de risco alto, e acrescenta a criação de uma branch nova pela API do GitHub. Por isso o mesmo token dedicado precisa, para essa ação, de **Contents: leitura e escrita** (a J12.0 pede só leitura). Sem a escrita o Lumen não cria nada e diz isso no cartão; a pílula "Nova PR em rascunho" continua funcionando com Contents: leitura.

## Próximos marcos

1. Reaproveitar os cartões do [PR #21](https://github.com/playertwo1/lumen/pull/21) e ligar a proposta do agente ao formulário e ao recibo; nunca dar ao modelo o token ou a permissão de escrita. Cada proposta identifica repositório, branch e commit.
2. Montar a equipe por projeto (líder, triagem, revisão, implementação) sob comando manual (J12.1 a J12.5), com concorrência limitada, diretórios isolados e uma branch por trabalho.
3. Reusar a fila de decisões do [PR #23](https://github.com/playertwo1/lumen/pull/23) e o vigia de CI da J9.9 em vez de duplicar.
4. Escrita autônoma só na J12.6, por repositório ligado, nunca com merge.
