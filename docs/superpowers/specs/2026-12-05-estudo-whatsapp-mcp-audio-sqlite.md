# Estudo: SQLite local e Ogg/Opus no WhatsApp pessoal

Estudo de 05/12/2026, item 3.1. Somente documentação. Comparação com [J1-A #29](https://github.com/playertwo1/lumen/pull/29) e [J1-B #30](https://github.com/playertwo1/lumen/pull/30), já integradas; não altera a ponte nem fecha o aceite real da J1.

## Comparação verificada

- A [ponte Go de lharries](https://github.com/lharries/whatsapp-mcp/blob/7d6a06dcdce1f01dfb24f60e1030d5efba9f3b88/whatsapp-bridge/main.go#L53-L92) separa o SQLite de mensagens do [armazenamento da sessão whatsmeow](https://github.com/lharries/whatsapp-mcp/blob/7d6a06dcdce1f01dfb24f60e1030d5efba9f3b88/whatsapp-bridge/main.go#L791-L805). O código [Python](https://github.com/lharries/whatsapp-mcp/blob/7d6a06dcdce1f01dfb24f60e1030d5efba9f3b88/whatsapp-mcp-server/whatsapp.py#L43-L60) abre o SQLite diretamente em ferramentas de consulta.
- O [conversor de referência](https://github.com/lharries/whatsapp-mcp/blob/7d6a06dcdce1f01dfb24f60e1030d5efba9f3b88/whatsapp-mcp-server/audio.py#L5-L53) usa FFmpeg para **gerar** Ogg/Opus para envio. O Lúmen precisa do inverso: **decodificar** para PCM mono a 16 kHz, usar o perfil local de ditado e guardar a transcrição na cópia cifrada. Não importar parâmetros de codificação nem fluxo de envio.
- [voz.rs](https://github.com/playertwo1/lumen/blob/ca3e533061db61fb2b4d767d3b64a2e95de166fa/windows/src-tauri/src/whatsapp/voz.rs#L209-L299) já apaga temporários ao fim da execução normal, passa argumentos sem shell e restringe o FFmpeg ao protocolo local de arquivos. Preservar a separação da instância do Orbit, janela de 48 h/50 mensagens, fila de áudios, rótulo sem modelo/decodificador e logs de códigos fixos. A única exceção de método na J1-B é **POST /api/media/content**, operação de leitura no loopback, não envio. A documentação de #30 relata que a ponte pode gravar uma cópia em claro; não presumir que apagar o temporário do Lúmen cobre a retenção no processo irmão.

## Decisão e próximos passos

**Aproveitar como referência de arquitetura, não portar** o banco, o servidor MCP Python, o parser de envio, ferramentas de escrita ou os arquivos de sessão. Não criar segundo cache de mensagens; manter o contrato HTTP e o armazenamento cifrado. Priorizar uma medição sintética do caminho existente no Windows: WAV, Ogg/Opus de tom gerado, duração ausente, mídia truncada, FFmpeg/modelo ausentes, tempo de cancelamento e limpeza após encerramento inesperado. Medir latência, pico de memória e bytes residuais sem capturar áudio pessoal. Só propor mudança se falhar um critério ou houver melhora medida; avaliar limites de tempo/saída do subprocesso, sem abrir rede ou ampliar permissões. Tratar eventual modo sem gravação na ponte como decisão e PR separados.

### Aceite de implementação futura

- Fixtures sintéticas e bridge falsa de loopback: nenhuma rota de envio, nenhum aparelho vinculado, nenhum segredo, nenhuma sessão/contato real. Sem modelo, não buscar mídia.
- Decodificação correta e estável, falhas redigidas, prazo e teto de memória explícitos; testar que temporários do piloto não sobram, sem alegar que isso apaga arquivos da ponte irmã.
- Windows CI, testes focados e validação Windows antes de considerar versão/EXE. Sem novo build para este estudo documental.
