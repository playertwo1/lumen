# Plano: perfil Arara PT-BR

1. Usar o campo já persistido em `windows/src-tauri/src/flow/store.rs` sem mudar defaults. Guardar a escolha no começo de cada ditado. Restringir o perfil ao ditado Windows, fora dos caminhos de notas, ponte e comandos.
2. Em `speech/mod.rs`, carregar/reusar o Whisper com a língua pedida; chavear o cache por língua para nunca reutilizar um reconhecedor configurado na língua errada. Arara pede `pt` e não entra no fallback do Whisper genérico. Em `flow/mod.rs`, aplicar apenas o preparo de texto local (glossário, substituições e atalhos salvos) antes da colagem.
3. Em `core/flow.ts` e `flowsettings.ts`, expor a terceira escolha, aproveitar o estado e o botão de download do Whisper e explicar a diferença. Testar estado da UI com os dois modelos disponíveis/indisponíveis, mudança de preferência e reabertura; os caminhos anteriores devem conservar o comportamento.
4. Rodar os testes automatizados e, antes de publicar, testar no Windows instalado com áudios sintéticos ou voluntários. Comparar a transcrição bruta e o número de correções, sem supor ganho de acurácia. Para voltar, selecionar Parakeet ou Whisper; nenhum artefato novo precisa ser excluído.
