# Ilha presa em qualquer borda (Windows)

**Data:** 2026-12-14 · **Pedido do dono:** "hoje o notch só fica grudado em cima; preciso que ele fique grudado embaixo, nas laterais e nos cantos sem perder a qualidade da UI/UX".

## Problema

O Rust já coloca a janela da ilha nos cantos (`topLeft`, `topRight`, `bottomLeft`, `bottomRight`) e em qualquer ponto de uma borda depois de arrastar (`top@x`, `bottom@x`, `left@y`, `right@y`). Mas a página desenha a ilha sempre como um notch pendurado no topo:

- topo reto e cantos de baixo arredondados (`border-radius: 0 0 r r`), sem a borda de cima;
- centralizada na janela e crescendo para baixo;
- a linha de vitais aparece embaixo da ilha;
- o painel grande sempre abre no topo do monitor.

Resultado: embaixo a ilha fica com o lado reto flutuando e abre para fora da tela; nos cantos a ilha aberta se afasta do canto; nas laterais o lado reto não encosta em nada.

## Comportamento novo

O Rust passa a dizer à página **onde a ilha encosta** (`island-dock`): a borda (`top`, `bottom`, `left`, `right`) e a posição ao longo dela (`start`, `center`, `end`). `start`/`end` quer dizer que a janela encostou também na borda vizinha (canto, ou arrastada até o limite).

A página desenha a ilha como uma aba que sai daquela borda:

| Encaixe | Lado reto (sem borda) | Cresce para |
|---|---|---|
| Topo (centro) | cima — igual ao de hoje | baixo |
| Embaixo (centro) | baixo | cima |
| Esquerda / direita | o lado da tela | o centro da tela, a partir do meio da ilha |
| Canto | os dois lados da tela; só o canto de dentro é arredondado | a diagonal |

- A sombra sai para o lado de dentro da tela; a linha de vitais fica do lado de dentro (acima da ilha quando ela está embaixo).
- O painel grande abre a partir do mesmo lugar da ilha (a mesma borda ou o mesmo canto), sem pular para o topo; perto de um canto, ele encosta nas duas bordas.
- Nas laterais o ponto salvo (`left@y`, `right@y`) passa a ser o **meio** da ilha, como em cima e embaixo; assim ela cresce para os dois lados sem pular. Um valor salvo antes só desloca a ilha alguns pixels.
- O conteúdo da ilha não gira: continua na horizontal.

## Onde escolher

- Configurações → Posição: além das opções atuais, "Embaixo (centro)", "Esquerda (meio)" e "Direita (meio)".
- O menu do personagem (Posição da Ilha) vira uma grade 3×3: os quatro cantos, topo, base, esquerda e direita.
- Arrastar continua: ao soltar, gruda na borda mais próxima.

## Arquivos

- `windows/src-tauri/src/island.rs`: `Dock`, cálculo da posição + encaixe (testes), evento `island-dock`, painel grande no lugar da ilha, lateral pelo meio no `drag_end`.
- `windows/src-tauri/src/lib.rs`: comando `island_dock` (a página pergunta ao abrir).
- `windows/src/island/dock.ts` (contas puras, com teste), `windows/src/island/island.ts`, `windows/src/style.css`: âncora, raio, bordas, sombra, retângulo de clique.
- `windows/src/main.ts`, `windows/src/core/bridge.ts`: ouvir o evento e chamar o comando.
- `windows/src/settings/main.ts`, `windows/src/views/companion-popover.ts` (+ `.css` se precisar): as novas opções.

## Aceite

- `cargo test --lib` cobre posição e encaixe de cada borda e canto; `npx tsc --noEmit`, `npm test`, Biome e `cargo fmt/clippy` passam.
- Teste real (fica aberto até o relato do dono): em cada uma das 8 posições, a ilha fechada, a compacta, a aberta e o painel grande encostam na borda certa, sem frestas, abrem para dentro da tela e o clique continua passando fora da forma.

## Volta atrás

Só apresentação: sem migração. Reverter o commit volta ao notch no topo; os valores salvos (`bottom@0.5`, `left@0.5`…) já eram aceitos pelo Rust antes.
