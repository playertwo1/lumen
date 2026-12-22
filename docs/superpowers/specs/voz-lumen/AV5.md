# AV5 · Guiar o primeiro ditado e completar as preferências

[Roadmap](../../../ROADMAP-FORK.md#voz-arara-e-deskdive) · [Referências e critérios comuns](README.md) · Depende de [AV2](AV2.md) · Planejada

Pontos de entrada em `windows/src-tauri/src` (Rust) e `windows/src` (TypeScript) — flow/logic.rs, flow/os_windows.rs, flow/paste.rs, hub/pages/flowsettings.ts.

## AV5.1

Início no Hub com estado de modelo, microfone, aceleração e histórico. Assistente retomável com escolha e download, medidor mono 16 kHz, normalização opcional, teste de atalho e campo de ensaio. Explicar dispositivo ausente ou ocupado e permitir refazer sem perder configurações.

## AV5.2

Atalho global editável, incluindo mouse, Ctrl+Shift+Espaço como opção, alternar ou segurar, tecla longa de 500 a 3000 ms, cancelamento configurável e conflitos com PC/web. Preservar atalhos existentes. Início com Windows, instância única, sons Arara/Pixel/Suave, duração e volume com amostra.

## AV5.3

Reutilizar o resultado de [AV5a](AV5a.md) e os controles de ganho, tecla de cancelamento, retenção de cópia e conflitos. Não criar outro mecanismo de entrega.

## Critério de aceite

Executar assistente em perfil novo, interromper e retomar. Testar editor, navegador, IDE, terminal e chat com dados fictícios, dois ditados seguidos, Esc, troca de janela e clipboard concorrente. Nunca anunciar “Colado” em falha.

Registrar separadamente o teste automatizado e o resultado no aplicativo instalado. Atualizar a caixa somente no roadmap.

## Referências de interface

[Ditado](telas/inicio.png) · [Escolha o modelo de voz](telas/modelo.png) · [Teste seu microfone](telas/microfone.png) · [Seu primeiro ditado](telas/ensaio.png) · [Atalhos e sons](telas/atalhos.png)
