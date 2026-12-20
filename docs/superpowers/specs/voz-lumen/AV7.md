# AV7 · Acompanhar releases e baixar pacotes compatíveis

[Roadmap](../../../ROADMAP-FORK.md#voz-arara-e-deskdive) · [Referências e critérios comuns](README.md) · Depende de [AV6](AV6.md) · Planejada

Pontos de entrada em `windows/src-tauri/src` (Rust) e `windows/src` (TypeScript) — speech/fetch.rs, configurações do Hub, pipeline de release Windows.

## AV7.1

Preservar update.rs exclusivo do instalador windows-v do Lumen, com intervalo de seis horas. O catálogo de dados usa fluxo independente. Acompanhar releases estáveis de davimatosms/Arara-voice, não commits soltos. Automação de manutenção compara tag, manifesto versao.json, notas, recursos, licenças e testes. Abrir revisão de diferenças para cada versão, inclusive alterações Java que precisem de portabilidade.

## AV7.2

Publicar catálogo Lumen assinado por versão mínima, plataforma e componente. Ao ativar o canal com clique, explicar fonte, frequência e espaço. Consultar ao abrir e a cada 24 h, com ETag, recuo e botão manual. Permitir desligar, adiar e pular versão.

## AV7.3

Baixar automaticamente em segundo plano pacotes de dados compatíveis previamente autorizados. Exigir clique para cada download classificado como alto risco e para instalar código. Não executar o instalador Java nem substituir DLL a partir de um release externo. Mostrar “Aguardando adaptação” se só existir código novo.

## Ampliação de 20/12/2026

[Arquitetura, restrições e testes comuns](motores.md) · Executar na ordem abaixo. Cada passo depende do aceite anterior da fase, salvo as duas provas independentes de AV10. Registrar progresso no roadmap. Cenários reais pendentes.

## AV7.4

**Catálogo de componentes · M** · [Abrir na galeria](galeria.html#av7-4)

1. Separar dados, modelos e executáveis no Hub. Ler manifesto assinado com ID, versão, arquitetura, tamanho, origem, licença, hash e versão mínima do Lumen.
2. Resolver primeiro a compatibilidade e só então oferecer a ação permitida. Canal desligado usa somente cache identificado.

**Aceite AV7.4.** Injetar ID repetido e manifesto revogado. Recusar ambos sem substituir o índice válido.

![Componentes de voz — DeskDive · Controle do Windows · ZIP · Ver detalhes](telas/av7-4.png)

## AV7.5

**Compatibilidade do computador · M** · [Abrir na galeria](galeria.html#av7-5)

1. Cruzar Windows, arquitetura, espaço livre e dependências do pacote com a versão do adaptador. Avaliar GPU só para recursos que a exigem.
2. Mostrar o motivo por componente e permitir nova leitura local sem transmitir inventário.

**Aceite AV7.5.** Simular arquitetura incompatível, disco cheio e falta de GPU opcional. Bloquear só os recursos afetados, antes do download.

![Verificar este computador — Armazenamento · Faltam 300 MB para preparar a instalação · Sem espaço](telas/av7-5.png)

## AV7.6

**Instalação e remoção · G** · [Abrir na galeria](galeria.html#av7-6)

1. Exibir editor, licença, versão, tamanho e origem antes do clique de download. Preparar arquivo temporário limitado, verificar catálogo, hash e caminhos internos do ZIP.
2. Pedir clique separado para instalar código homologado. Acompanhar MSI pelo estado do instalador. Remover só arquivos gerenciados após parar o motor e confirmar, preservando preferências.

**Aceite AV7.6.** Cancelar no meio, adulterar um byte e simular MSI interrompido. Nenhum caso ativa o motor. Remover duas vezes sem afetar o ditado.

![Instalar o DeskDive — Integridade · Pacote conferido · assinatura do editor ausente · Revisar](telas/av7-6.png)

## AV7.7

**Atualização e restauração · G** · [Abrir na galeria](galeria.html#av7-7)

1. Comparar versão estável com a matriz homologada. Separar adiar, ignorar versão e desativar consultas. Guardar a última versão permitida.
2. Trocar só em repouso após clique. Testar inicialização isolada. Se falhar, restaurar versão íntegra e não revogada ou voltar ao nativo sem repetir pedidos.

**Aceite AV7.7.** Simular queda de energia entre preparação e ativação e revogação da cópia anterior. Reiniciar com um único executor válido.

![Atualização interrompida — Versão anterior · Última versão aprovada restaurada · Disponível](telas/av7-7.png)

## AV7.8

**Diagnóstico isolado · M** · [Abrir na galeria](galeria.html#av7-8)

1. Testar protocolo, capacidades, parada e verificação usando janela fictícia e provedor simulado, sem permissões de captura reais.
2. Mostrar resultado por capacidade, versão e motivo redigido. Limpar processos e arquivos temporários da sessão.

**Aceite AV7.8.** Forçar timeout e resposta inválida. Confirmar ausência de tráfego externo, teclado real, microfone, títulos e caminhos no relatório.

![Testar sem executar — Interrupção · O processo respondeu à pausa · Conferida](telas/av7-8.png)

## Critério de aceite

Baixar em temporário, limitar origem/tamanho, validar assinatura do catálogo e SHA-256, promover atomicamente em repouso e guardar versão anterior. Testar versão repetida, incompatível, revogada, offline, pacote adulterado, falta de espaço e rollback. Confirmar zero requisições com canal desligado.

Registrar separadamente o teste automatizado e o resultado no aplicativo instalado. Atualizar a caixa somente no roadmap.

## Referências de interface

[Atualizações do ditado](telas/atualizacoes.png) · [Atualização bloqueada](telas/integridade.png)
