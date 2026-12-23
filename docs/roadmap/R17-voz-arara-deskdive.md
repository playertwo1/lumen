# R17 — Voz, Arara e DeskDive

**Estado:** Em andamento. **Checkpoint:** CP-R17. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** a voz do Lumen (ditado, fala, pílula e motores de automação) é homologada no Windows instalado, por capacidade.
**Pré-requisito:** a 0.9.1 instalada (AV0 a AV10.10 integradas à `main`). Motores externos dependem de homologação por capacidade.

Ampliação de 20/12/2026 · [Freefall, DeskDive e Lumen Nativo](../superpowers/specs/voz-lumen/motores.md) · 28 novas subfatias com imagens. O nativo continua padrão. Motores externos dependem de homologação por capacidade.

Pedido de 18/12/2026 · Windows · [Comparação, imagens, contratos e testes](../superpowers/specs/voz-lumen/README.md). Ordem interna abaixo, uma fatia por vez. AV0 investiga o relato da [R01](R01-voz-ditado-anotador.md). Nenhum aceite real foi antecipado.

IDs preservados. Corrigir primeiro no motor instalado. [Auditoria e testes de base](../superpowers/specs/voz-lumen/auditoria.md) · [54 referências de interface](../superpowers/specs/voz-lumen/telas/README.md) · [Galeria](../superpowers/specs/voz-lumen/galeria.html).

## Checklist

- [ ] [AV0 · Reproduzir a prévia ausente e a colagem irregular](../superpowers/specs/voz-lumen/AV0.md) (implementada na 0.9.1, `bffbf346`; teste real `NOT_RUN`) `teste do dono`
- [ ] [AV3 · Exibir a fala e confirmar trecho por trecho](../superpowers/specs/voz-lumen/AV3.md) (na 0.9.1) `teste do dono`
- [ ] [AV4 · Transformar a própria pílula ao falar, com cinco araras, texto ao vivo e retorno ao repouso](../superpowers/specs/voz-lumen/AV4.md) (na 0.9.1) `teste do dono`
- [ ] [AV5a · Corrigir a entrega no campo e recuperar sem duplicar](../superpowers/specs/voz-lumen/AV5a.md) (na 0.9.1) `teste do dono`
- [ ] [AV1 · Dar identidade e origem a cada modelo](../superpowers/specs/voz-lumen/AV1.md) (na 0.9.1) `teste do dono`
- [ ] [AV2 · Acelerar com Vulkan e oferecer o Rápido](../superpowers/specs/voz-lumen/AV2.md) (na 0.9.1) `teste do dono`
- [ ] [AV5 · Guiar o primeiro ditado e completar as preferências](../superpowers/specs/voz-lumen/AV5.md) (na 0.9.1) `teste do dono`
- [ ] [AV6 · Completar histórico, dicionário e frases](../superpowers/specs/voz-lumen/AV6.md) (na 0.9.1) `teste do dono`
- [ ] [AV7 · Acompanhar releases e baixar pacotes compatíveis](../superpowers/specs/voz-lumen/AV7.md) · AV7.4–7.8 · Catálogo e instalação (na 0.9.1) — a #752 tirou da `main` o módulo `voice_hub/` por falta de ligação em produção (histórico em `b418c810`); a 0.9.5 ainda o tem. Decidir se volta antes de testar. `decisão`
- [ ] [AV8 · Usar a voz dentro do Lumen e em outros apps](../superpowers/specs/voz-lumen/AV8.md) · AV8.4–8.10 · Modos e conversa contínua (na 0.9.1) `teste do dono`
- [ ] [AV9 · Parar, revisar e verificar como no DeskDive](../superpowers/specs/voz-lumen/AV9.md) · AV9.4–9.9 · Escopo, segundo plano e recuperação (na 0.9.1) `teste do dono`
- [ ] [AV10 · Escolher, homologar e comparar motores de automação](../superpowers/specs/voz-lumen/AV10.md) · AV10.1–10.10 (na 0.9.1) — a #752 tirou da `main` o módulo `automation_engines/` por falta de ligação em produção (histórico em `b418c810`); a 0.9.5 ainda o tem. Decidir se volta antes de testar. `decisão`
- [ ] **J14, CP14 (0.7.51):** ligar "Pedidos falados usam o chat" na aba Voz; "OK Coucou, volume vinte por cento" muda o volume como o chat digitado; um pedido de risco médio mostra o cartão, o Lumen avisa "Aguardando o seu clique no cartão." e dizer "sim" não aprova; "Parar" na pílula e `Ctrl+Alt+V` cortam a fala e cancelam a ferramenta; o ponto vermelho aparece com o microfone aberto. [Roteiro](../arquivadas/etapas/ajudante/J14-voz.md) `teste do dono`
- [ ] **J14.4, teste falado:** as 20 frases, 2 vezes cada, contando quantas foram entendidas e executadas; repetir com ruído de fundo e com o microfone desconectado. O resultado decide a [J14.5](R10-decisoes-do-dono.md). [Roteiro](../arquivadas/etapas/ajudante/J14-voz.md) `teste do dono`
- [ ] **Aceite integrado no Windows instalado** — executar o [roteiro final](../superpowers/specs/voz-lumen/README.md#aceite-integrado) e registrar versão e resultado por cenário com o dono. `teste do dono`

## Checkpoint CP-R17

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| J14 (CP14): "volume vinte por cento" muda o volume; risco médio pede o clique; "Parar" corta a fala | PENDENTE | |
| J14.4: 20 frases, 2 vezes cada, taxa de acerto registrada no Windows instalado | PENDENTE | |
| AV0 e AV3: prévia ao vivo aparece na pílula e a colagem vai ao campo sem repetir | PENDENTE | |
| AV4 e AV5a: a pílula muda ao falar e a entrega no campo não duplica, mesmo com recuperação | PENDENTE | |
| Aceite integrado: roteiro final executado e resultado por cenário registrado com o dono | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
