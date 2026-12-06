# J15 — plano (primeira metade)

Spec: [J15 — Computer use](../../roadmap/ajudante/J15-computer-use.md). Branch `feat/j15-computer-use`, um PR. Começou antes do CP8 por decisão do dono em 2026-12-06 ("Yes, start J15"). Sem dependência nova de crate ou npm.

## Divisão

- **Esta PR:** J15.0a (só o contrato), J15.0b, J15.0c, M5.1, M5.2, M5.3. **Só lê:** nenhum clique nem digitação existe.
- **Próxima PR:** M5.4 a M5.8 (clicar e digitar, robustez, várias etapas, bloqueios de segurança, fechamento).

## Contratos

1. **Chave geral (J15.0b).** `computer_use/autorizacao.rs`: `Config { ligado: false, apps: [] }` em `%APPDATA%\Coucou\computador.json`, revalidada ao ler. Em Ajustes (página "Controle do PC", acima da lista) o interruptor pede uma confirmação ao ligar. Lida de novo a cada leitura: desligar vale na hora.
2. **Lista de apps (M5.3).** Até 20 nomes, sem repetição (sem diferenciar maiúsculas), sem controles nem `-` no início. `Config::autoriza(app)`: chave desligada → recusa; app fora da lista → recusa com explicação que nomeia o app e diz que só o dono acrescenta.
3. **Adaptador (M5.1).** `computer_use/adaptador.rs`: `Processo` e `Localizador` (traits; os testes usam falsos). Executável: `agent-desktop.exe` no PATH ou o binário do pacote npm global em `%APPDATA%\npm\node_modules\agent-desktop\bin` (nunca o `.cmd`, que passaria pelo `cmd.exe`). `Command` com `args`, sem shell, stdin nulo, sem janela de console, prazo de 5 s (`version`) e 10 s (leitura), saída limitada a 2 MiB. `conectar` lê `version` e exige a série 1.3 em diante (antes da 2). Estados: ausente, incompatível, pronto, falhou. Ausente ou incompatível: nada mais é tentado.
4. **Interface do Agent Desktop usada (1.3.1):** `version`, `list-windows [--app N] [--timeout-ms MS]`, `snapshot --app N [--window-id ID] -i --compact --timeout-ms MS`. Envelope `{"ok":bool,"data":...|"error":{"code":...}}`. Nenhum comando de ação.
5. **Ferramenta `ler_tela` (M5.2).** Risco baixo, capacidade `computer_use` só no chat do Lumen. Entrada `{acao: janelas|elementos, app?, janela?}`. Janelas de apps fora da lista nem aparecem. A árvore vira uma lista plana (teto de 150 elementos); nó de senha (papel, estado ou nome com password/senha/secure/protected) entra sem nome, valor nem referência. O resultado leva o aviso de que o texto da tela é dado, não instrução. `audit_summary` só traz a contagem; os arquivos da leitura não chamam `log`.
6. **Contrato do resultado (J15.0a).** `computer_use/resultado.rs`: `Via { Acessibilidade, MouseTeclado }`, `Desfecho { AcaoEnviada, EfeitoConfirmado, ElementoNaoEncontrado, Timeout }`, `ResultadoAcao { via, desfecho }`, e só `EfeitoConfirmado` é sucesso. Usado pela M5.4; nada o chama ainda.
7. **0 % de CPU.** Nenhum vigia, laço ou timer. O diagnóstico roda uma vez quando a página abre; a leitura, quando o chat pede.

## J15.0c — candidatos reserva

`agent-desktop` é o principal (instalado, versão 1.3.1). Reservas, sem teste nesta PR:
- **`cua-driver` (trycua/cua).** Licença conferida na página oficial do repositório em 2026-12-06: o repositório diz que tudo fora de "Cua Spaces" e "Cua Driver Bench" é MIT; o Cua Driver cai na regra geral (MIT); o Bench é FSL-1.1-MIT e a extensão opcional `cua-perception` não é MIT (inclui artefatos de modelo AGPL-3.0, não usar). Lista o Windows entre as plataformas. Compatibilidade real com o Lumen: não verificada.
- **Helper do QwenPaw:** licença não verificada.
Nada é instalado nem baixado.

## Arquivos

- Novos: `windows/src-tauri/src/computer_use/{mod,autorizacao,adaptador,leitura,resultado}.rs`, `windows/src/core/computador.ts`, `windows/src/hub/pages/computador.ts`, `windows/tests/computador.test.mjs`.
- Editados: `lib.rs` (módulo e 4 comandos), `mochi/registry.rs` (registro), `mochi/chat_bridge.rs` (capacidade), `hub/shell.ts` e `hub/pages.ts` (página nova, nenhuma tela existente muda).
- Frases só em pt-BR, nos três lugares: `i18n/extra.json`, `PT_BR_ONLY` em `i18n.rs`, `tests/i18n.test.mjs`.

## Testes (sintéticos; nada toca a tela real)

Rust: autorização (padrão desligado e vazio, fora da lista, normalização); adaptador (ausente, versão incompatível, saída inválida, código de saída ≠ 0, prazo, argumentos separados, só comandos de leitura); `ler_tela` (só no chat, risco baixo, chave desligada, app fora da lista, ausente sem tentar nada, senha nunca lida, janelas fora da lista escondidas, texto nunca no registro, teto); contrato do resultado. TypeScript: lista, frases do diagnóstico, sem timer.

## NOT_RUN

Teste real com o `agent-desktop` na tela e no Bloco de Notas (CP15); a forma exata da saída de `list-windows` foi lida só da documentação (o código aceita `data.windows` ou uma lista em `data`).

Rollback: remover o módulo e a página; a chave nasce desligada, então nada muda para quem não a ligar.
