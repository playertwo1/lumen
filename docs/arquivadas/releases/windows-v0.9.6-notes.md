# Lumen Windows `0.9.6`

**Data:** 2026-12-24

Baixe `Lumen-Windows-0.9.6-setup.exe` ou `Lumen-Windows-0.9.6.msi` e execute. O instalador não tem assinatura digital; se o SmartScreen avisar, clique em **Mais informações** e em **Executar assim mesmo**.

Entra o que foi para a `main` depois da tag `windows-v0.9.5`.

## Novidades

- **Aba GitHub:** vista Repositórios com lista paginada dos seus repositórios pelo `gh`, busca, favoritos locais e cache por conta. Sem rede, mostra a lista guardada com a hora; com o token recusado ou outra conta, ela some.
- **Triagem de PRs e issues:** por repositório, PRs em todos os estados, issues abertas e a última release, com origem e hora. O CI só aparece como verde quando conferido no commit da cabeça da PR. É só leitura: não faz merge nem autoriza nada.
- **Resumo e vigias:** a pausa automática aparece com o botão "Religar", e um resumo que não saiu fica marcado como "pulado" no histórico.
- **Agenda:** Orbit configurado que não responde aparece como indisponível, e a página relê sozinha quando ele volta.
- **Voz:** quando a pausa rápida recusa um pedido de voz, a ilha avisa.
- **Checagem com IA das falas:** só chama o modelo quando há novidade, exige resposta em JSON e tenta de novo aos 15 e 30 minutos em caso de falha.
- **Visual:** os personagens não cobrem mais o texto do banner.

## Licenças

- O instalador agora inclui a lista de licenças de terceiros (inclusive a MPL-2.0 do `selectors`).
- O `espeak-ng` (GPL-3.0) saiu do build do Windows: o app só usa reconhecimento de fala e separação de falantes.

## Interno

- Consolidação da PR #752: liberação de travas no áudio do ditado, limite nos caches de conversas, correções do pró-ativo e do radar, limpeza de código sem ligação e ajustes de CI.

## Observações

- O defeito do Shift direito foi apenas investigado (causa não confirmada). **Não há correção nesta versão.**
- Voz, celular e uso por vários dias seguem pendentes de validação real.

## Não testado em hardware

- Instalação no PC real, voz, celular e conta GitHub real: não testados.
