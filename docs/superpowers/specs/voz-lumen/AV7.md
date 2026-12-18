# AV7 · Acompanhar releases e baixar pacotes compatíveis

[Roadmap](../../../ROADMAP-FORK.md#voz-arara-e-deskdive) · [Referências e critérios comuns](README.md) · Depende de [AV6](AV6.md) · Planejada

Pontos de entrada em `windows/src-tauri/src` (Rust) e `windows/src` (TypeScript) — speech/fetch.rs, configurações do Hub, pipeline de release Windows.

## AV7.1

Preservar update.rs exclusivo do instalador windows-v do Lumen, com intervalo de seis horas. O catálogo de dados usa fluxo independente. Acompanhar releases estáveis de davimatosms/Arara-voice, não commits soltos. Automação de manutenção compara tag, manifesto versao.json, notas, recursos, licenças e testes. Abrir revisão de diferenças para cada versão, inclusive alterações Java que precisem de portabilidade.

## AV7.2

Publicar catálogo Lumen assinado por versão mínima, plataforma e componente. Ao ativar o canal com clique, explicar fonte, frequência e espaço. Consultar ao abrir e a cada 24 h, com ETag, recuo e botão manual. Permitir desligar, adiar e pular versão.

## AV7.3

Baixar automaticamente em segundo plano pacotes de dados compatíveis previamente autorizados. Exigir clique para cada download classificado como alto risco e para instalar código. Não executar o instalador Java nem substituir DLL a partir de um release externo. Mostrar “Aguardando adaptação” se só existir código novo.

## Critério de aceite

Baixar em temporário, limitar origem/tamanho, validar assinatura do catálogo e SHA-256, promover atomicamente em repouso e guardar versão anterior. Testar versão repetida, incompatível, revogada, offline, pacote adulterado, falta de espaço e rollback. Confirmar zero requisições com canal desligado.

Registrar separadamente o teste automatizado e o resultado no aplicativo instalado. Atualizar a caixa somente no roadmap.

## Referências de interface

[Atualizações do ditado](telas/atualizacoes.png) · [Atualização bloqueada](telas/integridade.png)
