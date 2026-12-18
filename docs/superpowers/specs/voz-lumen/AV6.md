# AV6 · Completar histórico, dicionário e frases

[Roadmap](../../../ROADMAP-FORK.md#voz-arara-e-deskdive) · [Referências e critérios comuns](README.md) · Depende de [AV5](AV5.md) · Planejada

Pontos de entrada em `windows/src-tauri/src` (Rust) e `windows/src` (TypeScript) — flow/store.rs, flow/text.rs, flow/transfer.rs, core/flow.ts.

## AV6.1

Preservar text::prepare e finish, expansão exata e embutida e marcadores durante a limpeza. Reutilizar histórico, dicionário, estilos e snippets do Flow. Buscar, abrir, copiar, recuperar falha, consultar pasta, excluir item ou limpar com confirmação. Respeitar histórico desligado e armazenamento local protegido.

## AV6.2

Sugerir nomes e siglas fora do dicionário no ditado e por frequência no histórico, com editar, adicionar e ignorar. Sem autoaprendizado silencioso. Frases-atalho aceitam várias linhas e têm prévia de expansão.

## AV6.3

Documentar precedência e testar colisões, limites de palavra, caixa, acentos, repetição e importação com prévia. Nunca expandir comandos de PC a partir do dicionário. Preservar dados ao atualizar ou desinstalar por padrão.

## Critério de aceite

Ditado sintético com sigla corrigida e frase expandida uma vez. Ignorar persiste após reinício. Recuperar texto com colagem bloqueada e verificar ausência de registros com histórico desligado.

Registrar separadamente o teste automatizado e o resultado no aplicativo instalado. Atualizar a caixa somente no roadmap.

## Referências de interface

[Histórico de ditados](telas/historico.png) · [Histórico desligado](telas/privacidade.png) · [Dicionário](telas/dicionario.png) · [Editar trecho](telas/trechos.png)
