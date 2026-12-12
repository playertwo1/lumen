// Link de videochamada de um compromisso (Meet, Zoom, Teams). A parte pura: acha o primeiro link
// reconhecido num texto e valida se uma URL pode ser aberta pelo botão "Entrar". Só hosts conhecidos,
// só https. Nada abre sozinho: o clique em "Entrar" chama `agenda_join`, que valida de novo.

/// `url` é um link de reunião de um host reconhecido (https, sem usuário e senha)?
pub fn is_meeting_url(url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(url.trim()) else {
        return false;
    };
    if parsed.scheme() != "https" || !parsed.username().is_empty() || parsed.password().is_some() {
        return false;
    }
    let Some(host) = parsed.host_str().map(str::to_ascii_lowercase) else {
        return false;
    };
    let path = parsed.path();
    let under = |root: &str| host == root || host.ends_with(&format!(".{root}"));
    if host == "meet.google.com" {
        return path.len() > 1;
    }
    if under("zoom.us") || under("zoomgov.com") {
        return path.starts_with("/j/")
            || path.starts_with("/my/")
            || path.starts_with("/wc/")
            || path.starts_with("/s/");
    }
    if host == "teams.microsoft.com" {
        return path.starts_with("/l/meetup-join/")
            || path.starts_with("/meet/")
            || path.starts_with("/l/meeting/");
    }
    if host == "teams.live.com" {
        return path.starts_with("/meet/");
    }
    false
}

/// O primeiro link de reunião reconhecido em `text` (descrição, local ou anotação de um evento).
pub fn find_meeting_link(text: &str) -> Option<String> {
    let mut rest = text;
    while let Some(at) = rest.find("https://") {
        let tail = &rest[at..];
        let end = tail
            .find(|c: char| c.is_whitespace() || matches!(c, '<' | '>' | '"' | '\'' | '\\'))
            .unwrap_or(tail.len());
        let candidate = tail[..end]
            .trim_end_matches(|c: char| matches!(c, '.' | ',' | ';' | ')' | ']' | '!' | '?'));
        if is_meeting_url(candidate) {
            return Some(candidate.to_string());
        }
        rest = &tail["https://".len()..];
    }
    None
}

/// O primeiro link de reunião entre vários textos, na ordem dada.
pub fn first_meeting_link<'a>(texts: impl IntoIterator<Item = Option<&'a str>>) -> Option<String> {
    texts.into_iter().flatten().find_map(find_meeting_link)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognises_meet_zoom_and_teams_links_in_free_text() {
        assert_eq!(
            find_meeting_link("Entre em https://meet.google.com/abc-defg-hij, às 15h."),
            Some("https://meet.google.com/abc-defg-hij".into())
        );
        assert_eq!(
            find_meeting_link("<a href=\"https://us02web.zoom.us/j/123456789?pwd=x\">Zoom</a>"),
            Some("https://us02web.zoom.us/j/123456789?pwd=x".into())
        );
        assert!(find_meeting_link(
            "https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc/0?context=1"
        )
        .is_some());
        assert!(find_meeting_link("https://teams.live.com/meet/9421?p=x").is_some());
    }

    #[test]
    fn ignores_look_alike_hosts_plain_http_and_non_meeting_pages() {
        assert!(find_meeting_link("https://meet.google.com.evil.example/abc").is_none());
        assert!(find_meeting_link("https://evilzoom.us/j/1").is_none());
        assert!(find_meeting_link("http://meet.google.com/abc-defg-hij").is_none());
        assert!(find_meeting_link("https://meet.google.com/").is_none());
        assert!(find_meeting_link("https://zoom.us/pricing").is_none());
        assert!(find_meeting_link("https://teste:exemplo@meet.google.com/abc").is_none());
        assert!(find_meeting_link("Sala 3, sem link").is_none());
    }

    #[test]
    fn skips_an_unrelated_link_and_finds_the_meeting_after_it() {
        let text =
            "Pauta: https://docs.example.com/x e a sala https://meet.google.com/xyz-abcd-efg.";
        assert_eq!(
            find_meeting_link(text),
            Some("https://meet.google.com/xyz-abcd-efg".into())
        );
        assert_eq!(
            first_meeting_link([None, Some("nada"), Some(text)]),
            Some("https://meet.google.com/xyz-abcd-efg".into())
        );
    }
}
