# Lumen para Windows 0.8.11

Esta versão leva as mudanças integradas na `main` depois da tag `windows-v0.8.10`: os lotes F (#427), G (#429) e H (#465), a #428 e o inventário AP00.

Baixe `Lumen-Windows-0.8.11.msi` ou `Lumen-Windows-0.8.11-setup.exe` e execute. O instalador não tem assinatura digital; o Windows SmartScreen pode exibir um aviso. Nesse caso, clique em **Mais informações → Executar mesmo assim**.

## Hub e tarefas
- **#422** — página de primeiros passos em quatro etapas, retomável.
- **#421** — paleta de comandos com busca aproximada, ordem por uso e ações contextuais.
- **#420** — triagem de tarefas pelo teclado, seleção múltipla com barra em lote e captura em um passo.
- **#428** — troca de página do Hub e cartão de promessas dos Avisos.
- **#441** — botão Abrir (↗) unificado, com suporte ao GitLab.

## Ditado, chat e área de transferência
- **#424** — desfazer no Flow, importação e exportação em CSV e JSON, confirmação ao apagar e cobertura no backup.
- **#425** — o erro exato do microfone é registrado.
- **#423** — a área de transferência abre pela paleta do Hub, com controles de paridade na ilha.
- **#418** — o chat mostra o erro inline, devolve o prompt ao campo e permite tentar de novo.

## Desempenho
- **#439** — quadros pendentes do companheiro cancelados e brilhos invisíveis do letreiro pausados.

## Limpeza sem mudança de comportamento
- **#430** a **#437** — código morto removido (Linux, Wayland, MPRIS), atalhos obsoletos, auxiliares consolidados.

## Proativo
- **AP00** — inventário de base e limites com cinco testes sintéticos. Nenhuma mudança de produto.
