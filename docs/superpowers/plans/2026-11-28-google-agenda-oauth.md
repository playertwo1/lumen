# Plano para Google Agenda no Lumen

1. Ler STATE-FORK, ROADMAP-FORK, regras e D-055/F13. Confirmar a configuração do Google com o proprietário; enquanto isso, montar testes com calendário fictício. Não marcar F13-05 inteira concluída: Drive está fora deste PR.
2. Implementar conexão, consulta paginada por intervalo e desconexão no backend Windows. Preferir datas por fuso do evento; testar all-day e recorrências expandidas no intervalo. Mostrar fonte Google separada de Cal.com (inclusive quando uma falhar).
3. Testar consentimento negado, revogação, retorno inválido, troca de conta, cache desatualizado sem rede e expiração do access token sem pedir login de novo. Cobrir vazamento em logs, frontend, histórico, MQTT e sincronização de dados. Confirmar ausência de ações de escrita.
4. Rodar `cargo test --lib` em windows/src-tauri, `npx tsc --noEmit` e `npm test` em windows. Validar no Windows com agenda de teste do proprietário e nova leitura real após o oitavo dia, sem reconectar. Testes sintéticos não fecham aceite real.

Rollback: desabilitar fonte Google e remover credenciais/cache locais; não tocar na agenda nem em Cal.com. Ver [spec](../specs/2026-11-28-google-agenda-oauth.md).
