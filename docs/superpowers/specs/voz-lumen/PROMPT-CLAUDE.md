# Prompt para Claude Code · Voz no Lumen

Execute integralmente a etapa Voz, Arara, DeskDive e Freefall do Lumen para Windows. Trabalhe continuamente até concluir todas as fatias executáveis, sem pedir aceite entre elas. Comece agora pela verificação do repositório e avance para a implementação. Não encerre após planejar.

## Localização e segurança do trabalho

Use a raiz Git do projeto local `coucou` (Lumen para Windows). Confirme com `git rev-parse --show-toplevel` e verifique que `origin` aponta para `playertwo1/lumen`. A pasta `docs/superpowers/specs/voz-lumen/` contém as especificações, as duas revisões visuais e este prompt.

Confira `git status -sb`, remotos e commits locais. Atualize origin e upstream conforme AGENTS.md. Se origin/main já contiver AV10.md, motores.md e as 54 referências, use essa base. Caso contrário, crie a branch de implementação a partir de `origin/docs/voz-freefall-av10` e incorpore eventuais avanços de origin/main sem perder as especificações. Não implemente na branch documental. Se já houver implementação parcial, audite a branch existente e retome o primeiro ponto pendente sem duplicar commits.

Preserve alterações alheias e arquivos não rastreados, inclusive `relay/`. Não faça reset destrutivo, clean ou descarte de trabalho. Inclua nos commits apenas arquivos da tarefa.

## Fontes e ordem

Leia AGENTS.md, docs/STATE-FORK.md, docs/ROADMAP-FORK.md, CLAUDE.md e docs/release-checklist.md. Dentro de docs/superpowers/specs/voz-lumen/ leia README.md, auditoria.md, telas/README.md, revisao-2.md e motores.md e as doze especificações. Abra galeria.html, pilula.html, as 54 imagens de telas/ e as pranchas de imagens/. Use os PNGs como referências estáticas e a demonstração como referência temporal. A especificação e as proteções do Lumen prevalecem sobre exemplos ilustrativos.

Estude https://github.com/davimatosms/Arara-voice, https://github.com/lymvista/DeskDive e https://github.com/walidboulanouar/freefall. Compare o estado atual às revisões documentadas. Registre recursos novos pertinentes, licenças de código, arte e pesos e diferenças de arquitetura. Mantenha uma matriz de paridade. Integre nativamente em Rust, TypeScript e Tauri sem exigir os dois aplicativos externos.

Execute nesta ordem, lendo o arquivo correspondente antes de cada fatia:

1. AV0.md — reproduzir prévia ausente e colagem irregular no motor instalado, distinguindo preferência, captura, inferência, evento, pintura e destino.
2. AV3.md — corrigir texto progressivo, confirmação, pausas, eventos atrasados, cancelamento e prioridade do final sem trocar o motor primeiro.
3. AV4.md — transformar a própria pílula, cinco araras e 50 quadros originais, onda real, variantes, temas, foco, quatro bordas, acessibilidade e repouso sem animação ativa.
4. AV5a.md — confirmar o efeito da colagem quando possível, evitar duplicação, proteger clipboard, foco, cancelamento e recuperação com ou sem histórico.
5. AV1.md — base, small e large-v3-turbo padrão novo. Preservar ONNX instalado, reutilizar download resiliente, mostrar origem, tamanho, progresso, integridade, reparo e uso offline.
6. AV2.md — testar Vulkan opcional, recuperação por CPU, Parakeet separado e memória. Medir o backend efetivo.
7. AV5.md — integrar onboarding, microfone, ensaio local, sons, teclas e conflitos no Hub existente.
8. AV6.md — melhorar histórico, privacidade, termos sugeridos, dicionário, trechos, importação e estilos.
9. AV7.md — acompanhar releases, automatizar revisão de diferenças e download de pacotes compatíveis autorizados, validar assinatura e hash, reverter falhas e preservar o atualizador oficial. Nunca executar código externo automaticamente nem inventar chaves.
10. AV8.md — separar Ditar, Editar seleção, Anotador, Pedir ao Lumen e Navegar. Priorizar APIs internas, depois acessibilidade e visão autorizada por último. Apenas a fala final pode originar uma ação.
11. AV9.md — implementar intervenção física, pausa, Esc, aprovação local quando exigida, invalidação de cena e verificação por passo. Não ampliar permissões, expor conteúdo privado, executar shell por instrução do modelo nem permitir autoaprovação.

12. AV10.md — executar AV10.1 a AV10.10 e a matriz de motores.md. Incluir todas as extensões AV7.4–7.8, AV8.4–8.10 e AV9.4–9.9 nas respectivas fases antes de AV10. Manter o nativo padrão. Avaliar DeskDive e Freefall separadamente. Se um falhar, documentar a incompatibilidade, bloquear a capacidade afetada e continuar com o outro. Não instalar nem conceder acesso em nome do dono.

## Execução contínua e entrega

Após cada fatia validada, registre o SHA, faça push da branch de implementação apenas para origin, confira o SHA remoto e inicie a próxima fatia elegível na mesma sessão. Não aguarde um “continue” entre fases, commits ou entregas. Não force push. Se precisar de ação exclusiva do dono, deixe esse cenário em aberto e avance em tudo que não dependa dele.

Antes de cada fatia, compare chamadas, preferências, contratos, testes e histórico atuais. Reutilize o que funciona. Registre spec e plano conforme o projeto. Crie regressão que falhe antes e passe depois quando reproduzível. Implemente, teste, revise o diff, corrija falhas e faça um commit por fatia. Mantenha progresso recuperável no roadmap e STATE. Respeite o roteamento do projeto se delegar e audite as entregas.

Para cada interface execute Impeccable critique, typeset, polish, animate, layout, audit e delight. Inspecione capturas reais e compare com as referências. Teste teclado, Narrador, texto ampliado, movimento reduzido, DPI, monitores, erros, foco e CPU em repouso. Use a energia real da voz na aplicação. A onda de demonstração é fictícia.

Execute a linha de base de auditoria.md e as verificações aplicáveis de AGENTS.md, incluindo TypeScript, npm test, lint, format:check, build, synthetic:build, testes Rust, fmt, Clippy, hook, host sintético, pré-commit e pré-push. Use dados e perfis descartáveis. Não envie mensagens reais. Preserve dados, segredos e configurações. Nenhuma transação ou confirmação protegida por voz.

Trate checkpoints técnicos como automáticos. Avance sem aguardar minha aprovação intermediária. Corrija bloqueios, continue o trabalho independente e mantenha dependências quebradas abertas. Registre PASS, FAIL e NOT_RUN separadamente. Não substitua validação física ou aceite humano por testes sintéticos.

Ao terminar, execute a validação integrada, revise licenças, documentação, versões, changelog e novidades. Faça integração e release Windows conforme as autorizações e o checklist do projeto, exclusivamente em playertwo1/lumen. Confirme o estado remoto e os instaladores antes de declarar publicação. Remova apenas temporários próprios. Entregue relatório por fatia, capturas reais, testes, medições, falhas, commits, PRs, links da release e roteiro manual restante.
