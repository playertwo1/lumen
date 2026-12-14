# Lumen para Windows 0.8.9

Esta versão leva as mudanças integradas na `main` depois da tag `windows-v0.8.8`. Elas entraram em quatro lotes de PRs (#404, #406, #407 e #408) e numa correção avulsa (#405). As alterações são listadas por PR:

Baixe `Lumen-Windows-0.8.9.msi` ou `Lumen-Windows-0.8.9-setup.exe` e execute. O instalador não tem assinatura digital; o Windows SmartScreen pode exibir um aviso. Nesse caso, clique em **Mais informações → Executar mesmo assim**.

## Acessibilidade e foco
- **#380** — anunciador ao vivo de canal único, montado na inicialização, e botão nativo `.hub-status`.
- **#381** — auxiliar compartilhado `labeledField` e teste automatizado que exige rótulo em todo campo.
- **#377** — primitivo `.hit-target` compartilhado nos controles compactos da ilha.
- **#378**, **#385** — foco, ARIA e rótulos corrigidos no Quadro e no menu estreito; bloqueios de teclado corrigidos em Notas, Paleta de Comandos e Quadro.
- **#376** — resolvedor de foco por modo, bolha de voz persistente, fases anunciadas e contraste da cápsula.
- **#379** — idioma do companheiro desktop, i18n do popover e semântica do canvas.
- **#382**, **#386**, **#390**, **#391** — (lote D) estado ARIA e botão armado em `dom.ts`, foco preservado nos redesenhos e disclosures do Hub, camada inerte unificada com diálogos acessíveis, atalhos Y/N e alvos de 24 px, e `createModalHost` sobre o `trapFocus`.

## Ditado, voz e captura
- **#374** — janela de estabilização depois da colagem no ator de entrega.
- **#375** — gancho de teclado protegido contra modificadores estranhos ao pressionar e segurar.
- **#384**, **#388** — limpeza do buffer de retry adiada até a confirmação do ditado; captura atômica e filtro de alvo compartilhado em `deliver_again`.
- **#387**, **#389** — thread de captura de áudio cancelada no timeout de inicialização; decodificação em segundo plano em `speech::transcribe`.
- **#395** — (lote D) árbitro unificado da sessão de captura de voz.

## Ilha, painel e Hub
- **#396** — sinais de atenção unificados e cabeçalho da ilha simplificado.
- **#394** — painel que preserva o foco, roteia pílulas e mantém o contexto da sessão.
- **#402** — (lote D) contadores na barra lateral do Hub, sessões em Agentes e estado preservado.
- **#393** — (lote D) entradas da ilha e do Hub separadas em fronteiras de módulo.

## Proativo e rotinas
- **#392** — vigia reaproveita o heartbeat do agendador e serializa as falas.
- **#397** — rascunhos contextuais locais e a ferramenta `whatsapp_preparar_rascunho`.
- **#400**, **#403** — (lote D) silêncio do sistema unificado no broker proativo e na fila de atenção; ilha revelada em silêncio, avisos por prioridade e entrega confirmada com fallback.

## WhatsApp e e-mail
- **#405** — a conversa do WhatsApp não fica mais presa na última mensagem (teste do MailCraft passou a tentar subir o MCP simulado até 3 vezes).
- **#398** — payloads do `IslandView` menores e renomeação de grupos agrupada.
- **#338** — conexão direta do Outlook pessoal e do Gmail priorizada.
- **#399** — (lote D) listagem de contas nativas e contagem de não lidas em paralelo.

## Desempenho
- **#383** — `git_status` e `git_diff` executados com `spawn_blocking`.
- **#401** — metadados de busca da área de transferência pré-calculados e `clipboard_search` assíncrono.

## Limpeza e CI
- **#351**, **#362** — código, workflows e docs de macOS, Linux e do relay APNs da raiz removidos; `phone-link.yml` migrado para Windows.
- **#278**, **#289** — auxiliares compartilhados de validação e auditoria das ações; `roundRect` nativo no lugar dos shims manuais.
- **#404**, **#406**, **#407**, **#408** — lotes A a D que integraram as PRs acima, com ajustes de teste (espera do canal único no anúncio de fases, `arcTo` mantido em `mochi/outfits.ts`, `CaptureLease::owner` fora dos testes e pasta temporária por teste do proativo).
