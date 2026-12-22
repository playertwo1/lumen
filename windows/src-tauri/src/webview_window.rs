// Shared helpers for creating secondary WebView2 windows: dev/bundled HTML URL
// resolution and the transparent, non-activating overlay builder used by both
// the desktop companion and the Flow dictation pill.

use tauri::{AppHandle, WebviewUrl, WebviewWindowBuilder};

fn resolve_page_url(dev_url: Option<tauri::Url>, page: &str) -> WebviewUrl {
    let trimmed = page.trim_start_matches('/');
    if let Some(mut base) = dev_url {
        base.set_path(&format!("/{trimmed}"));
        return WebviewUrl::External(base);
    }
    WebviewUrl::App(trimmed.into())
}

/// Resolves an HTML page (`lumen.html`, `pill.html`, `settings.html`) against
/// the Vite `dev_url` in dev builds and as an app-bundled asset in release
/// builds.
pub(crate) fn page_url(app: &AppHandle, page: &str) -> WebviewUrl {
    #[cfg(dev)]
    let dev_url = app.config().build.dev_url.clone();
    #[cfg(not(dev))]
    let dev_url = {
        let _ = app;
        None
    };
    resolve_page_url(dev_url, page)
}

/// Configures a transparent, always-on-top, non-focusable overlay window with
/// all shared WebView2 flags and optional off-screen parking coordinates.
pub(crate) fn overlay_builder<'a>(
    app: &'a AppHandle,
    label: impl Into<String>,
    page: &str,
    size: (f64, f64),
    parked_pos: Option<(f64, f64)>,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let mut builder = WebviewWindowBuilder::new(app, label, page_url(app, page))
        .additional_browser_args(crate::BROWSER_ARGS)
        .title(crate::PRODUCT_NAME)
        .inner_size(size.0, size.1)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible_on_all_workspaces(true)
        .focused(false)
        .maximizable(false)
        .minimizable(false)
        .closable(false)
        .disable_drag_drop_handler()
        .focusable(false)
        .visible(parked_pos.is_some());
    if let Some((x, y)) = parked_pos {
        builder = builder.position(x, y);
    }
    builder
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use tauri::{Url, WebviewUrl};

    use super::resolve_page_url;

    #[test]
    fn resolve_page_url_formats_dev_urls_for_all_pages() {
        let dev = Url::parse("http://localhost:1420").expect("valid dev url");

        for (page, expected) in [
            ("lumen.html", "http://localhost:1420/lumen.html"),
            ("pill.html", "http://localhost:1420/pill.html"),
            ("settings.html", "http://localhost:1420/settings.html"),
            ("/lumen.html", "http://localhost:1420/lumen.html"),
        ] {
            match resolve_page_url(Some(dev.clone()), page) {
                WebviewUrl::External(url) => assert_eq!(url.as_str(), expected),
                other => panic!("expected External url for {page}, got {other:?}"),
            }
        }
    }

    #[test]
    fn resolve_page_url_replaces_existing_dev_path() {
        let dev = Url::parse("http://127.0.0.1:5173/index.html").expect("valid dev url");
        match resolve_page_url(Some(dev), "pill.html") {
            WebviewUrl::External(url) => {
                assert_eq!(url.as_str(), "http://127.0.0.1:5173/pill.html");
            }
            other => panic!("expected External url, got {other:?}"),
        }
    }

    #[test]
    fn resolve_page_url_uses_app_asset_for_bundled_builds() {
        for (page, expected) in [
            ("lumen.html", "lumen.html"),
            ("pill.html", "pill.html"),
            ("settings.html", "settings.html"),
            ("/settings.html", "settings.html"),
        ] {
            match resolve_page_url(None, page) {
                WebviewUrl::App(path) => assert_eq!(path, PathBuf::from(expected)),
                other => panic!("expected App url for {page}, got {other:?}"),
            }
        }
    }
}
