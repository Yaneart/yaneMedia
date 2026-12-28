use axum::http::HeaderValue;
use std::{env, path::PathBuf};
use url::Url;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Mode {
    Home,
    Public,
}

pub struct SessionConfig {
    pub days: u16,
    pub secure: bool,
}

pub struct Config {
    pub session: SessionConfig,
    pub database_url: Option<String>,
    pub port: u16,
    pub origin: HeaderValue,
    pub template: Option<Url>,
    pub media_root: PathBuf,
}

impl Config {
    pub fn load(mode: Mode) -> Result<Self, &'static str> {
        match env::var("TORRENT_STREAMING_ENABLED") {
            Err(env::VarError::NotPresent) => {}
            Ok(value) if value == "false" => {}
            Ok(value) if value == "true" && mode == Mode::Home => {}
            _ => return Err("invalid TORRENT_STREAMING_ENABLED for this build"),
        }
        if mode == Mode::Public
            && env::vars_os().any(|(key, _)| {
                key.as_encoded_bytes().starts_with(b"TORRSERVER_")
                    || key == "TORRENT_IDEMPOTENCY_SECRET_FILE"
            })
        {
            return Err("Public cannot use server torrent settings");
        }

        let port = env::var("PORT")
            .ok()
            .and_then(|s| s.parse::<u16>().ok())
            .filter(|&p| p != 0)
            .ok_or("invalid PORT")?;
        let invalid = "invalid FRONTEND_ORIGIN";
        let value = env::var("FRONTEND_ORIGIN").map_err(|_| invalid)?;
        let url = Url::parse(&value).map_err(|_| invalid)?;
        if !matches!(url.scheme(), "http" | "https")
            || value.contains('*')
            || url.origin().ascii_serialization() != value
        {
            return Err(invalid);
        }
        let origin = value.parse().map_err(|_| invalid)?;
        let media_root =
            PathBuf::from(env::var_os("MEDIA_ASSETS_ROOT").ok_or("missing MEDIA_ASSETS_ROOT")?);
        std::fs::read_dir(&media_root)
            .map_err(|_| "MEDIA_ASSETS_ROOT must be a readable directory")?;
        let database_url = env::var_os("DATABASE_URL")
            .map(|url| url.into_string().map_err(|_| "invalid DATABASE_URL"))
            .transpose()?;
        let template = env::var_os("SEO_TEMPLATE_URL")
            .map(|s| {
                s.to_str()
                    .and_then(|s| Url::parse(s).ok())
                    .filter(|u| {
                        matches!(u.scheme(), "http" | "https")
                            && u.has_host()
                            && u.username().is_empty()
                            && u.password().is_none()
                            && u.fragment().is_none()
                    })
                    .ok_or("invalid SEO_TEMPLATE_URL")
            })
            .transpose()?;
        let days = match env::var("SESSION_TTL_DAYS") {
            Err(env::VarError::NotPresent) => 30,
            value => value
                .ok()
                .and_then(|v| v.parse().ok())
                .filter(|v| (1..=365).contains(v))
                .ok_or("invalid SESSION_TTL_DAYS")?,
        };
        let secure = match env::var("NODE_ENV").as_deref() {
            Ok("production") => true,
            Ok("development" | "test") | Err(env::VarError::NotPresent) => false,
            _ => return Err("invalid NODE_ENV"),
        };
        Ok(Self {
            session: SessionConfig { days, secure },
            template,
            database_url,
            port,
            origin,
            media_root,
        })
    }
}
