# Lúmen Windows: perfil de ditado Arara PT-BR

**Escopo:** uma opção em Configurações → Reconhecimento → Modelo do ditado. Preservar Whisper como padrão de novas instalações e a seleção atual de quem já usa Whisper.

**Contrato.** Arara PT-BR é um perfil inspirado no [Arara](https://github.com/davimatosms/Arara-voice/blob/8fe9d8a76ce92ef9daa7c4e6e4c160c25f8d45ce/DECISOES.md), não um novo modelo treinado, app integrado ou parceria. Reusa o Whisper Large v3 Turbo local já instalado no Lúmen: fixa a linguagem do reconhecedor em `pt`, independentemente da interface, e não submete o texto do ditado a reescrita automática mesmo quando a limpeza está ligada. O dicionário, as substituições e os atalhos de texto locais que o usuário configurou ainda se aplicam. O reconhecedor sherpa-onnx usado pelo Lúmen não expõe o initial prompt do whisper.cpp na sua configuração de Whisper; a primeira versão não o simula nem promete reproduzir a qualidade do app Arara.

- Seleção persistida por `speechModel: "arara_pt_br"`, sem migração e sem novo download se o Whisper já estiver instalado. Se faltar modelo, mostrar o estado na seção de reconhecimento e apontar para o download compartilhado de Whisper. Trocar perfil não muda o dicionário, o Alt ou a lógica de colar e enviar. A [PR #13](https://github.com/playertwo1/lumen/pull/13) é separada.
- Apenas ditado no Windows; notas, comando de voz e ponte não passam a usar o perfil. Para esses fluxos, Arara não ativa o Whisper global. Sem mudança no macOS ou opção visível no Linux.
- Não baixar modelo sem clique, não chamar provedor para a transcrição ou limpeza do perfil. Reuso do histórico local conforme a preferência já existente. Nenhum dado real em testes ou logs.

**Aceite:** a opção persiste e é usada mesmo com outra língua de interface; o modelo pronto aparece como compartilhado, faltar o modelo não usa silenciosamente outro; a limpeza externa é ignorada só no Arara. Compare os mesmos áudios de teste em PT-BR nos três perfis: frases curtas, acentos, sotaques e jargões. Registre correções necessárias e latência antes de afirmar melhora de precisão. Validar no app Windows sem enviar a mensagem.
