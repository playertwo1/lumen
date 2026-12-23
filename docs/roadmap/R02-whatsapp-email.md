# R02 — WhatsApp e e-mail em uso

**Estado:** Em andamento. **Checkpoint:** CP-R02. **Índice:** [Roadmap](../ROADMAP.md).
**Resultado:** WhatsApp e e-mail (MailCraft) funcionam no uso real, com as regras do e-mail e o painel de não lidas.
**Pré-requisito:** o app instalado nas versões indicadas em cada item (0.7.21 a 0.8.16, ou mais nova).

## Checklist

- [ ] **Áudio do WhatsApp no painel (0.7.62):** abrir a aba Conversas e tocar um áudio recebido. `teste do dono`
- [ ] **WhatsApp e MailCraft na ilha (0.7.21):** faixa e mascote do WhatsApp, leitura e abertura da mensagem no MailCraft, foco pelo teclado e com NVDA. `teste do dono`
- [ ] **MailCraft e ditado com Whisper (0.7.23 e 0.7.24):** a triagem analisa todas as mensagens (ex.: ~54); **Excluir** ao lado de **Abrir** confirma em dois cliques e move para Excluídos com **Desfazer**; o resumo rápido cobre a caixa toda, com Markdown legível e hora; `⋯`, `Limpar grupo` e rascunho encadeado funcionam; o ditado com Whisper não pede outro modelo. `teste do dono`
- [ ] **Regras do e-mail (0.8.16)** `teste do dono`
- [ ] **Painel das não lidas (PR #83, na `main`):** com a pílula mostrando "WhatsApp · N novas" ou "E-mail · N não lidos", o painel grande lista as mesmas conversas e e-mails, mesmo com o quadro vazio. [Spec](../superpowers/specs/2026-12-07-painel-nao-lidas.md) `teste do dono`

## Checkpoint CP-R02

| Critério | Resultado | Evidência (versão, data) |
|---|---|---|
| Áudio de WhatsApp recebido toca no painel | PENDENTE | |
| Triagem do MailCraft analisa a caixa toda; Excluir com Desfazer funciona | PENDENTE | |
| Ilha mostra a faixa do WhatsApp e abre a mensagem no MailCraft, com foco pelo teclado e com NVDA | PENDENTE | |
| Regras do e-mail aplicadas como o dono escreveu | PENDENTE | |
| Com a pílula mostrando "N novas" ou "N não lidos", o painel lista as mesmas conversas e e-mails | PENDENTE | |

**PASS:** todos os critérios em PASS. **FAIL:** qualquer um em FAIL; o item volta ao checklist com o que falhou e a fatia não fecha.
