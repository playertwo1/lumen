# Próxima versão do Lúmen: ditado PT-BR inspirado na Arara 0.7.0

**Estado:** especificação em rascunho para implementação. Nenhum comportamento ou número de versão alterado neste PR. Windows é o alvo inicial; verificar que Linux/macOS não regridem. Não publicar, fazer merge, instalar ou ativar recursos remotamente nesta etapa.

## 1. Resultado esperado e ordem de trabalho

No Galaxy Book do Rafael, o fluxo continua **segurar Alt → ditar → soltar → texto no campo em que estava digitando**, sem precisar de Ctrl+V num app compatível nem enviar a mensagem sozinho. Preservar prévia cinza/branco, ararinhas, histórico/configurações existentes, estilos por aplicativo, Parakeet, Whisper e perfil local Arara PT-BR.

1. **Áudio baixo:** opção local e reversível de normalizar volume, com prova comparativa de português.
2. **Frase-atalho em modo exato:** reaproveitar os trechos locais e permitir disparar somente quando ditados sozinhos.
3. **Downloads resilientes:** retomada, mensagens de erro e diagnóstico copiável sem segredos.
4. **Preferências opcionais:** tecla de cancelar personalizável e comportamento do clipboard configurável, com o padrão atual mantido.
5. **Compatibilidade de CPU/GPU:** estudar o que realmente se aplica ao Lúmen. Não trocar modelos, motores, dependências ou binários do Arara sem comprovar necessidade.

O agente deve fatiar a implementação por fase, com commits independentes. A auditoria é separada da implementação. Uma fase aprovada não compensa outra reprovada. Fazer benchmark comparativo antes de propor que uma opção nova seja habilitada por padrão.

## 2. Fontes e estado inicial

- [Arara 0.7.0](https://github.com/davimatosms/Arara-voice/releases/tag/v0.7.0) e [comparação com 0.6.0](https://github.com/davimatosms/Arara-voice/compare/v0.6.0...v0.7.0). Usar como referência, não instalar Arara como dependência nem copiar binários/modelos. Preferir implementação própria em Rust/TypeScript; se algum código for reaproveitado, verificar licença e atribuição da revisão específica. A licença do repositório não determina a de cada modelo distribuído.
- Base desta análise: Lúmen **4a436d036dcdc6c4b5671f4ef439f5e08aa174d5**. Antes de editar, rever diffs da main e PRs existentes para não duplicar trabalho.
- Áudio/ASR: [speech/audio.rs e speech/mod.rs](https://github.com/playertwo1/lumen/tree/4a436d036dcdc6c4b5671f4ef439f5e08aa174d5/windows/src-tauri/src/speech), [flow/mod.rs](https://github.com/playertwo1/lumen/blob/4a436d036dcdc6c4b5671f4ef439f5e08aa174d5/windows/src-tauri/src/flow/mod.rs) e [live_preview.rs](https://github.com/playertwo1/lumen/blob/4a436d036dcdc6c4b5671f4ef439f5e08aa174d5/windows/src-tauri/src/flow/live_preview.rs).
- Frases-atalho: [flow/text.rs](https://github.com/playertwo1/lumen/blob/4a436d036dcdc6c4b5671f4ef439f5e08aa174d5/windows/src-tauri/src/flow/text.rs#L48-L94) já expande ocorrências no meio do texto; [flow/store.rs](https://github.com/playertwo1/lumen/blob/4a436d036dcdc6c4b5671f4ef439f5e08aa174d5/windows/src-tauri/src/flow/store.rs) salva os trechos. Reutilizar tela, JSON e modelos existentes.
- Download: [speech/mod.rs](https://github.com/playertwo1/lumen/blob/4a436d036dcdc6c4b5671f4ef439f5e08aa174d5/windows/src-tauri/src/speech/mod.rs#L323-L375) já valida tamanho e SHA-256 para downloads novos, mas usa GET do início e recria o parcial. No fluxo atual, arquivo final existente é aceito por tamanho naquele trecho; não usar tamanho sozinho para validar uma retomada ou arquivo cuja integridade ainda não foi comprovada.
- Atalho e colagem: [flow/logic.rs](https://github.com/playertwo1/lumen/blob/4a436d036dcdc6c4b5671f4ef439f5e08aa174d5/windows/src-tauri/src/flow/logic.rs), [flow/os_windows.rs](https://github.com/playertwo1/lumen/blob/4a436d036dcdc6c4b5671f4ef439f5e08aa174d5/windows/src-tauri/src/flow/os_windows.rs) e [flow/paste.rs](https://github.com/playertwo1/lumen/blob/4a436d036dcdc6c4b5671f4ef439f5e08aa174d5/windows/src-tauri/src/flow/paste.rs#L98-L163). A emissão das teclas não confirma que o editor inseriu texto; a prova final é ver o conteúdo no campo correto. Conferência de janela no Windows não equivale a prova de que o campo interno não mudou.

## 3. Áudio baixo: normalização local

**Referência:** [Arara #149](https://github.com/davimatosms/Arara-voice/pull/149). O Arara trabalha com um teto de ganho e não tenta amplificar silêncio abaixo de um piso. Tratar os números de lá como ponto de partida, não copiar limiares inteiros para amostras f32 sem converter. Normalização não substitui controle de ruído, filtro de atividade de voz nem um motor PT-BR melhor.

**Comportamento:**
- Preferência em **Ditado → Voz e captura → Melhorar gravações baixas**, inicialmente OFF, independente do motor. A prévia e a transcrição final devem usar a mesma política quando a opção estiver ativa, com ganho estável em trechos sucessivos. Não mudar o áudio original usado por gravações, reuniões, voz de agente ou medidor do microfone. Não salvar amostras para aplicar ganho.
- Função local testável: entrada e saída no mesmo formato; só elevar voz baixa dentro de teto. Ignorar silêncio e entradas inválidas; limitador impede clipping novo; não aumentar gravação já alta nem alterar duração. Usar ganho máximo de até +20 dB e pico alvo de no máximo -3 dBFS como limites do piloto, com piso e ganho efetivos justificados por fixtures. Um pico isolado de ruído não deve ser tratado como voz.
- Antes de habilitar por padrão: ensaio A/B com pelo menos 30 trechos PT-BR não sensíveis (10 baixos, 10 normais e 10 silêncio/ruído sem fala). Usar exatamente os mesmos arquivos, modelo, idioma, dispositivo e parâmetros. Avaliar primeiro Arara PT-BR/Whisper e, se a opção for oferecida no Parakeet, medir nele também. Reportar taxa de erro de palavras (WER), número de saídas inventadas em trechos sem fala e tempo entre soltar Alt e texto disponível/colado (p50/p95, pelo menos 20 pares para tempo; partida fria separada do modelo aquecido). Fixar critérios antes de olhar resultados.

**PASS:** opção OFF preserva saída/fluxo; nenhuma amostra nova satura; silêncio permanece sem saída espúria; grupo baixo reduz WER em ≥10% relativo, grupo normal piora no máximo 1 ponto percentual e p95 aquecido não sobe mais de 150 ms no aparelho de referência. Se a função estiver estável mas o ganho de qualidade não atingir o limiar, não habilitar por padrão e registrar **FAIL de benefício**.   
**FAIL:** ruído/silêncio gera texto novo, áudio já normal piora além do limite, recorte de amostra muda duração, prévia fica instável ou exige nuvem. Resultado sem referência, pareamento A/B ou aparelho = **NOT RUN** para o respectivo gate.

## 4. Frases-atalho: acrescentar modo de disparo, não uma segunda tela

**Referência:** [Arara #150](https://github.com/davimatosms/Arara-voice/pull/150). Nos trechos atuais, adicionar **Disparar: Dentro do ditado / Só quando for a frase inteira**. Ao carregar JSON antigo, campo ausente equivale ao comportamento antigo. O ativo novo é opção por entrada, não mudança global. Ao editar/importar, rejeitar gatilho vazio e colisões ambíguas no modo exato, com mensagem clara. Definir e testar precedência para que um trecho exato não dispare duas expansões.

- Comparar no **texto final reconhecido**, antes de correções externas ou IA, ignorando caixa, separadores comuns e pontuação de fronteira. Normalizar Unicode de forma consistente; não apagar acentos por padrão se isso tornar comandos ambíguos. Se escolher tolerância a acentos, testar colisões e bloquear pares confundíveis. A prévia pode mostrar as palavras, mas não deve colar nem expandir durante a gravação.
- O trecho final é texto literal local, inclusive linhas em branco, markdown e acentos. Não executar como comando de sistema, não avaliar conteúdo, não pressionar Enter; não enviar o corpo do trecho ao limpador por IA. Na mudança de janela, manter a regra de não colar no alvo errado e explicar o que aconteceu, sem prometer que detecção de campo interno é garantida.

**PASS:** “Prompt revisão!” sozinho expande exatamente uma vez; “preciso mexer no prompt revisão” não expande a entrada exata; entrada legada ainda funciona dentro de uma frase; trecho multilinha sai idêntico, inclusive ã/ç, mesmo com limpeza simulada. Prévia/cancelamento não disparam; reinício mantém opções; colisão é rejeitada sem perder os outros trechos.   
**FAIL:** incompatibilidade com JSON existente, expansão acidental no meio do texto, duplicação, perda de formatação, texto encaminhado para fora ou colagem automática em janela diferente.

## 5. Downloads de modelos: retomar sem aceitar arquivo errado

**Referência:** [Arara #147](https://github.com/davimatosms/Arara-voice/pull/147). Reutilizar assinaturas/checksums oficiais já fixados. Preferência opt-in de download permanece; identificar o conjunto certo por versão/URL, tamanho esperado e hash. Usar temporário e metadados associados. Não misturar parcial de outra revisão. Progresso conta bytes aproveitados apenas após negociar retomada.

- Quando o servidor confirmar retomada, validar deslocamento inicial, total e identidade do objeto antes de anexar. Se ignorar o pedido, devolver resposta incompatível ou o objeto mudar, descartar o parcial incompatível e recomeçar de forma controlada. Se o parcial já tiver tamanho exato, validar hash antes de promover; nunca marcar pronto só por tamanho. Validar SHA-256 de todo o arquivo e tamanho; promover atomicamente. Uma transferência por arquivo; cancelar/reiniciar sem corrida. Modelo anterior válido continua disponível até novo modelo estar íntegro.
- Timeouts e tentativas com espera limitada para erros transitórios; erro de permissão, espaço ou checksum não vira loop infinito. Explicar falta de espaço, permissão, timeout, erro HTTP, rede/proxy e integridade com categorias honestas. Usar caminho de proxy suportado pelo sistema/stack sem desligar validação TLS ou expor credenciais. Diagnóstico copiável: modelo, etapa, status, bytes e código de erro; sem URL com consulta, credenciais, caminho de usuário, dados de trabalho ou áudio.
- Testes usam servidor HTTP local, artefatos sintéticos, relógio controlado e diretório descartável. Não baixar modelos grandes nem exigir pacote, provedor pago ou credenciais para reproduzir.

**PASS:** servidor local interrompe a transferência em 40%; ao retomar, recebe só o restante negociado, resultado bate byte a byte e SHA-256 confere. Simular reinício, rede instável, cancelamento + retomada, servidor sem retomada, parcial de versão diferente, disco cheio, timeout, proxy simulado, erro HTTP e hash errado. Arquivo final bom não é substituído por parcial ou inválido.   
**FAIL:** corrompido vira “pronto”, parcial vira definitivo, erro permanente repete sem limite, progresso declara conclusão antes da validação, dois downloads escrevem juntos ou diagnóstico vaza segredo.

## 6. Preferências opcionais: cancelar e clipboard

**Referência:** [Arara #148](https://github.com/davimatosms/Arara-voice/pull/148).

- **Tecla de cancelar:** Esc continua como padrão. Permitir escolher outra tecla/combinação sem captar teclas fora de um ditado ativo. Bloquear conflito com o atalho de ditado e colisões identificáveis com atalhos próprios; preservar Alt+Tab e AltGr. Durante gravação/prévia e transcrição ainda não entregue, cancelar invalida o trabalho daquela tentativa: desligar a captura, limpar visual da pílula e impedir colagem tardia. Não apagar texto que já foi entregue a um app.
- **Clipboard após colar:** padrão permanece **Restaurar o anterior**. Adicionar **Manter o texto ditado copiado**, OFF, com explicação do efeito. Não mexer nas preferências de histórico global ou sincronização de clipboard. Manter exclusão de histórico/nuvem onde o Windows já suporta; não incluir transcrição em log. Uma cópia nova do usuário durante o fluxo nunca é sobrescrita depois. Preservar clipboard anterior onde a restauração é suportada; não afirmar restauração de imagem/arquivos sem teste e suporte explícitos. Se não puder preservar formato complexo, documentar limitação e evitar perda silenciosa. Se a janela mudar ou a injeção falhar, não sinalizar «colado»; indicar manualmente apenas se o texto realmente estiver disponível.

**PASS:** Esc nos perfis antigos; tecla nova cancela somente durante ditado e não afeta atalhos conflitantes. Cancelamento no meio de ASR simulado não entrega texto atrasado. Por padrão, texto anterior é restaurado quando suportado; opt-in mantém o novo; copiar outro texto durante o fluxo prevalece; caso de falha é anunciado de forma verdadeira.   
**FAIL:** interfere com Alt+Tab/AltGr, microfone fica preso, cola depois de cancelar, troca configuração antiga, envia Enter, vaza para histórico/nuvem apesar do bloqueio existente ou sobrescreve a cópia nova.

## 7. AVX2 e Vulkan: gate de estudo, não port automático

Consultar [Arara #146](https://github.com/davimatosms/Arara-voice/pull/146) e [#145](https://github.com/davimatosms/Arara-voice/pull/145). A história do fallback e da opção Vulkan é sobre os builds do Arara; não prova falha equivalente no Lúmen. Documentar requisitos reais de cada runtime do Lúmen e se fallback de CPU/GPU existe. Só propor alteração em PR separada se um ambiente compatível reproduzir crash ou uma opção for comprovadamente inócua. Testar no Intel Arc do Galaxy Book quando disponível; não esconder seletor de outro sistema nem desativar aceleração funcional.

**PASS do estudo:** separado por engine/plataforma, com evidência ou marcação NOT RUN; comportamento existente preservado se não houver evidência. **FAIL:** incluir binário novo, prometer suporte, forçar GPU ou remover opção com base apenas nas notas do Arara.

## Estado da fase 1 (áudio baixo)

Implementada a função local `boost_quiet_voice` (`windows/src-tauri/src/speech/audio.rs`) e a preferência **Melhorar gravações baixas** (`boostQuiet`, OFF por padrão; JSON antigo sem o campo = OFF). Ganho até +20 dB, teto de pico -3 dBFS, decisão por RMS de quadros de 20 ms (percentil 95), com exigência de 160 ms de voz, o que descarta pico isolado, silêncio e entrada inválida; limitador suave; mesma duração. Vale só para a prévia (ganho fixado na primeira fatia com voz) e a transcrição final; gravações, reuniões, voz de agente e medidor ficam como estão.

- **Testes unitários:** PASS (voz baixa sobe, áudio normal e silêncio intactos, NaN/vazio, pico isolado, sem clipping, mesma duração, ganho estável, padrão OFF).
- **A/B de 30 trechos PT-BR (WER, saídas inventadas, p50/p95):** **NOT RUN**. Sem esse ensaio a opção **permanece OFF por padrão** e nada aqui é prova de benefício.
- Piso (-50 dBFS), RMS alvo (-20 dBFS) e limite de voz já alta (-26 dBFS) são pontos de partida a calibrar com fixtures reais; **NOT RUN** em Parakeet, Whisper e Arara PT-BR no Galaxy Book.
