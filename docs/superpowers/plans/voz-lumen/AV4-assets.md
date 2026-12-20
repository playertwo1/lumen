# AV4 · Assets das 5 araras (`windows/public/araras/`)

Relatório de preparação, verificação e atribuição dos 50 quadros originais do [Arara-voice](https://github.com/davimatosms/Arara-voice/tree/74555e2a3e969959b2b14c43f93e2188cf02e465/app/src/main/resources/br/arara/app/araras) conforme [AV4.md](../../specs/voz-lumen/AV4.md).

## 1. Inventário local antes do download

- **`docs/superpowers/specs/voz-lumen/telas/quadros/`**: continha apenas **9 dos 50 quadros** (`caninde-pousada.png`, `caninde-fala_1.png`, `caninde-fala_2.png` e `caninde-voo_0.png` a `caninde-voo_5.png`). Faltavam `caninde/piscar.png` e todos os 40 quadros de `azul`, `vermelha`, `lear` e `maracana`.
- **`windows/public/araras/`**: não existia no repositório.

## 2. Origem e estrutura preparada

- **Commit upstream fixado:** `74555e2a3e969959b2b14c43f93e2188cf02e465`
- **Pasta upstream:** `app/src/main/resources/br/arara/app/araras/{caninde,azul,vermelha,lear,maracana}`
- **Destino no Lumen:** `windows/public/araras/` (servido em `/araras/...` pelo Vite e copiado para `dist/araras/` no build).
- **Cobertura obtida:** **50/50 PNGs** (5 pastas × 10 quadros, **56.943 bytes** no total). Nenhum conjunto ou quadro faltou no upstream.
- **Arquivos ignorados propositalmente:** o upstream também possui ícones de janela e bandeja (`bandeja-16.png`, `bandeja-32.png`, `icone-16.png`, `icone-32.png`, `icone-48.png`, `icone-256.png`), que não fazem parte dos 50 quadros de animação da pílula.

### Convenções e mapeamento (AV4.3 e AV4.4)

- **Nome do quadro de pouso:** na prosa de `AV4.md` o estado é referido como "Pouso", mas o arquivo original no Arara-voice (e já referenciado em `telas/quadros/caninde-pousada.png` e `pilula.html`) é `pousada.png`. O nome original `pousada.png` foi preservado nas 5 pastas.
- **Mapeamento de IDs (`windows/src/pill/mascot.ts`):** `caninde` → `caninde/`, `azul` → `azul/`, `vermelha` → `vermelha/`, `de_lear` → `lear/`, `maracana` → `maracana/`.
- **Dimensões e formato:** todos os 50 arquivos são PNGs válidos (assinatura `89504E470D0A1A0A`, 8-bit RGBA `ColorType=6`, chunk `IEND` íntegro):
  - `pousada.png`, `piscar.png`, `fala_1.png`, `fala_2.png`: **31 × 42 px** (escala inteira 2× na AV4 resulta em 62 × 84 px lógicos).
  - `voo_0.png` .. `voo_5.png`: **81 × 58 px** (envergadura de voo).
- **Integridade vs. prévia local:** os 9 arquivos `caninde-*` em `docs/superpowers/specs/voz-lumen/telas/quadros/` têm exatamente o mesmo tamanho e SHA-256 dos correspondentes baixados para `windows/public/araras/caninde/`.

## 3. Licença e atribuição MIT

- **Arquivo de licença:** `windows/public/araras/ARARA-LICENSE.txt`, copiado de `docs/superpowers/specs/voz-lumen/imagens/ARARA-LICENSE.txt`.
- **SHA-256 (`ARARA-LICENSE.txt`):** `ce77917ddd407f12776c4fe785f1e59d599e4ee9d8d8e2c2805864ab560ed83b` (idêntico byte a byte ao `LICENSE` do commit `74555e2a3e969959b2b14c43f93e2188cf02e465` do Arara-voice).
- **Nota de licença e autoria:**
  - Licença **MIT**, *Copyright (c) 2026 davimatosms*.
  - Conforme `THIRD_PARTY_NOTICES.md` do Arara-voice, os sprites das 5 araras foram gerados em grade de pixels por código sob licença MIT no mesmo repositório (`app/src/main/resources/br/arara/app/araras/`).
  - Manter `windows/public/araras/ARARA-LICENSE.txt` distribuído junto aos assets empacotados em `dist/araras/`.

## 4. Tabela completa dos 50 quadros verificados

Formato: `8-bit RGBA (ColorType 6)` em todos os 50 PNGs. Hashes abaixo exibem o prefixo de 16 caracteres hexadecimais do SHA-256.

| Espécie (pasta) | Arquivo | Dimensões | Tamanho (bytes) | SHA-256 (prefixo 16 hex) |
|---|---|---:|---:|---|
| `caninde` | `pousada.png` | 31×42 | 864 | `528d7492371bee1b` |
| `caninde` | `piscar.png` | 31×42 | 848 | `429b33171c9a503d` |
| `caninde` | `fala_1.png` | 31×42 | 877 | `69cfd66c858b60c3` |
| `caninde` | `fala_2.png` | 31×42 | 860 | `3cba007f017cc3e4` |
| `caninde` | `voo_0.png` | 81×58 | 1468 | `12f8f7ee916155f5` |
| `caninde` | `voo_1.png` | 81×58 | 1391 | `f371cfe6d2a5bf77` |
| `caninde` | `voo_2.png` | 81×58 | 1309 | `4eceda43a5ecd645` |
| `caninde` | `voo_3.png` | 81×58 | 1363 | `4cc8dc4b32fa36af` |
| `caninde` | `voo_4.png` | 81×58 | 1283 | `9811a80627c56f9c` |
| `caninde` | `voo_5.png` | 81×58 | 1448 | `86e4a0375bef48d3` |
| `azul` | `pousada.png` | 31×42 | 819 | `e0e7e4ac1d4a3bf3` |
| `azul` | `piscar.png` | 31×42 | 831 | `0cfad0f3a3e9e35f` |
| `azul` | `fala_1.png` | 31×42 | 820 | `3c04700f663e2e54` |
| `azul` | `fala_2.png` | 31×42 | 853 | `412eb771b1f38333` |
| `azul` | `voo_0.png` | 81×58 | 1449 | `ab62200f8103af66` |
| `azul` | `voo_1.png` | 81×58 | 1390 | `2897ab91c3632604` |
| `azul` | `voo_2.png` | 81×58 | 1303 | `38b41c66884537e2` |
| `azul` | `voo_3.png` | 81×58 | 1332 | `abe71ad906c35f48` |
| `azul` | `voo_4.png` | 81×58 | 1263 | `1e0ae4723ce60fd8` |
| `azul` | `voo_5.png` | 81×58 | 1439 | `14d9885b2f4a2ac7` |
| `vermelha` | `pousada.png` | 31×42 | 881 | `12d8665aef6f31eb` |
| `vermelha` | `piscar.png` | 31×42 | 871 | `8e4f293e3903bc80` |
| `vermelha` | `fala_1.png` | 31×42 | 887 | `ff5936db48e96284` |
| `vermelha` | `fala_2.png` | 31×42 | 901 | `c1e9071f74020c86` |
| `vermelha` | `voo_0.png` | 81×58 | 1368 | `a03dacd6a28c0ccf` |
| `vermelha` | `voo_1.png` | 81×58 | 1308 | `326e163120c61384` |
| `vermelha` | `voo_2.png` | 81×58 | 1213 | `0c55faea90357f58` |
| `vermelha` | `voo_3.png` | 81×58 | 1242 | `8f16e14b735509ae` |
| `vermelha` | `voo_4.png` | 81×58 | 1205 | `5bd443e97e92720c` |
| `vermelha` | `voo_5.png` | 81×58 | 1320 | `60622d2431a45e15` |
| `lear` | `pousada.png` | 31×42 | 792 | `764fa6964bd38040` |
| `lear` | `piscar.png` | 31×42 | 800 | `8f8222ef7fdb9ae7` |
| `lear` | `fala_1.png` | 31×42 | 792 | `d790cbcc0ef82cee` |
| `lear` | `fala_2.png` | 31×42 | 816 | `fa20cbc11260d00a` |
| `lear` | `voo_0.png` | 81×58 | 1393 | `c9a963b6d7d86061` |
| `lear` | `voo_1.png` | 81×58 | 1298 | `ee0d2e481b4bb3d2` |
| `lear` | `voo_2.png` | 81×58 | 1236 | `cc762bd6554eb402` |
| `lear` | `voo_3.png` | 81×58 | 1279 | `061b61577771db44` |
| `lear` | `voo_4.png` | 81×58 | 1189 | `2ad772826eb7da6d` |
| `lear` | `voo_5.png` | 81×58 | 1392 | `f76843e97c82d819` |
| `maracana` | `pousada.png` | 31×42 | 899 | `98b4935684e18847` |
| `maracana` | `piscar.png` | 31×42 | 877 | `c8bd42313f1c6171` |
| `maracana` | `fala_1.png` | 31×42 | 908 | `de47277224f8dd5e` |
| `maracana` | `fala_2.png` | 31×42 | 914 | `da0dbb7af12f09fa` |
| `maracana` | `voo_0.png` | 81×58 | 1379 | `13db0e0c1634f64f` |
| `maracana` | `voo_1.png` | 81×58 | 1362 | `f92ed1b6e7e03e91` |
| `maracana` | `voo_2.png` | 81×58 | 1277 | `7d6da72cefbfab97` |
| `maracana` | `voo_3.png` | 81×58 | 1288 | `76c1a07c34e762fd` |
| `maracana` | `voo_4.png` | 81×58 | 1260 | `3ae3c297b1cad853` |
| `maracana` | `voo_5.png` | 81×58 | 1386 | `7502ba657269086a` |

## 5. Validação executada

- Presença de 5 diretórios (`caninde`, `azul`, `vermelha`, `lear`, `maracana`) × 10 arquivos PNG = **50/50 PNGs** em `windows/public/araras/`.
- Presença e integridade de `windows/public/araras/ARARA-LICENSE.txt` (`ce77917ddd407f12`).
- Assinatura PNG, cabeçalho `IHDR` e terminador `IEND` validados para os 50 arquivos (`BAD_IEND=0`).
