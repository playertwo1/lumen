> Descartada em 2026-12-07: placa removida do Lumen.

# Plano de integração do histórico do Bento

1. Extrair metadados terminais de Claude e Codex no bridge e testar deduplicação, privacidade e corte de 24 h.
2. Publicar o snapshot cifrado separado de Agora e limitar leituras e tamanho.
3. Integrar a tela e o cache na PR do firmware. Testar com dados sintéticos e registrar o aceite real em separado.
4. Rollback: reverter a publicação deste único tópico e manter o protocolo de Agora.
