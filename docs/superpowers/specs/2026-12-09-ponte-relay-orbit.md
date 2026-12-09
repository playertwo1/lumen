# Spec: ponte do Orbit com a placa pelo relay

Decisões: [questionário de 2026-12-09](../../questionario/2026-12-09-ponte-relay-orbit.md).

## O que faz
O Lumen repassa a API `/api/device` do Orbit local ao Worker `assistente-relay`, para a placa ler o Orbit em qualquer rede.

- A cada 15 s: lê do Orbit local `summary`, `tasks` (todas as páginas, juntas numa lista só), `review`, `agenda`, `messages/queue` e `messages/last`, e envia cada uma com `PUT <relay>/instantaneo/<recurso>`. Só envia o que mudou desde o último envio. Resposta do Orbit diferente de 200 não é enviada.
- A cada 2 s: `GET <relay>/fila`. Cada ação é repetida no Orbit local (mesmo método, rota e corpo, com a chave do Orbit), e a resposta volta com `PUT <relay>/fila/<id>` `{status, corpo}`. Depois de aplicar ações, os dados são reenviados na hora.
- Desligada sem as quatro chaves. Erro de rede só espera o próximo ciclo.

## Configuração (Credential Manager, `secrets.rs`)
| Chave | Exemplo |
|---|---|
| `orbit-ponte-relay-url` | `https://<worker>/v1/orbit/<sala>` |
| `orbit-ponte-relay-key` | a `RELAY_KEY` do Worker |
| `orbit-ponte-orbit-url` | `http://127.0.0.1:8090` |
| `orbit-ponte-orbit-key` | uma credencial de aparelho do Orbit (`orbd_…`) |

Interface: um cartão "Ponte com a placa" logo abaixo do cartão de conexão do Orbit, com os quatro campos (salvar e remover), como a chave da ElevenLabs em Voz.

## Arquivos
- `windows/src-tauri/src/orbit/ponte.rs`: o ciclo, a junção das páginas de tarefas e a repetição das ações. Testes das partes puras no próprio arquivo.
- `windows/src-tauri/src/orbit/mod.rs`, `lib.rs`: registra o módulo e sobe o ciclo.
- `windows/src-tauri/src/secrets.rs`: as quatro chaves em `KNOWN_KEYS`.
- `windows/src/hub/conectar.ts`: o cartão de configuração.

## Aceite
- `cargo test --lib` passa com os testes novos.
- Real (dono): com o Lumen aberto e as chaves salvas, a placa fora da rede de casa mostra o Orbit "Atualizado" e concluir uma tarefa na placa aparece no Orbit.

## Rollback
Apagar as quatro chaves desliga a ponte. Nada é gravado em disco.
