mod document;
use super::*;
use axum::{
    extract::State,
    http::{Method, StatusCode as S, Uri},
    response::{IntoResponse, Response},
};
use document::{Page, SECTIONS, escape, path};
use std::{collections::HashSet, time::Duration};
use tokio::{
    sync::Mutex,
    time::{Instant, timeout},
};
const SHORT: &str = "public, max-age=60";
const LONG: &str = "public, max-age=300";
const PRIVATE: &str = "no-store";
const TEXT: &str = "text/plain; charset=utf-8";

pub(super) struct Pages {
    origin: String,
    template: Option<Url>,
    catalog: Mutex<Option<(Instant, Arc<Vec<Value>>)>>,
}
impl Pages {
    pub(super) fn new(origin: String, template: Option<Url>) -> Self {
        Self {
            origin,
            template,
            catalog: Mutex::default(),
        }
    }
}
fn reply(status: S, cache: &str, mime: &str, body: String) -> Response {
    (status, [(CACHE_CONTROL, cache), (CONTENT_TYPE, mime)], body).into_response()
}
impl App {
    async fn seo_catalog(&self) -> Result<Arc<Vec<Value>>, Problem> {
        let mut cache = self.pages.catalog.lock().await;
        if let Some((time, items)) = &*cache
            && time.elapsed() < Duration::from_secs(300)
        {
            return Ok(items.clone());
        }
        let mut items = vec![];
        for kind in ["movie", "series", "anime"] {
            let Value::Array(cards) = catalog::http::seo_items(&self.pool, kind).await? else {
                return Err(Problem::Internal);
            };
            items.extend(cards);
        }
        let items = Arc::new(items);
        *cache = Some((Instant::now(), items.clone()));
        Ok(items)
    }
    async fn sitemap(&self) -> Response {
        let Ok(items) = self.seo_catalog().await else {
            return reply(
                S::SERVICE_UNAVAILABLE,
                PRIVATE,
                TEXT,
                "Sitemap unavailable".into(),
            );
        };
        let mut seen = HashSet::new();
        let entries = SECTIONS
            .iter()
            .map(|s| s.0.to_owned())
            .chain(items.iter().map(path).filter(|p| seen.insert(p.clone())))
            .take(50000)
            .map(|p| {
                format!(
                    "<url><loc>{}</loc></url>",
                    escape(&format!("{}{p}", self.pages.origin))
                )
            })
            .collect::<Vec<_>>()
            .join("\n");
        reply(
            S::OK,
            LONG,
            "application/xml; charset=utf-8",
            format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
{entries}
</urlset>
"#
            ),
        )
    }
    async fn seo_page(
        self: &Arc<Self>,
        section: &str,
        locator: Option<&str>,
        uri: &Uri,
        headers: &HeaderMap,
    ) -> Result<Page, Problem> {
        let params: Vec<_> =
            url::form_urlencoded::parse(uri.query().unwrap_or_default().as_bytes()).collect();
        let get = |name: &str| {
            params
                .iter()
                .find(|(k, _)| k == name)
                .map(|(_, v)| v.as_ref())
        };
        let origin = &self.pages.origin;
        if let Some(raw) = locator {
            let key = url::form_urlencoded::parse(format!("id={raw}").as_bytes())
                .next()
                .unwrap()
                .1
                .into_owned();
            if raw.contains('&')
                || key.len() > 320
                || !key
                    .as_bytes()
                    .first()
                    .is_some_and(u8::is_ascii_alphanumeric)
                || !key
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_:-".contains(&b))
            {
                return Err(Problem::Missing);
            }
            let item = if let Some(card) = catalog::http::published(&self.pool, &key).await? {
                card
            } else {
                self.details(&key, DetailView::Seo)
                    .await?
                    .ok_or(Problem::Missing)?
                    .0
            };
            let telegram = get("share") == Some("telegram")
                || headers
                    .get(USER_AGENT)
                    .and_then(|v| v.to_str().ok())
                    .is_some_and(|s| s.to_ascii_lowercase().contains("telegrambot"));
            return Ok(Page::media(&item, origin, telegram));
        }
        if let Some(&(_, label, title, description)) = SECTIONS.iter().find(|s| s.0 == section) {
            let home = section == "/";
            let mut page = Page {
                home,
                heading: if home { title } else { label }.into(),
                title: title.into(),
                description: description.into(),
                ..Default::default()
            };
            let kind = match section {
                "/movies" => Some("movie"),
                "/series" => Some("series"),
                "/anime" => Some("anime"),
                _ => None,
            };
            if kind.is_some()
                && ["q", "genre", "country", "year", "rating"]
                    .iter()
                    .any(|s| get(s).is_some())
                || section == "/schedule"
                    && (get("favorites") == Some("1") || get("type") == Some("anime"))
                || section == "/releases"
                    && (matches!(get("type"), Some("series" | "anime"))
                        || get("period") == Some("upcoming"))
            {
                return Ok(page);
            }
            page.canonical = Some(format!("{origin}{section}"));
            if kind.is_some() || section == "/collections/editorial-picks" {
                page.links(
                    self.seo_catalog()
                        .await?
                        .iter()
                        .filter(|v| kind.is_none_or(|k| v["type"] == k)),
                )
            } else if matches!(section, "/releases" | "/schedule") {
                let cards = releases::links(self, section == "/schedule").await?;
                page.links(cards.as_array().into_iter().flatten())
            }
            return Ok(page);
        }
        let title = match section {
            "/search" => "Поиск",
            "/favorites" => "Избранное",
            "/history" => "История",
            "/profile" => "Профиль",
            "/admin" => "Админка",
            "/login" => "Вход",
            "/register" => "Регистрация",
            "/verify-email" => "Подтверждение почты",
            "/forgot-password" => "Восстановление пароля",
            "/reset-password" => "Новый пароль",
            s if single(s, "/u/") => "Публичный профиль",
            s if single(s, "/reviews/") => "Рецензия",
            _ => return Err(Problem::Missing),
        };
        Ok(Page::simple(title))
    }
}
fn single(path: &str, prefix: &str) -> bool {
    path.strip_prefix(prefix)
        .is_some_and(|s| !s.is_empty() && !s.contains('/'))
}
async fn render(
    app: &Arc<App>,
    template: &Url,
    uri: &Uri,
    headers: &HeaderMap,
    section: &str,
    locator: Option<&str>,
) -> Response {
    let origin = &app.pages.origin;
    let redirect = |canonical: &str| {
        let mut target = canonical.to_owned();
        if let Some(q) = uri.query() {
            target.push('?');
            target.push_str(q)
        }
        let accept = headers
            .get(ACCEPT)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("*/*");
        let preferred = accept
            .split(',')
            .map(|s| s.split(';').next().unwrap().trim())
            .find(|s| matches!(*s, "text/html" | "text/plain" | "text/*" | "*/*"));
        let mut response = match preferred {
            Some("text/html") => axum::response::Html(format!(
                "<p>Permanent Redirect. Redirecting to {}</p>",
                escape(&target)
            ))
            .into_response(),
            Some(_) => format!("Permanent Redirect. Redirecting to {target}").into_response(),
            None => ().into_response(),
        };
        *response.status_mut() = S::PERMANENT_REDIRECT;
        response
            .headers_mut()
            .insert(LOCATION, target.parse().unwrap());
        response
            .headers_mut()
            .insert(VARY, HeaderValue::from_static("Accept"));
        response
    };
    if uri.path() != section && SECTIONS.iter().any(|s| s.0 == section) {
        return redirect(&format!("{origin}{section}"));
    }
    let (status, page) = match app.seo_page(section, locator, uri, headers).await {
        Ok(page) => (S::OK, page),
        Err(Problem::Missing | Problem::Bad(_)) => {
            (S::NOT_FOUND, Page::simple("Страница не найдена"))
        }
        Err(_) => (
            S::SERVICE_UNAVAILABLE,
            Page::simple("Страница временно недоступна"),
        ),
    };
    if let Some(url) = &page.canonical
        && url != &format!("{origin}{}", uri.path())
    {
        return redirect(url);
    }
    match timeout(
        Duration::from_secs(2),
        app.service.transport.network.template(template),
    )
    .await
    {
        Ok(Ok(html)) => reply(
            status,
            if page.canonical.is_some() {
                SHORT
            } else {
                PRIVATE
            },
            "text/html; charset=utf-8",
            page.render(&html, origin),
        ),
        _ => reply(
            S::SERVICE_UNAVAILABLE,
            PRIVATE,
            TEXT,
            "Service unavailable".into(),
        ),
    }
}
pub(super) async fn serve(
    State(app): State<Arc<App>>,
    method: Method,
    uri: axum::http::Uri,
    headers: HeaderMap,
) -> Response {
    let path = uri.path();
    let Some(template) = &app.pages.template else {
        return crate::not_found().await;
    };
    if !matches!(method, Method::GET | Method::HEAD)
        || path
            .split('/')
            .nth(1)
            .is_some_and(|p| p.eq_ignore_ascii_case("api"))
    {
        return crate::not_found().await;
    }
    match path {
        "/robots.txt" => {
            return reply(
                S::OK,
                LONG,
                TEXT,
                format!(
                    "User-agent: *\nDisallow:\nSitemap: {}/sitemap.xml\n",
                    app.pages.origin
                ),
            );
        }
        "/sitemap.xml" => return app.sitemap().await,
        _ => (),
    }
    let normalized = path.trim_end_matches('/');
    let section = if normalized.is_empty() {
        "/".into()
    } else {
        normalized.to_ascii_lowercase()
    };
    let locator = single(&section, "/media/").then(|| &normalized[7..]);
    let mut res = render(&app, template, &uri, &headers, &section, locator).await;
    if locator.is_some() {
        res.headers_mut()
            .append(VARY, HeaderValue::from_static("User-Agent"));
    }
    res
}
