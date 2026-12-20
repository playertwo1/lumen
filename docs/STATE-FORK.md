# STATE do fork — ponto de retomada

**Atualizado:** 2026-12-18 · **Última release:** [`windows-v0.8.18`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.18) (pacote reprodutível da extensão do Firefox, atualização automática e o botão de instalar no Hub; a extensão ainda não está assinada; teste real NOT_RUN, nas [notas da versão](arquivadas/releases/windows-v0.8.18-notes.md)). Antes dela: [`windows-v0.8.17`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.17) (a base do Firefox em preparação, ditado sem login, ✕ e Esc na voz do agente e Esperando você com recuperação; teste real NOT_RUN, nas [notas da versão](arquivadas/releases/windows-v0.8.17-notes.md)). Antes dela: [`windows-v0.8.16`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.16) (voz do agente na pílula, trava de risco na web, Esperando você, rotinas, memória e status do Lumen na ilha; teste real NOT_RUN, nas [notas da versão](arquivadas/releases/windows-v0.8.16-notes.md)). Antes dela: [`windows-v0.8.15`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.15) (o atalho do agente e o acesso a apps e sites com confirmação, a navegação no Edge ou Chrome já abertos e o assistente proativo, que segue em teste; validação real pendente, nas [notas da versão](arquivadas/releases/windows-v0.8.15-notes.md)). Antes dela: [`windows-v0.8.10`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.10) (o lote E e a #417 integrados depois da 0.8.9: ilha grudada em qualquer borda e canto, falha da área de transferência separada no ditado, falas no horário local, gaveta de personas e painel com tokens compartilhados; o teste real está NOT_RUN, no [registro de releases](arquivadas/releases/releases-windows.md#windows-0810--o-lote-e-e-a-ilha-em-qualquer-borda)). Antes dela: [`windows-v0.8.9`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.9) (os lotes A a D e a correção do WhatsApp integrados depois da 0.8.8: acessibilidade e foco, ditado e captura de voz, proativo com fila de avisos, WhatsApp, e-mail direto; o teste real está NOT_RUN, no [registro de releases](arquivadas/releases/releases-windows.md#windows-089--as-mudanças-dos-lotes-a-a-d-e-a-correção-do-whatsapp)). Antes dela: [`windows-v0.8.8`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.8) (as 90 mudanças integradas depois da 0.8.7: acessibilidade WCAG, paleta de comandos, proativo com política única, ditado e colagem seguros, e-mail, 0% de CPU no notebook; o teste real está NOT_RUN: ditado, voz, colagem, UI Automation, leitor de tela, atalhos novos e e-mail com contas reais, no [registro de releases](arquivadas/releases/releases-windows.md#windows-088--as-90-mudanças-integradas-depois-da-087)). Antes dela: [`windows-v0.8.1`](https://github.com/playertwo1/lumen/releases/tag/windows-v0.8.1) (ditado PT-BR inspirado na Arara 0.7.0; o teste real está NOT_RUN no [registro de releases](arquivadas/releases/releases-windows.md)) · **Etapa da vez:** a [validação real](ROADMAP-FORK.md#2-validação-real) do que já saiu. Na `main` sem release: nada além da 0.8.18. Em PR: a ilha grande ajustada aos mockups (`feat/ilha-grande-mockups`, [spec](superpowers/specs/2026-12-11-ilha-grande-mockups.md)), validada só na prévia do navegador; o teste real fica no grupo (c).

Este arquivo guarda só o estado atual e a próxima ação. **Tudo o que falta fazer está no [ROADMAP-FORK](ROADMAP-FORK.md)**, o único lugar com pendências; o registro do que já foi feito está em [`arquivadas/`](arquivadas/), e o histórico deste arquivo até a reorganização em [arquivadas/state/](arquivadas/state/state-ate-2026-11-17.md).

## Onde estamos

Em 20/12/2026, [voz e automação](superpowers/specs/voz-lumen/motores.md) ganhou 28 subfatias em AV7–AV10 e 28 novas imagens. DeskDive e Freefall são candidatos opcionais, sem homologação. Nenhum motor externo instalado ou validado nesta revisão.

Em 18/12/2026 foram planejadas [AV0 a AV9, incluindo AV5a](ROADMAP-FORK.md#voz-arara-e-deskdive) para ditado local e controle por voz. Implementação e validação real pendentes. AV0 começa pelo relato da prévia ausente e da colagem irregular. A fila de validação atual continua em vigor.

| Etapas | Estado |
|---|---|
| L0–L7, M0, M1, L9–L11 | Concluídas e arquivadas (L9–L11 dispensadas pelo dono, e a placa ESP32 saiu do app na `0.7.53`) |
| L8, M2, M2b, ditado e Anotador, MailCraft, cotas, Google Agenda, OpenBot 01 | Publicadas; teste real pendente (grupos (a) e (d) da [validação real](ROADMAP-FORK.md#2-validação-real)) |
| J0–J7 | Publicadas na `0.7.47`; teste real pendente, é a semana de uso da J8 (grupo (b)) |
| J9, J10, J10b, J11, J12, J14, J15, J16 | Publicadas da `0.7.48` à `0.7.54` (J11.4 na `0.7.54`), por decisão do dono antes do CP8; teste real pendente (grupo (c)) |
| J17 | Parte automatizável na `0.7.53`; CP17 é o último teste (grupo (e)) |
| J8 | Não iniciada; é a conferência de toda a etapa J no fim da semana de teste da J0–J7. Não bloqueia nada |
| J13 | Sem código; J13.1 aguarda as 10 perguntas do dono |
| Integração Google, L6.5, Anotador A2, ideias do LangBot (L-LB1, L-LB2, L-LB5) e do Dot, Muse e Claude Duet (L-DU1 a L-DU12, [estudo](superpowers/specs/2026-12-12-estudo-dot-muse-duet.md)) e do OpenMausBot (L-MB1 a L-MB10, [estudo](superpowers/specs/2026-12-12-estudo-openmausbot.md); L-MB1 a L-MB4 e L-MB9 em PR) | Próximo trabalho novo, só depois da validação e das decisões |
| 0, 1, 2, 2B, 2C | Pausadas (D-053) |

**Mission Control** entrou como [trabalho novo em 12 etapas](ROADMAP-FORK.md#mission-control). MC00 aguarda pesquisa e parecer. A prioridade atual de validação real permanece.

O [assistente pessoal proativo](ROADMAP-FORK.md#assistente-pessoal-proativo-no-windows) tem 17 decisões confirmadas e planejamento consolidado. Em 15/12 a AP00 fez o [inventário](superpowers/plans/proativo/AP00-inventario.md) (27 ferramentas, J6/J9/J15/J16, O2–O6, MC01–MC11) e cinco provas sintéticas de negação e pausa, com PASS. Achados: o app instalado é a 0.8.9 e não a 0.8.10; cancelar uma ferramenta bloqueante deixa o efeito incerto. A medição real (CPU em repouso, pausa no app instalado) está NOT_RUN, e a caixa da AP00 continua aberta. A prioridade de validação real permanece.

## Próxima ação

1. **[Próxima release](ROADMAP-FORK.md#1-próxima-release)** (0.7.56) com a correção do painel (PR #91). `NOT_RUN` no uso real: na 0.7.55, a ilha trocar para o agente que começa a trabalhar (Antigravity pelo terminal, pelo T3 e pelo app) sem roubar o foco de outro agente ocupado; na 0.7.56, as conversas, a resposta pelo painel e o Excluir nos e-mails não lidos.
2. **[Validação real](ROADMAP-FORK.md#2-validação-real), em ordem:** base em uso, J0–J7, J9 a J16, OpenBot 01 e CP17 por último.
3. **[J8](ROADMAP-FORK.md#3-j8-conferência-de-utilidade)** ao fim da semana de teste da J0–J7; o resultado pode ajustar qualquer fase.
4. **[Decisões do dono](ROADMAP-FORK.md#4-decisões-do-dono):** POST real da J12.0, J13.1, J14.5, visita fora da lista na J16, o que seguir no Anotador e a rotina com instrução (L-LB3, esbarra na D10).

As pendências técnicas conhecidas (L8.4, L8.5, README da M2, medição release da A0, upgrade sintético da 0.7.25) estão na [seção 5 do roadmap](ROADMAP-FORK.md#5-pendências-técnicas).

## Resolvido recentemente

- 18/12: release 0.8.18 publicada, com a NW-A.9 (#611): pacote e atualização da extensão do Firefox e o botão de instalar; falta a assinatura na Mozilla, que depende da conta do dono.
- 17/12: release 0.8.17 publicada e instalada no PC; antes dela entraram o Firefox NW-A.1 a NW-A.8 (#597, #599, #600, #605 a #609), a L8.4 (#593), o cancelamento da voz (#595) e o Esperando você com recuperação (#592).
- 17/12: release 0.8.16 publicada e instalada; 35 PRs mescladas antes dela e mais as #569, #585, #581 e #579; #539, #533, #488 e #550 fechadas (duplicadas ou já cobertas).
- 17/12: 35 PRs mescladas depois da triagem (lista no cabeçalho do ROADMAP-FORK); o CI da `main` quebrou com duas PRs que se cruzaram nas cores do `style.css`, corrigido na #587.
- 17/12: botão de voz na pílula para o agente do PC e a navegação web (NW-C e CP-B, teste real pendente); a NW-A no Firefox avaliada e à espera da decisão do dono.
- O exe de teste da lib saía com `0xc0000139` (sem o manifesto de Common Controls v6, que o `tauri-build` só embute no binário). Corrigido em `windows/src-tauri/src/lib.rs` (`global_asm!` em `cfg(test)`); `cargo test --lib` passa sem RUSTFLAGS e o "Windows CI" está verde no `main` (commit `3c1034a`).
