# Lumen para Windows 0.8.12

Esta versão leva as mudanças integradas na `main` depois da tag `windows-v0.8.11`: os núcleos do assistente proativo (#471 a #487) e as mudanças locais de 15/12.

Baixe `Lumen-Windows-0.8.12.msi` ou `Lumen-Windows-0.8.12-setup.exe` e execute. O instalador não tem assinatura digital; o Windows SmartScreen pode exibir um aviso. Nesse caso, clique em **Mais informações** e depois em **Executar assim mesmo**.

## Painel, Orbit e Hub
- Quadro do painel: Concluir e remarcar prazo (data e hora) das pendências do Orbit, com a ferramenta `orbit_remarcar_pendencia` (risco médio).
- Clima: previsão diária de até 7 dias.
- Ajudantes: repositórios da conta do `gh` numa lista.
- Navegação web: abrir o navegador numa janela própria do Lumen, só por clique.

## Assistente proativo (núcleos, sem tela nova)
- **#471, #472, #473, #474, #476, #484** — AP01 a AP05d: pauta, radar, observação, missão, silêncio, memória, canais, propostas e escolha de agente.
- **#486** — conversas na pauta (AP01.3) e persistência do silêncio (AP05).
- **#487** — persistência da missão (AP04.7) e silêncio carregado na partida.

## Validação
Testes sintéticos: `npm test` 1811/1811, `cargo test --lib` 2755, clippy e formatação sem avisos. Teste real: **NOT_RUN**.
