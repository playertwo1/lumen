# Lumen para Windows 0.8.15

Esta versão leva as mudanças integradas na `main` depois da tag `windows-v0.8.14`. O assistente proativo segue em teste.

Baixe `Lumen-Windows-0.8.15.msi` ou `Lumen-Windows-0.8.15-setup.exe` e execute. O instalador não tem assinatura digital; o Windows SmartScreen pode exibir um aviso. Nesse caso, clique em **Mais informações** e depois em **Executar assim mesmo**.

## Agente e atalho
- **#551** — Shift direito destravado quando a ilha ficava com o foco preso; cada recusa do agente vai para o log e aparece num aviso curto na ilha.
- **#561** — atalho do agente programável e modo tocar (um toque começa, outro termina, Esc cancela), em Controle do PC. Padrão continua Shift direito, segurar.

## Acesso a apps e sites
- **#562** — "Todos os aplicativos" pede confirmação e mostra o que continua bloqueado (senhas, credenciais, elevação, administrador, cofre de segredos).
- **#558** — "Todos os sites" na Navegação web, com confirmação antes de ligar; rede local continua recusada, salvo endereço listado pelo dono.
- **#560** — agir no Edge ou Chrome já abertos, pela depuração ligada no próprio navegador (parcial; Firefox fica para outra fatia).

## Assistente proativo
- **#543** — observação de janela (parcial): lê só o programa e o título da janela em primeiro plano, dos apps autorizados, e só enquanto a sessão está ativa; ciclo diário da memória.
- **#546** — modo privado de verdade (encerra a observação e não aprende) e horário de silêncio (parcial).
- **#547** — avisos retidos saem ao fim da concentração, do horário de silêncio ou da pausa; resposta ligada à missão (parcial).
- **#557** — permissões por canal (só ilha e Hub aprovam) e seleção de conta com reserva (parcial).
- **#559** — simulação da proposta de rotina, sem efeitos.
- **#563** — versões das propostas de rotina: comparar e restaurar (restaurar cria versão nova, sem aprovação).

## Validação
Testes sintéticos locais e CI. Teste real: **NOT_RUN**.
