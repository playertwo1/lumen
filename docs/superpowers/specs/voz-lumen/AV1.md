# AV1 · Dar identidade e origem a cada modelo

[Roadmap](../../../ROADMAP-FORK.md#voz-arara-e-deskdive) · [Referências e critérios comuns](README.md) · Depende de [AV5a](AV5a.md) · Planejada

Pontos de entrada em `windows/src-tauri/src` (Rust) e `windows/src` (TypeScript) — speech/mod.rs, speech/fetch.rs, flow/store.rs, hub/pages/flowsettings.ts.

## AV1.1

Reusar speech/fetch.rs. Comparar prévia com base separado contra AV3 no mesmo corpus. Só ativar o segundo motor com ganho medido e memória disponível. Separar perfil PT-BR, motor, pesos, revisão, idioma e dispositivo. Mostrar origem, tamanho real, espaço livre, progresso, estado local, cancelar, retomar, verificar, reparar e remover com confirmação.

## AV1.2

Oferecer Whisper multilíngue Leve (base, 148 MB), Equilibrado (small) e Preciso (large-v3-turbo, padrão novo). Para paridade usar whisper.cpp via Rust e GGML base, small e Turbo q8_0. Validar tamanhos e SHA-256 por revisão antes de publicar o catálogo.

## AV1.3

Manter o Turbo ONNX int8 já válido como opção instalada. Nunca rotular ONNX como GGML nem baixar novamente por mudar o tema. Migrar por cópia versionada, preservar escolhas, permitir voltar ao perfil anterior. Reutilizar em Anotador e voz do agente.

## Critério de aceite

Primeira escolha baixa apenas o necessário após clique. Interromper rede, simular disco cheio, hash errado e duas solicitações simultâneas. Último modelo íntegro continua usável. Reiniciar offline e ditar nos três destinos sem login.

Registrar separadamente o teste automatizado e o resultado no aplicativo instalado. Atualizar a caixa somente no roadmap.

## Referências de interface

[Escolha o modelo de voz](telas/modelo.png) · [Gerenciar modelos](telas/download.png) · [Atualização bloqueada](telas/integridade.png)
