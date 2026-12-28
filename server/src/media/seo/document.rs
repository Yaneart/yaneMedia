use super::*;
pub(super) const SECTIONS: &[(&str, &str, &str, &str)] = &[
    (
        "/",
        "Главная",
        "yaneMedia — фильмы, сериалы и аниме",
        "Русскоязычная медиатека yaneMedia: фильмы, сериалы и аниме, подборки редакции, новинки и расписание выхода серий.",
    ),
    (
        "/movies",
        "Фильмы",
        "Фильмы — каталог yaneMedia",
        "Подборки фильмов с описаниями и рейтингами. Ищите кино по названию, жанру, стране или году выпуска в каталоге yaneMedia.",
    ),
    (
        "/series",
        "Сериалы",
        "Сериалы — каталог yaneMedia",
        "Каталог сериалов с описаниями и рейтингами. Найдите сериал по названию, жанру, стране или году выпуска.",
    ),
    (
        "/anime",
        "Аниме",
        "Аниме — каталог yaneMedia",
        "Аниме-сериалы и полнометражное аниме с описаниями. Подборки редакции и поиск по названию, жанру, стране или году выпуска.",
    ),
    (
        "/releases",
        "Новинки",
        "Новинки кино, сериалов и аниме — yaneMedia",
        "Недавние релизы фильмов, сериалов и аниме, а также предстоящие премьеры в разделе новинок yaneMedia.",
    ),
    (
        "/schedule",
        "Расписание",
        "Расписание выхода серий и аниме — yaneMedia",
        "Календарь выхода новых эпизодов сериалов и аниме. Узнайте даты ближайших премьер и серий на yaneMedia.",
    ),
    (
        "/collections/editorial-picks",
        "Выбор редакции",
        "Подборки фильмов, сериалов и аниме — выбор редакции yaneMedia",
        "Фильмы, сериалы и аниме, которые рекомендует редакция yaneMedia. Откройте карточки с описаниями и рейтингами.",
    ),
];
pub(super) fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}
pub(super) fn path(item: &Value) -> String {
    let mut path = String::from("/media/");
    for b in item["slug"].as_str().unwrap_or_default().bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            path.push(b as char)
        } else {
            path.push_str(&format!("%{b:02X}"))
        }
    }
    path
}
fn year(item: &Value) -> String {
    item["year"]
        .as_i64()
        .filter(|&v| v != 0)
        .map(|y| format!(" ({y})"))
        .unwrap_or_default()
}
#[derive(Default)]
pub(super) struct Page {
    pub heading: String,
    pub title: String,
    pub canonical: Option<String>,
    pub description: String,
    pub body: String,
    pub image: Option<String>,
    pub home: bool,
}
impl Page {
    pub fn simple(heading: &str) -> Self {
        Self {
            heading: heading.into(),
            title: format!("{heading} — yaneMedia"),
            ..Default::default()
        }
    }
    pub fn links<'a>(&mut self, items: impl Iterator<Item = &'a Value>) {
        for item in items.take(32) {
            if self.body.is_empty() {
                self.body.push_str("<ul>")
            }
            self.body.push_str(&format!(
                r#"<li><a href="{}">{}</a>{}</li>"#,
                escape(&path(item)),
                escape(item["title"].as_str().unwrap_or_default()),
                year(item)
            ))
        }
        if !self.body.is_empty() {
            self.body.push_str("</ul>")
        }
    }
    pub fn media(item: &Value, origin: &str, telegram: bool) -> Self {
        let title = item["title"].as_str().unwrap_or_default();
        let heading = format!("{title}{}", year(item));
        let kind = match item["type"].as_str() {
            Some("movie") => "Фильм",
            Some("series") => "Сериал",
            _ => "Аниме",
        };
        let mut facts = vec![kind];
        if let Some(name) = item["originalTitle"]
            .as_str()
            .filter(|s| !s.is_empty() && *s != title)
        {
            facts.push(name)
        }
        facts.extend(
            item["genres"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .filter(|s| !s.is_empty()),
        );
        let facts = facts.join(" · ");
        let mut description = item["description"]
            .as_str()
            .or_else(|| item["shortDescription"].as_str())
            .unwrap_or_default()
            .split(|c: char| c == '\u{feff}' || c.is_whitespace() && c != '\u{85}')
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" ");
        if description.is_empty() {
            description = format!("{heading}. {facts}. Карточка в медиатеке yaneMedia.")
        }
        let poster = item["poster"]["url"].as_str();
        let backdrop = item["backdrop"]["url"].as_str();
        let image = poster
            .filter(|p| telegram && p.starts_with("/api/"))
            .or(backdrop)
            .or(poster)
            .filter(|p| p.starts_with("/api/"))
            .map(|p| format!("{origin}{p}"));
        Self {
            title: format!("{heading} — {} | yaneMedia", kind.to_lowercase()),
            heading,
            description,
            image,
            canonical: Some(format!("{origin}{}", path(item))),
            body: format!("<p>{}</p>", escape(&facts)),
            home: false,
        }
    }
    pub fn render(&self, template: &str, origin: &str) -> String {
        let mut tags = vec![format!("<title>{}</title>", escape(&self.title))];
        let meta = |attr: &str, name: &str, value: &str| {
            format!(
                r#"<meta data-route-seo {attr}="{name}" content="{}">"#,
                escape(value)
            )
        };
        if let Some(url) = &self.canonical {
            tags.extend([
                format!(
                    r#"<link data-route-seo rel="canonical" href="{}">"#,
                    escape(url)
                ),
                meta("property", "og:title", &self.title),
                meta("property", "og:type", "website"),
                meta("property", "og:url", url),
                meta("property", "og:locale", "ru_RU"),
                meta("property", "og:site_name", "yaneMedia"),
                meta(
                    "property",
                    "og:image",
                    self.image
                        .as_deref()
                        .unwrap_or(&format!("{origin}/favicon.png")),
                ),
                meta(
                    "name",
                    "twitter:card",
                    if self.image.is_some() {
                        "summary_large_image"
                    } else {
                        "summary"
                    },
                ),
            ]);
            if !self.description.is_empty() {
                let mut text = self.description.clone();
                if text.encode_utf16().count() > 180 && url.starts_with(&format!("{origin}/media/"))
                {
                    text = String::from_utf16_lossy(
                        &text.encode_utf16().take(177).collect::<Vec<_>>(),
                    );
                    if let Some(i) = text.rfind(' ') {
                        text.truncate(i)
                    }
                    text.push('…')
                }
                tags.push(meta("name", "description", &text));
                tags.push(meta("property", "og:description", &text));
            }
            if self.home {
                let data=json!({"@context":"https://schema.org","@type":"WebSite","name":"yaneMedia","url":format!("{origin}/"),"inLanguage":"ru"}).to_string().replace('<',"\\u003c");
                tags.push(format!(
                    r#"<script data-route-seo type="application/ld+json">{data}</script>"#
                ));
            }
        } else {
            tags.push(meta("name", "robots", "noindex, follow"))
        }
        let nav = SECTIONS
            .iter()
            .map(|(p, label, ..)| format!(r#"<a href="{p}">{label}</a>"#))
            .collect::<String>();
        let description = if self.description.is_empty() {
            String::new()
        } else {
            format!("<p>{}</p>", escape(&self.description))
        };
        let root = format!(
            r#"<div id="root"><main class="initial-page"><nav aria-label="Разделы yaneMedia">{nav}</nav>
    <h1>{}</h1>{description}{}</main></div>"#,
            escape(&self.heading),
            self.body
        );
        static TITLE: std::sync::LazyLock<regex::Regex> =
            std::sync::LazyLock::new(|| regex::Regex::new("<title>[^<]*</title>").unwrap());
        TITLE
            .replace(template, regex::NoExpand(&tags.join("\n")))
            .replacen(r#"<div id="root"></div>"#, &root, 1)
    }
}
