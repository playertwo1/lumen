//! Auxiliares compartilhados entre `computer_use::acao` e `web::acao`: validação de entrada,
//! desfecho da ferramenta, verificação e resumo de auditoria sem dados privados.
//!
//! Este módulo nunca escreve no registro nem formata texto digitado.

use serde_json::{json, Value};

use crate::mochi::registry::ToolError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fim {
    Concluida,
    Falhou,
    Recusada,
    Interrompida,
}

pub(crate) fn texto_curto(v: &Value, max: usize, campo: &str) -> Result<String, ToolError> {
    let t = v
        .as_str()
        .ok_or_else(|| ToolError::InvalidInput(format!("{campo} deve ser texto")))?
        .trim();
    if t.is_empty() || t.chars().count() > max || t.chars().any(char::is_control) {
        return Err(ToolError::InvalidInput(format!("{campo} inválido")));
    }
    Ok(t.to_string())
}

/// O texto a digitar: até `max` caracteres; quebra de linha e tabulação valem, os demais controles não.
pub(crate) fn texto_a_digitar(v: &Value, max: usize) -> Result<String, ToolError> {
    let t = v
        .as_str()
        .ok_or_else(|| ToolError::InvalidInput("texto deve ser texto".into()))?;
    if t.is_empty()
        || t.chars().count() > max
        || t.chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
    {
        return Err(ToolError::InvalidInput("texto inválido".into()));
    }
    Ok(t.to_string())
}

pub(crate) fn desfecho_da_ferramenta(
    fim: Fim,
    como_json: impl FnOnce() -> Value,
    texto_de_falha: impl FnOnce() -> String,
) -> Result<Value, ToolError> {
    match fim {
        Fim::Concluida => Ok(como_json()),
        Fim::Interrompida => Err(ToolError::Cancelled),
        Fim::Recusada => Err(ToolError::PermissionDenied(texto_de_falha())),
        Fim::Falhou => Err(ToolError::ExecutionFailed(texto_de_falha())),
    }
}

pub(crate) fn verificar(_args: &Value, out: &Value) -> Result<(), ToolError> {
    if out.get("ok") == Some(&json!(true))
        && out
            .get("passos")
            .and_then(Value::as_array)
            .is_some_and(|p| !p.is_empty())
    {
        Ok(())
    } else {
        Err(ToolError::VerificationFailed(
            "a ação não terminou com efeito confirmado".into(),
        ))
    }
}

/// Só a contagem e o resultado: nunca o alvo, o texto digitado nem o conteúdo da tela ou página.
pub(crate) fn auditar_passos(rotulo: &str, args: &Value, res: &Result<Value, ToolError>) -> String {
    let pedidos = args
        .get("passos")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    match res {
        Ok(v) => format!(
            "{rotulo}: {} passos, efeito confirmado",
            v.get("passos")
                .and_then(Value::as_array)
                .map_or(0, Vec::len)
        ),
        Err(ToolError::PermissionDenied(_)) => {
            format!("{rotulo}: {pedidos} passos pedidos, recusado")
        }
        Err(ToolError::Cancelled) => {
            format!("{rotulo}: {pedidos} passos pedidos, interrompido")
        }
        Err(_) => format!("{rotulo}: {pedidos} passos pedidos, falhou"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn texto_curto_valida_espacos_tamanho_e_controles() {
        assert_eq!(
            texto_curto(&json!("  Enviar  "), 10, "nome").unwrap(),
            "Enviar"
        );
        assert_eq!(texto_curto(&json!("ação"), 4, "nome").unwrap(), "ação");
        assert!(matches!(
            texto_curto(&json!(123), 10, "nome"),
            Err(ToolError::InvalidInput(m)) if m == "nome deve ser texto"
        ));
        assert!(matches!(
            texto_curto(&json!("   "), 10, "nome"),
            Err(ToolError::InvalidInput(m)) if m == "nome inválido"
        ));
        assert!(matches!(
            texto_curto(&json!("abcdef"), 5, "nome"),
            Err(ToolError::InvalidInput(m)) if m == "nome inválido"
        ));
        assert!(matches!(
            texto_curto(&json!("a\nb"), 10, "nome"),
            Err(ToolError::InvalidInput(m)) if m == "nome inválido"
        ));
    }

    #[test]
    fn texto_a_digitar_respeita_limite_e_controles_permitidos() {
        assert_eq!(
            texto_a_digitar(&json!("linha 1\nlinha 2\r\t!"), 50).unwrap(),
            "linha 1\nlinha 2\r\t!"
        );
        let quinhentos = "a".repeat(500);
        let quinhentos_e_um = "a".repeat(501);
        assert!(texto_a_digitar(&json!(quinhentos), 500).is_ok());
        assert!(matches!(
            texto_a_digitar(&json!(quinhentos_e_um), 500),
            Err(ToolError::InvalidInput(m)) if m == "texto inválido"
        ));
        assert!(texto_a_digitar(&json!(quinhentos_e_um), 1000).is_ok());
        assert!(matches!(
            texto_a_digitar(&json!(42), 100),
            Err(ToolError::InvalidInput(m)) if m == "texto deve ser texto"
        ));
        assert!(matches!(
            texto_a_digitar(&json!(""), 100),
            Err(ToolError::InvalidInput(m)) if m == "texto inválido"
        ));
        assert!(matches!(
            texto_a_digitar(&json!("abc\0def"), 100),
            Err(ToolError::InvalidInput(m)) if m == "texto inválido"
        ));
    }

    #[test]
    fn desfecho_da_ferramenta_mapeia_cada_fim_com_avaliacao_preguicosa() {
        let ok = desfecho_da_ferramenta(
            Fim::Concluida,
            || json!({"ok": true}),
            || panic!("não deve montar texto de falha em conclusão"),
        )
        .unwrap();
        assert_eq!(ok, json!({"ok": true}));

        let cancelado = desfecho_da_ferramenta(
            Fim::Interrompida,
            || panic!("não deve montar json em interrupção"),
            || panic!("não deve montar texto de falha em interrupção"),
        );
        assert!(matches!(cancelado, Err(ToolError::Cancelled)));

        let recusado = desfecho_da_ferramenta(
            Fim::Recusada,
            || panic!("não deve montar json em recusa"),
            || "bloqueado".into(),
        );
        assert!(matches!(
            recusado,
            Err(ToolError::PermissionDenied(m)) if m == "bloqueado"
        ));

        let falhou = desfecho_da_ferramenta(
            Fim::Falhou,
            || panic!("não deve montar json em falha"),
            || "erro de execução".into(),
        );
        assert!(matches!(
            falhou,
            Err(ToolError::ExecutionFailed(m)) if m == "erro de execução"
        ));
    }

    #[test]
    fn verificar_exige_ok_verdadeiro_e_ao_menos_um_passo() {
        assert!(verificar(&json!({}), &json!({"ok": true, "passos": [{"n": 1}]})).is_ok());
        for invalido in [
            json!({"ok": true, "passos": []}),
            json!({"ok": false, "passos": [{"n": 1}]}),
            json!({"ok": true}),
            json!({}),
        ] {
            assert!(matches!(
                verificar(&json!({}), &invalido),
                Err(ToolError::VerificationFailed(m)) if m == "a ação não terminou com efeito confirmado"
            ));
        }
    }

    #[test]
    fn auditar_passos_usa_rotulo_e_nao_vaza_texto() {
        let segredo = "SEGREDO-NUNCA-NO-AUDIT";
        let args = json!({
            "app": "bloco",
            "passos": [
                {"acao": "digitar", "texto": segredo},
                {"acao": "clicar"}
            ]
        });
        let ok = Ok(json!({"ok": true, "passos": [{"n": 1}, {"n": 2}]}));
        assert_eq!(
            auditar_passos("agir na tela", &args, &ok),
            "agir na tela: 2 passos, efeito confirmado"
        );
        assert_eq!(
            auditar_passos(
                "agir na página",
                &args,
                &Err(ToolError::PermissionDenied(segredo.into()))
            ),
            "agir na página: 2 passos pedidos, recusado"
        );
        assert_eq!(
            auditar_passos("agir na tela", &args, &Err(ToolError::Cancelled)),
            "agir na tela: 2 passos pedidos, interrompido"
        );
        assert_eq!(
            auditar_passos(
                "agir na página",
                &args,
                &Err(ToolError::ExecutionFailed(segredo.into()))
            ),
            "agir na página: 2 passos pedidos, falhou"
        );
        let sem_passos = json!({});
        assert_eq!(
            auditar_passos("agir na tela", &sem_passos, &Err(ToolError::Cancelled)),
            "agir na tela: 0 passos pedidos, interrompido"
        );
    }

    #[test]
    fn comum_nao_escreve_no_registro() {
        let log = ["log", "::", "line"].concat();
        assert!(!include_str!("comum.rs").contains(&log));
    }
}
