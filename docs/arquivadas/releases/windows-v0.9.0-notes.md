# Lumen para Windows 0.9.0

Esta versão leva as mudanças integradas na `main` depois da tag `windows-v0.8.18`. O assistente proativo segue em teste, e a extensão do Firefox ainda não está publicada.

Baixe `Lumen-Windows-0.9.0.msi` ou `Lumen-Windows-0.9.0-setup.exe` e execute. O instalador não tem assinatura digital; o Windows SmartScreen pode exibir um aviso. Nesse caso, clique em **Mais informações** e depois em **Executar assim mesmo**.

## Rotinas e Esperando você
- Resultados de rotinas entregues pelo broker em segundo plano, com o status de cada passo detalhado no Hub.
- Passos desacompanhados ficam em "Esperando você" até a sua aprovação.
- Recuperação de itens expirados e proteção contra clique repetido.

## Vigia e pró-ativo
- Radar de monitoramento de páginas ligado ao agendador do vigia.
- Detector determinístico de conflitos, sobrecarga e vagas de seguimento, com consolidado local de 7 dias.
- Ações preparadas do resumo do dia e promessas em aberto.

## Conversas e memória
- Histórico de conversas armazenado localmente com cifra, gaveta de histórico pesquisável.
- Ações por mensagem e volta no tempo da conversa.
- Recall de memória em rascunhos, avisos do Hub e checagens.

## Flow
- Modo Comando automático para editar o texto selecionado por voz.

## Firefox e e-mail
- Ações de configuração do Firefox filtradas pelo estado de conexão no Hub.
- Sessão do MailCraft reaproveitada na limpeza em lote.

## Acessibilidade (sem mudança de função)
- Foco preservado nas vistas da ilha e do painel; progresso acessível no Hub e na ilha.
- Contraste do botão Letra e de textos de estado corrigido.

## Interno (sem mudança visível)
- Refatorações do Hub e remoção de código sem uso.
- Correções de Clippy e de ciclo de vida do gravador de atalhos.

## Validação
Testes sintéticos locais e CI. Teste real: **NOT_RUN**.
