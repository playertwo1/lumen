# Lumen para Windows 0.8.18

Esta versão leva a NW-A.9 (#611), integrada na `main` depois da tag `windows-v0.8.17`. A extensão do Firefox ainda não está assinada nem publicada, e o assistente proativo segue em teste.

Baixe `Lumen-Windows-0.8.18.msi` ou `Lumen-Windows-0.8.18-setup.exe` e execute. O instalador não tem assinatura digital; o Windows SmartScreen pode exibir um aviso. Nesse caso, clique em **Mais informações** e depois em **Executar assim mesmo**.

## Firefox (em preparação)
- **#611** — pacote reprodutível da extensão (`scripts/empacotar-firefox.py`), com o `updates.json` para o Firefox atualizar sozinho quando houver versão assinada.
- **#611** — workflow `firefox.yml`: sem as chaves da Mozilla no GitHub, só guarda o `.xpi` não assinado como artefato e não publica nada. Com as chaves, assina na Mozilla (lista não listada) e publica na release da tag `firefox-v<versão>`.
- **#611** — no Hub, "Instalar a extensão no Firefox" aparece quando a extensão não está conectada. O botão abre o endereço da extensão no Firefox, e o Firefox pede a confirmação; a instalação só acontece com esse clique.
- **Pendente:** a conta e a chave da Mozilla (AMO) ainda não estão nos segredos do GitHub. Até a extensão ser assinada e publicada, o endereço do botão ainda não existe e o Firefox continua em preparação. O passo a passo do dono está no [checklist de release](../../release-checklist.md#extensão-do-firefox).

## Validação
Testes sintéticos locais e CI. Teste real: **NOT_RUN**.
