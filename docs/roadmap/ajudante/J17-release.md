# J17 — Release do ajudante

**Estado:** Condicional a CP8. **Checkpoint:** CP17. **Índice:** [Lumen ajudante](../ajudante.md).

**Resultado:** o conjunto da etapa J conferido em segurança, recursos, documentação e instalação limpa. A publicação usa o [checklist de release](../release-checklist.md). Era a fase M10 (D23).

**Pré-requisito:** CP0 a CP12 registrados (a J13–J16 não bloqueiam). As subfases abaixo vêm da M10 (onde dizem "Mochi", leia "Lumen"; "0 % de CPU com a ilha escondida" vale com nenhum vigia ligado, D10). Acréscimos da etapa J:
- [ ] **J17.0a** Procurar texto de conversa, e-mail ou cliente em logs, registro, fixtures e repositório (D2, D24); conferir que o armazenamento cifrado fica ilegível sem a chave.
- [ ] **J17.0b** Repetir os testes de envio: nenhuma mensagem a terceiros sem clique; Autônomo só nos repositórios ligados; PIN do risco alto pelo chat próprio.

### M10.1 — Extensão

- [ ] Adicionar uma ferramenta nova de teste sem alterar interface, motor de permissões nem registro.
- Checkpoint M10.1: a mudança fica restrita ao arquivo da ferramenta e à sua entrada na lista.

### M10.2 — Segurança

- [ ] Repetir os testes de recusa: ferramenta fora da lista, risco alto sem clique, pasta não autorizada, site fora da lista, aplicativo fora da lista.
- [ ] Repetir os testes de conteúdo malicioso em nota e em página.
- [ ] Procurar segredos, cookies e caminhos pessoais no registro e nos logs.
- Checkpoint M10.2: nenhuma ação de risco alto sem confirmação; nenhuma credencial em log.

### M10.3 — Recursos e recuperação

- [ ] Medir CPU e RAM em repouso, durante voz e durante uma tarefa; 0 % de CPU com a ilha escondida.
- [ ] Encerrar o app à força no meio de uma tarefa; ao reabrir, nada é retomado sozinho.
- [ ] Testar com Agent Desktop e Agent Browser ausentes: o resto funciona.
- Checkpoint M10.3: números registrados; nenhuma ação é repetida depois de uma queda.

### M10.4 — Documentação e licenças

- [ ] `windows/README.md`: instalar, configurar permissões, pausa rápida, problemas comuns, desinstalar.
- [ ] Listar as dependências novas e suas licenças; conferir as obrigações de cada uma.
- [ ] Conferir que nenhum ativo ou trecho de terceiros entrou sem licença registrada.
- Checkpoint M10.4: lista de dependências e licenças revisada pelo proprietário.

### M10.5 — Instalação limpa

- [ ] Instalar em uma segunda máquina ou conta limpa do Windows; repetir os 10 comandos da M2.7.
- [ ] Atualizar a partir da versão anterior: settings, hooks e permissões preservados.
- [ ] Desinstalar: registros do servidor MCP nas CLIs são removidos, com os arquivos restaurados.
- Checkpoint M10: instalação limpa, atualização e desinstalação testadas. Publicar somente com pedido explícito.
