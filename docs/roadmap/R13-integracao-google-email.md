# R13 — Integração Google e e-mail nativo

**Estado:** Em andamento. **Checkpoint:** CP-R13. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** a integração Google (agenda, tarefas e conflitos) e o e-mail nativo (Outlook e Gmail) funcionam, com nada enviado sem clique do dono.
**Pré-requisito:** a definição da integração Google (fechada em 2026-11-29) e o app da Microsoft registrado pelo dono (PR 1).

## Checklist

- [ ] **Integração Google e revisão de conflitos**, validadas com a Segunda Mente. Definição fechada em 2026-11-29; a parte do Bento foi descartada em 2026-12-07. [Spec](../superpowers/specs/2026-11-29-google-agenda-tasks-bento.md). `código`
- [ ] **E-mail nativo e família Google** (pedido de 2026-12-12: o MailCraft "não está bom"; [spec](../superpowers/specs/2026-12-12-email-nativo-google.md), [plano](../superpowers/plans/2026-12-12-email-nativo-google.md)). Fonte "Contas conectadas" ao lado do MailCraft e do Outlook clássico; nada é enviado. `código`
  - [ ] **PR 1, Outlook pela Microsoft Graph:** registrar o app na Microsoft (passo a passo na spec), conectar a conta, ver a caixa no painel, resumir, triar, Excluir com Desfazer e salvar rascunho sem enviar. `código` — A `main` tem commits de "contas conectadas Gmail/Outlook" (#352); conferir se cobrem este PR antes de começar. **Conferido em 24/12/2026:** código e testes prontos; falta só o teste do dono.
  - [ ] **PR 2, Gmail no login Google:** ativar a Gmail API e o escopo `gmail.modify` no projeto da Agenda, ligar o Gmail e repetir o teste do PR 1. `código` **Conferido em 24/12/2026:** código e testes prontos; falta só o teste do dono.
  - [ ] **Aviso de e-mail novo no Gmail** (spec [de 2026-12-28](../superpowers/specs/2026-12-28-aviso-email-novo.md)): com a conta Gmail conectada, o Lumen avisa em até ~15 s, também com o MailCraft fechado e a ilha escondida. `código` **Código e testes prontos em 28/12/2026;** falta o teste de uso real do dono.
  - [ ] **Depois:** Google Tasks, Contatos, Drive (leitura) e Docs como serviços do mesmo login, cada um com spec curta. Avaliar antes os servidores MCP oficiais do Google para Gmail, Drive, Docs e Tasks (pedem um cliente OAuth criado como "AI-powered agent"; informação de 2026-12-12, a conferir) contra a API direta que o Lumen já usa. `código`

## Checkpoint CP-R13

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| Integração Google: agenda e tarefas conferidas com a Segunda Mente, e conflitos revisados | PENDENTE | |
| PR 1 (Outlook): conectar, ver a caixa, resumir, triar, Excluir com Desfazer e rascunho sem envio | PENDENTE | |
| PR 2 (Gmail): o mesmo teste do PR 1, com o Gmail | PENDENTE | |
| Nada é enviado sem clique do dono, em nenhum dos dois | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
