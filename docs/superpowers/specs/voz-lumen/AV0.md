# AV0 · Reproduzir a prévia ausente e a colagem irregular

[Roadmap](../../../ROADMAP-FORK.md#voz-arara-e-deskdive) · [Referências e critérios comuns](README.md) · Entrada após priorização na seção 6 · Planejada

Pontos de entrada em `windows/src-tauri/src` (Rust) e `windows/src` (TypeScript) — flow/mod.rs, flow/live_preview.rs, flow/paste.rs, pill/live-preview.ts.

## AV0.1

Fixar duas reproduções independentes do relato da 0.7.42 em perfil sintético limpo e migrado. Registrar tecla configurada e modo reais, inclusive Alt, sem presumir o padrão do README. Testar primeiro e segundo ditados após iniciar.

## AV0.2

Cruzar ilha visível/oculta, prévia ligada/desligada, perfil, modelo em cache/ausente, partida fria/quente, silêncio, fala baixa, 0,8 s, 3 s e 30 s com pausa. Separar captura, VAD, inferência, emissão, pintura e destino.

## AV0.3

Medir só durações e códigos em memória. Conferir janela mínima de 1,2 s, limite de 5 s, dois trechos lentos acima de 4 s, falha do motor e filtro de borda oculta. São hipóteses. Não registrar áudio, frase, título nem caminho.

## Critério de aceite

Fixture que falhe antes da correção ou lacuna explicitamente reproduzível no Windows. Comparar tempos até primeiro texto, confirmação e colagem em 20 rodadas por perfil, p50/p95 separados. Manter o relato aberto até teste do dono.

Registrar separadamente o teste automatizado e o resultado no aplicativo instalado. Atualizar a caixa somente no roadmap.

Na base 0.9.0, verificar primeiro live_preview=false e pill_mascot=None em perfil novo. Repetir com ambos ligados e conferir se a preferência chega ao backend e sobrevive ao reinício.

## Referências de interface

[Teste seu microfone](telas/microfone.png) · [Quando algo interrompe o ditado](telas/falhas.png) · [Diagnóstico do ditado](telas/diagnostico.png)
