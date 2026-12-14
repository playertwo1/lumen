# Lumen para Windows 0.8.10

Esta versão leva as mudanças integradas na `main` depois da tag `windows-v0.8.9`: o lote E (#416, com as PRs #410 a #414) e a #417. As alterações são listadas por PR:

Baixe `Lumen-Windows-0.8.10.msi` ou `Lumen-Windows-0.8.10-setup.exe` e execute. O instalador não tem assinatura digital; o Windows SmartScreen pode exibir um aviso. Nesse caso, clique em **Mais informações → Executar mesmo assim**.

## Ilha
- **#417** — a ilha pode ficar grudada embaixo, nas laterais e nos quatro cantos, com o desenho de aba saindo da borda da tela; nas laterais a posição arrastada marca o meio da ilha, e o painel grande abre a partir do lugar dela. Novo evento `island-dock` e comando `island_dock`.

## Ditado
- **#414** — nova fase `clipboardFailed` na pílula de ditado: falha da área de transferência mostra mensagem própria e não aparece mais como "Microfone indisponível".
- **#412** — `flow_copy`, `flow_mic_test_start` e `flow_mic_test_stop` executam o trabalho bloqueante com `spawn_blocking`, fora da thread principal da interface.

## Proativo
- **#410** — janelas de fala calculadas no horário local do Windows (`GetLocalTime`), em paridade com as regras da interface, e agendador sem uso removido.

## Anotador
- **#411** — o console de JSON/YAML das personas virou a gaveta recolhível "Ferramentas avançadas", a amostra sintética saiu, e restaurar as 15 personas padrão pede confirmação.

## Visual
- **#413** — `painel.css` migrado para os tokens compartilhados `--hub-*` e `--radius-*` de `tokens.css`, chips de status do CI com contraste AA e verificação estática de desvio de CSS no CI.

## Integração
- **#416** — lote E, que integrou as PRs #410 a #414 e foi testado em conjunto antes do merge.
