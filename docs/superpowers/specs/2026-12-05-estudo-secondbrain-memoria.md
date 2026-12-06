# Estudo: preferências explícitas e memória editável no Lúmen

Estudo de 05/12/2026, item 3.2. Somente documentação.

## Referência e encaixe

O [README do SecondBrain](https://github.com/ryannli/secondbrain/blob/1fc79eff10d41fd40131adcc9c09b4051cad3418/README.md#L59-L75) distingue preferências explícitas (USER.md) de observações evolutivas e editáveis (MEMORY.md). O [guia do projeto](https://github.com/ryannli/secondbrain/blob/1fc79eff10d41fd40131adcc9c09b4051cad3418/AGENTS.md) descreve armazenamento local e separação entre fonte original e conteúdo derivado. Tratar como padrão de UX/transparência; não afirmar que o projeto de referência resolve conflitos da mesma forma que o Lúmen precisa.

O Lúmen já tem [J13](https://github.com/playertwo1/lumen/blob/ca3e533061db61fb2b4d767d3b64a2e95de166fa/docs/roadmap/ajudante/J13-memoria.md), condicional a CP8, que compara opções e exige benefício medido; também tem [OpenBot #22](https://github.com/playertwo1/lumen/pull/22) para aprendizado de padrões, com ativação humana. Esta spec é somente uma entrada na comparação J13.2: não cria outro extrator, outra fila de aprovação, outro índice nem antecipação do CP8.

## Decisão proposta

Aproveitar a **separação visível**, não os dois arquivos em claro nem o runtime do projeto: em Ajustes, distinguir “O que eu pedi para lembrar” (alterado só pelo dono) de “Sugestões de memória” (editáveis, descartáveis, sem efeito até aprovação). Uma preferência direta válida vence inferência conflitante; mostrar a divergência sem sobrescrever. Ao corrigir ou apagar, invalidar a visão derivada para não ressuscitar a versão velha. Proveniência mínima e local: categoria, data, escopo e referência opaca opcional; nenhuma cópia do conteúdo de origem. Memória nunca é permissão nem modifica confirmações.

Armazenamento opcional, desligado por padrão, preferindo camada protegida existente se a J13 avançar. No piloto sintético, excluir conversas, WhatsApp, e-mails, clientes, ditados, documentos, tokens e caminhos privados; nada para modelo externo, sync, telemetria ou logs. Fora de escopo importar extensões, Markdown operacional com instruções do agente, CLI autônoma ou indexação contínua.

## Plano e aceite propostos

1. Levar o padrão como alternativa sem serviço novo na tabela J13.2. Simular três casos fictícios: mudança explícita de preferência com escopo, sugestão contraditória e remoção seguida de reinício. Comparar taxa de resposta correta e controle de edição com baseline sem memória, sem declarar ganho antes do teste.
2. Se houver ganho e a fase for autorizada: validar opção desligada, remoção de memória e de derivados, sem acesso de outros projetos, sem gravação ou leak, sem uso de CPU por monitor opcional em repouso; testar versões antigas e recuperação de índice. Não guardar originais por conveniência.
3. Respeitar os checkpoints J13/CP8 e não rodar com dados reais neste estudo. Sem build/versão/EXE agora; possíveis mudanças no app terão Windows CI, teste isolado e aceite próprio.
