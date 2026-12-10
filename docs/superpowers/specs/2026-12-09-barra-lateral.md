# Spec: barra lateral do Hub agrupada por função

Pedido do dono em 2026-12-09. Não tinha etapa no ROADMAP-FORK; entra como pedido direto, antes da 0.7.62.

## Problema
A barra agrupa pela origem do código (Flow, Notch, Mail, Assistente), não pelo que o dono quer fazer. "Tarefas" fica longe de "Agenda"; "OK Lumen" longe do ditado; "Assistente" junta o dia a dia com automação.

## Grupos novos (na ordem da barra)

| Grupo | Itens, na ordem | Critério |
|---|---|---|
| Meu dia | Quadro de conversas, Avisos, Agenda, Tarefas, Anotador | o que se abre todo dia |
| E-mail | Visão geral, Regras, Palavras proibidas, VIP | uma caixa de entrada |
| Voz e ditado | Ditado, OK Lumen, Dicionário, Trechos, Estilos, Estatísticas, Ajustes do ditado | usar a voz primeiro, ajustar depois |
| Automação | Rotinas, Resumo e vigias, Ajudantes de repositório, Controle do PC, Navegação web | o que o Lumen faz por você |
| Agentes e conexões | Agentes, Chat, Integrações, Celular Android | o que se liga ao Lumen |
| Ilha | Geral, Abas ativas, Atalhos, Clima | aparência e comportamento da ilha |
| Piloto | Cartões de ação | só com a flag, como antes |

Ordem dentro do grupo: a tela principal primeiro, os ajustes por último.

## Rótulos
Só um item muda de nome: "Ajustes" vira **Ajustes do ditado** (sozinho, parecia os ajustes do app inteiro).

## Visual
- Um ícone diferente por item dentro do que antes se repetia: Quadro de conversas, Avisos, Resumo e vigias, Ajudantes de repositório, Controle do PC e Navegação web ganham o seu.
- Revisão com o impeccable (layout, typeset, animate, polish): barra de 240 px, linhas de 30 px em peso normal (negrito só na ativa), título do grupo fixo no topo enquanto o grupo rola, o fundo da ativa entra varrendo em 220 ms (sem movimento com animação reduzida).
- Acessibilidade: cada grupo tem nome para o leitor de tela, a busca tem rótulo, e as setas, Home e End percorrem a lista.
- Tela ativa: fundo tingido com a cor de destaque, ícone na mesma cor, rótulo em negrito e `aria-current="page"`.
- Linha fina separando os grupos.
- Ao abrir uma tela pela busca ou de fora do Hub, a barra rola até o item ativo.

## Grupos que abrem e fecham
Pedido do dono em 2026-12-09: só 12 dos 29 itens cabiam na janela padrão. O título do grupo abre e fecha. Na primeira vez só o grupo da tela atual vem aberto; a escolha fica guardada na janela (`localStorage`); navegar (busca, atalho) abre o grupo da tela; um grupo fechado que contém a tela atual fica na cor de destaque. O Quadro de conversas passa a quebrar as colunas em linhas, sem cortar a última.

## Tela inicial
No Windows o Hub abre no Quadro de conversas; nos outros sistemas, no Ditado.

## Não muda
IDs das telas, o que cada item abre, a busca, e o que aparece por sistema: no Linux continuam fora E-mail e as telas do antigo grupo Assistente.

## Aceite
- Todos os itens aparecem uma vez, num grupo, e abrem a mesma tela.
- `npm run tauri dev` mostra a barra nova e a navegação funciona em cada grupo.

## Rollback
Reverter o commit. Nenhum dado gravado muda.
