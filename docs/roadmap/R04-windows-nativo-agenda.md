# R04 — Windows nativo, agenda e abertura

**Estado:** Em andamento. **Checkpoint:** CP-R04. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** o Lumen se comporta como app nativo do Windows: abertura, notebook, botões de comando, agenda e idioma.
**Pré-requisito:** o app instalado nas versões indicadas em cada item (0.7.10 a 0.7.40).

## Checklist

- [ ] **Cristal na abertura (0.7.10, 0.7.11 e 0.7.13):** ícone no Menu Iniciar, janela de abertura e saudação da ilha. [Roteiro](../arquivadas/etapas/l8-ajustes-uso-real.md) `teste do dono`
- [ ] **M2 no notebook (0.7.14):** volume, brilho (e se o monitor externo responde por DDC/CI), apps, janelas, mídia e energia; ver se o notebook é "Modern Standby" e se `suspender` aparece. Com um monitor só, registrar HARDWARE INDISPONÍVEL para o teste de dois monitores. [Roteiro](../arquivadas/etapas/m2-windows-nativo.md) `teste do dono`
- [ ] **M2.7, 3 casos de borda:** retomar da suspensão, app ausente e troca do dispositivo de áudio. [Roteiro](../arquivadas/etapas/m2-windows-nativo.md) `teste do dono`
- [ ] **M2b, botões de comando (0.7.19):** passar o mouse na pílula, clicar o raio e testar os 12 botões (mídia, volume, brilho, janelas lado a lado, bloquear tela); a barra cabe na pílula, inclusive nas bordas; todo botão alcançável por Tab, com nome e dica; esconder e reordenar em Ditado → Ajustes e reiniciar para ver se a escolha fica. [Roteiro](../arquivadas/etapas/m2b-botoes-de-comando.md) `teste do dono`
- [ ] **Google Agenda (0.7.36):** conectar a conta e ver a agenda principal ao lado do Cal.com, com o fuso do evento; reconexão se o Google revogar o acesso; uma leitura real depois do oitavo dia. O cache some ao fechar o Lumen. A F13-05 continua aberta. `teste do dono`
- [ ] **Traduções do Windows (0.7.40):** Configurações, Ilha, erros e plurais em português no app instalado. `teste do dono`

## Checkpoint CP-R04

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| Abertura: ícone no Menu Iniciar e janela de abertura aparecem; a saudação da ilha funciona | PENDENTE | |
| Notebook: volume, brilho, apps, janelas, mídia e energia respondem pelo assistente | PENDENTE | |
| Casos de borda da M2.7 (suspensão, app ausente, troca de áudio) PASS | PENDENTE | |
| Botões de comando: 12 botões alcançáveis por Tab, com nome e dica, e a barra cabe na pílula | PENDENTE | |
| Google Agenda: a agenda principal aparece com o fuso do evento; a reconexão funciona | PENDENTE | |
| Traduções em português no app instalado, sem texto em inglês | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
