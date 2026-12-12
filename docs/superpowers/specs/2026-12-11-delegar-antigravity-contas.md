# Delegar ao Antigravity: margem das contas pelo OpenUsage

**Estado:** implementada na J11.8 e corrigida no mesmo dia (2026-12-11; código e testes sintéticos, teste real pendente). Complementa a J11.7 (o `delegar_codigo` abre o Antigravity quando o pedido nomeia `agente: "antigravity"`).

## Problema

O dono tem 3 contas do Antigravity (agy-fael, agy-shiny, agy-tayne). O OpenUsage já lê a cota de cada uma, e o Lumen precisa dizer ao dono qual delas tem margem antes de abrir a sessão.

## Descoberta que mudou o desenho (teste real, 2026-12-11)

O `agy` interativo (`agy -i`) **não troca de conta** por `GEMINI_HOME` nem por `HOME`/`USERPROFILE`. Rodando `agy usage` com essas variáveis apontando para as pastas do T3 de cada conta, a saída é sempre a da conta logada no cofre do Windows. Só o modo ACP do T3 separa contas.

Consequência: o Lumen **não pode prometer abrir numa conta escolhida**. Ele lê as três contas, mostra a margem e abre na conta logada no `agy`.

## Fontes já existentes (nada novo para instalar)

- **Roteador do OpenUsage:** `%LOCALAPPDATA%\OpenUsage.QuotaRouter\bin\OpenUsage.QuotaRouter.exe`.
  - `suggest --provider antigravity --model <modelo> --profile short` devolve um JSON com:
    - `recommendation`: com `alias` e `providerInstanceId`, ou `null`;
    - `alternatives`, `rejected` (cada item com `alias`, `providerInstanceId` e `reason`) e `noRecommendation.code`.
  - O roteador lê a ponte do OpenUsage com o token dele, que fica no Credential Manager. O Lumen nunca vê esse token.
  - A saída sai com código 0 quando há recomendação e com código diferente de 0 quando não há. Nos dois casos o JSON vem no stdout.

## Comportamento

1. **Consulta:** quando o pedido é do Antigravity, o Lumen chama o `suggest` uma vez, para montar o cartão. Sem argumentos de shell, com prazo de 5 s e saída limitada a 256 KB.
   - Modelo: `gemini-3-flash` por padrão. Se o pedido nomear um modelo (`modelo`), usa o dele. O modelo só vai à consulta de cota.
   - Perfil `short`.
2. **Cartão** (trecho do Antigravity):
   - **Com recomendação:** "Antigravity · abre na conta logada no agy. Margem pela cota do OpenUsage: agy-tayne (mais margem: …); agy-fael (com margem: …); agy-shiny (sem margem: …). Para usar a agy-tayne, delegue pelo T3 ou troque a conta com `agy login`." A conta recomendada vai primeiro na lista.
   - **Sem recomendação** (`no_candidates`): "Antigravity · abre na conta logada no agy. Nenhuma conta agy com margem: agy-fael: …; agy-shiny: …."
   - **Roteador indisponível** (`router_off`, ausente, falha, prazo, saída inválida ou grande demais): "Antigravity · abre na conta logada no agy. Cota das contas agy indisponível."
3. **Execução:** abre sempre o `agy -i <pedido>` normal, na conta logada. Sem `GEMINI_HOME`, sem `HOME`, sem `AGY_ACP_FORCE_FILE_STORAGE` e sem pasta do T3. A abertura não recebe ambiente nenhum.
4. **Uma consulta por cartão:** a execução reaproveita o cartão mostrado se o pedido for o mesmo, o modelo for o mesmo e o cartão ainda for recente (10 min). Só consulta de novo quando não há cartão válido.
5. **Pedido de conta:** o campo `conta` saiu do schema. Se o modelo mandar `conta` mesmo assim, a ferramenta recusa e diz que o agy abre na conta logada (para trocar, `agy login`).
6. **O `auto` continua escolhendo só Claude Code e Codex.** O Antigravity só entra quando o pedido o nomeia.

## Regras

- **Sem gravação:** só leitura. O Lumen não grava nada do OpenUsage nem do T3 e não lê token, `accounts.dat`, `router.json` nem a pasta do T3.
- **Registro sem dados pessoais:** o registro guarda a ferramenta, o agente e o resultado. Não guarda o pedido, a pasta nem a conta (o Lumen não sabe qual conta o `agy` usou).
- **Risco do `delegar_codigo`:** continua médio.

## Testes

- **Parser:** JSON sintético para recomendação, `no_candidates`, `router_off`, JSON inválido e saída grande demais; código de saída diferente de 0 com JSON válido.
- **Cartão:** as três situações, com os textos acima; motivo longo cortado.
- **Execução:** a abertura recebe só pasta, pedido e agente; `launch.rs` não põe variável de conta em nenhum agente (`GEMINI_HOME`, `HOME`, `USERPROFILE`, `AGY_ACP_FORCE_FILE_STORAGE`).
- **Pedido:** `conta` é recusada e o schema não a tem; `modelo` só vale com o Antigravity.
- **Cartão reaproveitado:** vale para o mesmo pedido e modelo, dentro do prazo; não vale para outro modelo nem depois do prazo.
- **Prazo:** um processo falso que estoura o prazo não bloqueia.
- **Teste real (pendente):**
  - o cartão mostra as 3 contas com as margens que o app do OpenUsage mostra;
  - a abertura acontece na conta logada no `agy` (conferido no `agy`).

## Feito (J11.8, corrigido em 2026-12-11)

- [x] Consulta ao `suggest` pelo `OpenUsage.QuotaRouter.exe` em `windows/src-tauri/src/delegar_contas.rs`, sem shell, prazo de 5 s e saída de até 256 KB; código de saída diferente de 0 vale se o JSON vier.
- [x] Cartão com a margem das 3 contas e o texto "abre na conta logada no agy" (três situações).
- [x] Execução sem variável de conta: `launch.rs` volta ao estado anterior à J11.8; sem pasta sha256 do T3 nem `GEMINI_HOME`.
- [x] Campo `modelo` opcional (padrão `gemini-3-flash`), validado; campo `conta` retirado.
- [x] Uma consulta por cartão: a execução reaproveita o cartão mostrado.
- [x] Testes sintéticos: parser, cartão, execução sem ambiente, pedido, reaproveitamento do cartão, prazo.
- [ ] Teste real (cartão com as 3 margens do OpenUsage e abertura na conta logada, conferida no `agy`): pendente.
