# Lúmen: piloto de triagem com GitHub Agentic Workflows

**Compilado e bloqueado.** A fonte fica em [docs/pilotos-gh-aw/lumen-ci-synthetic.md](pilotos-gh-aw/lumen-ci-synthetic.md), fora de `.github/workflows/`, sem lock versionado e com `if: ${{ false }}` literal. Esta PR não adiciona um workflow executável, não muda o Windows CI e não ativa nada ao fazer merge.

## O que validar

A ideia é distinguir em português: (A) indisponibilidade HTTP antes de instalar dependências; (B) erro de tipos no código antes dos testes; (C) execução cancelada sem evidência de causa. As três amostras foram redigidas à mão para o piloto. Nenhum caso vem de uma execução real. Saída pretendida: classificar, citar A02/B03/C01–C03, listar as etapas não executadas, propor o próximo passo humano e não alegar que reproduziu o problema. Não publicar comentários nem issues.

## Reprodução da compilação

1. Use um repositório Git temporário que contenha só as amostras, sem clonar o Lúmen e sem copiar `.agents`, skills ou configurações. Se a CLI exigir um remoto, use apenas um remoto de laboratório. Não faça push.
2. Copie a fonte para `.github/workflows/lumen-ci-synthetic.md` nesse repositório. Use [gh-aw v1.2.2](https://github.com/github/gh-aw/releases/tag/v1.2.2); confira o SHA-256 local contra `checksums.txt` da release.
3. Rode `gh aw compile .github/workflows/lumen-ci-synthetic.md --strict`. Não rode `gh aw run`, dispatch, nem mova o lock para este repositório.

**Resultado local:** checksum OK; 1 workflow compilado, 0 avisos. Não foi feita execução do modelo ou no GitHub Actions. No lock gerado, o job `activation` ficou com `if: false`; só existe gatilho manual, sem cron. O manifesto não habilitou `create_issue`, somente `noop` e os relatórios internos. O job do agente não faz checkout e tem permissões vazias.

## Por que não habilitar no Lúmen agora

- Mesmo com `checkout: false`, a compilação inclui checkout esparso no job de ativação (`.github`, `.agents` e diretórios de configuração), e checkout condicional para contexto de patch no job de detecção.
- O compilador introduz `aw_context` no dispatch. Não presumir que só os três exemplos chegam ao modelo até auditar o caminho desse campo.
- Os jobs separados `conclusion` e `safe_outputs` ainda declaram `issues: write`. A ausência de uma ferramenta de criação de issue no manifesto não prova que nenhum caminho de falha possa escrever, nem que os jobs de apoio sejam mínimos.
- Não passar logs reais, artefatos, arquivos locais ou diffs para o ensaio. Não permitir o acesso a e-mails, notas, mensagens, dados de cliente, integração/banco do Orbit, credenciais, chaves do Lúmen ou outros segredos existentes.

## Próximo teste (PR separada)

Primeiro validar em repositório descartável dedicado, com somente fixtures, destino reservado de saída e credencial de teste de escopo mínimo. Inspecionar o lock, checkout, entradas/segredos e os caminhos de execução e de falha. Confirmar que o relatório aparece apenas em prévia/saída do job, sem pedir escrita a issues, PRs, branches, releases ou deploy. Testar ausência de credencial, contexto externo malformado e três resultados esperados; falhar fechado se houver qualquer dado fora do conjunto sintético. Só então decidir se um fluxo manual no Lúmen é apropriado; eventual automação deve continuar sem dados reais enquanto não houver isolamento demonstrado.

Referências: [checkout do gh-aw](https://github.github.com/gh-aw/reference/checkout/), [permissões](https://github.github.com/gh-aw/reference/permissions/) e [safe outputs](https://github.github.com/gh-aw/reference/safe-outputs/).
