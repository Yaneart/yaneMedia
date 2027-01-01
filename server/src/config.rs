use axum::http::HeaderValue;
use std::{env, path::PathBuf};
use url::Url;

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
    pub fn load() -> Result<Self, &'static str> {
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
        if !cfg!(feature = "contract-fixtures") {
            for name in ["TURN_HOST", "SMTP_HOST"] {
                if let Ok(host) = env::var(name)
                    && !host.is_empty()
                    && !valid_hostname(&host)
                {
                    return Err(name);
                }
            }
            crate::auth::registration::validate_channels()?;
            if !matches!(
                env::var("NODE_ENV").as_deref(),
                Ok("production" | "development")
            ) {
                return Err("set NODE_ENV to production or development");
            }
            if env::var_os("DATABASE_URL").is_none() {
                return Err("missing DATABASE_URL");
            }
            if env::var("CURSOR_SECRET").is_ok_and(|v| !v.is_empty() && v.len() < 32) {
                return Err("invalid CURSOR_SECRET");
            }
            for name in [
                "MEDIA_ASSETS_ROOT",
                "PROFILE_ASSETS_ROOT",
                "PLAYBACK_AD_VIDEOS_ROOT",
            ] {
                let path = PathBuf::from(env::var_os(name).ok_or(name)?);
                std::fs::create_dir_all(&path).map_err(|_| name)?;
                std::fs::read_dir(&path).map_err(|_| name)?;
                rustix::fs::access(
                    &path,
                    rustix::fs::Access::WRITE_OK | rustix::fs::Access::EXEC_OK,
                )
                .map_err(|_| name)?;
            }
        }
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

fn valid_hostname(host: &str) -> bool {
    host.len() <= 253
        && host.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}
