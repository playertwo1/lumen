//! Window-origin security guards for Tauri commands.
//!
//! Centralizes label checks so Hub-only, single-window, custom-error Hub, and
//! multi-window policies are enforced consistently across command modules.

use tauri::WebviewWindow;

const NOT_FROM_THIS_WINDOW: &str = "not from this window";

pub fn check_label(actual: &str, expected: &str) -> Result<(), String> {
    if actual == expected {
        Ok(())
    } else {
        Err(NOT_FROM_THIS_WINDOW.into())
    }
}

pub fn check_any_label(actual: &str, allowed: &[&str]) -> Result<(), String> {
    if allowed.contains(&actual) {
        Ok(())
    } else {
        Err(NOT_FROM_THIS_WINDOW.into())
    }
}

pub fn only_hub(window: &WebviewWindow) -> Result<(), String> {
    check_label(window.label(), crate::HUB_LABEL)
}

pub fn only_hub_with_error(window: &WebviewWindow, msg: &str) -> Result<(), String> {
    if window.label() == crate::HUB_LABEL {
        Ok(())
    } else {
        Err(msg.into())
    }
}

pub fn only_window(window: &WebviewWindow, label: &str) -> Result<(), String> {
    check_label(window.label(), label)
}

pub fn only_any(window: &WebviewWindow, allowed: &[&str]) -> Result<(), String> {
    check_any_label(window.label(), allowed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn check_label_allows_only_expected_window() {
        assert_eq!(check_label(crate::HUB_LABEL, crate::HUB_LABEL), Ok(()));
        assert_eq!(
            check_label(crate::island::WINDOW_LABEL, crate::island::WINDOW_LABEL),
            Ok(())
        );
        for other in ["island", "main", "chat", ""] {
            assert_eq!(
                check_label(other, crate::HUB_LABEL),
                Err(NOT_FROM_THIS_WINDOW.to_string()),
                "{other}"
            );
        }
    }

    #[test]
    fn check_any_label_allows_listed_windows_only() {
        let allowed = [crate::HUB_LABEL, crate::island::WINDOW_LABEL];
        assert_eq!(check_any_label(crate::HUB_LABEL, &allowed), Ok(()));
        assert_eq!(
            check_any_label(crate::island::WINDOW_LABEL, &allowed),
            Ok(())
        );
        for other in ["main", "chat", "popup", ""] {
            assert_eq!(
                check_any_label(other, &allowed),
                Err(NOT_FROM_THIS_WINDOW.to_string()),
                "{other}"
            );
        }
        assert_eq!(
            check_any_label(crate::HUB_LABEL, &[]),
            Err(NOT_FROM_THIS_WINDOW.to_string())
        );
    }
}
