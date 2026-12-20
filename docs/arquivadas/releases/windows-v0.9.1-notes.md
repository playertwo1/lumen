# Lumen para Windows 0.9.1

Esta versão implementa as fatias **AV0 → AV3 → AV4 → AV5a → AV1 → AV2 → AV5 → AV6 → AV7.1–7.8 → AV8.1–8.10 → AV9.1–9.9 → AV10.1–10.10** do roadmap de Voz, Arara, DeskDive e Freefall para Windows.

Baixe `Lumen-Windows-0.9.1.msi` ou `Lumen-Windows-0.9.1-setup.exe` e execute. O instalador não tem assinatura digital; o Windows SmartScreen pode exibir um aviso. Nesse caso, clique em **Mais informações** e depois em **Executar assim mesmo**.

## Voz, prévia ao vivo e colagem confiável (AV0, AV3, AV4, AV5a)
- **AV0 & AV3:** telemetria numérica em memória (zero texto/áudio/caminhos), `session_id`/`seq` monotônicos, sobreposição de 500 ms com deduplicação entre janelas, preservação do texto confirmado em atraso ou falha (`Prévia atrasada` / `Prévia indisponível`), correção do re-anúncio em `tail(360)` (B2), reset de `requested` no descarte por ruído curto (B4) e instanciação dinâmica da prévia ao ligar durante ditado ativo (B5a).
- **AV4:** 50 quadros originais PNG MIT das 5 araras (`caninde`, `azul`, `vermelha`, `de_lear` → `lear`, `maracana`) com energia real do microfone, piscar, fala, voo durante `thinking`, fallback SVG, movimento reduzido, reposicionamento ao entrar em `listening` (B5b) e seção **Pílula durante a fala** no Hub.
- **AV5a:** `ClipboardFailed` e `copy_last` com `keep_days == 0` informam memória local e omitem **Ver histórico** (B1); `ClipboardOccupied` mapeado para `Saved::Unknown` sem alerta falso de imagem/arquivos (B6); `DeliveryEvidence::{Confirmed, Unverifiable, NotSent}`.

## Modelos, aceleração, onboarding e histórico (AV1, AV2, AV5, AV6)
- **AV1 & AV2:** catálogo `whisper-base/small/large-v3-turbo-ggml`, preservação do `whisper-large-v3-turbo-onnx` legado, `parakeet-tdt-0.6b-v3-int8` (`CC-BY-4.0`, NVIDIA) e resolução CPU/Vulkan com fallback único em CPU.
- **AV5 & AV6:** assistente retomável, pacotes de som (`Arara`, `Pixel`, `Suave`), tecla longa `500..=3000 ms`, conflitos de atalho, sugestões de dicionário com lista persistente de ignorados, prévia multilinha de snippets e separação estrita do log de ações.

## Central de componentes, conversa, segurança e motores (AV7–AV10)
- **AV7.1–7.8 (`voice_hub/`):** catálogo assinado com recusa a ID repetido/revogado/incompatível, compatibilidade local, verificação SHA-256 + anti-traversal ZIP, rollback atômico, remoção dupla idempotente e diagnóstico isolado sem autoexecução.
- **AV8.1–8.10 (`voice_control/`):** 5 destinos (`Ditar` sempre literal; provisório nunca dispara ferramenta), 5 modos de assistência, simulação sem escrita, guia visual sem input sintetizado, correção de intenção, interrupção local por voz e retomada contextual sem duplicar notas.
- **AV9.1–9.9 (`computer_use/guard.rs`):** binding de até 8 passos, escopo explícito de captura/controle, verificação de segundo plano, indicador excluído da captura, verificação independente, parada centralizada com revogação antes da fila e recuperação sem duplicação.
- **AV10.1–10.10 (`automation_engines/`):** contrato versionado, `NativeEngine` padrão, homologação independente com bloqueios explícitos para DeskDive (`b1b87d6`) e Freefall (`67d3757`), seleção automática, troca segura e matriz de 14 cenários.

## Créditos e licenças
- Quadros originais das 5 araras: `davimatosms/Arara-voice` (`74555e2`), licença MIT em `windows/public/araras/ARARA-LICENSE.txt`.

## Validação
- Rust (`cargo fmt --check`, `cargo clippy --lib --locked -- -D warnings`, testes integrados AV0–AV10): **118/118 PASS** (`flow::` completo: **274/274 PASS**, 3 `#[ignore]`).
- TypeScript / JS (`npx tsc --noEmit`, suíte voz/pílula/AV0/AV4): **105/105 PASS**.
- `pre-commit-check.py --only-privacy-and-versions --all-files`: **PASS**.
- Build frontend (`npm run build`): **PASS**.
- Validação física/real com microfone, GPU Vulkan, múltiplos monitores, DeskDive/Freefall no Windows instalado: **NOT_RUN**.
