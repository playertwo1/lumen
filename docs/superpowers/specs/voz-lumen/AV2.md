# AV2 · Acelerar com Vulkan e oferecer o Rápido

[Roadmap](../../../ROADMAP-FORK.md#voz-arara-e-deskdive) · [Referências e critérios comuns](README.md) · Depende de [AV1](AV1.md) · Planejada

Pontos de entrada em `windows/src-tauri/src` (Rust) e `windows/src` (TypeScript) — speech/mod.rs, speech/fetch.rs, hub/pages/flowsettings.ts.

## AV2.1

CPU sempre disponível. Enumerar GPUs, testar Vulkan em processo isolado com prazo e amostra sintética. Exibir dispositivo efetivo e motivo de retorno à CPU. Em falha repetir uma vez na CPU sem duplicar texto.

## AV2.2

Adicionar Rápido separado dos três Whisper, Parakeet TDT 0.6B v3 int8 via sherpa-onnx. Exibir atribuição NVIDIA e CC BY 4.0, conferir partes e memória, descarregar o motor anterior. Não prometer Vulkan nesse modelo.

## AV2.3

Comparar tempo, memória, nomes, siglas, sotaques e pontuação com o mesmo corpus PT-BR. Oferecer modelo mais leve após lentidão repetida, sem trocar sozinho.

## Critério de aceite

Testar sem GPU, com Vulkan real, perda do dispositivo, pouca memória e troca durante gravação adiada até o fim. Confirmar por backend efetivo e resultado. Sem placa compatível, Vulkan fica NOT_RUN.

Registrar separadamente o teste automatizado e o resultado no aplicativo instalado. Atualizar a caixa somente no roadmap.

## Referências de interface

[Aceleração do ditado](telas/gpu.png)
