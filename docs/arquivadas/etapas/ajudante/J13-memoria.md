> **Arquivado em 2026-12-07.** Registro do que foi feito nesta etapa (roteiros e evidências). O que ainda falta dela está no [roadmap](../../../ROADMAP-FORK.md), o único lugar com pendências.

# J13 — Memória

**Estado:** Sem código de produto e sem release. J13.2 (avaliação) feita e J13.3 decidida em 2026-12-06; a J13.1 aguarda as 10 perguntas do dono. **Checkpoint:** CP13. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** a necessidade de memória por significado foi medida nas perguntas reais do dono sobre conversas, e-mails e tarefas; uma memória local foi integrada se melhorou de forma medida, ou a fase termina em N/A com a evidência. Era a parte de memória da M9; LiteLLM e Langfuse saíram dos planos (D6).

**Pré-requisito:** nenhum bloqueio; a J13.4 só começa depois das 10 perguntas da J13.1 (decisão J13.3).

Regras desta fase:
- Tudo local e opcional, desligado por padrão; o Lumen funciona igual sem ela. Sem telemetria.
- Memória é contexto, não permissão: lembrar que o dono aprovou algo antes nunca autoriza a mesma ação de novo (estudo do Rakazo).
- O índice só cobre o que já está no armazenamento cifrado da J1 (D24) e as tarefas e notas do Lumen.

## Subfases
- [ ] **J13.1** Juntar 10 perguntas reais em que a busca atual falhou ("o que eu combinei com X sobre Y?"); sem 10 falhas reais, registrar e marcar N/A.
- [x] **J13.2** Avaliar Mem0, Graphiti e a consolidação sem dependência nova (criar, corroborar, refinar, corrigir): licença, o que fica rodando, RAM/CPU em repouso, onde ficam os dados, funciona sem serviço externo. Na mesma tabela, a memória do Leon como "modelo sem serviço novo": camadas, um `OWNER.md` legível e editável pelo dono, correção que rejeita substituição velha e busca pelo QMD; medir o custo da extração depois de cada conversa e considerar extrair só quando o dono pedir ("lembra disso") (L-LE5 do [parqueado](../../decisoes/parqueado.md), D35). Usar o `brain` do upstream só como referência de desenho. Evidência: [avaliação](../../../superpowers/specs/2026-12-06-j13-avaliacao-memoria.md).
- [x] **J13.2b** Referência (decisão do dono de 2026-12-06): [PR #22](https://github.com/playertwo1/lumen/pull/22) "Aprendizado automático local" (branch `dot/openbot-02-aprendizado-local`), com sugestões de habilidade por projeto, opt-in e ativação só pelo dono. Ler junto do estudo [docs/superpowers/specs/2026-12-05-estudo-secondbrain-memoria.md](../../../superpowers/specs/2026-12-05-estudo-secondbrain-memoria.md) e entrar na tabela da J13.2 como mais uma opção. O PR será fechado e o texto fica no branch. Evidência: tabela em [avaliação](../../../superpowers/specs/2026-12-06-j13-avaliacao-memoria.md).
- [x] **J13.3** Escolher um, ou nenhum, com o dono. Decisão do dono em 2026-12-06:
  - **J13.1:** o dono anota as falhas durante o uso real. A J13 fica aberta até juntar 10. No repositório entram só a contagem e o tipo de cada pergunta, nunca nomes nem conteúdo.
  - **Primeiro, uma busca textual melhor** sobre conversas, tarefas e notas. A memória por significado só entra se as 10 perguntas ainda falharem depois disso.
  - **Se a memória entrar, é a consolidação própria.** Ela extrai os fatos ao fim de cada conversa, com uma chamada ao cérebro conectado, e cada fato entra como sugestão até o dono aprovar.
  - **O [PR #22](https://github.com/playertwo1/lumen/pull/22) entra junto,** como subfase depois da memória de fatos. Ele traz o aprendizado de procedimentos por projeto e depende dos cartões de ação validados.
- [ ] **J13.4** Integrar o escolhido como opcional, com "apagar a memória" em Ajustes. A ordem é a busca textual melhor primeiro, a consolidação só se ainda faltar, e o aprendizado do PR #22 por último. Condicional às 10 perguntas da J13.1.
- [ ] **J13.5** Medir as 10 perguntas antes e depois.

## Aceite (CP13)
- Tabela da J13.2 e decisão do dono registradas.
- Se integrada: as 10 perguntas melhoram de forma medida; desligada, o Lumen se comporta como antes; 0 % de CPU com a ilha escondida e nenhum vigia ligado.
- Nenhum conteúdo de conversa no repositório ou nos logs.
