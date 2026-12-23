# Lumen Windows `0.9.4`

**Data:** 2026-12-21

## Novidades

- **Notch Mini e animações por métricas reais do sistema:**
  - Corrigido o enquadramento vertical no renderizador V3 (`resolveV3Placement`) e fallback clássico para manter o personagem sempre centralizado e 100% visível sem corte na borda superior.
  - Novas animações e overlays para `working`, `effort`, `high_ram`, `high_temp`, `high_disk` e `high_cpu`, além de novas ações ociosas (`wave`, `celebrate`, `curious`, `relax`), preservando `prefers-reduced-motion` e 0% de CPU com a ilha oculta.
  - Coleta real de `disk_load` (`GetDiskFreeSpaceExW`) e `disk_busy` (WMI `PercentDiskTime`, com fallback seguro) em `vitals.rs`.
- **Segunda tela (Meu Dia) e Tarefas integradas ao Kanban:**
  - Aplicados os módulos do Impeccable em `Meu Dia` (coluna única ampla até 960 px, tipografia, contraste e foco âmbar `#E99A3D`, detector mecânico com 0 alertas).
  - Corrigida a causa raiz de Tarefas vazio (`tarefasDeHoje` descartava futuras/concluídas e o painel não ouvia `tasks-changed`) e movida a gestão de Tarefas para o Quadro Kanban (ilha e Hub) com captura rápida, editor inline e estado vazio claro.
- **WhatsApp — rolagem presa no final ao abrir conversas:**
  - Corrigido `stick-to-bottom.ts` e `views/whatsapp.ts` para manter a última mensagem visível após abertura e carregamento assíncrono de mídia/layout, preservando a rolagem manual para cima.
- **Ajudantes de repositório compactos:**
  - Seletor nativo de pasta Git local validada e persistida no backend Rust, andamento real das atividades (PRs, issues, CI e resultados) e lista accordion compacta expansível por clique e teclado para 20+ repositórios.
- **Higiene e sincronização:**
  - Branch `main` sincronizada com `origin/main`, correção de todas as falhas pré-existentes na suíte JS (`2.480/2.480` passando) e no teste Rust `proativo::tests::dismissed_followup_aviso_disappears_from_view_and_does_not_retrigger` (`508/508` em `proativo` passando).

## Validação

- `npx tsc --noEmit`, Biome lint/format nos arquivos alterados, Impeccable `detect --json` (`[]`), `npm test` (`2.480/2.480`), `cargo fmt --all -- --check`, `cargo test --lib vitals` (`5/5`), `cargo test --lib ajudantes` (`130/130`), `cargo test --lib proativo` (`508/508`): **PASS**
- Teste visual/interativo real no app Windows instalado: **PENDING_OWNER**
