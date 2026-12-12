//! Whether the agent's last words are a question to the user.
//!
//! Decided here, before the payload's strings are cut to their first 2000 bytes:
//! a question sits at the END of the message, which is exactly what the cut
//! removes. The island only gets the yes or the no (`coucou_asks`), so the
//! session row can say "Perguntou algo" instead of "Terminou".

/// True when the last paragraph of `text` (code blocks left out) ends in a
/// question mark, however it is wrapped in Markdown or quotes.
pub fn asks_user(text: &str) -> bool {
    let mut kept = String::new();
    let mut in_code = false;
    for line in text.lines() {
        if line.trim_start().starts_with("```") {
            in_code = !in_code;
            continue;
        }
        if !in_code {
            kept.push_str(line);
            kept.push('\n');
        }
    }
    let last = kept
        .trim_end()
        .rsplit("\n\n")
        .next()
        .unwrap_or_default()
        .trim_end();
    let end = last.trim_end_matches(|c: char| {
        c.is_whitespace()
            || matches!(
                c,
                '*' | '_' | '`' | '"' | '\'' | ')' | ']' | '»' | '”' | '’' | '~'
            )
    });
    end.ends_with('?') || end.ends_with('？')
}

#[cfg(test)]
mod tests {
    use super::asks_user;

    #[test]
    fn a_question_at_the_end_is_a_question() {
        assert!(asks_user("Feito. Quer que eu rode os testes?"));
        assert!(asks_user("Pronto.\n\n**Posso seguir com a opção B?**\n"));
        assert!(asks_user("Which one do you prefer? \n"));
        assert!(asks_user("Você quer “continuar?”"));
        assert!(asks_user("你要继续吗？"));
    }

    #[test]
    fn anything_else_is_a_statement() {
        assert!(!asks_user("Tudo pronto, testes passando."));
        assert!(!asks_user(""));
        assert!(!asks_user("Será que funciona? Sim, funciona."));
        // The question is not the last thing said.
        assert!(!asks_user("Quer testar?\n\nRodei tudo, passou."));
    }

    #[test]
    fn code_blocks_do_not_count() {
        assert!(!asks_user(
            "Rodei isto:\n```\nselect * from t where a = ?\n```"
        ));
        assert!(asks_user("Quer este SQL?\n```\nselect 1\n```"));
    }
}
