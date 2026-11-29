# Lumen: reduzir o pacote de traduções da interface Windows

**Prioridade:** Melhoria. Especificação para o agente implementar; não é uma correção já entregue.

**Medição.** No commit de32041, a [interface Windows fixa pt-BR](https://github.com/playertwo1/lumen/blob/de32041c1d0578dbef2fd7f2a2bc7acee22786af/windows/src/i18n/i18n.ts#L60-L88), mas os dois catálogos completos entram no build. Ativando a configuração Windows no Vite em Linux, o chunk i18n ficou em 1.205,17 kB (432,31 kB gzip). Em build descartável, filtrando os dois catálogos só para pt-BR: 132,90 kB (41,96 kB gzip). Isso mede o chunk web, não o instalador nem o tempo de abertura.

### Implementação
1. Gere a projeção dos catálogos durante o build Vite do Lumen Windows, preservando os originais e a precedência de extra.json. Não apague idiomas upstream; não toque no Rust, na bandeja nativa ou nos outros alvos neste incremento.
2. Preserve chave original como fallback em inglês, plurais, interpolação e marca Lumen. Garanta que o build comum siga com suas traduções completas.
3. Anexe comparação limpa do mesmo commit/configuração e, se tiver Windows, teste o instalador e meça abertura a frio em separado sem prometer ganho com base só no arquivo menor.

### Aceite
- [ ] Redução substancial no chunk Windows, com baseline e métricas raw/gzip; sem aumento injustificado dos demais chunks.
- [ ] i18n, tsc, Vite e suíte web passam. Alternativa/fallback continua correto, e um alvo não-Windows ainda alterna idiomas.
- [ ] Revisar telas de Configurações, Ilha, erros e plurais em pt-BR. Sem release neste PR.

### Entrega do agente

Antes de editar, confirme o comportamento na base atual e leia as orientações do repositório. Mantenha o escopo, apresente diff, comandos/resultados e limites da validação. Não faça merge, release ou alterações em contas reais.
