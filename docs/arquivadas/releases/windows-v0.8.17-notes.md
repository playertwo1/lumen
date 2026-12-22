# Lumen para Windows 0.8.17

Esta versão leva as mudanças integradas na `main` depois da tag `windows-v0.8.16`. O assistente proativo segue em teste, e a extensão do Firefox ainda não está publicada.

Baixe `Lumen-Windows-0.8.17.msi` ou `Lumen-Windows-0.8.17-setup.exe` e execute. O instalador não tem assinatura digital; o Windows SmartScreen pode exibir um aviso. Nesse caso, clique em **Mais informações** e depois em **Executar assim mesmo**.

## Firefox (em preparação)
- **#597** a **#599** — host nativo de Native Messaging do Firefox e canal autenticado entre o host e o Lumen, com o token guardado no Credential Manager.
- **#600** — extensão mínima do Lumen para Firefox, com ping e a página "Permitir os sites".
- **#605** e **#606** — ler página, agir e enviar formulário pelo Firefox, com as mesmas recusas do Lumen (senha, cartão, cofre e botão de envio) e o mesmo clique do dono.
- **#607** — baixar arquivo pelo Firefox para a pasta Lumen dentro de Downloads, com conferência do caminho e do tamanho antes de contar o arquivo.
- **#608** — lista de domínios e a opção "Todos os sites" nas duas camadas (Lumen e extensão), com a mesma decisão nos dois lados.
- **#609** — no Hub, "Conectar ao Firefox", "Permitir os sites" e os quatro estados de conexão.
- **Pendente (NW-A.9):** a extensão ainda não está assinada nem publicada. Nesta versão o Firefox fica em preparação: a base está no código, mas o uso ponta a ponta só vale depois que a extensão chegar numa versão futura.

## Ditado e agente por voz
- **#593** — motores da limpeza do ditado testados; sem login no motor, o texto é colado como foi dito e a pílula mostra o aviso "Sem login no motor: colei o texto como foi dito.".
- **#595** — o ✕ e o Esc cancelam a voz do agente; em Ajustes, os botões de voz mostram só o lado ligado, e a ordem gravada continua guardada.

## Esperando você
- **#592** — recuperação de itens expirados, nova tentativa quando a carga da lista falha e proteção contra clique repetido na confirmação de tarefa.

## Pró-ativo, aprovações e perguntas
- **#579** — regras proativas unificadas, com soneca (adiamento local), ranking por utilidade e triagem por contexto.
- **#581** — loop de aprovação adiada, fila do chat próprio e perguntas pendentes estruturadas.

## Interno (sem mudança visível)
- **#601**, **#602** e **#603** — refatorações do Hub (controlador compartilhado do atalho) e do módulo de dobramento de texto, além da limpeza de wrappers sem uso no pró-ativo.
- **#598** — testes de paridade do Android voltaram a rodar sem o motor de desenho do desktop, que saiu do app.

## Validação
Testes sintéticos locais e CI. Teste real: **NOT_RUN**.
