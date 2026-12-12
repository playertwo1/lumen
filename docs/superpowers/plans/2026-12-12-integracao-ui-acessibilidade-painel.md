# Plano — integração de acessibilidade, painel e navegação

1. Integrar foco/tokens (#170, #172) e alvos (#175); revisar cascata e remover qualquer alteração visual fora do foco e hit testing.
2. Integrar idioma/títulos (#171), live regions (#174), ARIA (#181), controles nativos (#183) e diálogo/tablist (#180); conferir listeners e retorno de foco.
3. Integrar HTML semântico (#185) e carregamento tardio (#177); resolver conflitos de shells e validar navegação rápida e falha de import.
4. Integrar atualização de notas (#186) e mudanças de Hub/painel (#197, #201, #202, #204, #207, #210, #215), preservando rotas existentes, IDs de pílulas e confirmação explícita.
5. Rodar `npx tsc --noEmit`, `npm test`, `npm run build` e `npm run synthetic:build` em `windows/`; corrigir apenas regressões introduzidas pelo conjunto.
6. Conferir manualmente teclado e tecnologia assistiva na aplicação instalada quando disponível; até lá, manter esses itens como `NOT_RUN`.
