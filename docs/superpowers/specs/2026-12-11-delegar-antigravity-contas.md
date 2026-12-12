# Delegar ao Antigravity na conta com mais margem (OpenUsage)

**Estado:** implementada na J11.8 (2026-12-11; código e testes sintéticos, teste real pendente). Complementa a J11.7 (o `delegar_codigo` abre o Antigravity quando o pedido nomeia `agente: "antigravity"`).

## Problema

O dono tem 3 contas do Antigravity (agy-fael, agy-shiny, agy-tayne). O T3 já as separa, e o OpenUsage já lê a cota de cada uma. O Lumen abre o `agy` sempre na conta padrão e não sabe qual delas tem margem.

## Fontes já existentes (nada novo para instalar)

- **Roteador do OpenUsage:** `%LOCALAPPDATA%\OpenUsage.QuotaRouter\bin\OpenUsage.QuotaRouter.exe`.
  - `suggest --provider antigravity --model <modelo> --profile short` devolve um JSON com:
    - `recommendation`: com `alias` e `providerInstanceId`, ou `null`;
    - `alternatives`, `rejected` (cada item com `alias`, `providerInstanceId` e `reason`) e `noRecommendation.code`.
  - O roteador lê a ponte do OpenUsage com o token dele, que fica no Credential Manager. O Lumen nunca vê esse token.
  - A saída sai com código 0 quando há recomendação e com código diferente de 0 quando não há. Nos dois casos o JSON vem no stdout.
- **Contas no T3:**
  - Cada instância (`antigravity`, `antigravity_agyshiny`, `antigravity_agytayne`) tem a pasta `~/.t3/userdata/providers/antigravity/<sha256(providerInstanceId) em hex>`.
  - O T3 roda o `agy` com `GEMINI_HOME=<essa pasta>` e `AGY_ACP_FORCE_FILE_STORAGE=1`.

## Comportamento

1. **Escolha da conta:** quando o `delegar_codigo` vai abrir o Antigravity, o Lumen chama o `suggest`, com argumentos, sem shell, com prazo de 5 s e saída limitada a 256 KB.
   - Modelo: `gemini-3-flash` por padrão. Se o pedido nomear um modelo, usa o dele.
   - Perfil `short`.
2. **Com recomendação:** o cartão de clique mostra "Antigravity · conta agy-shiny (mais margem)" junto com o motivo curto. Ao clicar, abre o `agy -i <pedido>` com o `GEMINI_HOME` daquela conta.
   - A pasta precisa existir e ter `antigravity-cli/`. Se não tiver, abre na conta padrão e avisa no cartão.
3. **Sem recomendação** (`no_candidates`, todas abaixo da reserva): o cartão mostra a lista "agy-fael: semanal 0%; …".
   - O Lumen nunca escolhe uma conta em silêncio.
   - O cartão deixa escolher a conta, com um botão por conta mapeada. O padrão continua sendo a conta padrão.
   - Sem clique, nada abre.
4. **Conta nomeada:** se o pedido nomear `conta: "agy-tayne"`, essa conta vence a cota. O cartão mostra a margem dela.
5. **Roteador ausente, desligado (`router_off`) ou com falha:** abre como hoje, na conta padrão, e o cartão diz "cota das contas agy indisponível".
6. **O `auto` continua escolhendo só Claude Code e Codex.** O Antigravity só entra quando o pedido o nomeia. Incluí-lo no `auto` fica para depois do teste real.

## Regras

- **Sem gravação:** só leitura. O Lumen não grava nada do OpenUsage nem do T3 e não lê token, `accounts.dat` nem `router.json`.
- **Registro sem dados pessoais:** o registro guarda a conta escolhida (alias) e o resultado, sem o pedido nem caminhos pessoais.
- **Risco do `delegar_codigo`:** continua médio.

## Testes

- **Parser:** com JSON sintético para recomendação, `no_candidates`, `router_off`, JSON inválido e saída grande demais.
- **Pasta da conta:** `sha256("antigravity_agyshiny")` deve dar `a515357e…`.
- **Variáveis da conta:** a montagem do ambiente (`GEMINI_HOME`, `AGY_ACP_FORCE_FILE_STORAGE`) chega ao `Command` sem shell.
- **Prazo:** um processo falso que estoura o prazo não bloqueia.
- **Teste real:**
  - o cartão mostra as 3 contas com as margens que o app do OpenUsage mostra;
  - abrir na conta recomendada usa aquela conta, conferido no `agy`.

## Feito (J11.8)

- [x] Consulta ao `suggest` pelo `OpenUsage.QuotaRouter.exe` em `windows/src-tauri/src/delegar_contas.rs`, sem shell, prazo de 5 s e saída de até 256 KB; código de saída diferente de 0 vale se o JSON vier.
- [x] Pasta da conta por SHA-256 (crate `ring`, como em `agy_t3.rs`) e validação por `antigravity-cli`.
- [x] `launch.rs`: `launch_session_com_ambiente` leva `GEMINI_HOME` e `AGY_ACP_FORCE_FILE_STORAGE=1` até o `Command`, só na conta escolhida.
- [x] `delegar.rs`: consulta no planejamento, cartões das situações, conta nomeada (`conta`) vence a cota, execução com o ambiente da conta e registro com o alias.
- [x] Campo `modelo` opcional (padrão `gemini-3-flash`), validado; a spec pede que o pedido possa nomear o modelo.
- [x] Testes sintéticos: parser, pasta da conta, cartões, prazo, env no `Command` sem shell.
- [ ] Um botão por conta no cartão: não feito, o cartão de clique só tem texto. A escolha de outra conta é pelo pedido (`conta`).
- [ ] Teste real (cartão com as 3 margens do OpenUsage e abertura na conta recomendada, conferida no `agy`): pendente.
